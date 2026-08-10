import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type BetterSqlite3 from "better-sqlite3";

import { normalizeSqliteError, isNodeError } from "./errors.js";
import { hashBytes, readBlobFile, verifyExistingBlob } from "./raw-blobs.js";
import { createSchema } from "./sqlite/schema.js";
import {
  mapBlockSourceEdgeRow,
  mapContextBlockRow,
  mapContextSourceRow,
  mapDecayStateRow,
  mapRawBlobRow,
  mapRelationshipEdgeRow,
} from "./sqlite/rows.js";
import type {
  BlockSourceEdgeRow,
  ContextBlockRow,
  ContextSourceRow,
  DecayStateRow,
  RawBlobRow,
  RelationshipEdgeRow,
} from "./sqlite/rows.js";
import type {
  BlockSourceEdge,
  ContextBlock,
  ContextSource,
  ContextStore,
  CreateContextBlockInput,
  CreateContextSourceInput,
  CreateContextStoreOptions,
  CreateRelationshipEdgeInput,
  DecayEntityType,
  DecayState,
  RawBlobPointer,
  RelationshipEdge,
  RelationshipEntityType,
  SearchContextInput,
  SearchResult,
  UpsertDecayStateInput,
} from "./types.js";
import {
  normalizeConversationId,
  normalizeCreatedAt,
  normalizeCreatedAtTurn,
  normalizeMediaType,
  normalizeRaw,
  normalizeRelationshipEntityType,
  normalizeSummary,
} from "./validation.js";

export async function createContextStore(
  options: CreateContextStoreOptions,
): Promise<ContextStore> {
  return new SqliteContextStore(options);
}

class SqliteContextStore implements ContextStore {
  private readonly blobDir: string;
  private readonly clock: () => Date | string;
  private readonly db: BetterSqlite3.Database;
  private isClosed = false;

  constructor(options: CreateContextStoreOptions) {
    this.blobDir = path.resolve(options.blobDir);
    this.clock = options.clock ?? (() => new Date());

    const sqlitePath = path.resolve(options.sqlitePath);
    mkdirSync(path.dirname(sqlitePath), { recursive: true });
    mkdirSync(this.blobDir, { recursive: true });

    this.db = new Database(sqlitePath);
    this.configureDatabase();
    createSchema(this.db);
  }

  async createContextSource(
    input: CreateContextSourceInput,
  ): Promise<ContextSource> {
    this.assertOpen();

    const conversationId = normalizeConversationId(input.conversationId);
    const summary = normalizeSummary(input.summary);
    const createdAtTurn = normalizeCreatedAtTurn(input.createdAtTurn);
    const createdAt = normalizeCreatedAt(input.createdAt ?? this.clock());
    const sourceId = randomUUID();

    const createTransaction = this.db.transaction(() => {
      const rawPointerId =
        input.raw === undefined
          ? null
          : this.getOrCreateRawBlob(
              normalizeRaw(input.raw),
              normalizeMediaType(input.mediaType, input.raw),
              createdAt,
            ).rawPointerId;

      this.db
        .prepare(
          `INSERT INTO context_sources (
            source_id,
            conversation_id,
            summary,
            raw_pointer_id,
            created_at_turn,
            created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sourceId,
          conversationId,
          summary,
          rawPointerId,
          createdAtTurn,
          createdAt,
        );

      return rawPointerId;
    });

    try {
      const rawPointerId = createTransaction.immediate();

      return {
        sourceId,
        conversationId,
        summary,
        rawPointerId,
        createdAtTurn,
        createdAt,
      };
    } catch (error) {
      throw normalizeSqliteError(error);
    }
  }

  async getContextSource(sourceId: string): Promise<ContextSource | undefined> {
    this.assertOpen();

    const row = this.db
      .prepare<[string], ContextSourceRow>(
        `SELECT
          source_id,
          conversation_id,
          summary,
          raw_pointer_id,
          created_at_turn,
          created_at
        FROM context_sources
        WHERE source_id = ?`,
      )
      .get(sourceId);

    return row ? mapContextSourceRow(row) : undefined;
  }

  async listConversationContextSources(
    conversationId: string,
  ): Promise<ContextSource[]> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);
    const rows = this.db
      .prepare<[string], ContextSourceRow>(
        `SELECT
          source_id,
          conversation_id,
          summary,
          raw_pointer_id,
          created_at_turn,
          created_at
        FROM context_sources
        WHERE conversation_id = ?
        ORDER BY created_at_turn ASC, source_id ASC`,
      )
      .all(normalizedConversationId);

    return rows.map(mapContextSourceRow);
  }

  async updateContextSourceSummary(
    sourceId: string,
    summary: string,
  ): Promise<ContextSource> {
    this.assertOpen();

    const normalizedSummary = normalizeSummary(summary);

    try {
      const result = this.db
        .prepare(`UPDATE context_sources SET summary = ? WHERE source_id = ?`)
        .run(normalizedSummary, sourceId);

      if (result.changes === 0) {
        throw new Error(`Context source ${sourceId} does not exist`);
      }
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    const updated = await this.getContextSource(sourceId);
    if (!updated) {
      throw new Error(`Context source ${sourceId} does not exist`);
    }

    return updated;
  }

  async createContextBlock(
    input: CreateContextBlockInput,
  ): Promise<ContextBlock> {
    this.assertOpen();

    const conversationId = normalizeConversationId(input.conversationId);
    const summary = normalizeSummary(input.summary);
    const createdAtTurn = normalizeCreatedAtTurn(input.createdAtTurn);
    const createdAt = normalizeCreatedAt(input.createdAt ?? this.clock());
    const blockId = randomUUID();

    const createTransaction = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO context_blocks (
            block_id,
            conversation_id,
            summary,
            created_at_turn,
            created_at
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(blockId, conversationId, summary, createdAtTurn, createdAt);

      const insertEdge = this.db.prepare(
        `INSERT INTO block_source_edges (block_id, source_id) VALUES (?, ?)`,
      );

      for (const sourceId of input.sourceIds) {
        insertEdge.run(blockId, sourceId);
      }
    });

    try {
      createTransaction.immediate();
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    return {
      blockId,
      conversationId,
      summary,
      createdAtTurn,
      createdAt,
    };
  }

  async getContextBlock(blockId: string): Promise<ContextBlock | undefined> {
    this.assertOpen();

    const row = this.db
      .prepare<[string], ContextBlockRow>(
        `SELECT
          block_id,
          conversation_id,
          summary,
          created_at_turn,
          created_at
        FROM context_blocks
        WHERE block_id = ?`,
      )
      .get(blockId);

    return row ? mapContextBlockRow(row) : undefined;
  }

  async listConversationContextBlocks(
    conversationId: string,
  ): Promise<ContextBlock[]> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);
    const rows = this.db
      .prepare<[string], ContextBlockRow>(
        `SELECT
          block_id,
          conversation_id,
          summary,
          created_at_turn,
          created_at
        FROM context_blocks
        WHERE conversation_id = ?
        ORDER BY created_at_turn ASC, block_id ASC`,
      )
      .all(normalizedConversationId);

    return rows.map(mapContextBlockRow);
  }

  async updateContextBlockSummary(
    blockId: string,
    summary: string,
  ): Promise<ContextBlock> {
    this.assertOpen();

    const normalizedSummary = normalizeSummary(summary);

    try {
      const result = this.db
        .prepare(`UPDATE context_blocks SET summary = ? WHERE block_id = ?`)
        .run(normalizedSummary, blockId);

      if (result.changes === 0) {
        throw new Error(`Context block ${blockId} does not exist`);
      }
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    const updated = await this.getContextBlock(blockId);
    if (!updated) {
      throw new Error(`Context block ${blockId} does not exist`);
    }

    return updated;
  }

  async addBlockSourceEdges(
    blockId: string,
    sourceIds: string[],
  ): Promise<void> {
    this.assertOpen();

    const insertEdge = this.db.prepare(
      `INSERT OR IGNORE INTO block_source_edges (block_id, source_id) VALUES (?, ?)`,
    );

    const insertTransaction = this.db.transaction(() => {
      for (const sourceId of sourceIds) {
        insertEdge.run(blockId, sourceId);
      }
    });

    try {
      insertTransaction.immediate();
    } catch (error) {
      throw normalizeSqliteError(error);
    }
  }

  async listBlockSourceEdges(blockId: string): Promise<BlockSourceEdge[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<[string], BlockSourceEdgeRow>(
        `SELECT block_id, source_id
        FROM block_source_edges
        WHERE block_id = ?
        ORDER BY source_id ASC`,
      )
      .all(blockId);

    return rows.map(mapBlockSourceEdgeRow);
  }

  async listSourceBlockEdges(sourceId: string): Promise<BlockSourceEdge[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<[string], BlockSourceEdgeRow>(
        `SELECT block_id, source_id
        FROM block_source_edges
        WHERE source_id = ?
        ORDER BY block_id ASC`,
      )
      .all(sourceId);

    return rows.map(mapBlockSourceEdgeRow);
  }

  async createRelationshipEdge(
    input: CreateRelationshipEdgeInput,
  ): Promise<RelationshipEdge> {
    this.assertOpen();

    const conversationId = normalizeConversationId(input.conversationId);
    const reason = normalizeSummary(input.reason);
    const createdAt = normalizeCreatedAt(input.createdAt ?? this.clock());
    const relationshipId = randomUUID();

    try {
      this.db
        .prepare(
          `INSERT INTO relationship_edges (
            relationship_id,
            conversation_id,
            from_type,
            from_id,
            to_type,
            to_id,
            relationship_type,
            reason,
            created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          relationshipId,
          conversationId,
          input.fromType,
          input.fromId,
          input.toType,
          input.toId,
          input.relationshipType,
          reason,
          createdAt,
        );
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    return {
      relationshipId,
      conversationId,
      fromType: input.fromType,
      fromId: input.fromId,
      toType: input.toType,
      toId: input.toId,
      relationshipType: input.relationshipType,
      reason,
      createdAt,
    };
  }

  async listConversationRelationshipEdges(
    conversationId: string,
  ): Promise<RelationshipEdge[]> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);
    const rows = this.db
      .prepare<[string], RelationshipEdgeRow>(
        `SELECT
          relationship_id,
          conversation_id,
          from_type,
          from_id,
          to_type,
          to_id,
          relationship_type,
          reason,
          created_at
        FROM relationship_edges
        WHERE conversation_id = ?
        ORDER BY created_at ASC, relationship_id ASC`,
      )
      .all(normalizedConversationId);

    return rows.map(mapRelationshipEdgeRow);
  }

  async listEntityRelationshipEdges(
    entityType: RelationshipEntityType,
    entityId: string,
  ): Promise<RelationshipEdge[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<[string, string, string, string], RelationshipEdgeRow>(
        `SELECT
          relationship_id,
          conversation_id,
          from_type,
          from_id,
          to_type,
          to_id,
          relationship_type,
          reason,
          created_at
        FROM relationship_edges
        WHERE (from_type = ? AND from_id = ?)
          OR (to_type = ? AND to_id = ?)
        ORDER BY created_at ASC, relationship_id ASC`,
      )
      .all(entityType, entityId, entityType, entityId);

    return rows.map(mapRelationshipEdgeRow);
  }

  async upsertDecayState(input: UpsertDecayStateInput): Promise<DecayState> {
    this.assertOpen();

    const conversationId = normalizeConversationId(input.conversationId);
    const updatedAt = normalizeCreatedAt(input.updatedAt ?? this.clock());
    const turnsSinceExpansion = input.turnsSinceExpansion ?? null;
    const turnsSinceFetch = input.turnsSinceFetch ?? null;

    try {
      this.db
        .prepare(
          `INSERT INTO decay_state (
            conversation_id,
            entity_type,
            entity_id,
            state,
            turns_since_expansion,
            turns_since_fetch,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (conversation_id, entity_type, entity_id) DO UPDATE SET
            state = excluded.state,
            turns_since_expansion = excluded.turns_since_expansion,
            turns_since_fetch = excluded.turns_since_fetch,
            updated_at = excluded.updated_at`,
        )
        .run(
          conversationId,
          input.entityType,
          input.entityId,
          input.state,
          turnsSinceExpansion,
          turnsSinceFetch,
          updatedAt,
        );
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    return {
      conversationId,
      entityType: input.entityType,
      entityId: input.entityId,
      state: input.state,
      turnsSinceExpansion,
      turnsSinceFetch,
      updatedAt,
    };
  }

  async getDecayState(
    conversationId: string,
    entityType: DecayEntityType,
    entityId: string,
  ): Promise<DecayState | undefined> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);
    const row = this.db
      .prepare<[string, string, string], DecayStateRow>(
        `SELECT
          conversation_id,
          entity_type,
          entity_id,
          state,
          turns_since_expansion,
          turns_since_fetch,
          updated_at
        FROM decay_state
        WHERE conversation_id = ? AND entity_type = ? AND entity_id = ?`,
      )
      .get(normalizedConversationId, entityType, entityId);

    return row ? mapDecayStateRow(row) : undefined;
  }

  async listConversationDecayState(
    conversationId: string,
  ): Promise<DecayState[]> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);
    const rows = this.db
      .prepare<[string], DecayStateRow>(
        `SELECT
          conversation_id,
          entity_type,
          entity_id,
          state,
          turns_since_expansion,
          turns_since_fetch,
          updated_at
        FROM decay_state
        WHERE conversation_id = ?
        ORDER BY entity_type ASC, entity_id ASC`,
      )
      .all(normalizedConversationId);

    return rows.map(mapDecayStateRow);
  }

  async deleteDecayState(
    conversationId: string,
    entityType: DecayEntityType,
    entityId: string,
  ): Promise<void> {
    this.assertOpen();

    const normalizedConversationId = normalizeConversationId(conversationId);

    this.db
      .prepare(
        `DELETE FROM decay_state
        WHERE conversation_id = ? AND entity_type = ? AND entity_id = ?`,
      )
      .run(normalizedConversationId, entityType, entityId);
  }

  async searchContext(input: SearchContextInput): Promise<SearchResult[]> {
    this.assertOpen();

    const conversationId = normalizeConversationId(input.conversationId);
    const query = input.query.trim();
    if (query.length === 0) {
      return [];
    }

    const limit =
      input.limit !== undefined && Number.isFinite(input.limit)
        ? Math.max(1, Math.floor(input.limit))
        : 20;

    const matchQuery = buildFtsMatchQuery(query);
    if (matchQuery === "") {
      return [];
    }

    type SearchRow = {
      entity_type: string;
      entity_id: string;
      summary: string;
      score: number;
    };

    let rows: SearchRow[];
    try {
      rows = this.db
        .prepare<[string, string, number], SearchRow>(
          `SELECT entity_type, entity_id, summary, bm25(context_search) AS score
          FROM context_search
          WHERE conversation_id = ? AND context_search MATCH ?
          ORDER BY score ASC
          LIMIT ?`,
        )
        .all(conversationId, matchQuery, limit);
    } catch (error) {
      throw normalizeSqliteError(error);
    }

    return rows.map((row) => ({
      entityType: normalizeRelationshipEntityType(row.entity_type),
      entityId: row.entity_id,
      summary: row.summary,
      // bm25() returns lower-is-better; expose higher-is-better instead so
      // callers (and a future EmbeddingProvider-backed implementation using
      // cosine similarity, which is also higher-is-better) share one sign
      // convention.
      score: -row.score,
    }));
  }

  async readSourceRaw(sourceId: string): Promise<Uint8Array | undefined> {
    this.assertOpen();

    const source = await this.getContextSource(sourceId);
    if (!source || source.rawPointerId === null) {
      return undefined;
    }

    const rawPointer = this.getRawBlobById(source.rawPointerId);
    if (!rawPointer) {
      throw new Error(
        `Context source ${sourceId} has missing raw pointer ${source.rawPointerId}`,
      );
    }

    return this.readAndVerifyBlob(rawPointer);
  }

  async close(): Promise<void> {
    if (!this.isClosed) {
      this.db.close();
      this.isClosed = true;
    }
  }

  private configureDatabase(): void {
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
  }

  private getOrCreateRawBlob(
    raw: Buffer,
    mediaType: string,
    createdAt: string,
  ): RawBlobPointer {
    const sha256 = hashBytes(raw);
    const byteLength = raw.byteLength;
    const existing = this.db
      .prepare<[string, number, string], RawBlobRow>(
        `SELECT
          raw_pointer_id,
          sha256,
          byte_length,
          media_type,
          storage_kind,
          storage_path
        FROM raw_blobs
        WHERE sha256 = ? AND byte_length = ? AND media_type = ?`,
      )
      .get(sha256, byteLength, mediaType);

    if (existing) {
      const pointer = mapRawBlobRow(existing);
      this.readAndVerifyBlob(pointer);
      return pointer;
    }

    const storagePath = sha256;
    this.writeNewBlob(raw, storagePath, sha256, byteLength);

    const rawPointerId = randomUUID();
    this.db
      .prepare(
        `INSERT INTO raw_blobs (
          raw_pointer_id,
          sha256,
          byte_length,
          media_type,
          storage_kind,
          storage_path,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rawPointerId,
        sha256,
        byteLength,
        mediaType,
        "file",
        storagePath,
        createdAt,
      );

    return {
      rawPointerId,
      sha256,
      byteLength,
      mediaType,
      storageKind: "file",
      storagePath,
    };
  }

  private getRawBlobById(rawPointerId: string): RawBlobPointer | undefined {
    const row = this.db
      .prepare<[string], RawBlobRow>(
        `SELECT
          raw_pointer_id,
          sha256,
          byte_length,
          media_type,
          storage_kind,
          storage_path
        FROM raw_blobs
        WHERE raw_pointer_id = ?`,
      )
      .get(rawPointerId);

    return row ? mapRawBlobRow(row) : undefined;
  }

  private readAndVerifyBlob(pointer: RawBlobPointer): Uint8Array {
    if (pointer.storageKind !== "file") {
      throw new Error(
        `Unsupported raw blob storage kind ${pointer.storageKind} for raw pointer ${pointer.rawPointerId}`,
      );
    }

    const blobPath = this.resolveBlobPath(pointer.storagePath);
    const bytes = readBlobFile(blobPath, pointer.rawPointerId);

    if (bytes.byteLength !== pointer.byteLength) {
      throw new Error(
        `Raw blob byte length mismatch for raw pointer ${pointer.rawPointerId}`,
      );
    }

    const actualSha = hashBytes(bytes);
    if (actualSha !== pointer.sha256) {
      throw new Error(
        `Raw blob SHA mismatch for raw pointer ${pointer.rawPointerId}`,
      );
    }

    return bytes;
  }

  private writeNewBlob(
    raw: Buffer,
    storagePath: string,
    expectedSha: string,
    expectedByteLength: number,
  ): void {
    const blobPath = this.resolveBlobPath(storagePath);

    try {
      writeFileSync(blobPath, raw, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") {
        verifyExistingBlob(
          blobPath,
          storagePath,
          expectedSha,
          expectedByteLength,
        );
        return;
      }

      throw error;
    }
  }

  private resolveBlobPath(storagePath: string): string {
    const resolved = path.resolve(this.blobDir, storagePath);
    const relative = path.relative(this.blobDir, resolved);

    if (
      relative === "" ||
      relative.startsWith("..") ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Unsafe raw blob storage path: ${storagePath}`);
    }

    return resolved;
  }

  private assertOpen(): void {
    if (this.isClosed) {
      throw new Error("Context store is closed");
    }
  }
}

/**
 * Turns free-text user input into a safe FTS5 MATCH query: each token is
 * treated as a quoted literal (so punctuation/FTS5 operator characters in
 * the query can't be misparsed as query syntax) and tokens are ANDed
 * together, which keeps `search_context` predictable for callers passing
 * arbitrary model-generated search strings.
 */
function buildFtsMatchQuery(query: string): string {
  const tokens = query
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    return "";
  }

  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" AND ");
}
