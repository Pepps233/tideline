export interface CodexInstallArgs {
  configPath?: string;
  dryRun: boolean;
  json: boolean;
  port?: number;
  repoRoot?: string;
  yes: boolean;
}

export interface ParsedCodexInstallArgs extends CodexInstallArgs {
  help: boolean;
}

export interface CodexMaintenanceArgs {
  configPath?: string;
  json: boolean;
  yes: boolean;
}

export interface ParsedCodexMaintenanceArgs extends CodexMaintenanceArgs {
  help: boolean;
}

export function parseCodexInstallArgs(args: string[]): ParsedCodexInstallArgs {
  const parsed: ParsedCodexInstallArgs = {
    dryRun: false,
    help: false,
    json: false,
    yes: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }

    if (arg === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }

    if (arg === "--json") {
      parsed.json = true;
      continue;
    }

    if (arg === "--yes" || arg === "-y") {
      parsed.yes = true;
      continue;
    }

    if (arg === "--config-path") {
      parsed.configPath = readArgValue(args, (index += 1), arg);
      continue;
    }

    if (arg?.startsWith("--config-path=")) {
      parsed.configPath = arg.slice("--config-path=".length);
      continue;
    }

    if (arg === "--repo-root") {
      parsed.repoRoot = readArgValue(args, (index += 1), arg);
      continue;
    }

    if (arg?.startsWith("--repo-root=")) {
      parsed.repoRoot = arg.slice("--repo-root=".length);
      continue;
    }

    if (arg === "--port") {
      parsed.port = readPortValue(args, (index += 1), arg);
      continue;
    }

    if (arg?.startsWith("--port=")) {
      parsed.port = parsePortArg(arg.slice("--port=".length), arg);
      continue;
    }

    throw new Error(`Unknown argument: ${arg ?? ""}`);
  }

  return parsed;
}

export function parseCodexMaintenanceArgs(
  args: string[],
  commandName: "doctor" | "uninstall",
): ParsedCodexMaintenanceArgs {
  const parsed: ParsedCodexMaintenanceArgs = {
    help: false,
    json: false,
    yes: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }

    if (arg === "--json") {
      parsed.json = true;
      continue;
    }

    if (arg === "--yes" || arg === "-y") {
      parsed.yes = true;
      continue;
    }

    if (arg === "--config-path") {
      parsed.configPath = readArgValue(args, (index += 1), arg);
      continue;
    }

    if (arg?.startsWith("--config-path=")) {
      parsed.configPath = arg.slice("--config-path=".length);
      continue;
    }

    throw new Error(`Unknown ${commandName} argument: ${arg ?? ""}`);
  }

  return parsed;
}

function readArgValue(args: string[], index: number, flag: string): string {
  const value = args[index];

  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }

  return value;
}

function readPortValue(args: string[], index: number, flag: string): number {
  return parsePortArg(readArgValue(args, index, flag), flag);
}

function parsePortArg(value: string, flag: string): number {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid value for ${flag}: ${value}`);
  }

  return parsed;
}
