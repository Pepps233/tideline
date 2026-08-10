import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createContextStore } from "@tideline/core";
import { createProxyServer } from "../../dist/index.js";

/** Creates an isolated @tideline/core SQLite store in a temp dir,
 * cleaned up automatically via t.after. */
export async function createIsolatedStore(t) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-proxy-"));
  const store = await createContextStore({
    sqlitePath: path.join(tempDir, "store.sqlite"),
    blobDir: path.join(tempDir, "blobs"),
  });

  t.after(async () => {
    await store.close();
    await rm(tempDir, { force: true, recursive: true });
  });

  return store;
}

/**
 * Starts a mock "upstream" HTTP server standing in for the real
 * Anthropic/OpenAI API. `handler(req, body)` receives the parsed JSON
 * request body and the raw IncomingMessage (for reading headers); it
 * should call one of the response helpers below.
 */
export async function startMockUpstream(t, handler) {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = raw.length > 0 ? JSON.parse(raw) : {};
      void handler({ req, res, body });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}` };
}

export function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function sendSse(res, sseText) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.end(sseText);
}

/**
 * Starts the actual proxy server (createProxyServer from src/server.ts)
 * on an ephemeral port, pointed at the given mock upstream base URLs.
 */
export async function startProxyServer(t, options) {
  const handle = createProxyServer({
    store: options.store,
    anthropicUpstreamBaseUrl:
      options.anthropicUpstreamBaseUrl ?? "http://127.0.0.1:1",
    openaiUpstreamBaseUrl:
      options.openaiUpstreamBaseUrl ?? "http://127.0.0.1:1",
    ...(options.embeddingProvider
      ? { embeddingProvider: options.embeddingProvider }
      : {}),
  });

  await new Promise((resolve, reject) => {
    handle.server.once("error", reject);
    handle.server.listen(0, "127.0.0.1", resolve);
  });

  t.after(() => new Promise((resolve) => handle.server.close(resolve)));

  const address = handle.server.address();
  return { ...handle, url: `http://127.0.0.1:${address.port}` };
}
