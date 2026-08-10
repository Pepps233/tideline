/**
 * Background clustering worker: a setInterval-based loop within the
 * proxy process (per the plan, same-process is allowed and simpler
 * than a separate process) that periodically re-clusters ungrouped
 * context_sources into context_blocks via @tideline/core's pure
 * `clusterSources` algorithm, persisting results via the store's
 * createContextBlock/addBlockSourceEdges/createRelationshipEdge
 * methods.
 *
 * This must never run inline in the request path — it only runs on its
 * own timer, reading whatever the last request(s) wrote to SQLite.
 * clusterSources requires an EmbeddingProvider; if none is configured
 * the worker is a no-op tick (skips clustering rather than crashing),
 * since a real embedding provider is optional per the plan for this PR
 * (FTS5 lexical search remains the default, provider-free search
 * path — clustering quality without embeddings is a separate concern
 * for a later PR to improve, e.g. by using search itself for grouping).
 */
import {
  clusterSources,
  type ContextStore,
  type ContextSource,
  type EmbeddingProvider,
} from "@tideline/core";

export interface ClusteringWorkerOptions {
  store: ContextStore;
  embeddingProvider?: EmbeddingProvider;
  intervalMs: number;
  /** Returns the conversation ids to sweep on each tick. The
   * ContextStore interface has no "list all conversation ids" method
   * (it's scoped per-conversation throughout, matching the proxy's
   * per-request access pattern), so the server wires this to
   * `ConversationStateRegistry.knownConversationIds`, i.e. every
   * conversation this proxy process has handled a request for so far. */
  listConversationIds: () => string[];
  /** Called with any error thrown during a tick, instead of letting it
   * crash the interval loop or the proxy process. Defaults to
   * console.error. */
  onError?: (error: unknown) => void;
}

export interface ClusteringWorker {
  start(): void;
  stop(): void;
  /** Runs one tick immediately, outside the timer — used by tests so
   * they don't need to wait on a real interval. */
  runOnce(): Promise<void>;
}

export function createClusteringWorker(
  options: ClusteringWorkerOptions,
): ClusteringWorker {
  let timer: NodeJS.Timeout | undefined;

  const onError = options.onError ?? ((error: unknown) => console.error(error));

  const tick = async (): Promise<void> => {
    if (!options.embeddingProvider) {
      return;
    }

    const conversationIds = options.listConversationIds();

    for (const conversationId of conversationIds) {
      await clusterConversation(
        options.store,
        conversationId,
        options.embeddingProvider,
      );
    }
  };

  return {
    start() {
      if (timer) {
        return;
      }
      timer = setInterval(() => {
        void tick().catch(onError);
      }, options.intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    },
    async runOnce() {
      await tick();
    },
  };
}

async function clusterConversation(
  store: ContextStore,
  conversationId: string,
  embeddingProvider: EmbeddingProvider,
): Promise<void> {
  const sources = await ungroupedSources(store, conversationId);
  if (sources.length < 2) {
    return;
  }

  const result = await clusterSources(sources, embeddingProvider);
  const nextTurn = (await store.listConversationContextSources(conversationId))
    .map((s) => s.createdAtTurn)
    .reduce((max, turn) => Math.max(max, turn), 0);

  for (const group of result.groups) {
    const memberSummaries = sources
      .filter((s) => group.sourceIds.includes(s.sourceId))
      .map((s) => s.summary);

    const block = await store.createContextBlock({
      conversationId,
      summary: group.summary || memberSummaries.join(" | "),
      sourceIds: group.sourceIds,
      createdAtTurn: Math.max(nextTurn, 1),
    });
    await store.addBlockSourceEdges(block.blockId, group.sourceIds);
  }

  for (const relationship of result.relationships) {
    await store.createRelationshipEdge({
      conversationId,
      fromType: "source",
      fromId: relationship.fromId,
      toType: "source",
      toId: relationship.toId,
      relationshipType: relationship.relationshipType,
      reason: relationship.reason,
    });
  }
}

/**
 * "Ungrouped" sources: context_sources for this conversation that are
 * not already a member of any context_block (via block_source_edges).
 * Re-clustering already-grouped sources on every tick would keep
 * creating duplicate/overlapping blocks, since clusterSources has no
 * concept of "already assigned" — filtering here keeps each tick's
 * input to genuinely new material.
 */
async function ungroupedSources(
  store: ContextStore,
  conversationId: string,
): Promise<ContextSource[]> {
  const [sources, blocks] = await Promise.all([
    store.listConversationContextSources(conversationId),
    store.listConversationContextBlocks(conversationId),
  ]);

  const groupedSourceIds = new Set<string>();
  for (const block of blocks) {
    const edges = await store.listBlockSourceEdges(block.blockId);
    for (const edge of edges) {
      groupedSourceIds.add(edge.sourceId);
    }
  }

  return sources.filter((source) => !groupedSourceIds.has(source.sourceId));
}

export { clusterConversation, ungroupedSources };
