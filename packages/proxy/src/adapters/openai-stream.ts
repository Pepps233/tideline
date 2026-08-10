/**
 * Streaming helpers for OpenAI-compatible chat completion chunks
 * (`chat.completion.chunk` objects, terminated by a `data: [DONE]`
 * event). Mirrors anthropic-stream.ts: accumulate a chunk sequence into
 * a complete InternalResponse, or synthesize a fresh chunk sequence
 * from a complete InternalResponse.
 */
import type { SseEvent } from "../sse.js";
import { formatSseEvent } from "../sse.js";
import type { ContentBlock, InternalResponse } from "../internal-types.js";

interface RawEventOnly {
  event?: string;
  data: unknown;
}

export const OPENAI_STREAM_DONE = "[DONE]";

export function accumulateOpenAiStream(
  events: RawEventOnly[],
): InternalResponse {
  let extra: Record<string, unknown> = {};
  let text = "";
  const toolCalls = new Map<
    number,
    { id: string; name: string; argsBuffer: string }
  >();
  let finishReason: unknown;

  for (const evt of events) {
    if (evt.data === OPENAI_STREAM_DONE) {
      continue;
    }

    const chunk = asRecord(evt.data);
    const { choices, ...rest } = chunk;
    extra = { ...extra, ...rest };

    const choice = asRecord(Array.isArray(choices) ? choices[0] : undefined);
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      finishReason = choice.finish_reason;
    }

    const delta = asRecord(choice.delta);
    if (typeof delta.content === "string") {
      text += delta.content;
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const rawCall of delta.tool_calls) {
        const call = asRecord(rawCall);
        const index = typeof call.index === "number" ? call.index : 0;
        const fn = asRecord(call.function);
        const existing = toolCalls.get(index) ?? {
          id: "",
          name: "",
          argsBuffer: "",
        };
        if (typeof call.id === "string" && call.id.length > 0) {
          existing.id = call.id;
        }
        if (typeof fn.name === "string" && fn.name.length > 0) {
          existing.name = fn.name;
        }
        if (typeof fn.arguments === "string") {
          existing.argsBuffer += fn.arguments;
        }
        toolCalls.set(index, existing);
      }
    }
  }

  const content: ContentBlock[] = [];
  if (text.length > 0) {
    content.push({ type: "text", text });
  }
  for (const [, call] of [...toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
    let input: unknown = {};
    if (call.argsBuffer.length > 0) {
      try {
        input = JSON.parse(call.argsBuffer);
      } catch {
        input = {};
      }
    }
    content.push({ type: "tool_use", id: call.id, name: call.name, input });
  }

  return {
    content,
    extra: {
      ...extra,
      ...(finishReason !== undefined ? { finish_reason: finishReason } : {}),
    },
  };
}

export function synthesizeOpenAiStream(response: InternalResponse): string {
  const events: SseEvent[] = [];
  const id =
    typeof response.extra.id === "string"
      ? response.extra.id
      : "chatcmpl-synth";
  const model = response.extra.model ?? "unknown";
  const created =
    typeof response.extra.created === "number"
      ? response.extra.created
      : Math.floor(Date.now() / 1000);

  const base = { id, object: "chat.completion.chunk", created, model };

  const textBlocks = response.content.filter(
    (b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text",
  );
  const toolBlocks = response.content.filter(
    (b): b is Extract<ContentBlock, { type: "tool_use" }> =>
      b.type === "tool_use",
  );

  events.push(
    jsonEvent({
      ...base,
      choices: [
        { index: 0, delta: { role: "assistant" }, finish_reason: null },
      ],
    }),
  );

  for (const block of textBlocks) {
    events.push(
      jsonEvent({
        ...base,
        choices: [
          { index: 0, delta: { content: block.text }, finish_reason: null },
        ],
      }),
    );
  }

  toolBlocks.forEach((block, index) => {
    events.push(
      jsonEvent({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index,
                  id: block.id,
                  type: "function",
                  function: {
                    name: block.name,
                    arguments: JSON.stringify(block.input ?? {}),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
  });

  const finishReason =
    response.extra.finish_reason ??
    (toolBlocks.length > 0 ? "tool_calls" : "stop");

  events.push(
    jsonEvent({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    }),
  );

  const body = events.map(formatSseEvent).join("");
  return body + formatSseEvent({ data: OPENAI_STREAM_DONE });
}

function jsonEvent(data: unknown): SseEvent {
  return { data: JSON.stringify(data) };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
