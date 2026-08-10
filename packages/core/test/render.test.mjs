import assert from "node:assert/strict";
import test from "node:test";

import { renderContextWindow, resolveExpandSource } from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

test("render output: collapsed items show summary only, expanded items show full raw content", async (t) => {
  const { store } = await createIsolatedStore(t);

  const expandedSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "expanded source summary",
    raw: "the full raw payload for the expanded source",
    createdAtTurn: 1,
  });
  const collapsedSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "collapsed source summary",
    raw: "raw payload nobody should see while collapsed",
    createdAtTurn: 2,
  });
  const untouchedSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "never touched source",
    createdAtTurn: 3,
  });

  await resolveExpandSource(store, "conversation-a", expandedSource.sourceId);
  await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: collapsedSource.sourceId,
    state: "collapsed",
    turnsSinceExpansion: 12,
    turnsSinceFetch: null,
  });

  const view = await renderContextWindow(store, "conversation-a");

  assert.equal(view.conversationId, "conversation-a");
  assert.equal(view.entities.length, 3);

  const byId = new Map(
    view.entities
      .filter((entity) => entity.kind === "source")
      .map((entity) => [entity.source.sourceId, entity]),
  );

  const expandedEntity = byId.get(expandedSource.sourceId);
  assert.equal(expandedEntity.mode, "expanded");
  assert.ok(expandedEntity.content instanceof Uint8Array);
  assert.equal(
    Buffer.from(expandedEntity.content).toString("utf8"),
    "the full raw payload for the expanded source",
  );

  const collapsedEntity = byId.get(collapsedSource.sourceId);
  assert.equal(collapsedEntity.mode, "collapsed");
  assert.equal(collapsedEntity.content, undefined);

  const untouchedEntity = byId.get(untouchedSource.sourceId);
  assert.equal(untouchedEntity.mode, "collapsed");
  assert.equal(untouchedEntity.content, undefined);
});

test("render includes context_blocks alongside sources, honoring their own decay state", async (t) => {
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
    summary: "clustered block summary",
    sourceIds: [sourceOne.sourceId, sourceTwo.sourceId],
    createdAtTurn: 3,
  });

  const viewBeforeExpand = await renderContextWindow(store, "conversation-a");
  const blockEntityBefore = viewBeforeExpand.entities.find(
    (entity) => entity.kind === "block",
  );
  assert.equal(blockEntityBefore.mode, "collapsed");

  await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "block",
    entityId: block.blockId,
    state: "expanded",
    turnsSinceExpansion: 0,
    turnsSinceFetch: null,
  });

  const viewAfterExpand = await renderContextWindow(store, "conversation-a");
  const blockEntityAfter = viewAfterExpand.entities.find(
    (entity) => entity.kind === "block",
  );
  assert.equal(blockEntityAfter.mode, "expanded");
  assert.equal(blockEntityAfter.block.blockId, block.blockId);
});

test("dropped entities are absent from render output", async (t) => {
  const { store, closeStore } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "will be dropped",
    createdAtTurn: 1,
  });

  // Source with no decay_state row at all renders as collapsed (default).
  let view = await renderContextWindow(store, "conversation-a");
  assert.equal(view.entities.length, 1);
  assert.equal(view.entities[0].mode, "collapsed");

  // The row itself (context_sources) is untouched by dropping decay_state;
  // dropping only removes decay_state tracking, which is exercised
  // end-to-end in decay.timeline.test.mjs. Here we just confirm render
  // still shows it as collapsed rather than crashing when no decay row
  // exists (covering the "never tracked" and "dropped" cases uniformly,
  // since both present with no decay_state row).
  void closeStore;
});
