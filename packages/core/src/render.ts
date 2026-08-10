import type {
  ContextBlock,
  ContextSource,
  ContextStore,
  DecayEntityState,
} from "./types.js";

/**
 * How a single source or block should be presented in the rendered
 * context window for this turn.
 *
 * - `expanded`: full content (raw bytes for sources; blocks have no raw
 *   payload of their own, so blocks always render as their summary even
 *   when "expanded" tracks their decay state — expanding a block is a
 *   signal to also expand its member sources, which the caller/tool
 *   resolver is responsible for doing).
 * - `collapsed`: summary line only. This is both the explicit
 *   post-expansion collapsed state AND the default state for any
 *   source/block with no decay_state row at all (untouched === default
 *   collapsed, per the plan: "everything starts collapsed until
 *   explicitly expanded").
 */
export type RenderMode = "expanded" | "collapsed";

export interface RenderedSource {
  kind: "source";
  source: ContextSource;
  mode: RenderMode;
  /** Full raw content, populated only when mode === "expanded" and a raw
   * payload exists for this source. */
  content?: Uint8Array;
}

export interface RenderedBlock {
  kind: "block";
  block: ContextBlock;
  mode: RenderMode;
}

export type RenderedEntity = RenderedSource | RenderedBlock;

export interface ContextWindowView {
  conversationId: string;
  entities: RenderedEntity[];
}

/**
 * Renders the current context window for a conversation: every
 * context_source and context_block that has not been dropped, each
 * annotated with whether to show full content (expanded) or a summary
 * line (collapsed/default).
 *
 * "Not dropped" here means: no decay_state row, OR a decay_state row
 * whose state is not itself evidence of removal — since tickDecay()
 * deletes decay_state rows outright when an entity is dropped, "dropped"
 * entities are already absent from decay_state. The one thing this
 * function must still do is distinguish that from "no decay_state row
 * because never expanded" (also renders, as collapsed) — both cases
 * render, which matches the plan's default-collapsed-visible semantics.
 * There is currently no way to represent "was dropped and should now be
 * permanently hidden even though the row still exists in
 * context_sources/context_blocks" other than the absence of a decay_state
 * row combined with having gone through the drop sweep once — since
 * dropped rows are deleted rather than flagged, a source/block that was
 * dropped and is never re-expanded will always render again as
 * `collapsed` on subsequent calls (indistinguishable from "never
 * touched"). This mirrors the plan's model: dropping only removes an
 * entity from the *expanded* fast-path, not from the conversation's
 * source-of-truth list, and collapsed-with-summary is always an
 * acceptable fallback view.
 */
export async function renderContextWindow(
  store: ContextStore,
  conversationId: string,
): Promise<ContextWindowView> {
  const [sources, blocks, decayRows] = await Promise.all([
    store.listConversationContextSources(conversationId),
    store.listConversationContextBlocks(conversationId),
    store.listConversationDecayState(conversationId),
  ]);

  const stateByEntity = new Map<string, DecayEntityState>();
  for (const row of decayRows) {
    stateByEntity.set(`${row.entityType}:${row.entityId}`, row.state);
  }

  const modeFor = (
    entityType: "source" | "block",
    entityId: string,
  ): RenderMode => {
    const state = stateByEntity.get(`${entityType}:${entityId}`);
    return state === "expanded" ? "expanded" : "collapsed";
  };

  const entities: RenderedEntity[] = [];

  for (const source of sources) {
    const mode = modeFor("source", source.sourceId);
    const rendered: RenderedSource = { kind: "source", source, mode };

    if (mode === "expanded") {
      const content = await store.readSourceRaw(source.sourceId);
      if (content !== undefined) {
        rendered.content = content;
      }
    }

    entities.push(rendered);
  }

  for (const block of blocks) {
    const mode = modeFor("block", block.blockId);
    entities.push({ kind: "block", block, mode });
  }

  return { conversationId, entities };
}
