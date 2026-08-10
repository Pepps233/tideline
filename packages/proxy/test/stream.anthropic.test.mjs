import assert from "node:assert/strict";
import test from "node:test";

import {
  accumulateAnthropicStream,
  synthesizeAnthropicStream,
} from "../dist/adapters/anthropic-stream.js";
import { SseParser } from "../dist/sse.js";

function toParsedEvents(sseText) {
  const parser = new SseParser();
  return parser.push(sseText).map((evt) => ({
    event: evt.event,
    data: JSON.parse(evt.data),
  }));
}

test("anthropic stream: synthesize -> parse -> accumulate reconstructs text + tool_use content", () => {
  const response = {
    content: [
      { type: "text", text: "Let me check the weather." },
      {
        type: "tool_use",
        id: "toolu_01",
        name: "get_weather",
        input: { city: "Boston" },
      },
    ],
    extra: {
      id: "msg_abc",
      model: "claude-opus-4",
      stop_reason: "tool_use",
      usage: { input_tokens: 5, output_tokens: 15 },
    },
  };

  const sseText = synthesizeAnthropicStream(response);
  const events = toParsedEvents(sseText);

  assert.ok(events.some((e) => e.data.type === "message_start"));
  assert.ok(events.some((e) => e.data.type === "message_stop"));

  const accumulated = accumulateAnthropicStream(events);

  assert.equal(accumulated.content.length, 2);
  assert.equal(accumulated.content[0].type, "text");
  assert.equal(accumulated.content[0].text, "Let me check the weather.");
  assert.equal(accumulated.content[1].type, "tool_use");
  assert.equal(accumulated.content[1].name, "get_weather");
  assert.deepEqual(accumulated.content[1].input, { city: "Boston" });
  assert.equal(accumulated.extra.stop_reason, "tool_use");
  assert.equal(accumulated.extra.id, "msg_abc");
});

test("anthropic stream: accumulate handles incremental partial_json deltas across multiple events", () => {
  const events = [
    {
      data: {
        type: "message_start",
        message: { id: "msg_1", model: "claude-opus-4", role: "assistant" },
      },
    },
    {
      data: {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "toolu_1",
          name: "search_context",
          input: {},
        },
      },
    },
    {
      data: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"query":' },
      },
    },
    {
      data: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '"rate limiting"}' },
      },
    },
    { data: { type: "content_block_stop", index: 0 } },
    {
      data: {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 8 },
      },
    },
    { data: { type: "message_stop" } },
  ];

  const accumulated = accumulateAnthropicStream(events);
  assert.equal(accumulated.content.length, 1);
  assert.equal(accumulated.content[0].type, "tool_use");
  assert.deepEqual(accumulated.content[0].input, { query: "rate limiting" });
  assert.equal(accumulated.extra.stop_reason, "tool_use");
});
