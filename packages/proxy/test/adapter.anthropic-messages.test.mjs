import assert from "node:assert/strict";
import test from "node:test";

import {
  parseAnthropicMessagesRequest,
  parseAnthropicMessagesResponse,
  serializeAnthropicMessagesRequest,
  serializeAnthropicMessagesResponse,
} from "../dist/adapters/anthropic-messages.js";

test("anthropic adapter: single-turn request round-trips losslessly", () => {
  const body = {
    model: "claude-opus-4",
    max_tokens: 1024,
    temperature: 0.5,
    system: "You are a helpful assistant.",
    messages: [{ role: "user", content: "Hello there" }],
    stream: false,
  };

  const internal = parseAnthropicMessagesRequest(body);
  const serialized = serializeAnthropicMessagesRequest(internal);

  assert.equal(serialized.model, "claude-opus-4");
  assert.equal(serialized.max_tokens, 1024);
  assert.equal(serialized.temperature, 0.5);
  assert.equal(serialized.system, "You are a helpful assistant.");
  assert.equal(serialized.stream, false);
  assert.deepEqual(serialized.messages, [
    { role: "user", content: [{ type: "text", text: "Hello there" }] },
  ]);
});

test("anthropic adapter: multi-turn request with tool_use/tool_result round-trips losslessly", () => {
  const body = {
    model: "claude-opus-4",
    max_tokens: 2048,
    system: [{ type: "text", text: "System prompt block" }],
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "What's the weather in Boston?" }],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Let me check." },
          {
            type: "tool_use",
            id: "toolu_01",
            name: "get_weather",
            input: { city: "Boston" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_01",
            content: "72F and sunny",
          },
        ],
      },
    ],
    tools: [
      {
        name: "get_weather",
        description: "Gets the weather for a city.",
        input_schema: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
    ],
    stream: true,
  };

  const internal = parseAnthropicMessagesRequest(body);

  assert.equal(internal.turns.length, 3);
  assert.equal(internal.stream, true);
  assert.equal(internal.tools.length, 1);
  assert.equal(internal.tools[0].name, "get_weather");

  const toolUseTurn = internal.turns[1];
  assert.equal(toolUseTurn.role, "assistant");
  assert.equal(toolUseTurn.content[0].type, "text");
  assert.equal(toolUseTurn.content[1].type, "tool_use");
  assert.equal(toolUseTurn.content[1].name, "get_weather");
  assert.deepEqual(toolUseTurn.content[1].input, { city: "Boston" });

  const toolResultTurn = internal.turns[2];
  assert.equal(toolResultTurn.content[0].type, "tool_result");
  assert.equal(toolResultTurn.content[0].toolUseId, "toolu_01");
  assert.equal(toolResultTurn.content[0].content, "72F and sunny");

  const serialized = serializeAnthropicMessagesRequest(internal);

  assert.deepEqual(serialized, body);
});

test("anthropic adapter: unknown content block types are preserved opaquely", () => {
  const body = {
    model: "claude-opus-4",
    max_tokens: 100,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AAAA" },
          },
        ],
      },
    ],
    stream: false,
  };

  const internal = parseAnthropicMessagesRequest(body);
  assert.equal(internal.turns[0].content[0].type, "opaque");

  const serialized = serializeAnthropicMessagesRequest(internal);
  assert.deepEqual(serialized, body);
});

test("anthropic adapter: response with text + tool_use round-trips", () => {
  const responseBody = {
    id: "msg_123",
    type: "message",
    role: "assistant",
    model: "claude-opus-4",
    content: [
      { type: "text", text: "Sure, checking now." },
      {
        type: "tool_use",
        id: "toolu_02",
        name: "search_context",
        input: { query: "rate limiting" },
      },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 20 },
  };

  const internal = parseAnthropicMessagesResponse(responseBody);
  assert.equal(internal.content.length, 2);
  assert.equal(internal.content[1].name, "search_context");

  const serialized = serializeAnthropicMessagesResponse(internal);
  assert.deepEqual(serialized, responseBody);
});

test("anthropic adapter: proxy-rewritten messages/tools serialize correctly", () => {
  const body = {
    model: "claude-opus-4",
    max_tokens: 1024,
    messages: [{ role: "user", content: "hi" }],
    stream: false,
  };

  const internal = parseAnthropicMessagesRequest(body);

  // Simulate the proxy replacing turns with a rendered compacted
  // preamble + the live turn, and injecting an extra tool.
  const rewritten = {
    ...internal,
    turns: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "[context source src_1 | collapsed] summary text",
          },
        ],
      },
      internal.turns[0],
    ],
    tools: [
      ...internal.tools,
      {
        name: "search_context",
        description: "Search prior context.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      },
    ],
  };

  const serialized = serializeAnthropicMessagesRequest(rewritten);

  assert.equal(serialized.messages.length, 2);
  assert.match(serialized.messages[0].content[0].text, /context source/);
  assert.deepEqual(serialized.messages[1], {
    role: "user",
    content: [{ type: "text", text: "hi" }],
  });
  assert.equal(serialized.tools.length, 1);
  assert.equal(serialized.tools[0].name, "search_context");
  assert.deepEqual(serialized.tools[0].input_schema, {
    type: "object",
    properties: { query: { type: "string" } },
  });
});
