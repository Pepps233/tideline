/**
 * Shared internal representation that both wire adapters (Anthropic
 * Messages API, OpenAI-compatible Chat Completions) parse inbound
 * requests into, and serialize back out to their respective wire
 * formats.
 *
 * Design goal: minimal and adapter-agnostic, but round-trip-lossless for
 * anything the proxy doesn't intend to touch. Each adapter is free to
 * stash wire-format-specific fields it doesn't understand/need to
 * mutate into `extra` bags (on the request and on individual blocks) so
 * serialization can restore them verbatim.
 */

/** A single piece of message content. Kept intentionally close to the
 * Anthropic content-block shape since it is a strict superset of what
 * OpenAI's chat messages need (OpenAI adapter maps its simpler
 * role/content-string/tool_calls shape onto/from this). */
export type ContentBlock =
  TextBlock | ToolUseBlock | ToolResultBlock | OpaqueBlock;

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  content: string | ContentBlock[];
  isError?: boolean;
}

/**
 * Any content block shape the proxy does not need to understand or
 * mutate (images, thinking blocks, provider-specific extensions, etc).
 * `raw` carries the original wire-format JSON for that block verbatim so
 * serialization can emit it unchanged.
 */
export interface OpaqueBlock {
  type: "opaque";
  raw: unknown;
}

export type Role = "system" | "user" | "assistant";

export interface Turn {
  role: Role;
  content: ContentBlock[];
  /** Wire-format-specific fields on this turn the proxy doesn't touch
   * (e.g. OpenAI's `name`, `tool_call_id` at the message level). */
  extra?: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema for the tool's input, in whichever shape the source
   * wire format used (Anthropic: `input_schema`; OpenAI:
   * `parameters`) — adapters normalize the key name away, this is
   * just the schema body. */
  inputSchema: unknown;
}

/**
 * The proxy's adapter-agnostic view of one inbound chat/messages
 * request. `extra` holds every top-level request field the proxy
 * doesn't rewrite (model, max_tokens, temperature, stream, ...) so it
 * can be replayed verbatim to the outgoing request.
 */
export interface InternalRequest {
  system?: string | ContentBlock[] | undefined;
  turns: Turn[];
  tools: ToolDefinition[];
  stream: boolean;
  /** Wire-format-specific top-level fields not otherwise modeled
   * (model, max_tokens, temperature, tool_choice, metadata, ...). */
  extra: Record<string, unknown>;
}

/** A single content block produced in a (possibly assembled-from-stream)
 * assistant response message. */
export interface InternalResponse {
  /** Assistant message content blocks. */
  content: ContentBlock[];
  /** Wire-format-specific top-level response fields not otherwise
   * modeled (id, model, usage, stop_reason/finish_reason, ...). */
  extra: Record<string, unknown>;
}
