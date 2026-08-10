import assert from "node:assert/strict";
import test from "node:test";

import {
  parseOpenAiChatRequest,
  parseOpenAiChatResponse,
  serializeOpenAiChatRequest,
  serializeOpenAiChatResponse,
} from "../dist/adapters/openai-chat.js";

test("openai adapter: single-turn request round-trips losslessly", () => {
  const body = {
    model: "gpt-5",
    max_tokens: 512,
    temperature: 0.7,
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "Hello there" },
    ],
    stream: false,
  };

  const internal = parseOpenAiChatRequest(body);

  assert.equal(internal.system, "You are a helpful assistant.");
  assert.equal(internal.turns.length, 1);
  assert.equal(internal.turns[0].role, "user");

  const serialized = serializeOpenAiChatRequest(internal);
  assert.deepEqual(serialized, body);
});

test("openai adapter: multi-turn request with tool_calls/tool round-trips losslessly", () => {
  const body = {
    model: "gpt-5",
    max_tokens: 1024,
    messages: [
      { role: "user", content: "What's the weather in Boston?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_01",
            type: "function",
            function: {
              name: "get_weather",
              arguments: JSON.stringify({ city: "Boston" }),
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_01",
        content: "72F and sunny",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Gets the weather for a city.",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ],
    stream: true,
  };

  const internal = parseOpenAiChatRequest(body);

  assert.equal(internal.turns.length, 3);
  assert.equal(internal.stream, true);
  assert.equal(internal.tools[0].name, "get_weather");

  const toolUseTurn = internal.turns[1];
  assert.equal(toolUseTurn.role, "assistant");
  assert.equal(toolUseTurn.content[0].type, "tool_use");
  assert.equal(toolUseTurn.content[0].id, "call_01");
  assert.deepEqual(toolUseTurn.content[0].input, { city: "Boston" });

  const toolResultTurn = internal.turns[2];
  assert.equal(toolResultTurn.content[0].type, "tool_result");
  assert.equal(toolResultTurn.content[0].toolUseId, "call_01");
  assert.equal(toolResultTurn.content[0].content, "72F and sunny");

  const serialized = serializeOpenAiChatRequest(internal);
  assert.deepEqual(serialized, body);
});

test("openai adapter: response with text + tool_calls round-trips", () => {
  const responseBody = {
    id: "chatcmpl_123",
    object: "chat.completion",
    created: 1710000000,
    model: "gpt-5",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_02",
              type: "function",
              function: {
                name: "search_context",
                arguments: JSON.stringify({ query: "rate limiting" }),
              },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  };

  const internal = parseOpenAiChatResponse(responseBody);
  assert.equal(internal.content.length, 1);
  assert.equal(internal.content[0].type, "tool_use");
  assert.equal(internal.content[0].name, "search_context");

  const serialized = serializeOpenAiChatResponse(internal);
  assert.deepEqual(serialized, responseBody);
});

test("openai adapter: proxy-rewritten messages/tools serialize correctly", () => {
  const body = {
    model: "gpt-5",
    max_tokens: 512,
    messages: [{ role: "user", content: "hi" }],
    stream: false,
  };

  const internal = parseOpenAiChatRequest(body);

  const rewritten = {
    ...internal,
    system:
      "Compacted context preamble goes in system for OpenAI adapter tests too.",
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

  const serialized = serializeOpenAiChatRequest(rewritten);

  assert.equal(serialized.messages[0].role, "system");
  assert.equal(serialized.messages.length, 3);
  assert.match(serialized.messages[1].content, /context source/);
  assert.deepEqual(serialized.messages[2], { role: "user", content: "hi" });
  assert.equal(serialized.tools[0].function.name, "search_context");
});
