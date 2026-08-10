import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createContextStore } from "../dist/index.js";

const EXPECTED_TABLES = [
  "block_source_edges",
  "context_blocks",
  "context_sources",
  "decay_state",
  "raw_blobs",
  "relationship_edges",
];

async function withSchemaDb(t, run) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-schema-"));
  const sqlitePath = path.join(tempDir, "store.sqlite");
  const blobDir = path.join(tempDir, "blobs");

  // Instantiating the store runs createSchema() against a fresh database.
  const store = await createContextStore({ sqlitePath, blobDir });
  await store.close();

  const db = new DatabaseSync(sqlitePath);
  db.exec("PRAGMA foreign_keys = ON");

  t.after(async () => {
    db.close();
    await rm(tempDir, { force: true, recursive: true });
  });

  return run(db);
}

test("createSchema creates every expected table", async (t) => {
  await withSchemaDb(t, (db) => {
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
      )
      .all();
    const tableNames = rows.map((row) => row.name);

    for (const tableName of EXPECTED_TABLES) {
      assert.ok(
        tableNames.includes(tableName),
        `Expected table ${tableName} to exist, found: ${tableNames.join(", ")}`,
      );
    }
  });
});

test("createSchema is idempotent (safe to run twice)", async (t) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-schema-"));
  const sqlitePath = path.join(tempDir, "store.sqlite");
  const blobDir = path.join(tempDir, "blobs");

  t.after(async () => {
    await rm(tempDir, { force: true, recursive: true });
  });

  const first = await createContextStore({ sqlitePath, blobDir });
  await first.close();

  // Re-opening against the same file re-runs createSchema via the
  // constructor; this must not throw.
  const second = await createContextStore({ sqlitePath, blobDir });
  await second.close();
});

test("context_sources rejects an empty summary", async (t) => {
  await withSchemaDb(t, (db) => {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO context_sources (
            source_id, conversation_id, summary, raw_pointer_id,
            created_at_turn, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        "source-1",
        "conversation-a",
        "   ",
        null,
        1,
        "2026-01-01T00:00:00.000Z",
      );
    }, /CHECK constraint failed/);
  });
});

test("context_blocks rejects a non-positive created_at_turn", async (t) => {
  await withSchemaDb(t, (db) => {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO context_blocks (
            block_id, conversation_id, summary, created_at_turn, created_at
          ) VALUES (?, ?, ?, ?, ?)`,
      ).run(
        "block-1",
        "conversation-a",
        "summary",
        0,
        "2026-01-01T00:00:00.000Z",
      );
    }, /CHECK constraint failed/);
  });
});

test("relationship_edges rejects an unknown relationship_type", async (t) => {
  await withSchemaDb(t, (db) => {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO relationship_edges (
            relationship_id, conversation_id, from_type, from_id,
            to_type, to_id, relationship_type, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "rel-1",
        "conversation-a",
        "source",
        "source-1",
        "block",
        "block-1",
        "not_a_real_type",
        "because",
        "2026-01-01T00:00:00.000Z",
      );
    }, /CHECK constraint failed/);
  });
});

test("decay_state rejects an unknown state value", async (t) => {
  await withSchemaDb(t, (db) => {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO decay_state (
            conversation_id, entity_type, entity_id, state,
            turns_since_expansion, turns_since_fetch, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "conversation-a",
        "source",
        "source-1",
        "not_a_real_state",
        null,
        null,
        "2026-01-01T00:00:00.000Z",
      );
    }, /CHECK constraint failed/);
  });
});

test("block_source_edges enforces foreign keys to context_blocks and context_sources", async (t) => {
  await withSchemaDb(t, (db) => {
    assert.throws(() => {
      db.prepare(
        `INSERT INTO block_source_edges (block_id, source_id) VALUES (?, ?)`,
      ).run("missing-block", "missing-source");
    }, /FOREIGN KEY constraint failed/);
  });
});
