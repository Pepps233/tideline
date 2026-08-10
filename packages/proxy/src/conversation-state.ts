/**
 * In-memory per-conversation cursor registry, held for the lifetime of
 * the proxy process. Tracks how many inbound turns have already been
 * ingested as context_sources per conversation_id (see
 * context-sync.ts's ConversationCursor) so a request that resends the
 * full transcript prefix (as both wire formats do) doesn't re-ingest
 * turns already captured.
 *
 * This is intentionally process-memory-only, not persisted to SQLite:
 * losing it on restart just means the next request re-ingests its
 * whole visible history as "new" sources, which is a harmless
 * (slightly redundant) degradation rather than a correctness bug — the
 * decay/render engine only cares about what's IN context_sources, not
 * about exactly-once ingestion.
 */
import {
  createConversationCursor,
  type ConversationCursor,
} from "./context-sync.js";

export class ConversationStateRegistry {
  private readonly cursors = new Map<string, ConversationCursor>();

  get(conversationId: string): ConversationCursor {
    const existing = this.cursors.get(conversationId);
    if (existing) {
      return existing;
    }
    const created = createConversationCursor();
    this.cursors.set(conversationId, created);
    return created;
  }

  set(conversationId: string, cursor: ConversationCursor): void {
    this.cursors.set(conversationId, cursor);
  }

  /** All conversation ids seen by this proxy process so far. Used by
   * the background clustering worker to know which conversations to
   * sweep for ungrouped sources (see worker.ts). */
  knownConversationIds(): string[] {
    return [...this.cursors.keys()];
  }
}
