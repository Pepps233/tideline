import assert from "node:assert/strict";
import test from "node:test";

import { resolveExpandSource, tickDecay } from "../dist/index.js";
import { createIsolatedStore } from "./helpers/context-store.mjs";

async function makeSource(store, overrides = {}) {
  return store.createContextSource({
    conversationId: "conversation-a",
    summary: "a context source",
    createdAtTurn: 1,
    ...overrides,
  });
}

test("expand -> 9 turns still expanded, full content in render -> 10th turn collapses (still visible) -> 20th turn drops", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await makeSource(store, { raw: "full raw content" });

  await resolveExpandSource(store, "conversation-a", source.sourceId);

  let state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 0);

  // Advance 9 turns: still expanded.
  for (let i = 0; i < 9; i += 1) {
    await tickDecay(store, "conversation-a");
  }

  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 9);

  // 10th turn: now collapsed, summary-only, still visible (row still exists).
  const tenthTick = await tickDecay(store, "conversation-a");
  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "collapsed");
  assert.equal(state.turnsSinceExpansion, 10);
  assert.equal(tenthTick.collapsed.length, 1);
  assert.equal(tenthTick.collapsed[0].entityId, source.sourceId);
  assert.equal(tenthTick.dropped.length, 0);

  // Advance 9 more turns: still collapsed/visible (19 total since expansion).
  for (let i = 0; i < 9; i += 1) {
    const tick = await tickDecay(store, "conversation-a");
    assert.equal(tick.dropped.length, 0);
  }

  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "collapsed");
  assert.equal(state.turnsSinceExpansion, 19);

  // 20th turn since expansion: now dropped entirely (row removed).
  const twentiethTick = await tickDecay(store, "conversation-a");
  assert.equal(twentiethTick.dropped.length, 1);
  assert.deepEqual(twentiethTick.dropped[0], {
    entityType: "source",
    entityId: source.sourceId,
  });

  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state, undefined);
});

test("re-expansion resets the counter to 0", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await makeSource(store);

  await resolveExpandSource(store, "conversation-a", source.sourceId);

  for (let i = 0; i < 5; i += 1) {
    await tickDecay(store, "conversation-a");
  }

  let state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 5);

  // Re-expand via the resolver: resets to 0.
  await resolveExpandSource(store, "conversation-a", source.sourceId);

  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 0);

  // Advance 1 turn (6 turns "from the reset point" would be from before the
  // reset; from the reset it's turn 1) -- confirm not dropped/collapsed at
  // what would have been the old schedule's turn 10.
  await tickDecay(store, "conversation-a");
  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 1);

  // Confirm it survives past the old-schedule's turn-10 mark (6 total ticks
  // since the very first expansion, well short of a fresh 10-turn window).
  for (let i = 0; i < 4; i += 1) {
    await tickDecay(store, "conversation-a");
  }
  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "expanded");
  assert.equal(state.turnsSinceExpansion, 5);
});

test("search-result decay: searched entity drops after 5 turns, independent of expand/collapse timeline", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await makeSource(store);

  await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: source.sourceId,
    state: "searched",
    turnsSinceExpansion: null,
    turnsSinceFetch: 0,
  });

  for (let i = 0; i < 4; i += 1) {
    const tick = await tickDecay(store, "conversation-a");
    assert.equal(tick.dropped.length, 0);
  }

  let state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "searched");
  assert.equal(state.turnsSinceFetch, 4);

  const fifthTick = await tickDecay(store, "conversation-a");
  assert.equal(fifthTick.dropped.length, 1);
  assert.deepEqual(fifthTick.dropped[0], {
    entityType: "source",
    entityId: source.sourceId,
  });

  state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state, undefined);
});

test("global counter semantics: a second unrelated expanded item also ticks forward on every assistant turn", async (t) => {
  const { store } = await createIsolatedStore(t);
  const sourceOne = await makeSource(store, { summary: "source one" });
  const sourceTwo = await makeSource(store, { summary: "source two" });

  await resolveExpandSource(store, "conversation-a", sourceOne.sourceId);

  // Advance 3 turns before source two is ever touched by any tool call.
  for (let i = 0; i < 3; i += 1) {
    await tickDecay(store, "conversation-a");
  }

  // Now expand source two.
  await resolveExpandSource(store, "conversation-a", sourceTwo.sourceId);

  // A single decay tick must advance BOTH rows, not just the
  // most-recently-touched one -- the counter is global and relevance-
  // agnostic.
  await tickDecay(store, "conversation-a");

  const stateOne = await store.getDecayState(
    "conversation-a",
    "source",
    sourceOne.sourceId,
  );
  const stateTwo = await store.getDecayState(
    "conversation-a",
    "source",
    sourceTwo.sourceId,
  );

  assert.equal(stateOne.turnsSinceExpansion, 4);
  assert.equal(stateTwo.turnsSinceExpansion, 1);
});

test("collapsed default state (never expanded) is not enrolled in a drop countdown", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await makeSource(store);

  await store.upsertDecayState({
    conversationId: "conversation-a",
    entityType: "source",
    entityId: source.sourceId,
    state: "collapsed",
    turnsSinceExpansion: null,
    turnsSinceFetch: null,
  });

  for (let i = 0; i < 50; i += 1) {
    const tick = await tickDecay(store, "conversation-a");
    assert.equal(tick.dropped.length, 0);
  }

  const state = await store.getDecayState(
    "conversation-a",
    "source",
    source.sourceId,
  );
  assert.equal(state.state, "collapsed");
  assert.equal(state.turnsSinceExpansion, null);
});
