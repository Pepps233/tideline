<img width="2710" height="1040" alt="tideline" src="https://github.com/user-attachments/assets/59518cde-0566-4e7c-bf07-4350592130b2" />

# Tideline

Tideline is an external context assembly layer for coding agents.
It is intended to sit beside an agent runtime and maintain the working context that the agent sees over a long session.
The project is seeded as a TypeScript monorepo for a self-host stack built around Node.js, Fastify, the MCP SDK, PostgreSQL with pgvector, MinIO, Valkey, BullMQ, Zod, Kysely, and Next.js.

The repository now includes a SQLite-backed compaction core and a local reverse proxy that sits in front of the Anthropic Messages API and OpenAI-compatible Chat Completions API.
Claude Code and Codex are pointed at the proxy (via `ANTHROPIC_BASE_URL` / Codex's `model_providers` config), so it can rewrite the outgoing message and tool array before it reaches the upstream API.
Runtime service packages, PostgreSQL schemas, migrations, Docker services, and durable memory layers remain outside this initial implementation.

## Why Tideline

Coding agents accumulate long transcripts, tool outputs, source snippets, review notes, and implementation decisions.
Keeping every token in the live prompt makes sessions expensive and brittle.
Dropping older context makes agents lose the reasons behind decisions and repeat previous work.

Tideline is designed around continuous compaction and reversible expansion.
Older context can be represented compactly during normal work, while exact source items remain available for later expansion when the agent needs more detail.
The goal is not to replace the transcript.
The goal is to assemble the right working context from the transcript, durable source items, context blocks, and explicit receipts.

## Context Model

Tideline uses continuous decay-based compaction, applied by the proxy on every request.
Every inbound message becomes a context source.
Related sources are clustered in the background into context blocks.
Each source or block is either expanded (full content sent upstream) or collapsed (summary only), tracked per conversation in `decay_state`.

On every assistant turn, a global counter advances: an expanded item stays expanded for 10 turns, then reverts to summary-only (collapsed) and stays visible rather than disappearing outright.
There are no special-cased anchor turns or previous-turn-fidelity rules — every source and block follows the same decay timeline.

The model can call four tools injected into its native tool array to manage its own context: `expand_source`, `expand_block`, `collapse`, and `search_context` (backed by SQLite FTS5, with a pluggable embedding provider). The proxy resolves these tool calls locally against SQLite rather than forwarding them upstream as real API round-trips.

This model is meant to make compaction reversible.
A compact block keeps the active prompt small, and the model can expand or search for the original detail on demand.

## Deferred Durable Memory

Tideline distinguishes session context from durable memory.
Session context supports the current task, branch, and conversation.
Durable memory is planned as a later layer for stable project facts, preferences, and reusable knowledge.

The seed focuses on the repository shape needed for session context assembly.
Durable memory is intentionally deferred so the initial architecture can keep source items, context blocks, receipts, and expansion behavior clear.

## Workspace Packages

`@tideline/core` owns the SQLite-backed compaction engine: context sources, context blocks, relationship edges, decay state, the decay tick, context window rendering, `search_context` (FTS5 + pluggable embeddings), and background clustering.
It also keeps the raw-blob byte-offset storage used for full tool output and file content behind sources.

`@tideline/proxy` is the local reverse proxy (`tideline-proxy`).
It listens on `TIDELINE_PROXY_PORT` (default `8787`) and exposes `POST /v1/messages` (Anthropic Messages API) and `POST /v1/chat/completions` (OpenAI-compatible Chat Completions).
Auth is pure passthrough: the proxy relays whatever `authorization` / `x-api-key` / `anthropic-version` headers the client sends and never stores a key itself.
It forwards to `TIDELINE_ANTHROPIC_UPSTREAM_BASE_URL` / `TIDELINE_OPENAI_UPSTREAM_BASE_URL` (defaulting to the real Anthropic/OpenAI APIs) after rewriting the outgoing message/tool array through `@tideline/core`, and runs the background clustering worker on a `TIDELINE_PROXY_WORKER_INTERVAL_MS` interval.
By default, it reads/writes `~/.tideline/tideline.sqlite` and `~/.tideline/blobs` (override with `TIDELINE_HOME` / `TIDELINE_SQLITE_PATH` / `TIDELINE_BLOB_DIR`).

`@tideline/cli` provides setup commands that point each harness at the proxy instead of calling it directly.
`tideline-context install codex` writes a `[model_providers.tideline]` table (`base_url`, `env_key`) into Codex's `config.toml`.
`tideline-context install claude-code` prints the `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` environment variables to set (with an opt-in `--write-shell-profile` flag, since the CLI does not mutate your shell profile by default).
It also exposes `tideline-context doctor codex` and `tideline-context uninstall codex`.

## Intended Self-Host Flow

The intended installation path starts like a normal pnpm workspace.

```sh
git clone https://github.com/Pepps233/tideline.git
cd tideline
nvm use
corepack enable
pnpm install
```

Start the proxy. The first run creates `~/.tideline`.

```sh
pnpm --filter @tideline/proxy build
tideline-proxy
```

For Codex integration, install through the public CLI.
The installer is idempotent and preserves non-Tideline Codex config.

```sh
npx -y tideline-context install codex
```

Restart Codex after installation, then select the `tideline` model provider.
Run `tideline-context doctor codex` to confirm the config is present and the proxy is reachable.

For Claude Code integration, print the environment variables to set and export them before starting Claude Code:

```sh
npx -y tideline-context install claude-code
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN=sk-ant-...   # your real key; the proxy relays it upstream unchanged
```

For integration from a checkout, build the workspace and run the same commands through the local CLI.

```sh
pnpm build
node packages/cli/dist/cli.js install codex --repo-root "$PWD"
```

## License

Tideline is licensed under the Apache License, Version 2.0.
See [LICENSE](LICENSE) for the full license text.
