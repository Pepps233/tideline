/**
 * The proxy's HTTP server: Node's built-in `http` module only, per the
 * plan ("no third-party SDK needed... prefer Node built-ins over
 * adding framework dependencies"). Routes:
 *
 *   POST /v1/messages          -> Anthropic Messages API shape
 *   POST /v1/chat/completions  -> OpenAI-compatible Chat Completions shape
 *
 * These are the exact path suffixes Claude Code / Codex send when
 * ANTHROPIC_BASE_URL / OPENAI_BASE_URL is overridden to point at this
 * proxy (same suffix, different host+port) — see config.ts for the env
 * vars controlling the listen port and upstream base URLs.
 */
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { ContextStore, EmbeddingProvider } from "@tideline/core";

import {
  parseAnthropicMessagesRequest,
  serializeAnthropicMessagesResponse,
} from "./adapters/anthropic-messages.js";
import { synthesizeAnthropicStream } from "./adapters/anthropic-stream.js";
import {
  parseOpenAiChatRequest,
  serializeOpenAiChatResponse,
} from "./adapters/openai-chat.js";
import { synthesizeOpenAiStream } from "./adapters/openai-stream.js";
import {
  CONVERSATION_ID_HEADER,
  deriveConversationId,
} from "./conversation-id.js";
import { ConversationStateRegistry } from "./conversation-state.js";
import type { InternalRequest } from "./internal-types.js";
import { runRequestPipeline } from "./pipeline.js";
import { callUpstream, UpstreamError, type WireFormat } from "./upstream.js";

export interface ProxyServerOptions {
  store: ContextStore;
  anthropicUpstreamBaseUrl: string;
  openaiUpstreamBaseUrl: string;
  embeddingProvider?: EmbeddingProvider;
  /** Overridable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Maximum request body size in bytes, guarding against unbounded
   * buffering of a malicious/broken client body. */
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024;

const ANTHROPIC_MESSAGES_PATH = "/v1/messages";
const OPENAI_CHAT_PATH = "/v1/chat/completions";

export interface ProxyServerHandle {
  server: ReturnType<typeof createServer>;
  /** Every conversation id this server instance has handled a request
   * for so far — the background clustering worker (worker.ts) is
   * wired to sweep exactly this set on each tick. */
  knownConversationIds: () => string[];
}

export function createProxyServer(
  options: ProxyServerOptions,
): ProxyServerHandle {
  const conversations = new ConversationStateRegistry();
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  const server = createServer((req, res) => {
    void handleRequest(req, res, options, conversations, maxBodyBytes).catch(
      (error) => {
        writeErrorResponse(res, error);
      },
    );
  });

  return {
    server,
    knownConversationIds: () => conversations.knownConversationIds(),
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: ProxyServerOptions,
  conversations: ConversationStateRegistry,
  maxBodyBytes: number,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method !== "POST") {
    res
      .writeHead(404, { "content-type": "application/json" })
      .end(JSON.stringify({ error: "not_found" }));
    return;
  }

  let wireFormat: WireFormat;
  let upstreamUrl: string;

  if (url.pathname === ANTHROPIC_MESSAGES_PATH) {
    wireFormat = "anthropic-messages";
    upstreamUrl = `${options.anthropicUpstreamBaseUrl.replace(/\/$/, "")}${ANTHROPIC_MESSAGES_PATH}`;
  } else if (url.pathname === OPENAI_CHAT_PATH) {
    wireFormat = "openai-chat";
    upstreamUrl = `${options.openaiUpstreamBaseUrl.replace(/\/$/, "")}${OPENAI_CHAT_PATH}`;
  } else {
    res
      .writeHead(404, { "content-type": "application/json" })
      .end(JSON.stringify({ error: "not_found" }));
    return;
  }

  const bodyText = await readRequestBody(req, maxBodyBytes);
  const bodyJson = JSON.parse(bodyText) as Record<string, unknown>;

  const inbound: InternalRequest =
    wireFormat === "anthropic-messages"
      ? parseAnthropicMessagesRequest(bodyJson)
      : parseOpenAiChatRequest(bodyJson);

  const headerOverride = firstHeaderValue(req.headers[CONVERSATION_ID_HEADER]);
  const conversationId = deriveConversationId(inbound, headerOverride);
  const cursor = conversations.get(conversationId);

  // Passthrough auth headers verbatim — the proxy never hardcodes or
  // stores API keys, it just relays whatever the client sent.
  const authHeaders = extractAuthHeaders(req.headers, wireFormat);

  const { response, updatedCursor } = await runRequestPipeline(inbound, {
    store: options.store,
    conversationId,
    cursor,
    ...(options.embeddingProvider
      ? { embeddingProvider: options.embeddingProvider }
      : {}),
    callUpstream: (request) =>
      callUpstream(request, {
        wireFormat,
        upstreamUrl,
        authHeaders,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      }),
  });

  conversations.set(conversationId, updatedCursor);

  if (inbound.stream) {
    const body =
      wireFormat === "anthropic-messages"
        ? synthesizeAnthropicStream(response)
        : synthesizeOpenAiStream(response);

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.end(body);
    return;
  }

  const responseBody =
    wireFormat === "anthropic-messages"
      ? serializeAnthropicMessagesResponse(response)
      : serializeOpenAiChatResponse(response);

  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify(responseBody));
}

function extractAuthHeaders(
  headers: IncomingMessage["headers"],
  wireFormat: WireFormat,
): Record<string, string> {
  const result: Record<string, string> = {};

  const authorization = firstHeaderValue(headers.authorization);
  if (authorization) {
    result.authorization = authorization;
  }

  if (wireFormat === "anthropic-messages") {
    const apiKey = firstHeaderValue(headers["x-api-key"]);
    if (apiKey) {
      result["x-api-key"] = apiKey;
    }
    const version = firstHeaderValue(headers["anthropic-version"]);
    result["anthropic-version"] = version ?? "2023-06-01";
    const beta = firstHeaderValue(headers["anthropic-beta"]);
    if (beta) {
      result["anthropic-beta"] = beta;
    }
  }

  return result;
}

function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

async function readRequestBody(
  req: IncomingMessage,
  maxBodyBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBodyBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function writeErrorResponse(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }

  if (error instanceof UpstreamError) {
    res
      .writeHead(error.status, { "content-type": "application/json" })
      .end(JSON.stringify({ error: "upstream_error", body: error.body }));
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  res
    .writeHead(500, { "content-type": "application/json" })
    .end(JSON.stringify({ error: "internal_error", message }));
}
