import type { ContextStore, DecayEntityType, DecayState } from "./types.js";

/**
 * Decay/expansion timeline constants (per the compaction engine design):
 *
 *   expanded --(10 turns since expansion)--> collapsed (still visible,
 *     summary-only) --(10 MORE turns, 20 total since the expansion that
 *     started the countdown)--> dropped entirely.
 *
 * Re-expansion at any point resets the countdown to 0 and returns the
 * entity to `expanded`.
 *
 * Search results are tracked independently: `searched` rows drop after
 * SEARCH_RESULT_DROP_TURNS turns since the fetch, regardless of the
 * expand/collapse timeline.
 */
export const EXPANDED_TO_COLLAPSED_TURNS = 10;
export const COLLAPSED_TO_DROPPED_TURNS = 10;
export const SEARCH_RESULT_DROP_TURNS = 5;

export interface DecayTickResult {
  conversationId: string;
  /** Rows that transitioned from expanded -> collapsed on this tick. */
  collapsed: DecayState[];
  /** Rows removed (dropped) on this tick, expand/collapse or search-decay. */
  dropped: Array<{ entityType: DecayEntityType; entityId: string }>;
}

/**
 * Advances the global per-conversation decay clock by one assistant turn
 * and sweeps every tracked `decay_state` row for that conversation.
 *
 * State machine per row (see module doc for the full timeline):
 *
 * - `expanded`: turns_since_expansion increments. At
 *   EXPANDED_TO_COLLAPSED_TURNS it flips to `collapsed` and
 *   turns_since_expansion keeps counting (it is NOT reset to null/0 here)
 *   so the row can be distinguished from an entity that has never been
 *   expanded, and so the second-stage drop threshold
 *   (EXPANDED_TO_COLLAPSED_TURNS + COLLAPSED_TO_DROPPED_TURNS, i.e. 20
 *   turns total since the expansion) can be evaluated against the same
 *   counter.
 * - `collapsed` with turns_since_expansion !== null (i.e. it previously
 *   went through `expanded`): turns_since_expansion keeps incrementing.
 *   Once it reaches EXPANDED_TO_COLLAPSED_TURNS + COLLAPSED_TO_DROPPED_TURNS
 *   the row is DELETED — this is what "dropped" concretely means: the
 *   decay_state row is removed from the table entirely. A dropped entity
 *   has no decay_state row and is therefore untracked, identical in
 *   render terms to an entity that was never touched (default collapsed),
 *   EXCEPT the render function additionally excludes anything that was
 *   ever dropped from the context window (see render.ts) — dropped
 *   sources/blocks are omitted from render output altogether, not shown
 *   as a summary line, which is what distinguishes "dropped" from "default
 *   collapsed, still visible."
 * - `collapsed` with turns_since_expansion === null (default state, never
 *   expanded): not touched by this sweep at all. These rows normally don't
 *   exist — untracked entities have no decay_state row in the first place
 *   — but if a caller upserts one directly, it is left alone indefinitely;
 *   it is not enrolled into a drop countdown until it is actually
 *   expanded.
 * - `searched`: turns_since_fetch increments independently of the
 *   expand/collapse timeline. At SEARCH_RESULT_DROP_TURNS the row is
 *   deleted (dropped), regardless of expansion state.
 *
 * This function performs ALL of these updates for every row belonging to
 * the conversation on every call — the counter is global, not
 * relevance-gated: "every assistant turn ticks ALL expanded items."
 */
export async function tickDecay(
  store: ContextStore,
  conversationId: string,
): Promise<DecayTickResult> {
  const rows = await store.listConversationDecayState(conversationId);

  const collapsed: DecayState[] = [];
  const dropped: Array<{ entityType: DecayEntityType; entityId: string }> = [];

  for (const row of rows) {
    if (row.state === "searched") {
      const turnsSinceFetch = (row.turnsSinceFetch ?? 0) + 1;

      if (turnsSinceFetch >= SEARCH_RESULT_DROP_TURNS) {
        await store.deleteDecayState(
          conversationId,
          row.entityType,
          row.entityId,
        );
        dropped.push({ entityType: row.entityType, entityId: row.entityId });
      } else {
        await store.upsertDecayState({
          conversationId,
          entityType: row.entityType,
          entityId: row.entityId,
          state: "searched",
          turnsSinceExpansion: row.turnsSinceExpansion,
          turnsSinceFetch,
        });
      }

      continue;
    }

    if (row.turnsSinceExpansion === null) {
      // Default collapsed, never expanded: not enrolled in a countdown.
      continue;
    }

    const turnsSinceExpansion = row.turnsSinceExpansion + 1;
    const dropThreshold =
      EXPANDED_TO_COLLAPSED_TURNS + COLLAPSED_TO_DROPPED_TURNS;

    if (turnsSinceExpansion >= dropThreshold) {
      await store.deleteDecayState(
        conversationId,
        row.entityType,
        row.entityId,
      );
      dropped.push({ entityType: row.entityType, entityId: row.entityId });
      continue;
    }

    const nextState =
      turnsSinceExpansion >= EXPANDED_TO_COLLAPSED_TURNS
        ? "collapsed"
        : row.state;

    const updated = await store.upsertDecayState({
      conversationId,
      entityType: row.entityType,
      entityId: row.entityId,
      state: nextState,
      turnsSinceExpansion,
      turnsSinceFetch: row.turnsSinceFetch,
    });

    if (nextState === "collapsed" && row.state === "expanded") {
      collapsed.push(updated);
    }
  }

  return { conversationId, collapsed, dropped };
}

export interface ExpandResult {
  decayState: DecayState;
}

async function expandEntity(
  store: ContextStore,
  conversationId: string,
  entityType: DecayEntityType,
  entityId: string,
): Promise<ExpandResult> {
  const decayState = await store.upsertDecayState({
    conversationId,
    entityType,
    entityId,
    state: "expanded",
    turnsSinceExpansion: 0,
    turnsSinceFetch: null,
  });

  return { decayState };
}

/** Tool resolver for `expand_source`: sets a source to expanded/turn 0. */
export function resolveExpandSource(
  store: ContextStore,
  conversationId: string,
  sourceId: string,
): Promise<ExpandResult> {
  return expandEntity(store, conversationId, "source", sourceId);
}

/** Tool resolver for `expand_block`: sets a block to expanded/turn 0. */
export function resolveExpandBlock(
  store: ContextStore,
  conversationId: string,
  blockId: string,
): Promise<ExpandResult> {
  return expandEntity(store, conversationId, "block", blockId);
}

export interface CollapseResult {
  decayState: DecayState | undefined;
}

/**
 * Tool resolver for `collapse`: explicitly collapses a source or block
 * back to summary-only. Unlike the passive decay-tick transition, an
 * explicit collapse is a deliberate action by the model, so it resets
 * turns_since_expansion to null (this entity is no longer "counting down
 * to drop" from an expansion — it goes back to the default, indefinitely
 * visible collapsed state, matching "collapse" meaning something distinct
 * from "let it decay"). If the entity isn't currently tracked, this is a
 * no-op that returns undefined.
 */
export async function resolveCollapse(
  store: ContextStore,
  conversationId: string,
  entityType: DecayEntityType,
  entityId: string,
): Promise<CollapseResult> {
  const existing = await store.getDecayState(
    conversationId,
    entityType,
    entityId,
  );

  if (!existing) {
    return { decayState: undefined };
  }

  const decayState = await store.upsertDecayState({
    conversationId,
    entityType,
    entityId,
    state: "collapsed",
    turnsSinceExpansion: null,
    turnsSinceFetch: existing.turnsSinceFetch,
  });

  return { decayState };
}

/**
 * Marks an entity as a search result (state = 'searched',
 * turns_since_fetch = 0). Used by resolveSearchContext for every hit
 * returned to the model, so those hits start their own independent
 * 5-turn decay window. If the entity is already `expanded`, searching it
 * again does not demote it — expansion takes priority over the search
 * decay window, since the model already has full content visible.
 */
export async function markSearched(
  store: ContextStore,
  conversationId: string,
  entityType: DecayEntityType,
  entityId: string,
): Promise<DecayState> {
  const existing = await store.getDecayState(
    conversationId,
    entityType,
    entityId,
  );

  if (existing && existing.state === "expanded") {
    return existing;
  }

  return store.upsertDecayState({
    conversationId,
    entityType,
    entityId,
    state: "searched",
    turnsSinceExpansion: existing?.turnsSinceExpansion ?? null,
    turnsSinceFetch: 0,
  });
}
