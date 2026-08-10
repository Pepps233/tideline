/**
 * Wire adapter for the Anthropic Messages API (`POST /v1/messages`).
 *
 * Parses an inbound Messages API request body into the shared
 * `InternalRequest` representation, and serializes an `InternalRequest`
 * (after the proxy has rewritten `turns`/`tools`) back to the Messages
 * API request shape for the outgoing upstream call. Also serializes a
 * parsed upstream response back into Messages API response/SSE shape.
 *
 * Anthropic content blocks are already very close to the internal
 * representation, so this adapter is mostly a direct mapping; anything
 * this proxy doesn't understand (images, thinking blocks, provider
 * extensions) is preserved as an `OpaqueBlock` carrying the original
 * JSON so it round-trips losslessly.
 */
import type {
  ContentBlock,
  InternalRequest,
  InternalResponse,
  ToolDefinition,
  Turn,
} from "../internal-types.js";

const KNOWN_BLOCK_TYPES = new Set(["text", "tool_use", "tool_result"]);

export function parseAnthropicMessagesRequest(
  body: Record<string, unknown>,
): InternalRequest {
  const { system, messages, tools, stream, ...rest } = body;

  const turns: Turn[] = Array.isArray(messages)
    ? messages.map((message) => parseAnthropicMessage(message))
    : [];

  return {
    system: parseAnthropicSystem(system),
    turns,
    tools: Array.isArray(tools) ? tools.map(parseAnthropicTool) : [],
    stream: stream === true,
    extra: rest,
  };
}

function parseAnthropicSystem(
  system: unknown,
): string | ContentBlock[] | undefined {
  if (system === undefined) {
    return undefined;
  }
  if (typeof system === "string") {
    return system;
  }
  if (Array.isArray(system)) {
    return system.map((block) => parseAnthropicContentBlock(block));
  }
  return undefined;
}

function parseAnthropicMessage(message: unknown): Turn {
  const record = asRecord(message);
  const { role, content, ...extra } = record;

  const parsedContent: ContentBlock[] =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content.map((block) => parseAnthropicContentBlock(block))
        : [];

  return {
    role: role === "assistant" ? "assistant" : "user",
    content: parsedContent,
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
  };
}

function parseAnthropicContentBlock(block: unknown): ContentBlock {
  const record = asRecord(block);
  const type = record.type;

  if (type === "text" && typeof record.text === "string") {
    return { type: "text", text: record.text };
  }

  if (
    type === "tool_use" &&
    typeof record.id === "string" &&
    typeof record.name === "string"
  ) {
    return {
      type: "tool_use",
      id: record.id,
      name: record.name,
      input: record.input,
    };
  }

  if (type === "tool_result" && typeof record.tool_use_id === "string") {
    const content = record.content;
    return {
      type: "tool_result",
      toolUseId: record.tool_use_id,
      content:
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((c) => parseAnthropicContentBlock(c))
            : "",
      ...(record.is_error === true ? { isError: true } : {}),
    };
  }

  return { type: "opaque", raw: block };
}

function parseAnthropicTool(tool: unknown): ToolDefinition {
  const record = asRecord(tool);
  return {
    name: typeof record.name === "string" ? record.name : "",
    ...(typeof record.description === "string"
      ? { description: record.description }
      : {}),
    inputSchema: record.input_schema,
  };
}

export function serializeAnthropicMessagesRequest(
  internal: InternalRequest,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...internal.extra };

  if (internal.system !== undefined) {
    body.system = serializeAnthropicSystem(internal.system);
  }

  body.messages = internal.turns.map((turn) => serializeAnthropicMessage(turn));

  if (internal.tools.length > 0) {
    body.tools = internal.tools.map((tool) => serializeAnthropicTool(tool));
  }

  body.stream = internal.stream;

  return body;
}

function serializeAnthropicSystem(system: string | ContentBlock[]): unknown {
  if (typeof system === "string") {
    return system;
  }
  return system.map((block) => serializeAnthropicContentBlock(block));
}

function serializeAnthropicMessage(turn: Turn): Record<string, unknown> {
  return {
    ...(turn.extra ?? {}),
    role: turn.role === "assistant" ? "assistant" : "user",
    content: turn.content.map((block) => serializeAnthropicContentBlock(block)),
  };
}

function serializeAnthropicContentBlock(block: ContentBlock): unknown {
  if (block.type === "opaque") {
    return block.raw;
  }

  if (block.type === "text") {
    return { type: "text", text: block.text };
  }

  if (block.type === "tool_use") {
    return {
      type: "tool_use",
      id: block.id,
      name: block.name,
      input: block.input,
    };
  }

  return {
    type: "tool_result",
    tool_use_id: block.toolUseId,
    content:
      typeof block.content === "string"
        ? block.content
        : block.content.map((c) => serializeAnthropicContentBlock(c)),
    ...(block.isError ? { is_error: true } : {}),
  };
}

function serializeAnthropicTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    name: tool.name,
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
    input_schema: tool.inputSchema,
  };
}

/**
 * Parses a complete (non-streaming) Anthropic Messages API response body
 * into the internal response representation.
 */
export function parseAnthropicMessagesResponse(
  body: Record<string, unknown>,
): InternalResponse {
  const { content, ...extra } = body;
  const parsedContent: ContentBlock[] = Array.isArray(content)
    ? content.map((block) => parseAnthropicContentBlock(block))
    : [];

  return { content: parsedContent, extra };
}

/**
 * Serializes an internal response back into a full Anthropic Messages
 * API JSON response body.
 */
export function serializeAnthropicMessagesResponse(
  internal: InternalResponse,
): Record<string, unknown> {
  return {
    ...internal.extra,
    content: internal.content.map((block) =>
      serializeAnthropicContentBlock(block),
    ),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export { KNOWN_BLOCK_TYPES as __ANTHROPIC_KNOWN_BLOCK_TYPES };
