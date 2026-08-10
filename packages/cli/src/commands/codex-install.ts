import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  type CodexInstallArgs,
  type CodexMaintenanceArgs,
  parseCodexInstallArgs,
  parseCodexMaintenanceArgs,
} from "./codex/args.js";
import {
  assertTidelineModelProvider,
  removeTomlTable,
  upsertTidelineModelProvider,
} from "./codex/config-files.js";
import { checkProxyReachable } from "./codex/doctor.js";
import {
  assertStorageReady,
  ensureTidelineStorage,
  expandHomePath,
  readInstallRecord,
  readTextIfExists,
  removeCodexInstallRecord,
  resolveCodexPaths,
  resolveCodexPathsFromRecord,
  resolveInstallStorage,
  upsertInstallRecord,
} from "./codex/storage.js";
import {
  CODEX_AGENT_ID,
  DEFAULT_PROXY_PORT,
  PUBLIC_CLI_COMMAND,
  TIDELINE_ENV_KEY,
  TIDELINE_MODEL_PROVIDER_TABLE,
  type CodexPaths,
  type TidelineStoragePaths,
} from "./codex/types.js";

export async function runCodexInstallCommand(args: string[]): Promise<void> {
  const installArgs = parseCodexInstallArgs(args);

  if (installArgs.help) {
    printCodexInstallHelp();
    return;
  }

  await installCodexIntegration(installArgs);
}

export async function runCodexDoctorCommand(args: string[]): Promise<void> {
  const doctorArgs = parseCodexMaintenanceArgs(args, "doctor");

  if (doctorArgs.help) {
    printCodexDoctorHelp();
    return;
  }

  await doctorCodexIntegration(doctorArgs);
}

export async function runCodexUninstallCommand(args: string[]): Promise<void> {
  const uninstallArgs = parseCodexMaintenanceArgs(args, "uninstall");

  if (uninstallArgs.help) {
    printCodexUninstallHelp();
    return;
  }

  await uninstallCodexIntegration(uninstallArgs);
}

async function installCodexIntegration(args: CodexInstallArgs): Promise<void> {
  resolveRepoRoot(args.repoRoot);
  const paths = resolveCodexPaths(args);
  const storage = resolveInstallStorage(args, paths);
  const port = args.port ?? DEFAULT_PROXY_PORT;
  const baseUrl = `http://127.0.0.1:${port}`;
  const currentConfig = await readTextIfExists(paths.configPath);
  const nextConfig = upsertTidelineModelProvider(currentConfig, { baseUrl });

  if (args.dryRun) {
    writeInstallDryRun({ args, baseUrl, paths, port, storage });
    return;
  }

  await ensureTidelineStorage(storage);
  await mkdir(path.dirname(paths.configPath), { recursive: true });
  await writeFile(paths.configPath, nextConfig, "utf8");
  await upsertInstallRecord(storage.installPath, {
    configPath: paths.configPath,
    installed: true,
    port,
  });

  if (args.json) {
    writeJson({
      agent: CODEX_AGENT_ID,
      baseUrl,
      configPath: paths.configPath,
      envKey: TIDELINE_ENV_KEY,
      installPath: storage.installPath,
      sqlitePath: storage.sqlitePath,
      status: "installed",
      storagePath: storage.storagePath,
    });
    return;
  }

  process.stdout.write(
    [
      "Installed Tideline Codex integration.",
      `Updated config: ${paths.configPath}`,
      `Initialized storage: ${storage.storagePath}`,
      "",
      `Codex will send requests to the Tideline proxy at ${baseUrl}.`,
      `Set ${TIDELINE_ENV_KEY} to your real Anthropic/OpenAI API key so`,
      "Codex forwards it and the proxy can relay it upstream unchanged:",
      `  export ${TIDELINE_ENV_KEY}=sk-...`,
      "",
      "Start the proxy before using Codex:",
      "  tideline-proxy",
      "",
      'Then restart Codex and select the "tideline" model provider.',
    ].join("\n") + "\n",
  );
}

async function doctorCodexIntegration(
  args: CodexMaintenanceArgs,
): Promise<void> {
  const storage = resolveInstallStorage(args, resolveCodexPaths(args));
  const installRecord = await readInstallRecord(storage.installPath);
  const paths = resolveCodexPathsFromRecord(args, installRecord);
  const codexRecord = installRecord.agents[CODEX_AGENT_ID];
  const port = codexRecord?.port ?? DEFAULT_PROXY_PORT;
  const baseUrl = `http://127.0.0.1:${port}`;
  const checks: string[] = [];

  await assertStorageReady(storage);
  checks.push(`OK storage: ${storage.storagePath}`);
  checks.push(`OK sqlite: ${storage.sqlitePath}`);

  const config = await readTextIfExists(paths.configPath);
  assertTidelineModelProvider(config, paths.configPath);
  checks.push(`OK model provider config: ${paths.configPath}`);

  const reachability = await checkProxyReachable(baseUrl);
  checks.push(
    `${reachability.ok ? "OK" : "WARN"} proxy reachable: ${reachability.detail}`,
  );

  if (args.json) {
    writeJson({
      checks,
      status: "ok",
    });
    return;
  }

  process.stdout.write(
    [
      "Tideline doctor: Codex",
      "",
      ...checks,
      "",
      "Next:",
      "  Start the proxy: tideline-proxy",
      "  Restart Codex",
    ].join("\n") + "\n",
  );
}

async function uninstallCodexIntegration(
  args: CodexMaintenanceArgs,
): Promise<void> {
  const storage = resolveInstallStorage(args, resolveCodexPaths(args));
  const installRecord = await readInstallRecord(storage.installPath);
  const paths = resolveCodexPathsFromRecord(args, installRecord);
  const currentConfig = await readTextIfExists(paths.configPath);

  if (currentConfig.length > 0) {
    await writeFile(
      paths.configPath,
      removeTomlTable(currentConfig, TIDELINE_MODEL_PROVIDER_TABLE),
      "utf8",
    );
  }

  await removeCodexInstallRecord(storage.installPath);

  if (args.json) {
    writeJson({
      agent: CODEX_AGENT_ID,
      configPath: paths.configPath,
      status: "uninstalled",
    });
    return;
  }

  process.stdout.write(
    [
      "Uninstalled Tideline Codex integration.",
      `Updated config: ${paths.configPath}`,
      "Tideline stored data was left in place.",
    ].join("\n") + "\n",
  );
}

function resolveRepoRoot(repoRootArg: string | undefined): string | undefined {
  return repoRootArg ? path.resolve(expandHomePath(repoRootArg)) : undefined;
}

function writeInstallDryRun(input: {
  args: CodexInstallArgs;
  baseUrl: string;
  paths: CodexPaths;
  port: number;
  storage: TidelineStoragePaths;
}): void {
  if (input.args.json) {
    writeJson({
      baseUrl: input.baseUrl,
      configPath: input.paths.configPath,
      dryRun: true,
      envKey: TIDELINE_ENV_KEY,
      port: input.port,
      storagePath: input.storage.storagePath,
    });
    return;
  }

  process.stdout.write(
    [
      "Tideline Codex integration dry run.",
      `Would update config: ${input.paths.configPath}`,
      `Would initialize storage: ${input.storage.storagePath}`,
      `Base URL: ${input.baseUrl}`,
      `Env key: ${TIDELINE_ENV_KEY}`,
    ].join("\n") + "\n",
  );
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printCodexInstallHelp(): void {
  process.stdout.write(`Usage: ${PUBLIC_CLI_COMMAND} install codex [options]

Writes a Tideline model provider entry to Codex config.toml, pointing Codex
at the local Tideline proxy, and an install record to Tideline storage.
Existing non-Tideline config is preserved.

Options:
  --config-path <path>  Codex config.toml path
  --repo-root <path>    Tideline checkout root (for local dev context)
  --port <port>         Tideline proxy port (default: ${DEFAULT_PROXY_PORT})
  --dry-run             Print the planned install without writing files
  --json                Print machine-readable output
  --yes                 Run noninteractively
`);
}

function printCodexDoctorHelp(): void {
  process.stdout.write(`Usage: ${PUBLIC_CLI_COMMAND} doctor codex [options]

Validates Tideline storage, Codex model provider config, and checks whether
the Tideline proxy is reachable.

Options:
  --config-path <path>  Codex config.toml path
  --json                Print machine-readable output
`);
}

function printCodexUninstallHelp(): void {
  process.stdout.write(`Usage: ${PUBLIC_CLI_COMMAND} uninstall codex [options]

Removes only the Tideline-managed model provider config.
Stored Tideline data is left in place.

Options:
  --config-path <path>  Codex config.toml path
  --json                Print machine-readable output
  --yes                 Run noninteractively
`);
}
