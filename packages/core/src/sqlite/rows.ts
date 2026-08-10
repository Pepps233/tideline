import {
  normalizeDecayEntityState,
  normalizeRelationshipEntityType,
} from "../validation.js";
import type {
  BlockSourceEdge,
  ContextBlock,
  ContextSource,
  DecayState,
  RawBlobPointer,
  RelationshipEdge,
  RelationshipType,
} from "../types.js";

export interface RawBlobRow {
  raw_pointer_id: string;
  sha256: string;
  byte_length: number;
  media_type: string;
  storage_kind: string;
  storage_path: string;
}

export interface ContextSourceRow {
  source_id: string;
  conversation_id: string;
  summary: string;
  raw_pointer_id: string | null;
  created_at_turn: number;
  created_at: string;
}

export interface ContextBlockRow {
  block_id: string;
  conversation_id: string;
  summary: string;
  created_at_turn: number;
  created_at: string;
}

export interface BlockSourceEdgeRow {
  block_id: string;
  source_id: string;
}

export interface RelationshipEdgeRow {
  relationship_id: string;
  conversation_id: string;
  from_type: string;
  from_id: string;
  to_type: string;
  to_id: string;
  relationship_type: string;
  reason: string;
  created_at: string;
}

export interface DecayStateRow {
  conversation_id: string;
  entity_type: string;
  entity_id: string;
  state: string;
  turns_since_expansion: number | null;
  turns_since_fetch: number | null;
  updated_at: string;
}

export function mapRawBlobRow(row: RawBlobRow): RawBlobPointer {
  if (row.storage_kind !== "file") {
    throw new Error(
      `Unsupported raw blob storage kind ${row.storage_kind} for raw pointer ${row.raw_pointer_id}`,
    );
  }

  return {
    rawPointerId: row.raw_pointer_id,
    sha256: row.sha256,
    byteLength: row.byte_length,
    mediaType: row.media_type,
    storageKind: "file",
    storagePath: row.storage_path,
  };
}

export function mapContextSourceRow(row: ContextSourceRow): ContextSource {
  return {
    sourceId: row.source_id,
    conversationId: row.conversation_id,
    summary: row.summary,
    rawPointerId: row.raw_pointer_id,
    createdAtTurn: row.created_at_turn,
    createdAt: row.created_at,
  };
}

export function mapContextBlockRow(row: ContextBlockRow): ContextBlock {
  return {
    blockId: row.block_id,
    conversationId: row.conversation_id,
    summary: row.summary,
    createdAtTurn: row.created_at_turn,
    createdAt: row.created_at,
  };
}

export function mapBlockSourceEdgeRow(
  row: BlockSourceEdgeRow,
): BlockSourceEdge {
  return {
    blockId: row.block_id,
    sourceId: row.source_id,
  };
}

export function mapRelationshipEdgeRow(
  row: RelationshipEdgeRow,
): RelationshipEdge {
  return {
    relationshipId: row.relationship_id,
    conversationId: row.conversation_id,
    fromType: normalizeRelationshipEntityType(row.from_type),
    fromId: row.from_id,
    toType: normalizeRelationshipEntityType(row.to_type),
    toId: row.to_id,
    relationshipType: row.relationship_type as RelationshipType,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

export function mapDecayStateRow(row: DecayStateRow): DecayState {
  return {
    conversationId: row.conversation_id,
    entityType: normalizeRelationshipEntityType(row.entity_type),
    entityId: row.entity_id,
    state: normalizeDecayEntityState(row.state),
    turnsSinceExpansion: row.turns_since_expansion,
    turnsSinceFetch: row.turns_since_fetch,
    updatedAt: row.updated_at,
  };
}
