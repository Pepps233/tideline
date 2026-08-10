import assert from "node:assert/strict";
import test from "node:test";

import { summarizeCheaply } from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

test("updateContextSourceSummary updates the summary and keeps FTS in sync", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "original summary alpha",
    createdAtTurn: 1,
  });

  const updated = await store.updateContextSourceSummary(
    source.sourceId,
    "revised summary zephyrtoken",
  );
  assert.equal(updated.summary, "revised summary zephyrtoken");

  const results = await store.searchContext({
    conversationId: "conversation-a",
    query: "zephyrtoken",
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].entityId, source.sourceId);

  const staleResults = await store.searchContext({
    conversationId: "conversation-a",
    query: "alpha",
  });
  assert.equal(staleResults.length, 0);
});

test("updateContextSourceSummary rejects an unknown source id", async (t) => {
  const { store } = await createIsolatedStore(t);

  await assert.rejects(
    async () =>
      await store.updateContextSourceSummary("does-not-exist", "new summary"),
  );
});

test("updateContextBlockSummary updates the summary and keeps FTS in sync", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source",
    createdAtTurn: 1,
  });
  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: "original block summary",
    sourceIds: [source.sourceId],
    createdAtTurn: 2,
  });

  const updated = await store.updateContextBlockSummary(
    block.blockId,
    "revised block summary marigold",
  );
  assert.equal(updated.summary, "revised block summary marigold");

  const results = await store.searchContext({
    conversationId: "conversation-a",
    query: "marigold",
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].entityType, "block");
});

test("addBlockSourceEdges appends additional sources to an existing block idempotently", async (t) => {
  const { store } = await createIsolatedStore(t);
  const sourceOne = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "one",
    createdAtTurn: 1,
  });
  const sourceTwo = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "two",
    createdAtTurn: 2,
  });

  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: "block",
    sourceIds: [sourceOne.sourceId],
    createdAtTurn: 3,
  });

  await store.addBlockSourceEdges(block.blockId, [
    sourceOne.sourceId,
    sourceTwo.sourceId,
  ]);

  const edges = await store.listBlockSourceEdges(block.blockId);
  assert.deepEqual(
    edges.map((edge) => edge.sourceId).sort(),
    [sourceOne.sourceId, sourceTwo.sourceId].sort(),
  );
});

test("deleteDecayState removes a tracked row and is a no-op if absent", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source",
    createdAtTurn: 1,
  });

  await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: source.sourceId,
    state: "expanded",
    turnsSinceExpansion: 0,
    turnsSinceFetch: null,
  });

  await store.deleteDecayState("conversation-a", "source", source.sourceId);
  const state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state, undefined);

  // No-op on a second delete.
  await store.deleteDecayState("conversation-a", "source", source.sourceId);
});

test("summarizeCheaply truncates long text and never returns empty", () => {
  assert.equal(summarizeCheaply("hello   world"), "hello world");
  assert.equal(summarizeCheaply("   "), "(empty content)");

  const long = "x".repeat(500);
  const summary = summarizeCheaply(long, 50);
  assert.ok(summary.length <= 50);
  assert.ok(summary.endsWith("…"));
});
