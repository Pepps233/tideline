/**
 * Cheap, synchronous, non-blocking summary generation for newly ingested
 * context sources. `context_sources.summary` is NOT NULL / non-empty by
 * CHECK constraint, so every insert needs a summary immediately —
 * this must never depend on an upstream LLM call or other I/O.
 *
 * This is intentionally a heuristic (truncate + collapse whitespace), not
 * a real summarizer: the background clustering worker (PR3) can upgrade a
 * source's summary later via ContextStore.updateContextSourceSummary once
 * it has done more expensive analysis (e.g. an LLM call or embedding-based
 * clustering that produces a better label). Nothing in this PR depends on
 * summaries being high quality — only non-empty and reasonably short so
 * they're cheap to render in collapsed view and cheap to index in FTS5.
 */
const DEFAULT_MAX_SUMMARY_LENGTH = 200;

export function summarizeCheaply(
  text: string,
  maxLength: number = DEFAULT_MAX_SUMMARY_LENGTH,
): string {
  const collapsed = text.replace(/\s+/g, " ").trim();

  if (collapsed.length === 0) {
    return "(empty content)";
  }

  if (collapsed.length <= maxLength) {
    return collapsed;
  }

  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
