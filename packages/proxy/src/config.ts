/**
 * Env-configurable proxy settings. All names are documented here for
 * the PR4 agent (who wires Claude Code / Codex install flows to point
 * at this proxy) and for anyone running the proxy manually.
 */

export interface ProxyConfig {
  /** Port the proxy's HTTP server listens on. */
  port: number;
  /** Real upstream base URL for Anthropic Messages API requests. */
  anthropicUpstreamBaseUrl: string;
  /** Real upstream base URL for OpenAI-compatible Chat Completions requests. */
  openaiUpstreamBaseUrl: string;
  /** Background clustering worker tick interval, in milliseconds. */
  workerIntervalMs: number;
}

export const DEFAULT_PORT = 8787;
export const DEFAULT_ANTHROPIC_UPSTREAM_BASE_URL = "https://api.anthropic.com";
export const DEFAULT_OPENAI_UPSTREAM_BASE_URL = "https://api.openai.com";
export const DEFAULT_WORKER_INTERVAL_MS = 60_000;

export function resolveProxyConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProxyConfig {
  return {
    port: parsePort(env.TIDELINE_PROXY_PORT) ?? DEFAULT_PORT,
    anthropicUpstreamBaseUrl:
      trimmedOrUndefined(env.TIDELINE_ANTHROPIC_UPSTREAM_BASE_URL) ??
      DEFAULT_ANTHROPIC_UPSTREAM_BASE_URL,
    openaiUpstreamBaseUrl:
      trimmedOrUndefined(env.TIDELINE_OPENAI_UPSTREAM_BASE_URL) ??
      DEFAULT_OPENAI_UPSTREAM_BASE_URL,
    workerIntervalMs:
      parsePositiveInt(env.TIDELINE_PROXY_WORKER_INTERVAL_MS) ??
      DEFAULT_WORKER_INTERVAL_MS,
  };
}

function parsePort(value: string | undefined): number | undefined {
  const parsed = parsePositiveInt(value);
  return parsed !== undefined && parsed <= 65535 ? parsed : undefined;
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}
