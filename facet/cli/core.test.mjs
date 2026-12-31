// Facet Core harness bridge tests: shared registry, CLI fallback, stdio MCP,
// and harness MCP-config installation. Run:
//   node --test facet/cli/core.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CORE_TOOLS, CORE_TOOL_NAMES, executeCoreTool, listCoreTools } from "./core-tools.mjs";
import { runCoreMcpTool } from "./core-mcp.mjs";
import { installCoreMcp, snapshotCoreEnv, coreAcpStdioRow, loadCliCoreEnvDefaults, writeCoreEnvFile, readCoreEnvFile } from "./core-install.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FACET_CLI = path.join(HERE, "facet.js");

function tmp(prefix = "facet-core-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanEnv(home, extra = {}) {
  return {
    HOME: home,
    FACET_HOME: home,
    PATH: process.env.PATH || "/usr/bin:/bin",
    ...extra,
  };
}

test("registry exposes the full read/write core surface with valid JSON schemas", () => {
  assert.equal(CORE_TOOLS.length, 23);
  assert.equal(new Set(CORE_TOOL_NAMES).size, CORE_TOOLS.length);
  for (const tool of listCoreTools()) {
    assert.match(tool.name, /^facet_core_[a-z0-9_]+$/, tool.name);
    assert.ok(tool.description.length > 20, `${tool.name} needs a real description`);
    assert.equal(tool.inputSchema.type, "object", `${tool.name} inputSchema must be an object schema`);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must reject unknown args`);
    assert.ok(tool.annotations && typeof tool.annotations.readOnlyHint === "boolean", `${tool.name} annotations`);
  }
  const readOnly = (name) => CORE_TOOLS.find((t) => t.name === name).annotations.readOnlyHint;
  for (const name of ["facet_core_status", "facet_core_steward_overview", "facet_core_work_list", "facet_core_tide_status"]) {
    assert.equal(readOnly(name), true, `${name} is read-only`);
  }
  for (const name of ["facet_core_msg_send", "facet_core_msg_ack", "facet_core_msg_resolve"]) {
    assert.equal(readOnly(name), false, `${name} writes shared state`);
  }
  for (const name of ["facet_core_attention_decide", "facet_core_goal_update", "facet_core_work_update"]) {
    assert.equal(readOnly(name), false, `${name} is a Core write`);
    const tool = listCoreTools().find((t) => t.name === name);
    assert.ok(tool.inputSchema.properties.confirm && tool.inputSchema.properties.dryRun && tool.inputSchema.properties.idempotencyKey, `${name} exposes confirm/dryRun/idempotencyKey`);
  }
});

test("unknown tools and invalid arguments return the standard error envelope", async () => {
  const unknown = await executeCoreTool("facet_core_nope", {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.schema, "facet-core-tool-result/1");
  assert.equal(unknown.error.code, "UNKNOWN_TOOL");

  let called = false;
  const missing = await executeCoreTool("facet_core_msg_send", { from: "agent:a" }, { cliRunner: async () => { called = true; return { ok: true, data: {} }; } });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "INVALID_ARGUMENTS");
  assert.equal(called, false, "argument validation happens before spawning the CLI");

  const extra = await executeCoreTool("facet_core_work_list", { nope: 1 }, { cliRunner: async () => ({ ok: true, data: {} }) });
  assert.equal(extra.ok, false);
  assert.equal(extra.error.code, "INVALID_ARGUMENTS");

  const dash = await executeCoreTool("facet_core_work_show", { id: "--json" }, { cliRunner: async () => ({ ok: true, data: {} }) });
  assert.equal(dash.ok, false);
  assert.equal(dash.error.code, "INVALID_ARGUMENTS");
});

test("CLI tools map arguments to argv without a shell", async () => {
  let seen = null;
  const capture = async (argv) => { seen = argv; return { ok: true, data: { ok: true } }; };

  const show = await executeCoreTool("facet_core_work_show", { id: "steward-tide-watch", space: "tide", store: "postgres://u@h/db" }, { cliRunner: capture });
  assert.equal(show.ok, true);
  assert.deepEqual(seen, ["work", "show", "steward-tide-watch", "--json", "--space", "tide", "--store", "postgres://u@h/db"]);

  const list = await executeCoreTool("facet_core_work_list", { capabilities: ["acp", "windows"] }, { cliRunner: capture });
  assert.equal(list.ok, true);
  assert.deepEqual(seen, ["work", "list", "--json", "--capabilities", "acp,windows"]);

  const send = await executeCoreTool("facet_core_msg_send", {
    from: "agent:claude",
    to: "role:tide-steward",
    form: "request",
    title: "请确认发布",
    body: "证据：abc",
    refs: ["t1", "t2"],
    priority: "high",
  }, { cliRunner: capture });
  assert.equal(send.ok, true);
  assert.deepEqual(seen, [
    "msg", "send",
    "--from", "agent:claude",
    "--to", "role:tide-steward",
    "--form", "request",
    "--title", "请确认发布",
    "--json",
    "--body", "证据：abc",
    "--refs", "t1,t2",
    "--priority", "high",
  ]);

  const bad = await executeCoreTool("facet_core_msg_send", { from: "agent:a", to: "role:b", form: "nope", title: "x" }, { cliRunner: capture });
  assert.equal(bad.ok, false);

  const goal = await executeCoreTool("facet_core_goal_show", { goalId: "goal-1" }, { cliRunner: capture });
  assert.equal(goal.ok, true);
  assert.deepEqual(seen, ["goal", "show", "--goal", "goal-1", "--json"]);

  const memory = await executeCoreTool("facet_core_memory_search", { query: "部署约定", limit: 3, target: "memory" }, { cliRunner: capture });
  assert.equal(memory.ok, true);
  assert.deepEqual(seen, ["collab-memory", "search", "--q", "部署约定", "--target", "memory", "--limit", "3"]);
});

test("MCP payload shape matches the registry result and sets isError on failures", async () => {
  const home = tmp();
  try {
    const ctx = { cliPath: FACET_CLI, version: "test", env: cleanEnv(home), home, cwd: home };
    const ok = await runCoreMcpTool({ name: "facet_core_status", args: {}, ctx });
    assert.equal(ok.isError, false);
    assert.equal(ok.content.length, 1);
    assert.equal(ok.content[0].type, "text");
    const parsed = JSON.parse(ok.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tool, "facet_core_status");
    assert.equal(parsed.data.schema, "facet-core-status/1");
    assert.equal(parsed.data.tools.length, CORE_TOOLS.length);

    const bad = await runCoreMcpTool({ name: "facet_core_unknown", args: {}, ctx });
    assert.equal(bad.isError, true);
    assert.equal(JSON.parse(bad.content[0].text).error.code, "UNKNOWN_TOOL");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("real stdio MCP server speaks initialize/listTools/callTool without any dashboard", async () => {
  const home = tmp();
  const reports = path.join(home, "reports");
  fs.mkdirSync(reports, { recursive: true });
  const env = cleanEnv(home, { STEWARD_DUTY_REPORT_DIR: reports });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [FACET_CLI, "core", "mcp"],
    cwd: home,
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "facet-core-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, CORE_TOOLS.length);
    assert.ok(listed.tools.some((t) => t.name === "facet_core_steward_overview"));

    const status = await client.callTool({ name: "facet_core_status", arguments: {} });
    assert.equal(status.isError, false);
    const statusBody = JSON.parse(status.content[0].text);
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.data.data.reportsDir, reports);

    const overview = await client.callTool({ name: "facet_core_steward_overview", arguments: { recentLimit: 1 } });
    assert.equal(overview.isError, false);
    const overviewBody = JSON.parse(overview.content[0].text);
    assert.equal(overviewBody.ok, true);
    assert.equal(overviewBody.data.ok, true);
    assert.equal(overviewBody.data.reportDir, reports);
    assert.equal(overviewBody.data.reports.files, 0);
    assert.equal(overviewBody.data.escalations.live.ok, false, "no PG configured -> honest not-ok, not fake zero");

    const bad = await client.callTool({ name: "facet_core_msg_send", arguments: { from: "agent:a" } });
    assert.equal(bad.isError, true);
    assert.equal(JSON.parse(bad.content[0].text).error.code, "INVALID_ARGUMENTS");
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("facet core CLI fallback: status, tools, call, and error exit codes", () => {
  const home = tmp();
  try {
    const env = cleanEnv(home);
    const status = spawnSync(process.execPath, [FACET_CLI, "core", "status"], { encoding: "utf8", env, cwd: home });
    assert.equal(status.status, 0, status.stderr);
    const statusBody = JSON.parse(status.stdout);
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.tool, "facet_core_status");

    const tools = spawnSync(process.execPath, [FACET_CLI, "core", "tools"], { encoding: "utf8", env, cwd: home });
    assert.equal(tools.status, 0, tools.stderr);
    assert.equal(JSON.parse(tools.stdout).count, CORE_TOOLS.length);

    const call = spawnSync(process.execPath, [FACET_CLI, "core", "call", "facet_core_work_list", "--args", "{}"], { encoding: "utf8", env, cwd: home });
    assert.equal(call.status, 1);
    const work = JSON.parse(call.stdout);
    assert.equal(work.ok, false);
    assert.equal(work.tool, "facet_core_work_list");
    assert.equal(work.error.code, "PG_URL_REQUIRED", "work tools fail closed without Postgres instead of falling back to local SQLite");

    const unknown = spawnSync(process.execPath, [FACET_CLI, "core", "call", "facet_core_nope"], { encoding: "utf8", env, cwd: home });
    assert.equal(unknown.status, 1);
    assert.equal(JSON.parse(unknown.stdout).error.code, "UNKNOWN_TOOL");

    const badJson = spawnSync(process.execPath, [FACET_CLI, "core", "call", "facet_core_work_list", "--args", "[1,2]"], { encoding: "utf8", env, cwd: home });
    assert.equal(badJson.status, 2);
    assert.equal(JSON.parse(badJson.stdout).error.code, "INVALID_ARGUMENTS");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("core install writes claude-code user config, preserves existing entries, and snapshots only the env allowlist", async () => {
  const home = tmp();
  try {
    const existing = { numStartups: 3, mcpServers: { context7: { type: "http", url: "https://example.test/mcp" } } };
    fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify(existing, null, 2));
    const res = await installCoreMcp({
      target: "claude-code",
      cliPath: FACET_CLI,
      home,
      env: {
        FACET_WORK_STORE_URL: "postgres://chengsishi@127.0.0.1:5432/facet_work?schema=fleet",
        FACET_WORK_SPACE: "tide",
        FACET_PG_URI: "postgres://u:p@127.0.0.1:5432/facet",
        OPENAI_API_KEY: "must-not-leak",
        PATH: "/usr/bin",
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.file, path.join(home, ".claude.json"));
    assert.equal(res.entryName, "facet-core");
    assert.equal(res.scope, "user");
    assert.ok(res.envKeys.includes("FACET_WORK_STORE_URL"));
    assert.ok(!res.envKeys.includes("OPENAI_API_KEY"));
    assert.equal(res.envFile, path.join(home, ".facet", "core-env.json"));
    assert.deepEqual(res.mcpEnvKeys, ["FACET_CORE_ENV_FILE"]);
    const doc = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(doc.numStartups, 3, "unrelated keys preserved");
    assert.equal(doc.mcpServers.context7.type, "http", "existing MCP servers preserved");
    const entry = doc.mcpServers["facet-core"];
    assert.equal(entry.type, "stdio");
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args, [FACET_CLI, "core", "mcp"]);
    assert.deepEqual(entry.env, { FACET_CORE_ENV_FILE: path.join(home, ".facet", "core-env.json") }, "MCP config only carries the env-file pointer");
    assert.equal(JSON.stringify(entry).includes("postgres://"), false, "no PG URI in harness config");
    assert.equal(JSON.stringify(entry).includes("must-not-leak"), false, "no secret in harness config");
    assert.equal(fs.statSync(res.envFile).mode & 0o777, 0o600, "env snapshot is 0600");
    const envDoc = JSON.parse(fs.readFileSync(res.envFile, "utf8"));
    assert.equal(envDoc.schema, "facet-core-env/1");
    assert.equal(envDoc.env.FACET_WORK_STORE_URL, "postgres://chengsishi@127.0.0.1:5432/facet_work?schema=fleet");
    assert.equal(envDoc.env.FACET_WORK_SPACE, "tide");
    assert.equal(envDoc.env.OPENAI_API_KEY, undefined);

    // Idempotent upsert: still exactly one facet-core entry after a second install.
    await installCoreMcp({ target: "claude-code", cliPath: FACET_CLI, home, env: { FACET_WORK_SPACE: "tide" } });
    const doc2 = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(Object.keys(doc2.mcpServers).filter((k) => k === "facet-core").length, 1);
    assert.deepEqual(doc2.mcpServers["facet-core"].env, { FACET_CORE_ENV_FILE: path.join(home, ".facet", "core-env.json") });
    const envDoc2 = JSON.parse(fs.readFileSync(res.envFile, "utf8"));
    assert.equal(envDoc2.env.FACET_WORK_STORE_URL, undefined, "snapshot replaced, not merged");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("core install supports project scope, cursor/gemini/qwen JSON and codex TOML", async () => {
  const home = tmp();
  const project = path.join(home, "proj");
  try {
    const cc = await installCoreMcp({ target: "claude-code", project, cliPath: FACET_CLI, home, env: { FACET_WORK_SPACE: "tide" } });
    assert.equal(cc.ok, true);
    assert.equal(cc.file, path.join(project, ".mcp.json"));
    assert.equal(JSON.parse(fs.readFileSync(cc.file, "utf8")).mcpServers["facet-core"].type, "stdio");

    for (const [target, rel] of [["cursor", ".cursor/mcp.json"], ["gemini-cli", ".gemini/settings.json"], ["qwen", ".qwen/settings.json"]]) {
      const res = await installCoreMcp({ target, cliPath: FACET_CLI, home, env: {} });
      assert.equal(res.ok, true, target);
      assert.equal(res.file, path.join(home, rel));
      const doc = JSON.parse(fs.readFileSync(res.file, "utf8"));
      assert.deepEqual(doc.mcpServers["facet-core"].args, [FACET_CLI, "core", "mcp"]);
      assert.equal(doc.mcpServers["facet-core"].type, undefined, `${target} uses command/args/env entry`);
    }

    const codexPath = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexPath), { recursive: true });
    fs.writeFileSync(codexPath, 'model = "x"\n\n[mcp_servers.other]\ncommand = "other"\n');
    const codex = await installCoreMcp({ target: "codex", cliPath: FACET_CLI, home, env: { FACET_WORK_SPACE: "tide" } });
    assert.equal(codex.ok, true);
    await installCoreMcp({ target: "codex", cliPath: FACET_CLI, home, env: { FACET_WORK_SPACE: "tide" } });
    const toml = fs.readFileSync(codexPath, "utf8");
    assert.match(toml, /^model = "x"/);
    assert.match(toml, /\[mcp_servers\.other\]\ncommand = "other"/);
    assert.equal((toml.match(/^\[mcp_servers\.facet-core\]$/gm) || []).length, 1, "codex block upsert is idempotent");
    assert.match(toml, /args = \["[^"]*facet\.js", "core", "mcp"\]/);
    assert.match(toml, /"FACET_CORE_ENV_FILE" = /);
    assert.equal(toml.includes("FACET_WORK_SPACE"), false, "codex config carries only the env-file pointer");

    const unsupported = await installCoreMcp({ target: "workbuddy", cliPath: FACET_CLI, home, env: {} });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.supported, false);
    assert.equal(unsupported.mode, "cli-fallback");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("facet core install CLI writes the harness config and reports JSON", () => {
  const home = tmp();
  try {
    const r = spawnSync(process.execPath, [FACET_CLI, "core", "install", "--target", "claude-code", "--json"], {
      encoding: "utf8",
      env: cleanEnv(home, { FACET_WORK_SPACE: "tide" }),
      cwd: home,
    });
    assert.equal(r.status, 0, r.stderr);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.schema, "facet-core-install/1");
    assert.equal(body.file, path.join(home, ".claude.json"));
    const doc = JSON.parse(fs.readFileSync(body.file, "utf8"));
    assert.deepEqual(doc.mcpServers["facet-core"].args, [FACET_CLI, "core", "mcp"]);
    assert.deepEqual(doc.mcpServers["facet-core"].env, { FACET_CORE_ENV_FILE: path.join(home, ".facet", "core-env.json") });
    const envDoc = JSON.parse(fs.readFileSync(body.envFile, "utf8"));
    assert.equal(envDoc.env.FACET_WORK_SPACE, "tide");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("snapshotCoreEnv only copies the explicit allowlist", () => {
  const snap = snapshotCoreEnv({
    FACET_WORK_SPACE: "tide",
    PLATFORM_PG_URI: "pg://local",
    TIDE_PG_DATABASE: "tide",
    PATH: "/usr/bin",
    HOME: "/tmp/x",
    AWS_SECRET_ACCESS_KEY: "secret",
    FACET_RANDOM_TOKEN: "nope",
  });
  assert.deepEqual(snap, { FACET_WORK_SPACE: "tide", PLATFORM_PG_URI: "pg://local", TIDE_PG_DATABASE: "tide" });
});

test("coreAcpStdioRow carries only FACET_CORE_ENV_FILE and absolute paths", () => {
  const row = coreAcpStdioRow({
    cliPath: "/repo/facet/cli/facet.js",
    nodePath: "/opt/homebrew/bin/node",
    home: "/srv/tester",
    env: {
      FACET_WORK_SPACE: "tide",
      FACET_WORK_STORE_URL: "postgres://core:secret@127.0.0.1:5432/facet",
      YONGYI_TOKEN_CLAUDE_CODE: "role-token-must-not-leak",
      AWS_SECRET_ACCESS_KEY: "must-not-leak",
    },
  });
  assert.deepEqual(row, {
    type: "stdio",
    name: "facet-core",
    command: "/opt/homebrew/bin/node",
    args: ["/repo/facet/cli/facet.js", "core", "mcp"],
    env: [{ name: "FACET_CORE_ENV_FILE", value: "/srv/tester/.facet/core-env.json" }],
  });
  assert.equal(JSON.stringify(row).includes("secret"), false, "no env values in the ACP row");
  assert.equal(JSON.stringify(row).includes("must-not-leak"), false, "no secrets in the ACP row");
  assert.equal(coreAcpStdioRow({ cliPath: "relative/facet.js" }), null, "never guesses a relative CLI path");
  assert.equal(coreAcpStdioRow({ cliPath: "/abs/facet.js", nodePath: "node" }), null, "node must be absolute for Doubao's cleared env");
});

test("Core env snapshot is written 0600 and read back through an allowlist", async () => {
  const home = tmp();
  try {
    const envFile = path.join(home, ".facet", "core-env.json");
    await writeCoreEnvFile({
      home,
      file: envFile,
      env: {
        FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
        PLATFORM_PG_URI: "postgres://u:p@127.0.0.1:5432/facet",
        AWS_SECRET_ACCESS_KEY: "must-not-be-read",
      },
    });
    assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
    const got = await readCoreEnvFile(envFile);
    assert.deepEqual(got, {
      FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
      PLATFORM_PG_URI: "postgres://u:p@127.0.0.1:5432/facet",
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("writeCoreEnvFile preserveMissing keeps snapshot keys a partial session env omits", async () => {
  const home = tmp();
  try {
    const envFile = path.join(home, ".facet", "core-env.json");
    await writeCoreEnvFile({
      home,
      file: envFile,
      env: {
        FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
        FACET_WORK_SPACE: "tide",
      },
    });
    const first = await writeCoreEnvFile({
      home,
      file: envFile,
      env: { PLATFORM_DATA_DIR: "/tmp/facet-data" },
      preserveMissing: true,
    });
    assert.equal(first.written, true);
    assert.deepEqual(await readCoreEnvFile(envFile), {
      FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
      FACET_WORK_SPACE: "tide",
      PLATFORM_DATA_DIR: "/tmp/facet-data",
    });
    const again = await writeCoreEnvFile({
      home,
      file: envFile,
      env: { PLATFORM_DATA_DIR: "/tmp/facet-data" },
      preserveMissing: true,
    });
    assert.equal(again.written, false, "unchanged partial refresh is a no-op");
    await writeCoreEnvFile({ home, file: envFile, env: { PLATFORM_DATA_DIR: "/tmp/facet-data" } });
    assert.deepEqual(await readCoreEnvFile(envFile), { PLATFORM_DATA_DIR: "/tmp/facet-data" }, "explicit install still replaces the snapshot");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("loadCliCoreEnvDefaults fills canonical-root env from core-env without overriding or touching explicit roots", async () => {
  const home = tmp();
  try {
    const envFile = path.join(home, ".facet", "core-env.json");
    await writeCoreEnvFile({
      home,
      file: envFile,
      env: {
        FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
        FACET_WORK_SPACE: "tide",
        PLATFORM_DATA_DIR: "/tmp/facet-data",
      },
    });
    const env = { FACET_WORK_SPACE: "explicit-space" };
    const r = await loadCliCoreEnvDefaults({ env, argv: ["adm", "dataset", "build"], home });
    assert.equal(r.loaded, true);
    assert.equal(env.FACET_WORK_STORE_URL, "postgres://u:p@127.0.0.1:5432/facet_work");
    assert.equal(env.PLATFORM_DATA_DIR, "/tmp/facet-data");
    assert.equal(env.FACET_WORK_SPACE, "explicit-space", "explicit env values win over the snapshot");

    const rooted = {};
    assert.equal((await loadCliCoreEnvDefaults({ env: rooted, argv: ["work", "list", "--root", "/tmp/other"], home })).reason, "explicit-root");
    assert.deepEqual(rooted, {}, "explicit --root never inherits the canonical core-env PG URL");

    const envRooted = { FACET_ROOT: "/tmp/other" };
    assert.equal((await loadCliCoreEnvDefaults({ env: envRooted, argv: ["work", "list"], home })).reason, "explicit-root");
    assert.equal(envRooted.FACET_WORK_STORE_URL, undefined, "FACET_ROOT isolates from canonical core-env");

    const coreEnv = {};
    assert.equal((await loadCliCoreEnvDefaults({ env: coreEnv, argv: ["core", "install"], home })).reason, "core-subcommand");
    assert.deepEqual(coreEnv, {}, "facet core keeps explicit snapshot/install semantics");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("facet core status loads FACET_CORE_ENV_FILE when the harness passes no other env", () => {
  const home = tmp();
  try {
    const envFile = path.join(home, ".facet", "core-env.json");
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, JSON.stringify({
      schema: "facet-core-env/1",
      env: {
        FACET_WORK_STORE_URL: "postgres://u:p@127.0.0.1:5432/facet_work",
        FACET_WORK_SPACE: "tide",
        PLATFORM_PG_URI: "postgres://u:p@127.0.0.1:5432/facet",
      },
    }), { mode: 0o600 });
    const r = spawnSync(process.execPath, [FACET_CLI, "core", "status"], {
      encoding: "utf8",
      env: { FACET_CORE_ENV_FILE: envFile, HOME: home, PATH: process.env.PATH || "/usr/bin:/bin" },
      cwd: home,
    });
    assert.equal(r.status, 0, r.stderr);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.data.stores.workStoreConfigured, true);
    assert.equal(body.data.stores.workSpace, "tide");
    assert.equal(body.data.stores.platformPgConfigured, true);
    assert.equal(r.stdout.includes("postgres://"), false, "status reports wiring booleans, never credentials");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Core write tools require confirm, support dryRun/idempotency, and write an audit receipt", async () => {
  const home = tmp();
  try {
    const calls = [];
    const ctx = {
      cliPath: FACET_CLI,
      env: { FACET_HOME: home },
      home,
      cliRunner: async (argv) => { calls.push(argv); return { ok: true, data: { ok: true, echoed: argv.slice(0, 2) } }; },
    };
    const missing = await executeCoreTool("facet_core_work_update", { id: "card-1", action: "pause" }, ctx);
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "CONFIRMATION_REQUIRED");
    assert.equal(calls.length, 0);

    const preview = await executeCoreTool("facet_core_work_update", { id: "card-1", action: "pause", dryRun: true }, ctx);
    assert.equal(preview.ok, true);
    assert.equal(preview.data.schema, "facet-core-write-preview/1");
    assert.equal(preview.data.writes, true);
    assert.equal(preview.data.confirmationRequired, true);
    assert.equal(calls.length, 0);

    const first = await executeCoreTool("facet_core_work_update", {
      id: "card-1", action: "pause", confirm: true, idempotencyKey: "card-1-pause-1",
    }, ctx);
    assert.equal(first.ok, true);
    assert.equal(first.data.schema, "facet-core-write-result/1");
    assert.equal(first.data.targetId, "card-1");
    assert.ok(first.data.receipt.id.startsWith("fcr_"));
    assert.equal(first.data.receipt.confirmed, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 3), ["work", "pause", "card-1"]);

    const replay = await executeCoreTool("facet_core_work_update", {
      id: "card-1", action: "pause", confirm: true, idempotencyKey: "card-1-pause-1",
    }, ctx);
    assert.equal(replay.ok, true);
    assert.equal(replay.data.receipt.idempotent, true);
    assert.equal(replay.data.receipt.originalReceiptId, first.data.receipt.id);
    assert.equal(calls.length, 1, "idempotent replay does not call the CLI again");

    const conflict = await executeCoreTool("facet_core_work_update", {
      id: "card-1", action: "resume", confirm: true, idempotencyKey: "card-1-pause-1",
    }, ctx);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.equal(calls.length, 1);

    const attention = await executeCoreTool("facet_core_attention_decide", {
      id: "attn-1", action: "approve", actor: "owner@local", reason: "核对过", confirm: true,
    }, ctx);
    assert.equal(attention.ok, true);
    assert.deepEqual(calls.at(-1).slice(0, 4), ["attention", "approve", "--id", "attn-1"]);

    const goal = await executeCoreTool("facet_core_goal_update", {
      goalId: "goal-1", action: "event", eventType: "ci_green", note: "green", confirm: true,
    }, ctx);
    assert.equal(goal.ok, true);
    assert.deepEqual(calls.at(-1).slice(0, 5), ["goal", "event", "--goal", "goal-1", "--type"]);

    const auditFile = path.join(home, ".facet", "core", "audit.jsonl");
    const auditLines = fs.readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(auditLines.length, 4, "write + replay + attention + goal audit lines");
    assert.equal(auditLines[0].ok, true);
    assert.equal(auditLines[1].idempotent, true);
    assert.equal(fs.statSync(auditFile).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(home, ".facet", "core", "receipts.json")), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
