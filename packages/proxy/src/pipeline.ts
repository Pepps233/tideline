/**
 * Adapter-agnostic request pipeline: everything from "we have an
 * InternalRequest" to "we have a final InternalResponse to send back",
 * including context ingestion, decay ticking, context-window
 * rendering, tool injection, the upstream call, and local resolution of
 * injected-tool tool_use blocks. Wire adapters and the HTTP server
 * layer only need to translate to/from InternalRequest/InternalResponse
 * and drive this pipeline — the steps themselves don't know which wire
 * format they're serving.
 *
 * Mirrors the plan's "Per-request flow inside the proxy" steps 2-7 (the
 * wire parse/serialize are steps 1/6/7's framing, handled by callers).
 */
import {
  tickDecay,
  type ContextStore,
  type EmbeddingProvider,
} from "@tideline/core";

import {
  ingestNewTurns,
  renderContextPreambleTurn,
  type ConversationCursor,
} from "./context-sync.js";
import type {
  InternalRequest,
  InternalResponse,
  ToolUseBlock,
} from "./internal-types.js";
import {
  injectedToolDefinitions,
  isInjectedToolUse,
  resolveInjectedToolCall,
} from "./tools.js";

export interface PipelineDeps {
  store: ContextStore;
  conversationId: string;
  cursor: ConversationCursor;
  embeddingProvider?: EmbeddingProvider;
  /** Performs the actual upstream call: given the fully-prepared
   * outgoing request, returns the upstream's parsed response. Injected
   * so the pipeline is testable without real network access, and so
   * different wire adapters can plug in their own fetch+parse. */
  callUpstream: (request: InternalRequest) => Promise<InternalResponse>;
  /** Max number of local-resolve-then-recall-upstream loops before
   * giving up and returning whatever the last response was, to bound
   * worst-case latency/cost if the model somehow keeps calling
   * injected tools forever. */
  maxToolLoops?: number;
}

export interface PipelineResult {
  response: InternalResponse;
  updatedCursor: ConversationCursor;
}

const DEFAULT_MAX_TOOL_LOOPS = 8;

/**
 * Runs the full request pipeline for one inbound request, per the
 * plan's steps 2-7:
 *  2. ingest new turns as context sources
 *  3. tick decay
 *  4. render the context window, replacing raw history
 *  5. inject the 4 tools
 *  6. call upstream
 *  7. if the response's tool_use targets an injected tool, resolve
 *     locally and recall upstream (looped, bounded) instead of
 *     surfacing an unresolved tool_use to the client
 */
export async function runRequestPipeline(
  inbound: InternalRequest,
  deps: PipelineDeps,
): Promise<PipelineResult> {
  const { store, conversationId } = deps;
  const maxToolLoops = deps.maxToolLoops ?? DEFAULT_MAX_TOOL_LOOPS;

  const updatedCursor = await ingestNewTurns(
    store,
    conversationId,
    inbound.turns,
    deps.cursor,
  );

  await tickDecay(store, conversationId);

  const preamble = await renderContextPreambleTurn(store, conversationId);
  const liveTurn = inbound.turns[inbound.turns.length - 1];

  const renderedTurns = [
    ...(preamble ? [preamble] : []),
    ...(liveTurn ? [liveTurn] : []),
  ];

  let workingRequest: InternalRequest = {
    ...inbound,
    turns: renderedTurns,
    tools: [...inbound.tools, ...injectedToolDefinitions()],
  };

  let response = await deps.callUpstream(workingRequest);

  for (let loop = 0; loop < maxToolLoops; loop += 1) {
    const injectedCalls = response.content.filter(
      (block): block is ToolUseBlock =>
        block.type === "tool_use" && isInjectedToolUse(block),
    );

    if (injectedCalls.length === 0) {
      break;
    }

    const nonInjectedCalls = response.content.some(
      (block) => block.type === "tool_use" && !isInjectedToolUse(block),
    );

    // If the model called a mix of injected and real (harness-owned)
    // tools in the same turn, we can't silently resolve just the
    // injected ones and continue looping — the harness needs to see
    // and answer its own tool call too. Surface the response as-is in
    // that case rather than dropping the real tool_use.
    if (nonInjectedCalls) {
      break;
    }

    const toolResults = await Promise.all(
      injectedCalls.map((call) =>
        resolveInjectedToolCall(
          store,
          conversationId,
          call,
          deps.embeddingProvider,
        ),
      ),
    );

    const assistantTurn = {
      role: "assistant" as const,
      content: response.content,
    };
    const toolResultTurn = {
      role: "user" as const,
      content: toolResults.map((result) => ({
        type: "tool_result" as const,
        toolUseId: result.toolUseId,
        content: result.resultContent,
        ...(result.isError ? { isError: true } : {}),
      })),
    };

    workingRequest = {
      ...workingRequest,
      turns: [...workingRequest.turns, assistantTurn, toolResultTurn],
    };

    response = await deps.callUpstream(workingRequest);
  }

  return { response, updatedCursor };
}
