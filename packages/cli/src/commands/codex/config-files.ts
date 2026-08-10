import {
  TIDELINE_ENV_KEY,
  TIDELINE_MODEL_PROVIDER_NAME,
  TIDELINE_MODEL_PROVIDER_TABLE,
} from "./types.js";

export interface TidelineModelProviderConfig {
  baseUrl: string;
  envKey?: string;
  name?: string;
}

export function upsertTidelineModelProvider(
  currentConfig: string,
  provider: TidelineModelProviderConfig,
): string {
  const tableBody = [
    `name = ${tomlString(provider.name ?? TIDELINE_MODEL_PROVIDER_NAME)}`,
    `base_url = ${tomlString(provider.baseUrl)}`,
    `env_key = ${tomlString(provider.envKey ?? TIDELINE_ENV_KEY)}`,
    `wire_api = "chat"`,
  ].join("\n");

  return (
    upsertTomlTable(
      currentConfig,
      TIDELINE_MODEL_PROVIDER_TABLE,
      tableBody,
    ).trimEnd() + "\n"
  );
}

export function assertTidelineModelProvider(
  config: string,
  configPath: string,
): void {
  const tableLines = findTomlTableLines(config, TIDELINE_MODEL_PROVIDER_TABLE);

  if (!tableLines) {
    throw new Error(
      `Codex config is missing [${TIDELINE_MODEL_PROVIDER_TABLE}] in ${configPath}`,
    );
  }

  if (!tableLines.some((line) => /^\s*base_url\s*=/u.test(line))) {
    throw new Error(
      `Codex config is missing Tideline proxy base_url in ${configPath}`,
    );
  }

  if (!tableLines.some((line) => /^\s*env_key\s*=/u.test(line))) {
    throw new Error(
      `Codex config is missing Tideline proxy env_key in ${configPath}`,
    );
  }
}

export function upsertTomlTable(
  content: string,
  tableName: string,
  tableBody: string,
): string {
  const lines = content.length > 0 ? content.split(/\r?\n/u) : [];
  const tableHeader = `[${tableName}]`;
  const start = lines.findIndex(
    (line) => parseTomlTableName(line) === tableName,
  );
  const replacement = [tableHeader, tableBody, ""];

  if (start === -1) {
    const base = lines.filter(
      (line, index) => index !== lines.length - 1 || line.length > 0,
    );

    return [...base, ...(base.length > 0 ? [""] : []), ...replacement].join(
      "\n",
    );
  }

  const end = findTomlTableEnd(lines, start, tableName);

  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)].join(
    "\n",
  );
}

export function removeTomlTable(content: string, tableName: string): string {
  const lines = content.length > 0 ? content.split(/\r?\n/u) : [];
  const start = lines.findIndex(
    (line) => parseTomlTableName(line) === tableName,
  );

  if (start === -1) {
    return content;
  }

  const end = findTomlTableEnd(lines, start, tableName);

  return `${[...lines.slice(0, start), ...lines.slice(end)].join("\n").trimEnd()}\n`;
}

export function shellQuote(value: string): string {
  return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

function findTomlTableEnd(
  lines: string[],
  start: number,
  tableName: string,
): number {
  let end = start + 1;

  while (end < lines.length) {
    const foundTableName = parseTomlTableName(lines[end]);

    if (
      foundTableName &&
      foundTableName !== tableName &&
      !foundTableName.startsWith(`${tableName}.`)
    ) {
      break;
    }

    end += 1;
  }

  return end;
}

function parseTomlTableName(line: string | undefined): string | undefined {
  const match = line?.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);

  return match?.[1]?.trim();
}

function findTomlTableLines(
  content: string,
  tableName: string,
): string[] | undefined {
  const lines = content.length > 0 ? content.split(/\r?\n/u) : [];
  const start = lines.findIndex(
    (line) => parseTomlTableName(line) === tableName,
  );

  if (start === -1) {
    return undefined;
  }

  return lines.slice(start + 1, findTomlTableEnd(lines, start, tableName));
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}
