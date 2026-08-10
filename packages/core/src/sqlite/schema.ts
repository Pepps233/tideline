import type BetterSqlite3 from "better-sqlite3";

export function createSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS raw_blobs (
      raw_pointer_id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
      media_type TEXT NOT NULL CHECK (length(media_type) > 0),
      storage_kind TEXT NOT NULL CHECK (storage_kind = 'file'),
      storage_path TEXT NOT NULL CHECK (length(storage_path) > 0),
      created_at TEXT NOT NULL,
      UNIQUE (sha256, byte_length, media_type)
    );

    CREATE TABLE IF NOT EXISTS context_sources (
      source_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL CHECK (length(trim(conversation_id)) > 0),
      summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
      raw_pointer_id TEXT
        CHECK (raw_pointer_id IS NULL OR length(trim(raw_pointer_id)) > 0),
      created_at_turn INTEGER NOT NULL CHECK (created_at_turn > 0),
      created_at TEXT NOT NULL,
      FOREIGN KEY (raw_pointer_id)
        REFERENCES raw_blobs(raw_pointer_id)
        ON UPDATE RESTRICT
        ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS context_sources_conversation_order_idx
      ON context_sources(conversation_id, created_at_turn);

    CREATE INDEX IF NOT EXISTS context_sources_raw_pointer_idx
      ON context_sources(raw_pointer_id);

    CREATE TABLE IF NOT EXISTS context_blocks (
      block_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL CHECK (length(trim(conversation_id)) > 0),
      summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
      created_at_turn INTEGER NOT NULL CHECK (created_at_turn > 0),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS context_blocks_conversation_order_idx
      ON context_blocks(conversation_id, created_at_turn);

    CREATE TABLE IF NOT EXISTS block_source_edges (
      block_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      PRIMARY KEY (block_id, source_id),
      FOREIGN KEY (block_id)
        REFERENCES context_blocks(block_id)
        ON UPDATE RESTRICT
        ON DELETE RESTRICT,
      FOREIGN KEY (source_id)
        REFERENCES context_sources(source_id)
        ON UPDATE RESTRICT
        ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS block_source_edges_source_idx
      ON block_source_edges(source_id);

    CREATE TABLE IF NOT EXISTS relationship_edges (
      relationship_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL CHECK (length(trim(conversation_id)) > 0),
      from_type TEXT NOT NULL CHECK (from_type IN ('source', 'block')),
      from_id TEXT NOT NULL CHECK (length(trim(from_id)) > 0),
      to_type TEXT NOT NULL CHECK (to_type IN ('source', 'block')),
      to_id TEXT NOT NULL CHECK (length(trim(to_id)) > 0),
      relationship_type TEXT NOT NULL CHECK (
        relationship_type IN (
          'derived_from',
          'same_topic_as',
          'refines',
          'supersedes',
          'resolved_by'
        )
      ),
      reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
      created_at TEXT NOT NULL,
      UNIQUE (
        conversation_id,
        relationship_type,
        from_type,
        from_id,
        to_type,
        to_id
      )
    );

    CREATE INDEX IF NOT EXISTS relationship_edges_from_idx
      ON relationship_edges(conversation_id, from_type, from_id, relationship_type);

    CREATE INDEX IF NOT EXISTS relationship_edges_to_idx
      ON relationship_edges(to_type, to_id, relationship_type);

    CREATE TABLE IF NOT EXISTS decay_state (
      conversation_id TEXT NOT NULL CHECK (length(trim(conversation_id)) > 0),
      entity_type TEXT NOT NULL CHECK (entity_type IN ('source', 'block')),
      entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
      state TEXT NOT NULL
        CHECK (state IN ('collapsed', 'expanded', 'searched')),
      turns_since_expansion INTEGER
        CHECK (turns_since_expansion IS NULL OR turns_since_expansion >= 0),
      turns_since_fetch INTEGER
        CHECK (turns_since_fetch IS NULL OR turns_since_fetch >= 0),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (conversation_id, entity_type, entity_id)
    );

    CREATE INDEX IF NOT EXISTS decay_state_conversation_idx
      ON decay_state(conversation_id, state);

    -- Lexical search index over context_sources/context_blocks summaries.
    -- This is a standalone (not "external content") FTS5 table: rows are
    -- copied in via triggers rather than looked up by rowid, because the
    -- searchable entities span two base tables with text primary keys
    -- (source_id / block_id), which external-content FTS5 does not support
    -- directly. entity_type/entity_id are UNINDEXED (stored, not tokenized)
    -- so search_context can map matches back to a source or block and
    -- filter by conversation.
    CREATE VIRTUAL TABLE IF NOT EXISTS context_search USING fts5(
      conversation_id UNINDEXED,
      entity_type UNINDEXED,
      entity_id UNINDEXED,
      summary
    );

    CREATE TRIGGER IF NOT EXISTS context_sources_search_ai
    AFTER INSERT ON context_sources
    BEGIN
      INSERT INTO context_search (conversation_id, entity_type, entity_id, summary)
      VALUES (new.conversation_id, 'source', new.source_id, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS context_sources_search_au
    AFTER UPDATE OF summary ON context_sources
    BEGIN
      DELETE FROM context_search
        WHERE entity_type = 'source' AND entity_id = old.source_id;
      INSERT INTO context_search (conversation_id, entity_type, entity_id, summary)
      VALUES (new.conversation_id, 'source', new.source_id, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS context_sources_search_ad
    AFTER DELETE ON context_sources
    BEGIN
      DELETE FROM context_search
        WHERE entity_type = 'source' AND entity_id = old.source_id;
    END;

    CREATE TRIGGER IF NOT EXISTS context_blocks_search_ai
    AFTER INSERT ON context_blocks
    BEGIN
      INSERT INTO context_search (conversation_id, entity_type, entity_id, summary)
      VALUES (new.conversation_id, 'block', new.block_id, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS context_blocks_search_au
    AFTER UPDATE OF summary ON context_blocks
    BEGIN
      DELETE FROM context_search
        WHERE entity_type = 'block' AND entity_id = old.block_id;
      INSERT INTO context_search (conversation_id, entity_type, entity_id, summary)
      VALUES (new.conversation_id, 'block', new.block_id, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS context_blocks_search_ad
    AFTER DELETE ON context_blocks
    BEGIN
      DELETE FROM context_search
        WHERE entity_type = 'block' AND entity_id = old.block_id;
    END;
  `);
}
