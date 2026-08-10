/**
 * Minimal Server-Sent-Events framing helpers shared by both wire
 * adapters. SSE itself is a transport framing (event/data lines
 * separated by blank lines) independent of the JSON payload shape each
 * API puts inside `data:` lines, so this lives outside the
 * adapter-specific files.
 */

export interface SseEvent {
  event?: string;
  data: string;
}

/** Formats one SSE event as wire bytes (with the trailing blank line). */
export function formatSseEvent(event: SseEvent): string {
  const lines: string[] = [];
  if (event.event !== undefined) {
    lines.push(`event: ${event.event}`);
  }
  for (const dataLine of event.data.split("\n")) {
    lines.push(`data: ${dataLine}`);
  }
  return `${lines.join("\n")}\n\n`;
}

/**
 * Incrementally parses raw SSE bytes into complete events. Feed chunks
 * via `push`; complete events are returned as they're found. Handles
 * events split across chunk boundaries.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];

    let separator = findEventSeparator(this.buffer);
    while (separator) {
      const raw = this.buffer.slice(0, separator.index);
      this.buffer = this.buffer.slice(separator.next);
      const event = parseRawEvent(raw);
      if (event) {
        events.push(event);
      }
      separator = findEventSeparator(this.buffer);
    }

    return events;
  }
}

function findEventSeparator(
  buffer: string,
): { index: number; next: number } | undefined {
  const lf = buffer.indexOf("\n\n");
  const crlf = buffer.indexOf("\r\n\r\n");

  if (lf === -1 && crlf === -1) {
    return undefined;
  }
  if (crlf !== -1 && (lf === -1 || crlf < lf)) {
    return { index: crlf, next: crlf + 4 };
  }
  return { index: lf, next: lf + 2 };
}

function parseRawEvent(raw: string): SseEvent | undefined {
  const lines = raw.split(/\r?\n/);
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).replace(/^ /, ""));
    }
  }

  if (dataLines.length === 0) {
    return undefined;
  }

  return {
    ...(event !== undefined ? { event } : {}),
    data: dataLines.join("\n"),
  };
}
