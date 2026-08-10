import type { DecayEntityState, RelationshipEntityType } from "./types.js";

const mediaTypeToken = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const mediaTypePattern = new RegExp(
  `^${mediaTypeToken}/${mediaTypeToken}(?: *; *${mediaTypeToken}=(?:${mediaTypeToken}|"[^"\\\\]*"))*$`,
);
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }

  return false;
}

export function normalizeRaw(raw: string | Uint8Array | ArrayBuffer): Buffer {
  if (typeof raw === "string") {
    return Buffer.from(raw, "utf8");
  }

  if (raw instanceof Uint8Array) {
    return Buffer.from(raw);
  }

  if (raw instanceof ArrayBuffer) {
    return Buffer.from(raw);
  }

  throw new Error("raw must be text or bytes");
}

export function normalizeMediaType(
  mediaType: string | undefined,
  raw: string | Uint8Array | ArrayBuffer,
): string {
  if (mediaType !== undefined) {
    const normalized = mediaType.trim();

    if (normalized.length === 0) {
      throw new Error("mediaType must not be empty");
    }

    if (hasControlCharacter(normalized) || !mediaTypePattern.test(normalized)) {
      throw new Error("mediaType must be a valid media type");
    }

    return normalized;
  }

  return typeof raw === "string"
    ? "text/plain; charset=utf-8"
    : "application/octet-stream";
}

export function normalizeConversationId(conversationId: string): string {
  if (
    typeof conversationId !== "string" ||
    conversationId.trim().length === 0
  ) {
    throw new Error("conversationId must be a non-empty string");
  }

  return conversationId;
}

export function normalizeSummary(summary: string): string {
  if (typeof summary !== "string" || summary.trim().length === 0) {
    throw new Error("summary must be a non-empty string");
  }

  return summary;
}

export function normalizeCreatedAtTurn(createdAtTurn: number): number {
  if (!Number.isInteger(createdAtTurn) || createdAtTurn <= 0) {
    throw new Error("createdAtTurn must be a positive integer");
  }

  return createdAtTurn;
}

export function normalizeCreatedAt(createdAt: Date | string): string {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);

  if (Number.isNaN(date.getTime())) {
    throw new Error("createdAt must be a valid date");
  }

  return date.toISOString();
}

export function normalizeRelationshipEntityType(
  entityType: string,
): RelationshipEntityType {
  if (entityType !== "source" && entityType !== "block") {
    throw new Error("entityType must be either source or block");
  }

  return entityType;
}

export function normalizeDecayEntityState(state: string): DecayEntityState {
  if (state !== "collapsed" && state !== "expanded" && state !== "searched") {
    throw new Error("state must be one of collapsed, expanded, searched");
  }

  return state;
}
