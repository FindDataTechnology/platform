// ── facet CLI declarative-module install/uninstall (§4.6) ───────────────────
//
// Runs the real CLI against a stub market in an isolated FACET_HOME, so the
// assertions are about bytes on disk rather than about a helper returning the
// right object. The three claims: install writes the four kinds where the
// catalog says and records them; uninstall removes exactly those bytes and
// nothing else; a harness that declares no location gets an honest skip.
//
//   node --test scripts/test-facet-cli-modules.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const tmp = mkdtempSync(path.join(tmpdir(), "facet-modules-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const CLI = path.resolve("facet/cli/facet.js");

const packWithModules = (id) => ({
  id, name: `pack ${id}`, version: 1, visibility: "public",
  manifest: {
    skills: [{ name: `${id}-skill`, description: "d" }],
    instructions: [{ title: `${id} 指引`, content: `${id} instruction body` }],
    commands: [{ name: `${id}-cmd`, description: "做一件事", prompt: `${id} command prompt` }],
    rules: [{ name: `${id}-rule`, content: `${id} rule body` }],
    subagents: [{ name: `${id}-sub`, description: "审阅", prompt: `${id} subagent prompt` }],
  },
});

function stubMarket() {
  const state = { packs: {}, hits: [] };
  const app = express();
  app.get("/api/packs/:id", (req, res) => {
    state.hits.push(`GET /api/packs/${req.params.id}`);
    const p = state.packs[req.params.id];
    if (!p) return res.status(404).json({ error: "Pack not found" });
    res.json(p.detail);
  });
  app.get("/api/packs/:id/versions/:v/skills/:name.md", (req, res) => {
    res.set("Content-Type", "text/markdown").send(`---\nname: "${req.params.name}"\ndescription: "d"\n---\n\n# ${req.params.name}\n`);
  });
  const server = http.createServer(app).listen(0);
  return {
    state,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  };
}

const newHome = () => path.join(tmp, `home-${Math.random().toString(36).slice(2)}`);

async function facet(args, { home, expectFail = false } = {}) {
  // The CLI is i18n'd and these assertions quote the zh catalog; pin the
  // locale so an English CI runner reports the same strings.
  const env = { ...process.env, FACET_LANG: "zh-CN", FACET_HOME: home, FACET_APPLIED_PATH: path.join(home, ".facet", "applied.json") };
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { env });
    return { code: 0, stdout };
  } catch (e) {
    if (!expectFail) throw e;
    return { code: e.code ?? 1, stdout: String(e.stdout || ""), stderr: String(e.stderr || "") };
  }
}

test("install writes the four kinds where the catalog says, and records each", async () => {
  const market = await stubMarket();
  market.state.packs["pk-m"] = { detail: packWithModules("pk-m") };
  const home = newHome();
  await facet(["install", "pk-m", "--target", "claude-code", "--base", market.base], { home });

  const instructions = path.join(home, ".claude", "CLAUDE.md");
  assert.ok(readFileSync(instructions, "utf8").includes("pk-m instruction body"));
  assert.ok(readFileSync(path.join(home, ".claude", "commands", "pk-m-cmd.md"), "utf8").includes("pk-m command prompt"));
  assert.ok(readFileSync(path.join(home, ".claude", "rules", "pk-m-rule.md"), "utf8").includes("pk-m rule body"));
  assert.ok(readFileSync(path.join(home, ".claude", "agents", "pk-m-sub.md"), "utf8").includes("pk-m subagent prompt"));

  const ledger = JSON.parse(readFileSync(path.join(home, ".facet", "applied.json"), "utf8"));
  const kinds = ledger.records.filter((r) => r.packId === "pk-m").map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["commands", "instructions", "rules", "skills", "subagents"]);

  await market.close();
});

test("uninstall removes only the pack's bytes; user content and MCP config survive", async () => {
  const market = await stubMarket();
  market.state.packs["pk-u"] = { detail: packWithModules("pk-u") };
  const home = newHome();
  // User's own content in the same instruction file, and an MCP config from a
  // previous install of a different pack.
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# 我的项目约定\n\n不要动这段。\n");
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { other: { type: "http", url: "https://x/mcp" } } }));
  const before = readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8");
  const mcpBefore = readFileSync(path.join(home, ".claude.json"), "utf8");

  await facet(["install", "pk-u", "--target", "claude-code", "--base", market.base], { home });
  const withBlock = readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8");
  assert.ok(withBlock.length > before.length, "install added a block to the user's file");

  await facet(["uninstall", "pk-u", "--target", "claude-code"], { home });

  assert.equal(readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8"), before, "instructions file is byte-identical to before install");
  assert.equal(readFileSync(path.join(home, ".claude.json"), "utf8"), mcpBefore, "MCP config untouched");
  assert.equal(existsSync(path.join(home, ".claude", "commands", "pk-u-cmd.md")), false, "command block removed");
  assert.equal(existsSync(path.join(home, ".claude", "skills", "pk-u-skill")), false, "skill dir removed");
  const ledger = JSON.parse(readFileSync(path.join(home, ".facet", "applied.json"), "utf8"));
  assert.equal(ledger.records.filter((r) => r.packId === "pk-u").length, 0, "ledger entries cleared");

  await market.close();
});

test("a hand-edited block is warned about, not deleted, without --force", async () => {
  const market = await stubMarket();
  market.state.packs["pk-e"] = { detail: packWithModules("pk-e") };
  const home = newHome();
  // cursor declares no commands/rules/subagents dirs, so only instructions and
  // skills land — which also proves the unsupported kinds are skipped honestly.
  const out = await facet(["install", "pk-e", "--target", "cursor", "--base", market.base], { home });
  assert.match(out.stdout, /不支持的模块/, "the install report names the skipped kinds");
  assert.equal(existsSync(path.join(home, ".cursor", "rules")), false, "no guessed rules dir was created");

  // Hand-edit the block that did land.
  const file = path.join(home, ".cursor", "skills", "pk-e-skill", "SKILL.md");
  writeFileSync(file, readFileSync(file, "utf8") + "\n手改的内容\n");

  const un = await facet(["uninstall", "pk-e", "--target", "cursor"], { home });
  assert.match(un.stdout, /被手工改过|被改过|编辑/, "uninstall reports the edited block");
  assert.ok(existsSync(file), "the edited skill dir was NOT deleted");

  await market.close();
});

test("uninstall of a pack with no records deletes nothing", async () => {
  const home = newHome();
  mkdirSync(path.join(home, ".facet"), { recursive: true });
  writeFileSync(path.join(home, ".facet", "applied.json"), JSON.stringify({ records: [] }));
  const out = await facet(["uninstall", "pk-unknown", "--target", "claude-code"], { home });
  assert.match(out.stdout, /不删任何字节/);
});

// ── facet-pack-command-surface: install --json, offline read, run a command ──
// The three claims this change makes, each asserted against real bytes:
//   1. install --json emits ONE machine object (no prose) and records a slim
//      manifest on the installed.json row,
//   2. `facet packs` reads that row OFFLINE (zero requests) and never hides a
//      legacy row it could not resolve,
//   3. `facet cmd` runs a declared command through the chat substrate by
//      resolving the pack from the ledger — and refuses an unknown command by
//      naming the ones that exist.

const packWithCommands = (id) => ({
  id, name: `pack ${id}`, version: 3, visibility: "public",
  manifest: {
    skills: [{ name: `${id}-skill`, description: "干活的技能" }],
    agents: [
      { id: "writer", name: "写手", persona: "你是写手。", resources: { skills: [`${id}-skill`] } },
      { id: "reviewer", name: "审阅", persona: "你是审阅。" },
    ],
    commands: [
      { name: "greet", description: "打招呼", prompt: "写一句问候" },
      { name: "review", description: "复核", prompt: "复核上一轮结果" },
    ],
    mcpServers: [{ registryName: "fd-memory", allowTools: ["search"] }],
    // The slim projection must not carry these: they are what would bloat a
    // globally shared ledger file as packs accumulate.
    history: [{ version: 1, note: "x".repeat(4000) }],
    i18n: { "zh-CN": { long: "y".repeat(4000) } },
  },
});

const jsonLine = (stdout) => {
  const lines = String(stdout).trim().split("\n");
  assert.equal(lines.length, 1, `--json must be exactly one line, got:\n${stdout}`);
  return JSON.parse(lines[0]);
};

test("install --json is one machine object and records a slim manifest", async () => {
  const market = await stubMarket();
  market.state.packs["pk-j"] = { detail: packWithCommands("pk-j") };
  const home = newHome();
  const out = await facet(["install", "pk-j", "--target", "claude-code", "--base", market.base, "--json"], { home });
  const doc = jsonLine(out.stdout);

  assert.equal(doc.ok, true);
  assert.equal(doc.packId, "pk-j");
  assert.equal(doc.version, 3);
  assert.equal(doc.target, "claude-code");
  assert.equal(doc.scope, "用户级");
  assert.ok(doc.written.some((p) => p.endsWith("SKILL.md")), "skill files are reported");
  assert.ok(doc.written.some((p) => p.endsWith("pk-j-cmd.md")) === false, "commands land one file per command");
  assert.ok(doc.written.some((p) => p.endsWith("/commands/greet.md")), "declared command file is reported");
  assert.deepEqual(doc.skippedKinds, [], "claude-code declares every module location");
  // No call credentials in this FACET_HOME → the MCP reference is honestly a
  // key requirement, not a written config.
  assert.deepEqual(doc.mcp.map((m) => [m.registryName, m.status]), [["fd-memory", "needs-key"]]);

  const row = JSON.parse(readFileSync(path.join(home, ".facet", "installed.json"), "utf8")).installs
    .find((r) => r.packId === "pk-j");
  assert.ok(row.manifest, "the row carries a manifest");
  assert.deepEqual(row.manifest.commands.map((c) => c.name), ["greet", "review"], "commands are readable offline");
  assert.equal(row.manifest.commands[0].prompt, "写一句问候", "the prompt is stored verbatim (a truncated one would run a different command)");
  assert.deepEqual(row.manifest.agents.map((a) => a.id), ["writer", "reviewer"]);
  assert.equal(row.manifest.agents[0].persona, "你是写手。");
  assert.deepEqual(row.manifest.agents[0].resources.skills, ["pk-j-skill"], "resource narrowing survives — offline runs stay narrowed");
  assert.deepEqual(row.manifest.mcpServers, [{ registryName: "fd-memory", allowTools: ["search"] }]);
  assert.equal(row.manifest.history, undefined, "history must not ride into the shared ledger");
  assert.equal(row.manifest.i18n, undefined, "i18n must not ride into the shared ledger");
  assert.ok(JSON.stringify(row.manifest).length < 24_000, "slim projection stays small");

  await market.close();
});

test("install --json failure is ok:false + exit 1, still one JSON line", async () => {
  const market = await stubMarket();
  const home = newHome();
  const r = await facet(["install", "nope", "--target", "claude-code", "--base", market.base, "--json"], { home, expectFail: true });
  assert.equal(r.code, 1);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  const doc = JSON.parse(r.stdout.trim());
  assert.equal(doc.ok, false);
  assert.match(doc.error, /未找到/);
  await market.close();
});

test("facet packs --json lists an installed pack offline, with no network call", async () => {
  const market = await stubMarket();
  market.state.packs["pk-o"] = { detail: packWithCommands("pk-o") };
  const home = newHome();
  await facet(["install", "pk-o", "--target", "claude-code", "--base", market.base, "--json"], { home });
  market.state.hits.length = 0; // count only what `packs` does

  const out = await facet(["packs", "--json"], { home });
  const doc = JSON.parse(out.stdout);
  assert.equal(market.state.hits.length, 0, "the ledger row answers; packs must not fetch");
  assert.equal(doc.packs.length, 1);
  const row = doc.packs[0];
  assert.equal(row.manifestSource, "installed");
  assert.deepEqual(row.agents.map((a) => a.id), ["writer", "reviewer"]);
  assert.deepEqual(row.commands.map((c) => c.name), ["greet", "review"]);
  assert.deepEqual(row.mcpServers, ["fd-memory"]);
  assert.deepEqual(doc.commands.map((c) => c.name), ["greet", "review"], "the cross-pack command overview");
  await market.close();
});

test("facet packs falls back for a legacy row: registry when reachable, null when not", async () => {
  const market = await stubMarket();
  market.state.packs["pk-l"] = { detail: packWithCommands("pk-l") };
  const home = newHome();
  // A row as the old CLI wrote it: no manifest, but the source market is known.
  mkdirSync(path.join(home, ".facet"), { recursive: true });
  writeFileSync(path.join(home, ".facet", "installed.json"), JSON.stringify({
    installs: [{ packId: "pk-l", name: "老的", target: "cursor", scope: "用户级", version: 2, base: market.base, installedAt: "2026-10-01T00:00:00Z" }],
  }, null, 2));

  const online = JSON.parse((await facet(["packs", "--json"], { home })).stdout);
  assert.equal(online.packs[0].manifestSource, "registry", "reachable market → re-fetched and labelled");
  assert.deepEqual(online.packs[0].commands.map((c) => c.name), ["greet", "review"]);

  await market.close();
  const offline = JSON.parse((await facet(["packs", "--json"], { home })).stdout);
  assert.equal(offline.packs.length, 1, "an unresolvable legacy row is still listed, never silently dropped");
  assert.equal(offline.packs[0].manifestSource, null);
  assert.ok(offline.packs[0].manifestError, "and it says why the manifest is missing");
  assert.equal(offline.packs[0].manifest, null, "no invented content");
});

test("facet packs <packId> --json carries the on-disk landing spots", async () => {
  const market = await stubMarket();
  market.state.packs["pk-d"] = { detail: packWithCommands("pk-d") };
  const home = newHome();
  await facet(["install", "pk-d", "--target", "claude-code", "--base", market.base, "--json"], { home });
  const doc = JSON.parse((await facet(["packs", "pk-d", "--json"], { home })).stdout);
  const row = doc.packs[0];
  assert.ok(row.paths.length >= 2, `expected skills + command paths, got ${JSON.stringify(row.paths)}`);
  assert.ok(row.paths.some((p) => p.kind === "skills" && p.path.startsWith(home)), "skill path is under this home");
  assert.ok(row.paths.some((p) => p.kind === "commands"), "command block path is recorded");
  await market.close();
});

test("facet cmd names the existing commands instead of running something else", async () => {
  const market = await stubMarket();
  market.state.packs["pk-c"] = { detail: packWithCommands("pk-c") };
  const home = newHome();
  await facet(["install", "pk-c", "--target", "claude-code", "--base", market.base, "--json"], { home });
  await market.close(); // prove the command lookup comes from the ledger

  const r = await facet(["cmd", "pk-c", "nope"], { home, expectFail: true });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /没有命令「nope」/);
  assert.match(r.stderr, /greet、review/, "the refusal names what DOES exist");
});

test("facet cmd resolves the pack from the ledger and stops at the provider gate", async () => {
  const market = await stubMarket();
  market.state.packs["pk-g"] = { detail: packWithCommands("pk-g") };
  const home = newHome();
  await facet(["install", "pk-g", "--target", "claude-code", "--base", market.base, "--json"], { home });
  await market.close();

  // Multi-role pack: no --agent is a refusal, not a guess.
  const noAgent = await facet(["cmd", "pk-g", "greet"], { home, expectFail: true });
  assert.equal(noAgent.code, 1);
  assert.match(noAgent.stderr, /有 2 个岗位.*--agent/);

  // With a role named it proceeds to the session and reports the missing
  // credential — i.e. it got past pack resolution and command lookup offline.
  const named = await facet(["cmd", "pk-g", "greet", "--agent", "writer"], { home, expectFail: true });
  assert.equal(named.code, 1);
  assert.match(named.stderr, /未配置 provider/);
  assert.ok(!named.stderr.includes("没有命令"), "the command was found");
  assert.ok(!named.stderr.includes("pack 未找到"), "the pack came from the ledger, not the (closed) market");
});

test("facet cmd takes two positionals; extra words are rejected", async () => {
  const home = newHome();
  const r = await facet(["cmd", "a", "b", "c"], { home, expectFail: true });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /只接两个位置参数/);
});

// ── Pure projections + tide's facet call builder ────────────────────────────
test("slimManifest keeps the offline-needed fields and nothing else", async () => {
  const { slimManifest } = await import("../facet/cli/facet.js");
  // Single-persona pack: no agents[], instructions as a STRING. packAgents()
  // synthesizes one "default" role — the ledger must carry it or an offline run
  // would answer "no role to run" for a pack that has one.
  const slim = slimManifest({
    name: "单岗包", version: 7, instructions: "你是单岗。",
    skills: [{ name: "s1", description: "d1", content: "x".repeat(5000) }],
    commands: [{ name: "c1", description: "dc", prompt: "p1", extra: "dropped" }],
    mcpServers: [{ registryName: "m1", allowTools: ["a"], url: "https://x" }],
    history: [{ v: 1 }], i18n: { zh: {} }, description: "dropped too",
  }, { name: "单岗包", version: "7" });
  assert.deepEqual(Object.keys(slim).sort(), ["agents", "commands", "mcpServers", "name", "skills", "version"]);
  assert.equal(slim.version, "7");
  assert.deepEqual(slim.agents, [{ id: "default", name: "单岗包", persona: "你是单岗。" }]);
  assert.deepEqual(slim.skills, [{ name: "s1", description: "d1" }], "skill CONTENT does not ride along");
  assert.deepEqual(slim.commands, [{ name: "c1", description: "dc", prompt: "p1" }], "unknown command keys dropped, prompt kept");
  assert.deepEqual(slim.mcpServers, [{ registryName: "m1", allowTools: ["a"] }]);
});

test("tide's facet call is FACET_BIN-driven and carries harness/model", async () => {
  const tide = await import("../scripts/tide.mjs");
  const before = process.env.FACET_BIN;
  try {
    process.env.FACET_BIN = "/usr/local/bin/facet";
    const a = tide.facetChatArgs({ prompt: "hi", work: "/w", harness: "acp", model: "m-1", json: true });
    assert.equal(a.command, "/usr/local/bin/facet", "an executable on PATH is run as-is");
    assert.deepEqual(a.args, ["chat", "--harness", "acp", "--mode", "solo", "--json", "--work", "/w", "--model", "m-1", "--prompt", "hi"]);

    // A packaged script path needs this node to run it.
    process.env.FACET_BIN = "/repo/facet/cli/facet.js";
    const b = tide.facetChatArgs({ prompt: "x" });
    assert.equal(b.command, process.execPath);
    assert.deepEqual(b.args.slice(0, 2), ["/repo/facet/cli/facet.js", "chat"]);
    assert.equal(b.args.includes("--harness"), true);
    assert.equal(b.args[b.args.indexOf("--harness") + 1], "acp", "default harness is acp");
    assert.deepEqual(b.args.slice(-2), ["--prompt", "x"]);

    delete process.env.FACET_BIN;
    assert.equal(tide.facetLaunch().command, "facet", "unset falls back to PATH's facet");
  } finally {
    if (before === undefined) delete process.env.FACET_BIN;
    else process.env.FACET_BIN = before;
  }
});

test("tide CLI: help is exit 0, unknown is not, and the reads have --json", async () => {
  const tmpDb = path.join(tmp, "tide-cli.db");
  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(tmpDb);
  const wave = ledger.createWave({ customId: "w-json", fleetId: "f-test" });
  ledger.createTask({ taskId: "t-1", waveId: wave.waveId, changeId: "chg-1", repo: "/r", baseSha: "abc1234", branch: "main", acceptance: [{ id: "a", kind: "text", expect: "x" }] });
  ledger.recordTaskEvent("t-1", "task.started", { detail: { note: "hi" } });

  const TIDE = path.resolve("scripts/tide.mjs");
  const tide = (args) => new Promise((resolve) => {
    execFile(process.execPath, [TIDE, ...args], { env: { ...process.env, TIDE_DB: tmpDb }, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err?.code ?? 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

  const help = await tide(["help"]);
  assert.equal(help.code, 0, "an explicit help request is not a usage error");
  assert.match(help.stdout, /用法: tide/);
  assert.equal((await tide(["--help"])).code, 0);
  assert.equal((await tide([])).code, 0, "bare tide stays exit 0");
  const unknown = await tide(["nonsense"]);
  assert.notEqual(unknown.code, 0, "unknown subcommand must fail");
  assert.match(unknown.stderr, /tide help/);

  const status = JSON.parse((await tide(["status", "--json"])).stdout);
  assert.ok(Array.isArray(status.waves));
  assert.equal(status.waves[0].waveId, wave.waveId);
  assert.equal(status.waves[0].tasks, 1);
  assert.equal(status.waves[0].counts.queued, 1);

  const list = JSON.parse((await tide(["list", "--json"])).stdout);
  assert.deepEqual(list.waves[0].tasks.map((t) => t.taskId), ["t-1"]);

  const show = JSON.parse((await tide(["show", "t-1", "--json"])).stdout);
  assert.equal(show.task.taskId, "t-1");
  assert.ok(Array.isArray(show.events) && show.events.length >= 2, "task.created + task.started");

  const events = JSON.parse((await tide(["events", "t-1", "--json"])).stdout);
  assert.ok(Array.isArray(events), "events --json is the event array itself");
  assert.ok(events.some((e) => e.kind === "task.started"));
});
