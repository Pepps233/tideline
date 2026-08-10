import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveCollapse,
  resolveExpandBlock,
  resolveExpandSource,
} from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

test("resolveExpandSource sets decay_state to expanded/turnsSinceExpansion=0", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "a source",
    createdAtTurn: 1,
  });

  const result = await resolveExpandSource(
    store,
    "conversation-a",
    source.sourceId,
  );

  assert.equal(result.decayState.state, "expanded");
  assert.equal(result.decayState.turnsSinceExpansion, 0);
  assert.equal(result.decayState.entityType, "source");
  assert.equal(result.decayState.entityId, source.sourceId);
});

test("resolveExpandBlock sets decay_state to expanded/turnsSinceExpansion=0", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "a source",
    createdAtTurn: 1,
  });
  const block = await store.createContextBlock({
    conversationId: "conversation-a",
    summary: "a block",
    sourceIds: [source.sourceId],
    createdAtTurn: 2,
  });

  const result = await resolveExpandBlock(
    store,
    "conversation-a",
    block.blockId,
  );

  assert.equal(result.decayState.state, "expanded");
  assert.equal(result.decayState.entityType, "block");
  assert.equal(result.decayState.entityId, block.blockId);
});

test("resolveCollapse explicitly collapses an expanded entity and clears the countdown", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "a source",
    createdAtTurn: 1,
  });

  await resolveExpandSource(store, "conversation-a", source.sourceId);
  const result = await resolveCollapse(
    store,
    "conversation-a",
    "source",
    source.sourceId,
  );

  assert.equal(result.decayState.state, "collapsed");
  assert.equal(result.decayState.turnsSinceExpansion, null);
});

test("resolveCollapse on an untracked entity is a no-op returning undefined", async (t) => {
  const { store } = await createIsolatedStore(t);

  const result = await resolveCollapse(
    store,
    "conversation-a",
    "source",
    "does-not-exist",
  );

  assert.equal(result.decayState, undefined);
});
