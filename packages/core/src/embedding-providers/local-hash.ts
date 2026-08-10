import { createHash } from "node:crypto";

import type { EmbeddingProvider } from "../types.js";

/**
 * A deterministic, dependency-free EmbeddingProvider example
 * implementation. It hashes n-grams of the input text into a fixed-size
 * bag-of-hashed-tokens vector (a cheap, offline stand-in for a real
 * embedding model). This is NOT semantically meaningful — it is provided
 * so `clusterSources`/`resolveSearchContext` have a concrete, no-API-key
 * EmbeddingProvider to exercise in tests and so downstream packages have
 * a working default before wiring a real provider (OpenAI/Voyage/etc via
 * env config, per the plan). FTS5 lexical search remains the default,
 * no-API-key search path; this provider exists for the clustering
 * algorithm's test coverage and as an example implementation, not as a
 * production search backend.
 */
export function createLocalHashEmbeddingProvider(
  dimensions = 64,
): EmbeddingProvider {
  return {
    name: "local-hash",
    dimensions,
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => embedOne(text, dimensions));
    },
  };
}

function embedOne(text: string, dimensions: number): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    return vector;
  }

  for (const token of tokens) {
    const hash = createHash("sha256").update(token).digest();
    const bucket = hash.readUInt32BE(0) % dimensions;
    const sign = hash.readUInt8(4) % 2 === 0 ? 1 : -1;
    vector[bucket] = (vector[bucket] ?? 0) + sign;
  }

  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    return vector;
  }

  return vector.map((value) => value / norm);
}
