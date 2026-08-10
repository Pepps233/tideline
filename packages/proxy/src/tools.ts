/**
 * The 4 tools the proxy injects into every outgoing request's tools
 * array, plus the dispatch logic that resolves a tool_use block
 * targeting one of them locally (against @tideline/core's decay/search
 * resolvers) instead of forwarding it upstream as a real pending tool
 * call.
 */
import {
  resolveCollapse,
  resolveExpandBlock,
  resolveExpandSource,
  resolveSearchContext,
  type ContextStore,
  type EmbeddingProvider,
} from "@tideline/core";

import type { ToolDefinition, ToolUseBlock } from "./internal-types.js";

export const EXPAND_SOURCE_TOOL = "expand_source";
export const EXPAND_BLOCK_TOOL = "expand_block";
export const COLLAPSE_TOOL = "collapse";
export const SEARCH_CONTEXT_TOOL = "search_context";

export const INJECTED_TOOL_NAMES = new Set([
  EXPAND_SOURCE_TOOL,
  EXPAND_BLOCK_TOOL,
  COLLAPSE_TOOL,
  SEARCH_CONTEXT_TOOL,
]);

export function isInjectedToolUse(block: ToolUseBlock): boolean {
  return INJECTED_TOOL_NAMES.has(block.name);
}

export function injectedToolDefinitions(): ToolDefinition[] {
  return [
    {
      name: EXPAND_SOURCE_TOOL,
      description:
        "Expand a collapsed or dropped context source to see its full original content. Use this when a summary line isn't enough detail and you need the exact original text.",
      inputSchema: {
        type: "object",
        properties: {
          source_id: {
            type: "string",
            description: "The source_id of the context source to expand.",
          },
        },
        required: ["source_id"],
      },
    },
    {
      name: EXPAND_BLOCK_TOOL,
      description:
        "Expand a collapsed context block (a cluster of related sources) to see the full content of its member sources. Use this when a block's summary isn't enough detail.",
      inputSchema: {
        type: "object",
        properties: {
          block_id: {
            type: "string",
            description: "The block_id of the context block to expand.",
          },
        },
        required: ["block_id"],
      },
    },
    {
      name: COLLAPSE_TOOL,
      description:
        "Collapse a previously expanded context source or block back to its summary line, freeing up context window space.",
      inputSchema: {
        type: "object",
        properties: {
          entity_type: {
            type: "string",
            enum: ["source", "block"],
            description:
              "Whether the target is a context source or a context block.",
          },
          entity_id: {
            type: "string",
            description: "The source_id or block_id to collapse.",
          },
        },
        required: ["entity_type", "entity_id"],
      },
    },
    {
      name: SEARCH_CONTEXT_TOOL,
      description:
        "Search prior conversation context (sources and blocks, including ones that have been dropped from the visible window) by keyword. Returns matching summaries; use expand_source/expand_block on a hit to see full content.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query (keywords or phrase).",
          },
        },
        required: ["query"],
      },
    },
  ];
}

export interface ResolvedToolCall {
  toolUseId: string;
  toolName: string;
  resultContent: string;
  isError: boolean;
}

/**
 * Resolves one injected-tool tool_use block against the store,
 * producing the text content for a synthetic tool_result. Never
 * throws: resolver errors are captured and surfaced as an error
 * tool_result so the model can react, rather than aborting the whole
 * request cycle.
 */
export async function resolveInjectedToolCall(
  store: ContextStore,
  conversationId: string,
  block: ToolUseBlock,
  embeddingProvider?: EmbeddingProvider,
): Promise<ResolvedToolCall> {
  try {
    const input = (block.input ?? {}) as Record<string, unknown>;

    switch (block.name) {
      case EXPAND_SOURCE_TOOL: {
        const sourceId = requireString(input.source_id, "source_id");
        const result = await resolveExpandSource(
          store,
          conversationId,
          sourceId,
        );
        const raw = await store.readSourceRaw(sourceId);
        const text = raw ? Buffer.from(raw).toString("utf8") : undefined;
        return {
          toolUseId: block.id,
          toolName: block.name,
          resultContent: JSON.stringify({
            source_id: sourceId,
            state: result.decayState.state,
            content: text ?? "(no raw content stored for this source)",
          }),
          isError: false,
        };
      }

      case EXPAND_BLOCK_TOOL: {
        const blockId = requireString(input.block_id, "block_id");
        await resolveExpandBlock(store, conversationId, blockId);
        // Expanding a block only flips the block's own decay row; per
        // PR2's render.ts doc, block-expansion doesn't auto-expand
        // member sources. Reveal them here so expand_block is useful
        // on its own: also expand every member source.
        const edges = await store.listBlockSourceEdges(blockId);
        const members = await Promise.all(
          edges.map(async (edge) => {
            await resolveExpandSource(store, conversationId, edge.sourceId);
            const raw = await store.readSourceRaw(edge.sourceId);
            return {
              source_id: edge.sourceId,
              content: raw
                ? Buffer.from(raw).toString("utf8")
                : "(no raw content stored for this source)",
            };
          }),
        );
        return {
          toolUseId: block.id,
          toolName: block.name,
          resultContent: JSON.stringify({ block_id: blockId, members }),
          isError: false,
        };
      }

      case COLLAPSE_TOOL: {
        const entityType = requireEntityType(input.entity_type);
        const entityId = requireString(input.entity_id, "entity_id");
        const result = await resolveCollapse(
          store,
          conversationId,
          entityType,
          entityId,
        );
        return {
          toolUseId: block.id,
          toolName: block.name,
          resultContent: JSON.stringify({
            entity_type: entityType,
            entity_id: entityId,
            collapsed: result.decayState !== undefined,
          }),
          isError: false,
        };
      }

      case SEARCH_CONTEXT_TOOL: {
        const query = requireString(input.query, "query");
        const results = await resolveSearchContext(
          store,
          conversationId,
          query,
          embeddingProvider ? { embeddingProvider } : {},
        );
        return {
          toolUseId: block.id,
          toolName: block.name,
          resultContent: JSON.stringify({ query, results }),
          isError: false,
        };
      }

      default:
        return {
          toolUseId: block.id,
          toolName: block.name,
          resultContent: `Unknown injected tool: ${block.name}`,
          isError: true,
        };
    }
  } catch (error) {
    return {
      toolUseId: block.id,
      toolName: block.name,
      resultContent: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing or invalid "${field}" argument`);
  }
  return value;
}

function requireEntityType(value: unknown): "source" | "block" {
  if (value === "source" || value === "block") {
    return value;
  }
  throw new Error('"entity_type" must be "source" or "block"');
}
