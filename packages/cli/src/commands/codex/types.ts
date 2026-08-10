export interface CodexPaths {
  configPath: string;
}

export interface TidelineStoragePaths {
  blobDir: string;
  installPath: string;
  logsDir: string;
  sqlitePath: string;
  storagePath: string;
}

export interface CodexInstallRecord {
  configPath: string;
  installed: true;
  port: number;
}

export interface InstallRecord {
  agents: Record<string, CodexInstallRecord>;
  installedAt: string;
  version: number;
}

export const CODEX_AGENT_ID = "codex";
export const PUBLIC_CLI_COMMAND = "tideline-context";
export const TIDELINE_INSTALL_VERSION = 2;
export const TIDELINE_MODEL_PROVIDER_TABLE = "model_providers.tideline";
export const TIDELINE_MODEL_PROVIDER_NAME = "tideline";
export const TIDELINE_ENV_KEY = "TIDELINE_PROXY_API_KEY";
export const DEFAULT_PROXY_PORT = 8787;
