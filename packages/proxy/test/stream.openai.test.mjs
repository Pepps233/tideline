import assert from "node:assert/strict";
import test from "node:test";

import {
  accumulateOpenAiStream,
  synthesizeOpenAiStream,
  OPENAI_STREAM_DONE,
} from "../dist/adapters/openai-stream.js";
import { SseParser } from "../dist/sse.js";

function toParsedEvents(sseText) {
  const parser = new SseParser();
  return parser.push(sseText).map((evt) => ({
    event: evt.event,
    data:
      evt.data === OPENAI_STREAM_DONE
        ? OPENAI_STREAM_DONE
        : JSON.parse(evt.data),
  }));
}

test("openai stream: synthesize -> parse -> accumulate reconstructs text + tool_calls content", () => {
  const response = {
    content: [
      { type: "text", text: "Let me check the weather." },
      {
        type: "tool_use",
        id: "call_01",
        name: "get_weather",
        input: { city: "Boston" },
      },
    ],
    extra: { id: "chatcmpl_abc", model: "gpt-5", created: 1710000000 },
  };

  const sseText = synthesizeOpenAiStream(response);
  const events = toParsedEvents(sseText);

  assert.equal(events[events.length - 1].data, OPENAI_STREAM_DONE);

  const accumulated = accumulateOpenAiStream(events);

  assert.equal(accumulated.content.length, 2);
  assert.equal(accumulated.content[0].type, "text");
  assert.equal(accumulated.content[0].text, "Let me check the weather.");
  assert.equal(accumulated.content[1].type, "tool_use");
  assert.equal(accumulated.content[1].name, "get_weather");
  assert.deepEqual(accumulated.content[1].input, { city: "Boston" });
  assert.equal(accumulated.extra.finish_reason, "tool_calls");
});

test("openai stream: accumulate handles incremental function.arguments deltas across multiple chunks", () => {
  const base = {
    id: "chatcmpl_1",
    object: "chat.completion.chunk",
    created: 1,
    model: "gpt-5",
  };
  const events = [
    {
      data: {
        ...base,
        choices: [
          { index: 0, delta: { role: "assistant" }, finish_reason: null },
        ],
      },
    },
    {
      data: {
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "search_context", arguments: '{"query":' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
    },
    {
      data: {
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: '"rate limiting"}' } },
              ],
            },
            finish_reason: null,
          },
        ],
      },
    },
    {
      data: {
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      },
    },
    { data: OPENAI_STREAM_DONE },
  ];

  const accumulated = accumulateOpenAiStream(events);
  assert.equal(accumulated.content.length, 1);
  assert.equal(accumulated.content[0].type, "tool_use");
  assert.equal(accumulated.content[0].id, "call_1");
  assert.deepEqual(accumulated.content[0].input, { query: "rate limiting" });
  assert.equal(accumulated.extra.finish_reason, "tool_calls");
});
