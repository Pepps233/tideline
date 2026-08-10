#!/usr/bin/env node
/**
 * Executable entrypoint: starts the proxy HTTP server and the
 * background clustering worker together in one process, per the plan
 * ("background worker (separate process or setInterval-based loop
 * within the proxy process)" — this repo uses the setInterval option).
 *
 * See config.ts for all env vars this reads (TIDELINE_PROXY_PORT,
 * TIDELINE_ANTHROPIC_UPSTREAM_BASE_URL, TIDELINE_OPENAI_UPSTREAM_BASE_URL,
 * TIDELINE_PROXY_WORKER_INTERVAL_MS) and storage-config.ts (via
 * @tideline/core) for TIDELINE_HOME/TIDELINE_SQLITE_PATH/TIDELINE_BLOB_DIR.
 *
 * No embedding provider is configured by default — FTS5 lexical search
 * remains fully functional without one (search.ts's default path); the
 * background clustering worker no-ops without a provider (see
 * worker.ts). A real EmbeddingProvider (OpenAI/Voyage-backed) is
 * pluggable here later without changing this file's shape.
 */
import { pathToFileURL } from "node:url";
import {
  createContextStore,
  resolveTidelineStorageConfig,
} from "@tideline/core";

import { resolveProxyConfig } from "./config.js";
import { createProxyServer } from "./server.js";
import { createClusteringWorker } from "./worker.js";

if (isDirectEntrypoint(import.meta.url)) {
  void runTidelineProxyCli().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

export async function runTidelineProxyCli(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const proxyConfig = resolveProxyConfig(env);
  const storageConfig = resolveTidelineStorageConfig({ env });

  const store = await createContextStore({
    sqlitePath: storageConfig.sqlitePath,
    blobDir: storageConfig.blobDir,
  });

  const { server, knownConversationIds } = createProxyServer({
    store,
    anthropicUpstreamBaseUrl: proxyConfig.anthropicUpstreamBaseUrl,
    openaiUpstreamBaseUrl: proxyConfig.openaiUpstreamBaseUrl,
  });

  const worker = createClusteringWorker({
    store,
    intervalMs: proxyConfig.workerIntervalMs,
    listConversationIds: knownConversationIds,
  });
  worker.start();

  installShutdownHandlers(server, worker, store);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(proxyConfig.port, () => {
      console.error(
        `tideline-proxy listening on http://127.0.0.1:${proxyConfig.port}`,
      );
      resolve();
    });
  });
}

function isDirectEntrypoint(metaUrl: string): boolean {
  const entrypoint = process.argv[1];
  return entrypoint ? pathToFileURL(entrypoint).href === metaUrl : false;
}

function installShutdownHandlers(
  server: import("node:http").Server,
  worker: { stop(): void },
  store: { close(): Promise<void> },
): void {
  const shutdown = async (): Promise<void> => {
    worker.stop();
    server.close();
    try {
      await store.close();
    } catch {
      process.exitCode = 1;
    }
  };

  process.once("SIGINT", () => {
    void shutdown().finally(() => process.exit(130));
  });
  process.once("SIGTERM", () => {
    void shutdown().finally(() => process.exit(143));
  });
}
