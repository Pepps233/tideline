import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createContextStore } from "../../dist/index.js";

export { createContextStore };

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function createIsolatedStore(t, options = {}) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-core-"));
  const sqlitePath = path.join(tempDir, "store.sqlite");
  const blobDir = path.join(tempDir, "blobs");
  const store = await createContextStore({
    sqlitePath,
    blobDir,
    ...options,
  });
  let isClosed = false;
  const closeStore = async () => {
    if (!isClosed) {
      isClosed = true;
      await store.close();
    }
  };

  t.after(async () => {
    await closeStore();
    await rm(tempDir, { force: true, recursive: true });
  });

  return { blobDir, closeStore, sqlitePath, store };
}

export function openSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath);
  db.exec("PRAGMA foreign_keys = ON");
  return withPlainObjectRows(db);
}

function withPlainObjectRows(db) {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== "prepare") {
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }

      return (sql) => withPlainObjectStatement(target.prepare(sql));
    },
  });
}

function withPlainObjectStatement(statement) {
  return new Proxy(statement, {
    get(target, property, receiver) {
      if (property === "all") {
        return (...params) => target.all(...params).map(toPlainObjectRow);
      }

      if (property === "get") {
        return (...params) => toPlainObjectRow(target.get(...params));
      }

      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function toPlainObjectRow(row) {
  if (!row || Array.isArray(row)) {
    return row;
  }

  return { ...row };
}

export function getRawBlobRow(sqlitePath, rawPointerId) {
  const db = openSqlite(sqlitePath);

  try {
    const rawBlob = db
      .prepare(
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

    assert.ok(rawBlob, `Expected raw blob ${rawPointerId}`);
    return rawBlob;
  } finally {
    db.close();
  }
}

export function getBlobPath(blobDir, rawBlobRow) {
  assert.equal(rawBlobRow.storage_kind, "file");
  assert.equal(path.basename(rawBlobRow.storage_path), rawBlobRow.sha256);
  return path.join(blobDir, rawBlobRow.storage_path);
}

export function assertContextSourceShape(source) {
  assert.equal(typeof source.sourceId, "string");
  assert.equal(typeof source.conversationId, "string");
  assert.equal(typeof source.summary, "string");
  assert.ok(
    source.rawPointerId === null || typeof source.rawPointerId === "string",
  );
  assert.equal(typeof source.createdAtTurn, "number");
  assert.equal(typeof source.createdAt, "string");
}
