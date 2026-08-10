import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const repoRoot = path.resolve(new URL("../../..", import.meta.url).pathname);

test("installs Codex model provider config idempotently", async (t) => {
  const fixture = await createCliFixture(t);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runTidelineCli([
      "install",
      "codex",
      "--config-path",
      fixture.configPath,
      "--repo-root",
      repoRoot,
    ]);

    assert.equal(result.exit.code, 0, result.stderr);
    assert.match(result.stdout, /Installed Tideline Codex integration/);
  }

  const config = await readFile(fixture.configPath, "utf8");

  assert.match(config, /\[model_providers\.tideline]/);
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:8787"/);
  assert.match(config, /env_key = "TIDELINE_PROXY_API_KEY"/);
  assert.equal(countOccurrences(config, "[model_providers.tideline]"), 1);
});

test("preserves unrelated Codex config", async (t) => {
  const fixture = await createCliFixture(t);

  await fixture.writeConfig(`[model_providers.local]
name = "local"

[model_providers.tideline]
base_url = "http://127.0.0.1:9999"

[mcp_servers.other]
command = "other-mcp"
`);

  const result = await runTidelineCli([
    "install",
    "codex",
    "--config-path",
    fixture.configPath,
    "--port",
    "8787",
  ]);

  assert.equal(result.exit.code, 0, result.stderr);

  const config = await readFile(fixture.configPath, "utf8");

  assert.match(config, /\[model_providers\.local]/);
  assert.match(config, /\[mcp_servers\.other]/);
  assert.equal(countOccurrences(config, "9999"), 0);
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:8787"/);
  assert.equal(countOccurrences(config, "[model_providers.tideline]"), 1);
});

test("supports dry runs without writing files", async (t) => {
  const fixture = await createCliFixture(t);
  const result = await runTidelineCli([
    "install",
    "codex",
    "--config-path",
    fixture.configPath,
    "--dry-run",
  ]);

  assert.equal(result.exit.code, 0, result.stderr);
  assert.match(result.stdout, /dry run/i);

  await assert.rejects(readFile(fixture.configPath, "utf8"), /ENOENT/);
});

test("installs Codex through the public command using a temp home", async (t) => {
  const fixture = await createCliFixture(t);
  const result = await runTidelineCli(
    ["install", "codex", "--repo-root", repoRoot, "--yes"],
    { env: cleanCliEnv(fixture.homePath) },
  );

  assert.equal(result.exit.code, 0, result.stderr);
  assert.match(result.stdout, /Installed Tideline Codex integration/);
  assert.match(result.stdout, /tideline-proxy/);

  await assertPathExists(fixture.storagePath);
  await assertPathExists(fixture.sqlitePath);
  await assertPathExists(fixture.blobDir);
  await assertPathExists(fixture.logsDir);

  const installRecord = await readJson(fixture.installPath);

  assert.equal(installRecord.version, 2);
  assert.equal(installRecord.agents.codex.installed, true);
  assert.equal(installRecord.agents.codex.configPath, fixture.configPath);
  assert.equal(installRecord.agents.codex.port, 8787);

  const config = await readFile(fixture.configPath, "utf8");

  assert.match(config, /\[model_providers\.tideline]/);
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:8787"/);
});

test("doctor validates Codex install and uninstall removes managed config", async (t) => {
  const fixture = await createCliFixture(t);
  const env = cleanCliEnv(fixture.homePath);

  await fixture.writeConfig(`[mcp_servers.other]
command = "other-mcp"
`);

  const install = await runTidelineCli(
    ["install", "codex", "--repo-root", repoRoot, "--yes"],
    { env },
  );

  assert.equal(install.exit.code, 0, install.stderr);

  const doctor = await runTidelineCli(["doctor", "codex"], { env });

  assert.equal(doctor.exit.code, 0, doctor.stderr);
  assert.match(doctor.stdout, /Tideline doctor: Codex/);
  assert.match(doctor.stdout, /OK storage:/);
  assert.match(doctor.stdout, /OK sqlite:/);
  assert.match(doctor.stdout, /OK model provider config:/);
  assert.match(doctor.stdout, /proxy reachable:/);

  const uninstall = await runTidelineCli(["uninstall", "codex", "--yes"], {
    env,
  });

  assert.equal(uninstall.exit.code, 0, uninstall.stderr);
  assert.match(uninstall.stdout, /Uninstalled Tideline Codex integration/);

  const config = await readFile(fixture.configPath, "utf8");
  const installRecord = await readJson(fixture.installPath);

  assert.match(config, /\[mcp_servers\.other]/);
  assert.doesNotMatch(config, /\[model_providers\.tideline]/);
  assert.equal(installRecord.agents.codex, undefined);
});

test("install claude-code prints env var instructions without writing files", async (t) => {
  const result = await runTidelineCli(["install", "claude-code"]);

  assert.equal(result.exit.code, 0, result.stderr);
  assert.match(result.stdout, /ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:8787/);
  assert.match(result.stdout, /ANTHROPIC_AUTH_TOKEN/);
  assert.match(result.stdout, /tideline-proxy/);
  assert.match(result.stdout, /--write-shell-profile/);
});

test("install claude-code --write-shell-profile appends to the given profile", async (t) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-cli-"));
  t.after(async () => {
    await rm(tempDir, { force: true, recursive: true });
  });
  const profilePath = path.join(tempDir, "profile.sh");
  await writeFile(profilePath, "# existing content\n", "utf8");

  const result = await runTidelineCli([
    "install",
    "claude-code",
    "--port",
    "9090",
    "--write-shell-profile",
    "--shell-profile-path",
    profilePath,
  ]);

  assert.equal(result.exit.code, 0, result.stderr);

  const profile = await readFile(profilePath, "utf8");

  assert.match(profile, /# existing content/);
  assert.match(profile, /export ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:9090/);
});

async function createCliFixture(t) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "tideline-cli-"));
  const fixture = {
    blobDir: path.join(tempDir, ".tideline", "blobs"),
    configPath: path.join(tempDir, ".codex", "config.toml"),
    homePath: tempDir,
    installPath: path.join(tempDir, ".tideline", "install.json"),
    logsDir: path.join(tempDir, ".tideline", "logs"),
    sqlitePath: path.join(tempDir, ".tideline", "tideline.sqlite"),
    storagePath: path.join(tempDir, ".tideline"),
    async writeConfig(content) {
      await mkdir(path.dirname(this.configPath), { recursive: true });
      await writeFile(this.configPath, content, "utf8");
    },
  };

  t.after(async () => {
    await rm(tempDir, { force: true, recursive: true });
  });

  return fixture;
}

async function runTidelineCli(args, options = {}) {
  const cliPath = new URL("../dist/cli.js", import.meta.url).pathname;
  const child = spawn(process.execPath, [cliPath, ...args], {
    env: {
      ...process.env,
      ...(options.env ?? {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdoutChunks = [];
  const stderrChunks = [];

  child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
  child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
  child.stdin.end(options.input ?? "");

  const exit = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });

  return {
    exit,
    stderr: Buffer.concat(stderrChunks).toString("utf8"),
    stdout: Buffer.concat(stdoutChunks).toString("utf8"),
  };
}

async function assertPathExists(filePath) {
  await assert.doesNotReject(stat(filePath));
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

function countOccurrences(value, needle) {
  return value.split(needle).length - 1;
}

function cleanCliEnv(homePath) {
  const env = { ...process.env, HOME: homePath, USERPROFILE: homePath };

  delete env.CODEX_CONVERSATION_ID;
  delete env.CODEX_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  delete env.TIDELINE_BLOB_DIR;
  delete env.TIDELINE_HOME;
  delete env.TIDELINE_SQLITE_PATH;
  delete env.TIDELINE_THREAD_ID;
  return env;
}
