import assert from "node:assert/strict";
import test from "node:test";

import { formatSseEvent } from "../dist/sse.js";
import { SseParser } from "../dist/sse.js";

test("SseParser parses complete events split across chunk boundaries", () => {
  const parser = new SseParser();

  const event1 = formatSseEvent({
    event: "message_start",
    data: JSON.stringify({ a: 1 }),
  });
  const event2 = formatSseEvent({ data: JSON.stringify({ b: 2 }) });
  const full = event1 + event2;

  // Split arbitrarily mid-event to exercise buffering.
  const splitPoint = Math.floor(full.length / 2);
  const first = parser.push(full.slice(0, splitPoint));
  const second = parser.push(full.slice(splitPoint));

  const allEvents = [...first, ...second];
  assert.equal(allEvents.length, 2);
  assert.equal(allEvents[0].event, "message_start");
  assert.deepEqual(JSON.parse(allEvents[0].data), { a: 1 });
  assert.equal(allEvents[1].event, undefined);
  assert.deepEqual(JSON.parse(allEvents[1].data), { b: 2 });
});

test("SseParser handles multi-line data fields", () => {
  const parser = new SseParser();
  const raw = "data: line one\ndata: line two\n\n";
  const events = parser.push(raw);
  assert.equal(events.length, 1);
  assert.equal(events[0].data, "line one\nline two");
});
