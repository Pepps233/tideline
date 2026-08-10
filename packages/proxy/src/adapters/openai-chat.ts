/**
 * Wire adapter for OpenAI-compatible Chat Completions
 * (`POST /v1/chat/completions`).
 *
 * OpenAI's shape differs from the internal representation in a few
 * structural ways this adapter bridges:
 *  - `system` is just a message with role "system" in the `messages`
 *    array, not a separate top-level field (unlike Anthropic). The
 *    adapter lifts a leading system message out into `InternalRequest.system`
 *    and re-inserts it as the first message on serialize.
 *  - assistant tool calls live in `message.tool_calls[]` (OpenAI's
 *    function-calling shape), not inline content blocks; tool results
 *    are separate messages with `role: "tool"` and a `tool_call_id`,
 *    not a `tool_result` content block inside a user turn. Both are
 *    normalized to/from the shared `tool_use`/`tool_result` block
 *    shapes.
 *  - tool definitions are `{ type: "function", function: { name,
 *    description, parameters } }`, not Anthropic's flatter
 *    `{ name, description, input_schema }`.
 *
 * Anything this proxy doesn't understand is preserved as an
 * `OpaqueBlock`/`extra` bag so serialization can restore it verbatim.
 */
import type {
  ContentBlock,
  InternalRequest,
  InternalResponse,
  Role,
  ToolDefinition,
  Turn,
} from "../internal-types.js";

export function parseOpenAiChatRequest(
  body: Record<string, unknown>,
): InternalRequest {
  const { messages, tools, stream, ...rest } = body;

  const messageList = Array.isArray(messages) ? messages : [];
  let system: string | undefined;
  const turnMessages: unknown[] = [];

  for (const message of messageList) {
    const record = asRecord(message);
    if (record.role === "system" && system === undefined) {
      system = typeof record.content === "string" ? record.content : "";
      continue;
    }
    turnMessages.push(message);
  }

  const turns: Turn[] = turnMessages.map((message) =>
    parseOpenAiMessage(message),
  );

  return {
    system,
    turns,
    tools: Array.isArray(tools) ? tools.map(parseOpenAiTool) : [],
    stream: stream === true,
    extra: rest,
  };
}

function parseOpenAiMessage(message: unknown): Turn {
  const record = asRecord(message);
  const { role, content, tool_calls, tool_call_id, name, ...extra } = record;

  if (role === "tool" && typeof tool_call_id === "string") {
    const block: ContentBlock = {
      type: "tool_result",
      toolUseId: tool_call_id,
      content: typeof content === "string" ? content : "",
    };
    return {
      role: "user",
      content: [block],
      extra: {
        __openaiRole: "tool",
        ...(typeof name === "string" ? { name } : {}),
        ...extra,
      },
    };
  }

  const blocks: ContentBlock[] = [];

  if (typeof content === "string" && content.length > 0) {
    blocks.push({ type: "text", text: content });
  } else if (Array.isArray(content)) {
    for (const part of content) {
      blocks.push(parseOpenAiContentPart(part));
    }
  }

  if (Array.isArray(tool_calls)) {
    for (const call of tool_calls) {
      const callRecord = asRecord(call);
      const fn = asRecord(callRecord.function);
      let input: unknown = fn.arguments;
      if (typeof fn.arguments === "string") {
        try {
          input = JSON.parse(fn.arguments);
        } catch {
          input = fn.arguments;
        }
      }
      blocks.push({
        type: "tool_use",
        id: typeof callRecord.id === "string" ? callRecord.id : "",
        name: typeof fn.name === "string" ? fn.name : "",
        input,
      });
    }
  }

  const resolvedRole: Role = role === "assistant" ? "assistant" : "user";
  const extraKeys: Record<string, unknown> = { ...extra };
  if (typeof name === "string") {
    extraKeys.name = name;
  }

  return {
    role: resolvedRole,
    content: blocks,
    ...(Object.keys(extraKeys).length > 0 ? { extra: extraKeys } : {}),
  };
}

function parseOpenAiContentPart(part: unknown): ContentBlock {
  const record = asRecord(part);
  if (record.type === "text" && typeof record.text === "string") {
    return { type: "text", text: record.text };
  }
  return { type: "opaque", raw: part };
}

function parseOpenAiTool(tool: unknown): ToolDefinition {
  const record = asRecord(tool);
  const fn = asRecord(record.function);
  return {
    name: typeof fn.name === "string" ? fn.name : "",
    ...(typeof fn.description === "string"
      ? { description: fn.description }
      : {}),
    inputSchema: fn.parameters,
  };
}

export function serializeOpenAiChatRequest(
  internal: InternalRequest,
): Record<string, unknown> {
  const messages: unknown[] = [];

  if (typeof internal.system === "string" && internal.system.length > 0) {
    messages.push({ role: "system", content: internal.system });
  }

  for (const turn of internal.turns) {
    messages.push(...serializeOpenAiTurn(turn));
  }

  const body: Record<string, unknown> = { ...internal.extra, messages };

  if (internal.tools.length > 0) {
    body.tools = internal.tools.map((tool) => serializeOpenAiTool(tool));
  }

  body.stream = internal.stream;

  return body;
}

/**
 * A single internal Turn may serialize to more than one OpenAI message:
 * a tool_result block becomes its own `role: "tool"` message, and
 * text/tool_use blocks are merged into one assistant/user message
 * (mirroring how OpenAI splits what Anthropic keeps as one message with
 * mixed content blocks).
 */
function serializeOpenAiTurn(turn: Turn): unknown[] {
  const extra = turn.extra ?? {};
  const { __openaiRole, ...restExtra } = extra;

  const toolResults = turn.content.filter(
    (block): block is Extract<ContentBlock, { type: "tool_result" }> =>
      block.type === "tool_result",
  );

  if (__openaiRole === "tool" && toolResults.length > 0) {
    return toolResults.map((block) => ({
      ...restExtra,
      role: "tool",
      tool_call_id: block.toolUseId,
      content:
        typeof block.content === "string"
          ? block.content
          : block.content
              .filter(
                (c): c is Extract<ContentBlock, { type: "text" }> =>
                  c.type === "text",
              )
              .map((c) => c.text)
              .join(""),
    }));
  }

  const messages: unknown[] = [];
  const nonToolResultBlocks = turn.content.filter(
    (block) => block.type !== "tool_result",
  );

  if (nonToolResultBlocks.length > 0 || toolResults.length === 0) {
    messages.push(
      serializeOpenAiRegularMessage(turn.role, nonToolResultBlocks, restExtra),
    );
  }

  for (const block of toolResults) {
    messages.push({
      role: "tool",
      tool_call_id: block.toolUseId,
      content:
        typeof block.content === "string"
          ? block.content
          : block.content
              .filter(
                (c): c is Extract<ContentBlock, { type: "text" }> =>
                  c.type === "text",
              )
              .map((c) => c.text)
              .join(""),
    });
  }

  return messages;
}

function serializeOpenAiRegularMessage(
  role: Role,
  blocks: ContentBlock[],
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const textParts: string[] = [];
  const toolCalls: unknown[] = [];
  const opaqueParts: unknown[] = [];

  for (const block of blocks) {
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    } else if (block.type === "opaque") {
      opaqueParts.push(block.raw);
    }
  }

  const message: Record<string, unknown> = {
    ...extra,
    role: role === "assistant" ? "assistant" : "user",
    content: opaqueParts.length > 0 ? [...opaqueParts] : textParts.join(""),
  };

  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls;
    if (message.content === "") {
      message.content = null;
    }
  }

  return message;
}

function serializeOpenAiTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    type: "function",
    function: {
      name: tool.name,
      ...(tool.description !== undefined
        ? { description: tool.description }
        : {}),
      parameters: tool.inputSchema,
    },
  };
}

/** Parses a complete (non-streaming) OpenAI chat completion response. */
export function parseOpenAiChatResponse(
  body: Record<string, unknown>,
): InternalResponse {
  const record = { ...body };
  const choices = Array.isArray(record.choices) ? record.choices : [];
  const first = asRecord(choices[0]);
  const message = asRecord(first.message);

  const content: ContentBlock[] = [];
  if (typeof message.content === "string" && message.content.length > 0) {
    content.push({ type: "text", text: message.content });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      const callRecord = asRecord(call);
      const fn = asRecord(callRecord.function);
      let input: unknown = fn.arguments;
      if (typeof fn.arguments === "string") {
        try {
          input = JSON.parse(fn.arguments);
        } catch {
          input = fn.arguments;
        }
      }
      content.push({
        type: "tool_use",
        id: typeof callRecord.id === "string" ? callRecord.id : "",
        name: typeof fn.name === "string" ? fn.name : "",
        input,
      });
    }
  }

  return { content, extra: record };
}

/** Serializes an internal response back into a full OpenAI chat
 * completion JSON response body. */
export function serializeOpenAiChatResponse(
  internal: InternalResponse,
): Record<string, unknown> {
  const textParts: string[] = [];
  const toolCalls: unknown[] = [];

  for (const block of internal.content) {
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }

  const message: Record<string, unknown> = {
    role: "assistant",
    content: textParts.length > 0 ? textParts.join("") : null,
  };
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls;
  }

  const extra = { ...internal.extra } as Record<string, unknown>;
  const existingChoices = Array.isArray(extra.choices) ? extra.choices : [{}];
  const firstChoice = asRecord(existingChoices[0]);

  return {
    ...extra,
    choices: [
      {
        ...firstChoice,
        index: firstChoice.index ?? 0,
        message,
      },
      ...existingChoices.slice(1),
    ],
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
