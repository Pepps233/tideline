import assert from "node:assert/strict";
import test from "node:test";

import {
  clusterSources,
  createLocalHashEmbeddingProvider,
} from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

test("clusterSources groups similar sources and leaves dissimilar ones ungrouped", async (t) => {
  const { store } = await createIsolatedStore(t);
  const provider = createLocalHashEmbeddingProvider();

  const a = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "checkout api rate limiting checkout api rate limiting",
    createdAtTurn: 1,
  });
  const b = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "checkout api rate limiting checkout api rate limiting",
    createdAtTurn: 2,
  });
  const c = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "completely unrelated frontend css styling topic",
    createdAtTurn: 3,
  });

  const sources = await store.listConversationContextSources("conversation-a");
  const result = await clusterSources(sources, provider, {
    similarityThreshold: 0.9,
  });

  assert.equal(result.groups.length, 1);
  assert.deepEqual(
    result.groups[0].sourceIds.sort(),
    [a.sourceId, b.sourceId].sort(),
  );
  assert.ok(result.groups[0].summary.length > 0);

  const groupedIds = new Set(result.groups[0].sourceIds);
  assert.ok(!groupedIds.has(c.sourceId));
});

test("clusterSources returns no groups for fewer than 2 sources", async (t) => {
  const { store } = await createIsolatedStore(t);
  const provider = createLocalHashEmbeddingProvider();

  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "solo source",
    createdAtTurn: 1,
  });

  const result = await clusterSources([source], provider);
  assert.deepEqual(result, { groups: [], relationships: [] });

  const emptyResult = await clusterSources([], provider);
  assert.deepEqual(emptyResult, { groups: [], relationships: [] });
});

test("clusterSources output shape feeds directly into createContextBlock / createRelationshipEdge", async (t) => {
  const { store } = await createIsolatedStore(t);
  const provider = createLocalHashEmbeddingProvider();

  await store.createContextSource({
    conversationId: "conversation-a",
    summary:
      "database migration rollback plan database migration rollback plan",
    createdAtTurn: 1,
  });
  await store.createContextSource({
    conversationId: "conversation-a",
    summary:
      "database migration rollback plan database migration rollback plan",
    createdAtTurn: 2,
  });

  const sources = await store.listConversationContextSources("conversation-a");
  const result = await clusterSources(sources, provider, {
    similarityThreshold: 0.9,
  });

  assert.equal(result.groups.length, 1);
  const group = result.groups[0];

  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: group.summary,
    sourceIds: group.sourceIds,
    createdAtTurn: 3,
  });

  assert.equal(block.summary, group.summary);
  const edges = await store.listBlockSourceEdges(block.blockId);
  assert.equal(edges.length, 2);

  for (const relationship of result.relationships) {
    const edge = await store.createRelationshipEdge({
      conversationId: "conversation-a",
      fromType: "source",
      fromId: relationship.fromId,
      toType: "source",
      toId: relationship.toId,
      relationshipType: relationship.relationshipType,
      reason: relationship.reason,
    });
    assert.equal(edge.relationshipType, relationship.relationshipType);
  }
});
