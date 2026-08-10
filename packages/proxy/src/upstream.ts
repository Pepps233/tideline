/**
 * Upstream HTTP client: forwards a serialized wire-format request body
 * to the real Anthropic/OpenAI-compatible API via global `fetch`, using
 * the client's original auth header verbatim (passthrough — this
 * proxy never sees or stores API keys). Handles both streaming
 * (SSE) and non-streaming upstream responses, parsing either back into
 * an InternalResponse via the SSE stream accumulators or adapters'
 * plain-JSON response parsers.
 */
import { SseParser } from "./sse.js";
import { accumulateAnthropicStream } from "./adapters/anthropic-stream.js";
import {
  accumulateOpenAiStream,
  OPENAI_STREAM_DONE,
} from "./adapters/openai-stream.js";
import {
  parseAnthropicMessagesResponse,
  serializeAnthropicMessagesRequest,
} from "./adapters/anthropic-messages.js";
import {
  parseOpenAiChatResponse,
  serializeOpenAiChatRequest,
} from "./adapters/openai-chat.js";
import type { InternalRequest, InternalResponse } from "./internal-types.js";

export type WireFormat = "anthropic-messages" | "openai-chat";

export interface UpstreamCallOptions {
  wireFormat: WireFormat;
  upstreamUrl: string;
  authHeaders: Record<string, string>;
  /** Underlying fetch to use; overridable for tests. Defaults to
   * global fetch (Node 22+ built-in). */
  fetchImpl?: typeof fetch;
}

/**
 * Calls upstream and returns a fully-accumulated InternalResponse
 * regardless of whether the upstream responded with SSE streaming or a
 * plain JSON body — the pipeline (pipeline.ts) always operates on
 * complete responses so it can inspect tool_use blocks before deciding
 * whether to resolve locally or hand the response to the client.
 * Server-level streaming passthrough for the *client-facing* response
 * is handled separately in server.ts once the pipeline has a final
 * response to send.
 */
export async function callUpstream(
  request: InternalRequest,
  options: UpstreamCallOptions,
): Promise<InternalResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = serializeRequestBody(request, options.wireFormat);

  const res = await fetchImpl(options.upstreamUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...options.authHeaders,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new UpstreamError(res.status, text);
  }

  const contentType = res.headers.get("content-type") ?? "";

  if (request.stream && contentType.includes("text/event-stream") && res.body) {
    return accumulateFromStream(res.body, options.wireFormat);
  }

  const json = (await res.json()) as Record<string, unknown>;
  return options.wireFormat === "anthropic-messages"
    ? parseAnthropicMessagesResponse(json)
    : parseOpenAiChatResponse(json);
}

export class UpstreamError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(`Upstream request failed with status ${status}`);
    this.name = "UpstreamError";
    this.status = status;
    this.body = body;
  }
}

function serializeRequestBody(
  request: InternalRequest,
  wireFormat: WireFormat,
): Record<string, unknown> {
  return wireFormat === "anthropic-messages"
    ? serializeAnthropicMessagesRequest(request)
    : serializeOpenAiChatRequest(request);
}

async function accumulateFromStream(
  body: ReadableStream<Uint8Array>,
  wireFormat: WireFormat,
): Promise<InternalResponse> {
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const events: Array<{ event?: string; data: unknown }> = [];

  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      for (const evt of parser.push(chunk)) {
        const eventField = evt.event !== undefined ? { event: evt.event } : {};
        if (evt.data === OPENAI_STREAM_DONE) {
          events.push({ ...eventField, data: OPENAI_STREAM_DONE });
          continue;
        }
        try {
          events.push({ ...eventField, data: JSON.parse(evt.data) });
        } catch {
          // Ignore malformed/non-JSON SSE lines (e.g. keep-alive comments).
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return wireFormat === "anthropic-messages"
    ? accumulateAnthropicStream(events)
    : accumulateOpenAiStream(events);
}
