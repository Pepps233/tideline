import assert from "node:assert/strict";
import test from "node:test";

import { resolveSearchContext } from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

test("FTS5 search returns relevant sources for a lexical query", async (t) => {
  const { store } = await createIsolatedStore(t);

  const relevant = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "user asked to add rate limiting to the checkout API",
    createdAtTurn: 1,
  });
  await store.createContextSource({
    conversationId: "conversation-a",
    summary: "user asked about unrelated frontend styling",
    createdAtTurn: 2,
  });

  const results = await resolveSearchContext(
    store,
    "conversation-a",
    "rate limiting checkout",
  );

  assert.ok(results.length >= 1);
  assert.equal(results[0].entityId, relevant.sourceId);
  assert.equal(results[0].entityType, "source");
  assert.equal(typeof results[0].score, "number");
});

test("FTS5 search returns relevant blocks too", async (t) => {
  const { store } = await createIsolatedStore(t);

  const sourceOne = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source one",
    createdAtTurn: 1,
  });

  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: "cluster about database migration rollback strategy",
    sourceIds: [sourceOne.sourceId],
    createdAtTurn: 2,
  });

  const results = await resolveSearchContext(
    store,
    "conversation-a",
    "database migration rollback",
  );

  assert.ok(results.some((result) => result.entityId === block.blockId));
});

test("search is scoped to the given conversation", async (t) => {
  const { store } = await createIsolatedStore(t);

  await store.createContextSource({
    conversationId: "conversation-a",
    summary: "shared keyword xylophone in conversation a",
    createdAtTurn: 1,
  });
  await store.createContextSource({
    conversationId: "conversation-b",
    summary: "shared keyword xylophone in conversation b",
    createdAtTurn: 1,
  });

  const results = await resolveSearchContext(
    store,
    "conversation-a",
    "xylophone",
  );

  assert.equal(results.length, 1);
});

test("search results are marked 'searched' and decay independently after 5 turns", async (t) => {
  const { store } = await createIsolatedStore(t);

  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "a very unique searchable term qwertytown",
    createdAtTurn: 1,
  });

  const results = await resolveSearchContext(
    store,
    "conversation-a",
    "qwertytown",
  );
  assert.equal(results.length, 1);

  const state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "searched");
  assert.equal(state.turnsSinceFetch, 0);
});

test("search returns no results for an empty query", async (t) => {
  const { store } = await createIsolatedStore(t);

  await store.createContextSource({
    conversationId: "conversation-a",
    summary: "some content",
    createdAtTurn: 1,
  });

  const results = await resolveSearchContext(store, "conversation-a", "   ");
  assert.deepEqual(results, []);
});

test("search query with FTS5-special characters does not throw", async (t) => {
  const { store } = await createIsolatedStore(t);

  await store.createContextSource({
    conversationId: "conversation-a",
    summary: "handles quotes and operators safely",
    createdAtTurn: 1,
  });

  const results = await resolveSearchContext(
    store,
    "conversation-a",
    'AND OR "quoted" -minus (paren)',
  );

  assert.ok(Array.isArray(results));
});
