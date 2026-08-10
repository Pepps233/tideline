/**
 * Streaming helpers for the Anthropic Messages API SSE event sequence:
 * message_start -> content_block_start/delta/stop* -> message_delta ->
 * message_stop (plus ping events, which are passthrough-only noise).
 *
 * Two directions are needed:
 *  - accumulate: turn a sequence of upstream SSE events into a complete
 *    InternalResponse, so the proxy can inspect it for tool_use blocks
 *    targeting the 4 injected tools before deciding whether to stream
 *    it to the client as-is or resolve locally and loop.
 *  - synthesize: given a complete InternalResponse (either the
 *    original upstream one, or one built after local tool resolution),
 *    emit a fresh, well-formed SSE event sequence to send to the
 *    client. Used when the proxy can't do byte-for-byte passthrough
 *    (because it buffered the stream to inspect it).
 */
import type { SseEvent } from "../sse.js";
import { formatSseEvent } from "../sse.js";
import type { ContentBlock, InternalResponse } from "../internal-types.js";

interface RawEventOnly {
  event?: string;
  data: unknown;
}

/**
 * Accumulates a full sequence of parsed Anthropic SSE events (data
 * already JSON.parse'd) into a complete InternalResponse.
 */
export function accumulateAnthropicStream(
  events: RawEventOnly[],
): InternalResponse {
  let messageExtra: Record<string, unknown> = {};
  const blocks: Array<ContentBlock | undefined> = [];
  const jsonBuffers = new Map<number, string>();
  let stopReason: unknown;
  let usage: unknown;

  for (const evt of events) {
    const data = asRecord(evt.data);
    const type = data.type;

    if (type === "message_start") {
      const message = asRecord(data.message);
      const { content, ...rest } = message;
      messageExtra = rest;
      continue;
    }

    if (type === "content_block_start") {
      const index = typeof data.index === "number" ? data.index : 0;
      const block = asRecord(data.content_block);
      blocks[index] = startBlock(block);
      continue;
    }

    if (type === "content_block_delta") {
      const index = typeof data.index === "number" ? data.index : 0;
      const delta = asRecord(data.delta);
      applyDelta(blocks, jsonBuffers, index, delta);
      continue;
    }

    if (type === "content_block_stop") {
      const index = typeof data.index === "number" ? data.index : 0;
      finalizeBlock(blocks, jsonBuffers, index);
      continue;
    }

    if (type === "message_delta") {
      const delta = asRecord(data.delta);
      if (delta.stop_reason !== undefined) {
        stopReason = delta.stop_reason;
      }
      if (data.usage !== undefined) {
        usage = data.usage;
      }
      continue;
    }
  }

  const content = blocks.filter((b): b is ContentBlock => b !== undefined);

  return {
    content,
    extra: {
      ...messageExtra,
      ...(stopReason !== undefined ? { stop_reason: stopReason } : {}),
      ...(usage !== undefined ? { usage } : {}),
    },
  };
}

function startBlock(block: Record<string, unknown>): ContentBlock {
  if (block.type === "text") {
    return {
      type: "text",
      text: typeof block.text === "string" ? block.text : "",
    };
  }
  if (block.type === "tool_use") {
    return {
      type: "tool_use",
      id: typeof block.id === "string" ? block.id : "",
      name: typeof block.name === "string" ? block.name : "",
      input: {},
    };
  }
  return { type: "opaque", raw: block };
}

function applyDelta(
  blocks: Array<ContentBlock | undefined>,
  jsonBuffers: Map<number, string>,
  index: number,
  delta: Record<string, unknown>,
): void {
  const block = blocks[index];
  if (!block) {
    return;
  }

  if (delta.type === "text_delta" && block.type === "text") {
    block.text += typeof delta.text === "string" ? delta.text : "";
    return;
  }

  if (delta.type === "input_json_delta" && block.type === "tool_use") {
    const prev = jsonBuffers.get(index) ?? "";
    jsonBuffers.set(
      index,
      prev + (typeof delta.partial_json === "string" ? delta.partial_json : ""),
    );
  }
}

function finalizeBlock(
  blocks: Array<ContentBlock | undefined>,
  jsonBuffers: Map<number, string>,
  index: number,
): void {
  const block = blocks[index];
  if (block && block.type === "tool_use") {
    const raw = jsonBuffers.get(index);
    if (raw !== undefined && raw.length > 0) {
      try {
        block.input = JSON.parse(raw);
      } catch {
        block.input = {};
      }
    }
  }
}

/**
 * Synthesizes a complete, well-formed Anthropic SSE event sequence for
 * a full InternalResponse (non-incremental: each content block is
 * emitted as a single delta, since we already have the whole value).
 */
export function synthesizeAnthropicStream(response: InternalResponse): string {
  const events: SseEvent[] = [];
  const messageId =
    typeof response.extra.id === "string" ? response.extra.id : "msg_synth";

  events.push(
    jsonEvent("message_start", {
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        content: [],
        model: response.extra.model ?? "unknown",
        stop_reason: null,
        stop_sequence: null,
        usage: response.extra.usage ?? { input_tokens: 0, output_tokens: 0 },
      },
    }),
  );

  response.content.forEach((block, index) => {
    events.push(
      jsonEvent("content_block_start", {
        type: "content_block_start",
        index,
        content_block: startContentBlockPayload(block),
      }),
    );

    if (block.type === "text") {
      events.push(
        jsonEvent("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: block.text },
        }),
      );
    } else if (block.type === "tool_use") {
      events.push(
        jsonEvent("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.input ?? {}),
          },
        }),
      );
    }

    events.push(
      jsonEvent("content_block_stop", { type: "content_block_stop", index }),
    );
  });

  events.push(
    jsonEvent("message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: response.extra.stop_reason ?? "end_turn",
        stop_sequence: null,
      },
      usage: response.extra.usage ?? { output_tokens: 0 },
    }),
  );

  events.push(jsonEvent("message_stop", { type: "message_stop" }));

  return events.map(formatSseEvent).join("");
}

function startContentBlockPayload(block: ContentBlock): unknown {
  if (block.type === "text") {
    return { type: "text", text: "" };
  }
  if (block.type === "tool_use") {
    return { type: "tool_use", id: block.id, name: block.name, input: {} };
  }
  if (block.type === "opaque") {
    return block.raw;
  }
  // tool_result blocks aren't expected in an assistant response (they
  // belong on the user/tool-result side of the conversation), but stay
  // lossless if one ever shows up here rather than throwing.
  return {
    type: "tool_result",
    tool_use_id: block.toolUseId,
    content: block.content,
  };
}

function jsonEvent(event: string, data: unknown): SseEvent {
  return { event, data: JSON.stringify(data) };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
