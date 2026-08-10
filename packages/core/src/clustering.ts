import type {
  ContextSource,
  EmbeddingProvider,
  RelationshipType,
} from "./types.js";

/**
 * A grouping decision produced by `clusterSources`: a set of source ids
 * that should become (or be added to) one context_block, plus a summary
 * to give that block.
 */
export interface ClusterGroup {
  sourceIds: string[];
  summary: string;
}

/**
 * A relationship the clustering pass infers between two sources it did
 * NOT group into the same block (e.g. one supersedes another, or they
 * share a topic but aren't similar enough to merge). Shaped to feed
 * directly into ContextStore.createRelationshipEdge.
 */
export interface InferredRelationship {
  fromId: string;
  toId: string;
  relationshipType: RelationshipType;
  reason: string;
}

export interface ClusterSourcesResult {
  groups: ClusterGroup[];
  relationships: InferredRelationship[];
}

export interface ClusterSourcesOptions {
  /**
   * Cosine-similarity threshold above which two sources are considered
   * the same cluster. Defaults to 0.82, a conservative bar chosen so
   * unrelated sources don't get merged into one over-broad block.
   */
  similarityThreshold?: number;
  /**
   * Cosine-similarity threshold, below `similarityThreshold`, above which
   * two sources are still related enough to record a `same_topic_as`
   * relationship edge even though they don't merge into one block.
   */
  relatedThreshold?: number;
  /** Minimum group size to emit as a cluster; singletons are left ungrouped. */
  minGroupSize?: number;
}

const DEFAULT_SIMILARITY_THRESHOLD = 0.82;
const DEFAULT_RELATED_THRESHOLD = 0.6;
const DEFAULT_MIN_GROUP_SIZE = 2;

/**
 * Pure clustering algorithm: given a list of ungrouped context sources and
 * an EmbeddingProvider, decide how to group them into context_blocks and
 * what relationship edges to record between sources that are related but
 * not merged.
 *
 * This function does NOT touch the store or run on a schedule — it is the
 * algorithm the background worker (PR3, a separate process/interval loop)
 * calls periodically, feeding it whatever ungrouped sources exist and
 * persisting the returned groups/relationships via
 * ContextStore.createContextBlock / addBlockSourceEdges /
 * createRelationshipEdge.
 *
 * Algorithm: single-pass greedy agglomerative clustering by cosine
 * similarity over source summary embeddings.
 *  1. Embed every source's summary (one batched call to the provider).
 *  2. Compute pairwise cosine similarity.
 *  3. Greedily group sources whose similarity to a running group centroid
 *     exceeds `similarityThreshold`, iterating sources in input order (so
 *     results are deterministic for a fixed input + embedding provider).
 *  4. Groups reaching `minGroupSize` become a ClusterGroup; smaller ones
 *     are left ungrouped (no context_block forced onto a singleton).
 *  5. For any pair of sources NOT placed in the same group but whose
 *     similarity exceeds `relatedThreshold`, emit a `same_topic_as`
 *     relationship edge instead.
 *
 * This intentionally does not attempt anything more sophisticated
 * (hierarchical clustering, LLM-based grouping) — it's a cheap baseline
 * the background worker can call on every pass; a smarter algorithm can
 * replace this later without changing the worker's calling contract.
 */
export async function clusterSources(
  sources: ContextSource[],
  embeddingProvider: EmbeddingProvider,
  options: ClusterSourcesOptions = {},
): Promise<ClusterSourcesResult> {
  const similarityThreshold =
    options.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const relatedThreshold =
    options.relatedThreshold ?? DEFAULT_RELATED_THRESHOLD;
  const minGroupSize = options.minGroupSize ?? DEFAULT_MIN_GROUP_SIZE;

  if (sources.length < 2) {
    return { groups: [], relationships: [] };
  }

  const embeddings = await embeddingProvider.embed(
    sources.map((source) => source.summary),
  );

  const groups: number[][] = [];
  const centroids: number[][] = [];
  const groupIndexBySourceIndex = new Map<number, number>();

  for (let i = 0; i < sources.length; i += 1) {
    const embedding = embeddings[i] ?? [];
    let bestGroup = -1;
    let bestScore = -Infinity;

    for (let g = 0; g < centroids.length; g += 1) {
      const centroid = centroids[g];
      if (!centroid) {
        continue;
      }
      const score = cosineSimilarity(embedding, centroid);
      if (score > bestScore) {
        bestScore = score;
        bestGroup = g;
      }
    }

    if (bestGroup !== -1 && bestScore >= similarityThreshold) {
      const group = groups[bestGroup];
      if (group) {
        group.push(i);
        groupIndexBySourceIndex.set(i, bestGroup);
        const centroid = centroids[bestGroup];
        if (centroid) {
          centroids[bestGroup] = averageVectors(
            centroid,
            group.length - 1,
            embedding,
          );
        }
      }
    } else {
      const newGroupIndex = groups.length;
      groups.push([i]);
      centroids.push(embedding.slice());
      groupIndexBySourceIndex.set(i, newGroupIndex);
    }
  }

  const clusterGroups: ClusterGroup[] = groups
    .filter((group) => group.length >= minGroupSize)
    .map((group) => ({
      sourceIds: group
        .map((index) => {
          const source = sources[index];
          return source ? source.sourceId : "";
        })
        .filter((id) => id.length > 0),
      summary: buildGroupSummary(
        group
          .map((index) => sources[index])
          .filter((s): s is ContextSource => s !== undefined),
      ),
    }));

  const relationships: InferredRelationship[] = [];
  for (let i = 0; i < sources.length; i += 1) {
    for (let j = i + 1; j < sources.length; j += 1) {
      if (groupIndexBySourceIndex.get(i) === groupIndexBySourceIndex.get(j)) {
        // Already merged into the same block; no separate edge needed.
        continue;
      }

      const embeddingI = embeddings[i] ?? [];
      const embeddingJ = embeddings[j] ?? [];
      const score = cosineSimilarity(embeddingI, embeddingJ);

      if (score >= relatedThreshold) {
        const sourceI = sources[i];
        const sourceJ = sources[j];
        if (sourceI && sourceJ) {
          relationships.push({
            fromId: sourceI.sourceId,
            toId: sourceJ.sourceId,
            relationshipType: "same_topic_as",
            reason: `Cosine similarity ${score.toFixed(3)} over source summaries`,
          });
        }
      }
    }
  }

  return { groups: clusterGroups, relationships };
}

function buildGroupSummary(members: ContextSource[]): string {
  const joined = members.map((source) => source.summary).join(" | ");
  const maxLength = 240;
  return joined.length <= maxLength
    ? joined
    : `${joined.slice(0, maxLength - 1).trimEnd()}…`;
}

function averageVectors(
  centroid: number[],
  existingCount: number,
  next: number[],
): number[] {
  const length = Math.max(centroid.length, next.length);
  const result = new Array<number>(length);

  for (let i = 0; i < length; i += 1) {
    const c = centroid[i] ?? 0;
    const n = next[i] ?? 0;
    result[i] = (c * existingCount + n) / (existingCount + 1);
  }

  return result;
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
