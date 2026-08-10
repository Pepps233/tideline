import assert from "node:assert/strict";
import test from "node:test";

import { deriveConversationId } from "../dist/index.js";

function makeRequest(overrides = {}) {
  return {
    turns: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    tools: [],
    stream: false,
    extra: {},
    ...overrides,
  };
}

test("deriveConversationId is stable across repeated requests with the same first turn", () => {
  const a = deriveConversationId(makeRequest(), undefined);
  const b = deriveConversationId(makeRequest(), undefined);
  assert.equal(a, b);
});

test("deriveConversationId differs for different first turns", () => {
  const a = deriveConversationId(makeRequest(), undefined);
  const b = deriveConversationId(
    makeRequest({
      turns: [{ role: "user", content: [{ type: "text", text: "goodbye" }] }],
    }),
    undefined,
  );
  assert.notEqual(a, b);
});

test("deriveConversationId prefers an explicit header override", () => {
  const id = deriveConversationId(makeRequest(), "explicit-conversation-id");
  assert.equal(id, "explicit-conversation-id");
});

test("deriveConversationId is stable even as later turns are appended (multi-turn resend)", () => {
  const first = makeRequest();
  const second = makeRequest({
    turns: [
      ...first.turns,
      { role: "assistant", content: [{ type: "text", text: "hi back" }] },
      { role: "user", content: [{ type: "text", text: "another message" }] },
    ],
  });

  const idFirst = deriveConversationId(first, undefined);
  const idSecond = deriveConversationId(second, undefined);
  assert.equal(idFirst, idSecond);
});
