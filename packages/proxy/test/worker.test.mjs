import assert from "node:assert/strict";
import test from "node:test";

import { createLocalHashEmbeddingProvider } from "@tideline/core";
import { createIsolatedStore } from "./helpers/harness.mjs";
import { createClusteringWorker as createProxyClusteringWorker } from "../dist/index.js";

test("clustering worker runOnce is a no-op without an embedding provider (never blocks the request path)", async (t) => {
  const store = await createIsolatedStore(t);
  await store.createContextSource({
    conversationId: "conv-1",
    summary: "checkout api rate limiting",
    createdAtTurn: 1,
  });
  await store.createContextSource({
    conversationId: "conv-1",
    summary: "checkout api rate limiting again",
    createdAtTurn: 2,
  });

  const worker = createProxyClusteringWorker({
    store,
    intervalMs: 60_000,
    listConversationIds: () => ["conv-1"],
  });

  await worker.runOnce();

  const blocks = await store.listConversationContextBlocks("conv-1");
  assert.equal(blocks.length, 0);
});

test("clustering worker groups similar ungrouped sources into a context block on runOnce", async (t) => {
  const store = await createIsolatedStore(t);
  const provider = createLocalHashEmbeddingProvider();

  await store.createContextSource({
    conversationId: "conv-1",
    summary: "checkout api rate limiting checkout api rate limiting",
    createdAtTurn: 1,
  });
  await store.createContextSource({
    conversationId: "conv-1",
    summary: "checkout api rate limiting checkout api rate limiting",
    createdAtTurn: 2,
  });

  const worker = createProxyClusteringWorker({
    store,
    embeddingProvider: provider,
    intervalMs: 60_000,
    listConversationIds: () => ["conv-1"],
  });

  await worker.runOnce();

  const blocks = await store.listConversationContextBlocks("conv-1");
  assert.equal(blocks.length, 1);

  const edges = await store.listBlockSourceEdges(blocks[0].blockId);
  assert.equal(edges.length, 2);
});

test("clustering worker does not run inline / blocks nothing when never started", async (t) => {
  const store = await createIsolatedStore(t);
  const provider = createLocalHashEmbeddingProvider();

  const worker = createProxyClusteringWorker({
    store,
    embeddingProvider: provider,
    intervalMs: 60_000,
    listConversationIds: () => ["conv-1"],
  });

  // Never called start() or runOnce(): nothing should have been
  // persisted, proving clustering doesn't happen as a side effect of
  // merely constructing the worker.
  const blocks = await store.listConversationContextBlocks("conv-1");
  assert.equal(blocks.length, 0);

  worker.stop(); // stop() before start() should be a safe no-op.
});
