import assert from "node:assert/strict";
import test from "node:test";

import {
  createIsolatedStore,
  startMockUpstream,
  startProxyServer,
  sendJson,
  sendSse,
} from "./helpers/harness.mjs";
import { synthesizeAnthropicStream } from "../dist/adapters/anthropic-stream.js";

test("proxy rewrites outgoing request: injects 4 tools, replaces raw history with rendered context", async (t) => {
  const store = await createIsolatedStore(t);

  let capturedBody;
  let capturedHeaders;
  const upstream = await startMockUpstream(t, ({ req, res, body }) => {
    capturedBody = body;
    capturedHeaders = req.headers;
    sendJson(res, 200, {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-4",
      content: [{ type: "text", text: "Hello! How can I help?" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 5 },
    });
  });

  const proxy = await startProxyServer(t, {
    store,
    anthropicUpstreamBaseUrl: upstream.url,
  });

  const requestBody = {
    model: "claude-opus-4",
    max_tokens: 512,
    messages: [{ role: "user", content: "Please review my huge diff." }],
    stream: false,
  };

  const res = await fetch(`${proxy.url}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": "sk-test-key-passthrough",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(requestBody),
  });

  assert.equal(res.status, 200);
  const responseJson = await res.json();
  assert.equal(responseJson.content[0].text, "Hello! How can I help?");

  // Auth passthrough: the client's original key reached upstream verbatim.
  assert.equal(capturedHeaders["x-api-key"], "sk-test-key-passthrough");

  // The 4 injected tools are present in the outgoing request.
  const toolNames = capturedBody.tools.map((t) => t.name);
  assert.ok(toolNames.includes("expand_source"));
  assert.ok(toolNames.includes("expand_block"));
  assert.ok(toolNames.includes("collapse"));
  assert.ok(toolNames.includes("search_context"));

  // Raw inbound history was replaced by the compacted rendering + live
  // turn, not sent through untouched (this is the first turn for a new
  // conversation, so there should be no compacted preamble yet — just
  // the live turn — but the mechanism is exercised by the second-turn
  // test below).
  assert.equal(
    capturedBody.messages[capturedBody.messages.length - 1].content[0].text,
    "Please review my huge diff.",
  );
});

test("proxy resolves an injected tool_use locally instead of forwarding it as a pending call", async (t) => {
  const store = await createIsolatedStore(t);

  let callCount = 0;
  const upstream = await startMockUpstream(t, ({ res, body }) => {
    callCount += 1;

    if (callCount === 1) {
      // First call: model decides to search_context instead of answering.
      sendJson(res, 200, {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-4",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "search_context",
            input: { query: "rate limiting" },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 5, output_tokens: 5 },
      });
      return;
    }

    // Second call: the tool_result for search_context should already
    // be spliced into the messages the proxy resent upstream, and no
    // pending tool_use should have been surfaced to any external
    // caller in between.
    const lastMessage = body.messages[body.messages.length - 1];
    assert.equal(lastMessage.role, "user");
    assert.equal(lastMessage.content[0].type, "tool_result");
    assert.equal(lastMessage.content[0].tool_use_id, "toolu_1");

    sendJson(res, 200, {
      id: "msg_2",
      type: "message",
      role: "assistant",
      model: "claude-opus-4",
      content: [{ type: "text", text: "Found nothing relevant yet." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 5 },
    });
  });

  const proxy = await startProxyServer(t, {
    store,
    anthropicUpstreamBaseUrl: upstream.url,
  });

  const res = await fetch(`${proxy.url}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "sk-test" },
    body: JSON.stringify({
      model: "claude-opus-4",
      max_tokens: 512,
      messages: [
        { role: "user", content: "Search for rate limiting discussion." },
      ],
      stream: false,
    }),
  });

  assert.equal(res.status, 200);
  const responseJson = await res.json();

  // The client only ever sees the FINAL resolved response — no
  // tool_use for our injected tool leaked through to it.
  assert.equal(callCount, 2);
  assert.equal(responseJson.content.length, 1);
  assert.equal(responseJson.content[0].type, "text");
  assert.equal(responseJson.content[0].text, "Found nothing relevant yet.");
  assert.ok(
    !responseJson.content.some((block) => block.type === "tool_use"),
    "no tool_use block should remain in the response sent to the client",
  );
});

test("proxy does not intercept real (non-injected) tool calls", async (t) => {
  const store = await createIsolatedStore(t);

  let callCount = 0;
  const upstream = await startMockUpstream(t, ({ res }) => {
    callCount += 1;
    sendJson(res, 200, {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-4",
      content: [
        {
          type: "tool_use",
          id: "toolu_real",
          name: "run_shell_command",
          input: { command: "ls" },
        },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 5, output_tokens: 5 },
    });
  });

  const proxy = await startProxyServer(t, {
    store,
    anthropicUpstreamBaseUrl: upstream.url,
  });

  const res = await fetch(`${proxy.url}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "sk-test" },
    body: JSON.stringify({
      model: "claude-opus-4",
      max_tokens: 512,
      messages: [{ role: "user", content: "List files." }],
      tools: [{ name: "run_shell_command", input_schema: { type: "object" } }],
      stream: false,
    }),
  });

  assert.equal(res.status, 200);
  const responseJson = await res.json();

  // A real tool call the harness owns must be surfaced to the client
  // as-is, with no extra upstream round trip attempted for it.
  assert.equal(callCount, 1);
  assert.equal(responseJson.content[0].type, "tool_use");
  assert.equal(responseJson.content[0].name, "run_shell_command");
});

test("proxy streaming passthrough preserves SSE framing for a simple non-intercepted round trip", async (t) => {
  const store = await createIsolatedStore(t);

  const upstream = await startMockUpstream(t, ({ res }) => {
    const sseText = synthesizeAnthropicStream({
      content: [{ type: "text", text: "Streamed hello!" }],
      extra: {
        id: "msg_stream_1",
        model: "claude-opus-4",
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 3 },
      },
    });
    sendSse(res, sseText);
  });

  const proxy = await startProxyServer(t, {
    store,
    anthropicUpstreamBaseUrl: upstream.url,
  });

  const res = await fetch(`${proxy.url}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "sk-test" },
    body: JSON.stringify({
      model: "claude-opus-4",
      max_tokens: 512,
      messages: [{ role: "user", content: "Say hi." }],
      stream: true,
    }),
  });

  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);

  const text = await res.text();

  assert.match(text, /event: message_start/);
  assert.match(text, /event: content_block_start/);
  assert.match(text, /event: message_stop/);
  assert.match(text, /Streamed hello!/);
});

test("second request on the same conversation sends compacted prior context instead of raw history", async (t) => {
  const store = await createIsolatedStore(t);

  let callCount = 0;
  let secondCallBody;
  const upstream = await startMockUpstream(t, ({ body, res }) => {
    callCount += 1;
    if (callCount === 2) {
      secondCallBody = body;
    }
    sendJson(res, 200, {
      id: `msg_${callCount}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-4",
      content: [{ type: "text", text: `response ${callCount}` }],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 5 },
    });
  });

  const proxy = await startProxyServer(t, {
    store,
    anthropicUpstreamBaseUrl: upstream.url,
  });

  const firstTurnText = "First turn establishing the conversation.";

  const send = (messages) =>
    fetch(`${proxy.url}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "sk-test" },
      body: JSON.stringify({
        model: "claude-opus-4",
        max_tokens: 512,
        messages,
        stream: false,
      }),
    });

  await send([{ role: "user", content: firstTurnText }]);

  // Second request resends the full transcript prefix, as real
  // clients do, plus a new user turn.
  await send([
    { role: "user", content: firstTurnText },
    { role: "assistant", content: "response 1" },
    { role: "user", content: "Second turn, a follow-up question." },
  ]);

  assert.equal(callCount, 2);
  // The outgoing message list must NOT be the raw 3-message history —
  // it should be the rendered compacted preamble (mentioning the first
  // turn's source) plus only the newest live turn.
  const messages = secondCallBody.messages;
  assert.ok(
    messages.length < 3,
    "raw history should have been compacted, not resent verbatim",
  );
  const lastMessageText = messages[messages.length - 1].content[0].text;
  assert.equal(lastMessageText, "Second turn, a follow-up question.");
});
