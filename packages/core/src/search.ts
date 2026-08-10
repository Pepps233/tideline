import { markSearched } from "./decay.js";
import type { ContextStore, EmbeddingProvider, SearchResult } from "./types.js";

export interface ResolveSearchContextOptions {
  limit?: number;
  /**
   * Optional pluggable embedding provider for semantic (cosine-similarity)
   * search. When supplied, it is honored via `rankBySimilarity` below
   * instead of the FTS5 lexical ranking. This PR does not ship a
   * production embedding provider (no API-key-backed implementation) —
   * FTS5 is the default, no-API-key fallback described in the plan, and
   * remains the default whenever no provider is configured.
   */
  embeddingProvider?: EmbeddingProvider;
}

/**
 * Tool resolver for `search_context`. Runs a lexical (FTS5) search over
 * context_sources/context_blocks summaries by default; if an
 * EmbeddingProvider is supplied, reranks the FTS5 candidate set by cosine
 * similarity against embeddings of the query and each candidate's summary
 * (a cheap way to honor a real embedding provider without needing a
 * separate ANN index — the FTS5 pass keeps the candidate set small).
 *
 * Every result returned to the model is marked `searched` in decay_state
 * (turns_since_fetch = 0) so it starts its own independent 5-turn decay
 * window, per markSearched()'s semantics — unless the entity is already
 * `expanded`, in which case it is left alone (expansion takes priority).
 */
export async function resolveSearchContext(
  store: ContextStore,
  conversationId: string,
  query: string,
  options: ResolveSearchContextOptions = {},
): Promise<SearchResult[]> {
  const limit = options.limit ?? 20;

  let results = await store.searchContext({ conversationId, query, limit });

  if (options.embeddingProvider && results.length > 0) {
    results = await rankBySimilarity(options.embeddingProvider, query, results);
  }

  for (const result of results) {
    await markSearched(
      store,
      conversationId,
      result.entityType,
      result.entityId,
    );
  }

  return results;
}

async function rankBySimilarity(
  provider: EmbeddingProvider,
  query: string,
  results: SearchResult[],
): Promise<SearchResult[]> {
  const [queryEmbedding, ...candidateEmbeddings] = await provider.embed([
    query,
    ...results.map((result) => result.summary),
  ]);

  if (!queryEmbedding) {
    return results;
  }

  const rescored = results.map((result, index) => ({
    ...result,
    score: cosineSimilarity(queryEmbedding, candidateEmbeddings[index] ?? []),
  }));

  rescored.sort((a, b) => b.score - a.score);
  return rescored;
}

function cosineSimilarity(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
