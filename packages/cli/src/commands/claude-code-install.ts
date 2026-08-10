import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { DEFAULT_PROXY_PORT, PUBLIC_CLI_COMMAND } from "./codex/types.js";

export interface ClaudeCodeInstallArgs {
  json: boolean;
  port?: number;
  shellProfilePath?: string;
  writeShellProfile: boolean;
}

export interface ParsedClaudeCodeInstallArgs extends ClaudeCodeInstallArgs {
  help: boolean;
}

const ANTHROPIC_AUTH_TOKEN_VAR = "ANTHROPIC_AUTH_TOKEN";
const ANTHROPIC_BASE_URL_VAR = "ANTHROPIC_BASE_URL";

export async function runClaudeCodeInstallCommand(
  args: string[],
): Promise<void> {
  const installArgs = parseClaudeCodeInstallArgs(args);

  if (installArgs.help) {
    printClaudeCodeInstallHelp();
    return;
  }

  await installClaudeCodeIntegration(installArgs);
}

async function installClaudeCodeIntegration(
  args: ClaudeCodeInstallArgs,
): Promise<void> {
  const port = args.port ?? DEFAULT_PROXY_PORT;
  const baseUrl = `http://127.0.0.1:${port}`;
  let shellProfilePath: string | undefined;

  if (args.writeShellProfile) {
    shellProfilePath = path.resolve(
      args.shellProfilePath ?? defaultShellProfilePath(),
    );
    await appendFile(
      shellProfilePath,
      [
        "",
        "# Added by tideline-context install claude-code",
        `export ${ANTHROPIC_BASE_URL_VAR}=${baseUrl}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          agent: "claude-code",
          authTokenVar: ANTHROPIC_AUTH_TOKEN_VAR,
          baseUrl,
          baseUrlVar: ANTHROPIC_BASE_URL_VAR,
          shellProfilePath: shellProfilePath ?? null,
          status: "instructions-printed",
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  process.stdout.write(
    [
      "Tideline Claude Code integration.",
      "",
      "Claude Code reads its upstream API base URL and auth token from",
      "environment variables. Point Claude Code at the Tideline proxy by",
      "setting these before starting it:",
      "",
      `  export ${ANTHROPIC_BASE_URL_VAR}=${baseUrl}`,
      `  export ${ANTHROPIC_AUTH_TOKEN_VAR}=sk-ant-...   # keep your real key set`,
      "",
      "The proxy relays whatever auth header Claude Code sends upstream",
      "unchanged, so your existing key keeps working.",
      "",
      "Start the proxy before using Claude Code:",
      "  tideline-proxy",
      "",
      ...(shellProfilePath
        ? [`Wrote ${ANTHROPIC_BASE_URL_VAR} to ${shellProfilePath}.`]
        : [
            `Re-run with --write-shell-profile to append ${ANTHROPIC_BASE_URL_VAR}`,
            "to your shell profile instead of setting it manually each session.",
          ]),
    ].join("\n") + "\n",
  );
}

function defaultShellProfilePath(): string {
  const shell = process.env.SHELL ?? "";

  if (shell.includes("zsh")) {
    return path.join(homedir(), ".zshrc");
  }

  if (shell.includes("fish")) {
    return path.join(homedir(), ".config", "fish", "config.fish");
  }

  return path.join(homedir(), ".bashrc");
}

function parseClaudeCodeInstallArgs(
  args: string[],
): ParsedClaudeCodeInstallArgs {
  const parsed: ParsedClaudeCodeInstallArgs = {
    help: false,
    json: false,
    writeShellProfile: false,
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

    if (arg === "--write-shell-profile") {
      parsed.writeShellProfile = true;
      continue;
    }

    if (arg === "--shell-profile-path") {
      parsed.shellProfilePath = readArgValue(args, (index += 1), arg);
      continue;
    }

    if (arg?.startsWith("--shell-profile-path=")) {
      parsed.shellProfilePath = arg.slice("--shell-profile-path=".length);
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

function printClaudeCodeInstallHelp(): void {
  process.stdout
    .write(`Usage: ${PUBLIC_CLI_COMMAND} install claude-code [options]

Prints the environment variables needed to point Claude Code at the local
Tideline proxy. Does not modify shell profiles unless --write-shell-profile
is passed.

Options:
  --port <port>               Tideline proxy port (default: ${DEFAULT_PROXY_PORT})
  --write-shell-profile        Append ANTHROPIC_BASE_URL to a shell profile
  --shell-profile-path <path>  Shell profile to write (default: detected from $SHELL)
  --json                       Print machine-readable output
`);
}
