import assert from "node:assert/strict";
import test from "node:test";

import {
  assertContextSourceShape,
  createIsolatedStore,
} from "./helpers/context-store.mjs";

test("creates and retrieves a context source", async (t) => {
  const { store } = await createIsolatedStore(t);

  const created = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "user asked to add a feature",
    createdAtTurn: 1,
  });

  assertContextSourceShape(created);
  assert.equal(created.rawPointerId, null);

  const fetched = await store.getContextSource(created.sourceId);
  assert.deepEqual(fetched, created);
});

test("getContextSource returns undefined for an unknown id", async (t) => {
  const { store } = await createIsolatedStore(t);

  const fetched = await store.getContextSource("does-not-exist");

  assert.equal(fetched, undefined);
});

test("lists context sources for a conversation in turn order", async (t) => {
  const { store } = await createIsolatedStore(t);

  const third = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "third",
    createdAtTurn: 3,
  });
  const first = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "first",
    createdAtTurn: 1,
  });
  const second = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "second",
    createdAtTurn: 2,
  });
  await store.createContextSource({
    conversationId: "conversation-b",
    summary: "other conversation",
    createdAtTurn: 1,
  });

  const sources = await store.listConversationContextSources("conversation-a");

  assert.deepEqual(
    sources.map((source) => source.sourceId),
    [first.sourceId, second.sourceId, third.sourceId],
  );
});

test("creates a context block with source edges and lists them", async (t) => {
  const { store } = await createIsolatedStore(t);

  const sourceOne = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source one",
    createdAtTurn: 1,
  });
  const sourceTwo = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source two",
    createdAtTurn: 2,
  });

  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: "clustered summary",
    sourceIds: [sourceOne.sourceId, sourceTwo.sourceId],
    createdAtTurn: 3,
  });

  const fetchedBlock = await store.getContextBlock(block.blockId);
  assert.deepEqual(fetchedBlock, block);

  const blocks = await store.listConversationContextBlocks("conversation-a");
  assert.deepEqual(
    blocks.map((entry) => entry.blockId),
    [block.blockId],
  );

  const blockEdges = await store.listBlockSourceEdges(block.blockId);
  assert.deepEqual(
    blockEdges.map((edge) => edge.sourceId).sort(),
    [sourceOne.sourceId, sourceTwo.sourceId].sort(),
  );

  const sourceEdges = await store.listSourceBlockEdges(sourceOne.sourceId);
  assert.deepEqual(sourceEdges, [
    { blockId: block.blockId, sourceId: sourceOne.sourceId },
  ]);
});

test("createContextBlock rejects an edge to a nonexistent source", async (t) => {
  const { store } = await createIsolatedStore(t);

  await assert.rejects(
    async () =>
      await store.createContextBlock({
        conversationId: "conversation-a",
        summary: "clustered summary",
        sourceIds: ["does-not-exist"],
        createdAtTurn: 1,
      }),
    /foreign key/i,
  );
});

test("creates a relationship edge between two sources and lists it both ways", async (t) => {
  const { store } = await createIsolatedStore(t);

  const sourceOne = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "original decision",
    createdAtTurn: 1,
  });
  const sourceTwo = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "revised decision",
    createdAtTurn: 2,
  });

  const edge = await store.createRelationshipEdge({
    conversationId: "conversation-a",
    fromType: "source",
    fromId: sourceTwo.sourceId,
    toType: "source",
    toId: sourceOne.sourceId,
    relationshipType: "supersedes",
    reason: "sourceTwo replaces the earlier decision in sourceOne",
  });

  assert.equal(edge.relationshipType, "supersedes");

  const conversationEdges =
    await store.listConversationRelationshipEdges("conversation-a");
  assert.deepEqual(
    conversationEdges.map((entry) => entry.relationshipId),
    [edge.relationshipId],
  );

  const fromEdges = await store.listEntityRelationshipEdges(
    "source",
    sourceTwo.sourceId,
  );
  const toEdges = await store.listEntityRelationshipEdges(
    "source",
    sourceOne.sourceId,
  );
  assert.deepEqual(
    fromEdges.map((entry) => entry.relationshipId),
    [edge.relationshipId],
  );
  assert.deepEqual(
    toEdges.map((entry) => entry.relationshipId),
    [edge.relationshipId],
  );
});

test("upserts decay state and overwrites on conflict", async (t) => {
  const { store } = await createIsolatedStore(t);

  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "source",
    createdAtTurn: 1,
  });

  const initial = await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: source.sourceId,
    state: "expanded",
    turnsSinceExpansion: 0,
    turnsSinceFetch: null,
  });

  assert.equal(initial.state, "expanded");
  assert.equal(initial.turnsSinceExpansion, 0);

  const fetched = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.deepEqual(fetched, initial);

  const updated = await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: source.sourceId,
    state: "collapsed",
    turnsSinceExpansion: 11,
    turnsSinceFetch: null,
  });

  assert.equal(updated.state, "collapsed");
  assert.equal(updated.turnsSinceExpansion, 11);

  const all = await store.listConversationDecayState("conversation-a");
  assert.equal(all.length, 1);
  assert.equal(all[0].state, "collapsed");
});

test("getDecayState returns undefined when no row exists", async (t) => {
  const { store } = await createIsolatedStore(t);

  const state = await store.getDecayState(
    "conversation-a",
    "source",
    "does-not-exist",
  );

  assert.equal(state, undefined);
});
