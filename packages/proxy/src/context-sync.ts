/**
 * Bridges the wire-adapter internal representation and
 * @tideline/core's compaction engine: ingesting new inbound turns as
 * context_sources, and rendering the current context window back into
 * an outgoing turn list that replaces the raw inbound history.
 */
import {
  renderContextWindow,
  summarizeCheaply,
  type ContextStore,
} from "@tideline/core";

import type { ContentBlock, Turn } from "./internal-types.js";

/**
 * Per-conversation bookkeeping the proxy needs beyond what's in SQLite:
 * how many inbound turns have already been ingested as context sources
 * (so a request that resends history doesn't re-ingest turns we've
 * already seen), and the running turn counter used for
 * `created_at_turn` (which the schema requires to be > 0 and
 * monotonic) and as the "assistant turn" tick for decay.
 */
export interface ConversationCursor {
  /** Number of turns from InternalRequest.turns already ingested. */
  ingestedTurnCount: number;
  /** Monotonic turn counter, incremented once per assistant turn seen
   * (used for createdAtTurn and decay ticks). Starts at 0; first
   * ingested turn uses turn 1 per the schema's `createdAtTurn > 0`
   * constraint. */
  turnCounter: number;
}

export function createConversationCursor(): ConversationCursor {
  return { ingestedTurnCount: 0, turnCounter: 0 };
}

/**
 * Ingests any turns in `turns` beyond what's already been seen for this
 * conversation (per `cursor.ingestedTurnCount`) as new context_sources.
 * Each turn becomes exactly one context_source; tool_use/tool_result/
 * text content is flattened to a plain-text raw payload with a cheap
 * heuristic summary (summarizeCheaply — never blocks on expensive
 * summarization, per the compaction engine design).
 *
 * Returns the updated cursor (caller is responsible for persisting it
 * for the next request on this conversation).
 */
export async function ingestNewTurns(
  store: ContextStore,
  conversationId: string,
  turns: Turn[],
  cursor: ConversationCursor,
): Promise<ConversationCursor> {
  let turnCounter = cursor.turnCounter;
  const newTurns = turns.slice(cursor.ingestedTurnCount);

  for (const turn of newTurns) {
    turnCounter += 1;
    const text = flattenTurnContent(turn);

    if (text.trim().length === 0) {
      continue;
    }

    await store.createContextSource({
      conversationId,
      summary: summarizeCheaply(`[${turn.role}] ${text}`),
      raw: text,
      mediaType: "text/plain",
      createdAtTurn: turnCounter,
    });
  }

  return {
    ingestedTurnCount: turns.length,
    turnCounter,
  };
}

function flattenTurnContent(turn: Turn): string {
  const parts: string[] = [];

  for (const block of turn.content) {
    parts.push(flattenBlock(block));
  }

  return parts.join("\n");
}

function flattenBlock(block: ContentBlock): string {
  if (block.type === "text") {
    return block.text;
  }
  if (block.type === "tool_use") {
    return `[tool_use ${block.name}] ${safeJson(block.input)}`;
  }
  if (block.type === "tool_result") {
    const content =
      typeof block.content === "string"
        ? block.content
        : block.content.map(flattenBlock).join("\n");
    return `[tool_result] ${content}`;
  }
  return `[opaque] ${safeJson(block.raw)}`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Renders the current context window for the conversation as a single
 * synthetic preamble turn: one line per rendered entity, expanded
 * entities get their full raw content inline, collapsed entities get
 * their summary line.
 *
 * This is emitted as ONE user-role turn (not one turn per entity) so
 * the result is always structurally valid regardless of how many
 * entities exist — both wire formats require strict role alternation
 * / tool_use-then-tool_result adjacency, and a variable-length list of
 * synthetic turns spliced in place of the real history risks violating
 * that (e.g. two "user" turns in a row, or a tool_use with no
 * following tool_result). Folding everything into one preamble turn
 * sidesteps that entirely: the caller prepends this turn and then
 * appends the single most recent live turn (the actual new user
 * message/tool_result driving this request) after it, which keeps the
 * two-turn shape valid for both APIs while still fully replacing the
 * raw inbound history per the plan's step 4.
 */
export async function renderContextPreambleTurn(
  store: ContextStore,
  conversationId: string,
): Promise<Turn | undefined> {
  const view = await renderContextWindow(store, conversationId);

  if (view.entities.length === 0) {
    return undefined;
  }

  const lines: string[] = [
    "The following is compacted prior conversation context. Entries marked " +
      '"expanded" show full original content; entries marked "collapsed" ' +
      "show only a summary — use the search_context/expand_source/expand_block " +
      "tools to retrieve full content for a collapsed entry when you need it.",
    "",
  ];

  for (const entity of view.entities) {
    if (entity.kind === "source") {
      const label =
        entity.mode === "expanded" && entity.content
          ? Buffer.from(entity.content).toString("utf8")
          : entity.source.summary;
      lines.push(
        `[source ${entity.source.sourceId} | ${entity.mode}] ${label}`,
      );
    } else {
      lines.push(
        `[block ${entity.block.blockId} | ${entity.mode}] ${entity.block.summary}`,
      );
    }
  }

  return {
    role: "user",
    content: [{ type: "text", text: lines.join("\n") }],
  };
}
