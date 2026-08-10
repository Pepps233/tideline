export { createContextStore } from "./sqlite-context-store.js";
export { resolveTidelineStorageConfig } from "./storage-config.js";
export type {
  ResolveTidelineStorageConfigInput,
  TidelineStorageConfig,
} from "./storage-config.js";
export type {
  BlockSourceEdge,
  ContextBlock,
  ContextSource,
  ContextStore,
  CreateContextBlockInput,
  CreateContextSourceInput,
  CreateContextStoreOptions,
  CreateRelationshipEdgeInput,
  DecayEntityState,
  DecayEntityType,
  DecayState,
  EmbeddingProvider,
  RawBlobPointer,
  RelationshipEdge,
  RelationshipEntityType,
  RelationshipType,
  SearchContextInput,
  SearchResult,
  SearchResultEntityType,
  SourceLabel,
  UpsertDecayStateInput,
} from "./types.js";

export {
  COLLAPSED_TO_DROPPED_TURNS,
  EXPANDED_TO_COLLAPSED_TURNS,
  SEARCH_RESULT_DROP_TURNS,
  markSearched,
  resolveCollapse,
  resolveExpandBlock,
  resolveExpandSource,
  tickDecay,
} from "./decay.js";
export type { CollapseResult, DecayTickResult, ExpandResult } from "./decay.js";

export { renderContextWindow } from "./render.js";
export type {
  ContextWindowView,
  RenderedBlock,
  RenderedEntity,
  RenderedSource,
  RenderMode,
} from "./render.js";

export { resolveSearchContext } from "./search.js";
export type { ResolveSearchContextOptions } from "./search.js";

export { summarizeCheaply } from "./summarize.js";

export { clusterSources } from "./clustering.js";
export type {
  ClusterGroup,
  ClusterSourcesOptions,
  ClusterSourcesResult,
  InferredRelationship,
} from "./clustering.js";

export { createLocalHashEmbeddingProvider } from "./embedding-providers/local-hash.js";
