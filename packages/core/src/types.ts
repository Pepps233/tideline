export type SourceLabel =
  | "acceptance_criterion"
  | "api_name"
  | "code_reference"
  | "command"
  | "design_decision"
  | "error_message"
  | "exact_value"
  | "external_fact"
  | "file_output"
  | "file_path"
  | "open_question"
  | "project_convention"
  | "reasoning"
  | "rule"
  | "task_state"
  | "test_result"
  | "tool_output"
  | "user_instruction"
  | "exploration";

export interface RawBlobPointer {
  rawPointerId: string;
  sha256: string;
  byteLength: number;
  mediaType: string;
  storageKind: "file";
  storagePath: string;
}

export interface EmbeddingProvider {
  name: string;
  dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export type RelationshipType =
  "derived_from" | "same_topic_as" | "refines" | "supersedes" | "resolved_by";

export type RelationshipEntityType = "source" | "block";

export type DecayEntityType = RelationshipEntityType;

export type DecayEntityState = "collapsed" | "expanded" | "searched";

/**
 * A single unit of context ingested from an inbound proxied request
 * (e.g. one message, tool call, or tool result). Sources are the leaves
 * of the compaction model; related sources are later clustered into
 * `ContextBlock`s by the background worker (PR2+).
 */
export interface ContextSource {
  sourceId: string;
  conversationId: string;
  summary: string;
  rawPointerId: string | null;
  createdAtTurn: number;
  createdAt: string;
}

/**
 * A cluster of related context sources, represented to the model as a
 * single summarized unit once formed. Created asynchronously by the
 * background worker (PR2+); this PR only defines the shape and CRUD.
 */
export interface ContextBlock {
  blockId: string;
  conversationId: string;
  summary: string;
  createdAtTurn: number;
  createdAt: string;
}

export interface BlockSourceEdge {
  blockId: string;
  sourceId: string;
}

export interface RelationshipEdge {
  relationshipId: string;
  conversationId: string;
  fromType: RelationshipEntityType;
  fromId: string;
  toType: RelationshipEntityType;
  toId: string;
  relationshipType: RelationshipType;
  reason: string;
  createdAt: string;
}

/**
 * Per-conversation decay/expansion bookkeeping for one source or block.
 * One row per tracked entity per conversation; swept every assistant
 * turn by the compaction engine's decay tick (PR2).
 */
export interface DecayState {
  conversationId: string;
  entityType: DecayEntityType;
  entityId: string;
  state: DecayEntityState;
  turnsSinceExpansion: number | null;
  turnsSinceFetch: number | null;
  updatedAt: string;
}

export interface CreateContextSourceInput {
  conversationId: string;
  summary: string;
  raw?: string | Uint8Array | ArrayBuffer;
  mediaType?: string;
  createdAtTurn: number;
  createdAt?: Date | string;
}

export interface CreateContextBlockInput {
  conversationId: string;
  summary: string;
  sourceIds: string[];
  createdAtTurn: number;
  createdAt?: Date | string;
}

export interface CreateRelationshipEdgeInput {
  conversationId: string;
  fromType: RelationshipEntityType;
  fromId: string;
  toType: RelationshipEntityType;
  toId: string;
  relationshipType: RelationshipType;
  reason: string;
  createdAt?: Date | string;
}

export interface UpsertDecayStateInput {
  conversationId: string;
  entityType: DecayEntityType;
  entityId: string;
  state: DecayEntityState;
  turnsSinceExpansion?: number | null;
  turnsSinceFetch?: number | null;
  updatedAt?: Date | string;
}

export interface SearchContextInput {
  conversationId: string;
  query: string;
  limit?: number;
}

export type SearchResultEntityType = RelationshipEntityType;

export interface SearchResult {
  entityType: SearchResultEntityType;
  entityId: string;
  summary: string;
  score: number;
}

/**
 * Minimal CRUD surface over the new schema: create/get/list context
 * sources and blocks, their join edges, relationship edges, and decay
 * state. This intentionally does NOT include the compaction algorithm
 * (decay ticking, context-window rendering, search) — that is PR2's
 * ContextEngine, built on top of this store.
 */
export interface ContextStore {
  createContextSource(input: CreateContextSourceInput): Promise<ContextSource>;
  getContextSource(sourceId: string): Promise<ContextSource | undefined>;
  listConversationContextSources(
    conversationId: string,
  ): Promise<ContextSource[]>;
  updateContextSourceSummary(
    sourceId: string,
    summary: string,
  ): Promise<ContextSource>;

  createContextBlock(input: CreateContextBlockInput): Promise<ContextBlock>;
  getContextBlock(blockId: string): Promise<ContextBlock | undefined>;
  listConversationContextBlocks(
    conversationId: string,
  ): Promise<ContextBlock[]>;
  updateContextBlockSummary(
    blockId: string,
    summary: string,
  ): Promise<ContextBlock>;
  addBlockSourceEdges(blockId: string, sourceIds: string[]): Promise<void>;

  listBlockSourceEdges(blockId: string): Promise<BlockSourceEdge[]>;
  listSourceBlockEdges(sourceId: string): Promise<BlockSourceEdge[]>;

  createRelationshipEdge(
    input: CreateRelationshipEdgeInput,
  ): Promise<RelationshipEdge>;
  listConversationRelationshipEdges(
    conversationId: string,
  ): Promise<RelationshipEdge[]>;
  listEntityRelationshipEdges(
    entityType: RelationshipEntityType,
    entityId: string,
  ): Promise<RelationshipEdge[]>;

  upsertDecayState(input: UpsertDecayStateInput): Promise<DecayState>;
  getDecayState(
    conversationId: string,
    entityType: DecayEntityType,
    entityId: string,
  ): Promise<DecayState | undefined>;
  listConversationDecayState(conversationId: string): Promise<DecayState[]>;
  deleteDecayState(
    conversationId: string,
    entityType: DecayEntityType,
    entityId: string,
  ): Promise<void>;

  searchContext(input: SearchContextInput): Promise<SearchResult[]>;

  readSourceRaw(sourceId: string): Promise<Uint8Array | undefined>;

  close(): Promise<void>;
}

export interface CreateContextStoreOptions {
  sqlitePath: string;
  blobDir: string;
  clock?: () => Date | string;
  embeddingProvider?: EmbeddingProvider;
}
