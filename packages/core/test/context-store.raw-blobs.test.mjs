import assert from "node:assert/strict";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";

import {
  createIsolatedStore,
  getBlobPath,
  getRawBlobRow,
  openSqlite,
  sha256,
} from "./helpers/context-store.mjs";

test("writes SHA-addressed raw blobs and reuses duplicate content", async (t) => {
  const { blobDir, sqlitePath, store } = await createIsolatedStore(t);
  const raw = "same source payload";
  const mediaType = "text/plain; charset=utf-8";
  const expectedSha = sha256(Buffer.from(raw));

  const first = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "first source",
    raw,
    mediaType,
    createdAtTurn: 1,
  });
  const second = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "second source",
    raw: Buffer.from(raw),
    mediaType,
    createdAtTurn: 2,
  });

  assert.equal(second.rawPointerId, first.rawPointerId);

  const rawBlob = getRawBlobRow(sqlitePath, first.rawPointerId);
  assert.equal(rawBlob.raw_pointer_id, first.rawPointerId);
  assert.equal(rawBlob.sha256, expectedSha);
  assert.equal(rawBlob.byte_length, Buffer.byteLength(raw));
  assert.equal(rawBlob.media_type, mediaType);

  const db = openSqlite(sqlitePath);

  try {
    const { count } = db
      .prepare("SELECT COUNT(*) AS count FROM raw_blobs")
      .get();
    assert.equal(count, 1);
  } finally {
    db.close();
  }

  const blobBytes = await readFile(getBlobPath(blobDir, rawBlob));
  assert.equal(sha256(blobBytes), expectedSha);
});

test("keeps separate raw pointers for different media types", async (t) => {
  const { sqlitePath, store } = await createIsolatedStore(t);
  const raw = "same bytes with different meanings";

  const textSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "text source",
    raw,
    mediaType: "text/plain; charset=utf-8",
    createdAtTurn: 1,
  });
  const binarySource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "binary source",
    raw,
    mediaType: "application/octet-stream",
    createdAtTurn: 2,
  });

  assert.notEqual(binarySource.rawPointerId, textSource.rawPointerId);

  const textBlob = getRawBlobRow(sqlitePath, textSource.rawPointerId);
  const binaryBlob = getRawBlobRow(sqlitePath, binarySource.rawPointerId);

  assert.equal(textBlob.media_type, "text/plain; charset=utf-8");
  assert.equal(binaryBlob.media_type, "application/octet-stream");
  assert.equal(binaryBlob.storage_path, textBlob.storage_path);
});

test("reads text and binary raw content through stored sources", async (t) => {
  const { store } = await createIsolatedStore(t);
  const textSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "hello source",
    raw: "hello model",
    createdAtTurn: 1,
  });
  const binary = Uint8Array.from([0, 1, 2, 250, 255]);
  const binarySource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "binary source",
    raw: binary,
    mediaType: "application/octet-stream",
    createdAtTurn: 2,
  });

  const storedText = await store.readSourceRaw(textSource.sourceId);
  const storedBinary = await store.readSourceRaw(binarySource.sourceId);

  assert.equal(Buffer.from(storedText).toString("utf8"), "hello model");
  assert.deepEqual(Buffer.from(storedBinary), Buffer.from(binary));
});

test("returns undefined raw content for sources with no raw payload", async (t) => {
  const { store } = await createIsolatedStore(t);
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "summary-only source",
    createdAtTurn: 1,
  });

  const raw = await store.readSourceRaw(source.sourceId);

  assert.equal(raw, undefined);
});

test("refuses to reuse a blob file whose contents no longer match its address", async (t) => {
  const { blobDir, sqlitePath, store } = await createIsolatedStore(t);
  const original = "uncorrupted source payload";
  const source = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "original source",
    raw: original,
    createdAtTurn: 1,
  });
  const rawBlob = getRawBlobRow(sqlitePath, source.rawPointerId);
  const blobPath = getBlobPath(blobDir, rawBlob);

  await writeFile(blobPath, "corrupted source payload");

  await assert.rejects(
    async () =>
      await store.createContextSource({
        conversationId: "conversation-a",
        summary: "second source",
        raw: original,
        createdAtTurn: 2,
      }),
    /sha|checksum|corrupt|mismatch/i,
  );
});

test("reports missing and unreadable blob files clearly", async (t) => {
  const { blobDir, sqlitePath, store } = await createIsolatedStore(t);
  const missingSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "missing blob source",
    raw: "missing blob",
    createdAtTurn: 1,
  });
  const unreadableSource = await store.createContextSource({
    conversationId: "conversation-a",
    summary: "unreadable blob source",
    raw: "unreadable blob",
    createdAtTurn: 2,
  });

  const missingBlob = getRawBlobRow(sqlitePath, missingSource.rawPointerId);
  const unreadableBlob = getRawBlobRow(
    sqlitePath,
    unreadableSource.rawPointerId,
  );
  const missingPath = getBlobPath(blobDir, missingBlob);
  const unreadablePath = getBlobPath(blobDir, unreadableBlob);

  await rm(missingPath);
  await chmod(unreadablePath, 0o000);
  t.after(async () => {
    await chmod(unreadablePath, 0o600).catch(() => {});
  });

  await assert.rejects(
    async () => await store.readSourceRaw(missingSource.sourceId),
    /missing|not found|ENOENT/i,
  );
  await assert.rejects(
    async () => await store.readSourceRaw(unreadableSource.sourceId),
    /unreadable|permission|EACCES/i,
  );
});
