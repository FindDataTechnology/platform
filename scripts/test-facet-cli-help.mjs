#!/usr/bin/env node
// ── facet CLI help contract (facet-cli-catalog-contract) ────────────────────
//
// The catalog is the single source of truth: the human usage text, `help --json`
// and `facet <cmd> --help` all derive from one table. These assertions pin the
// two things that can silently rot:
//   1. the table's command set EQUALS the set the dispatcher accepts (read from
//      the if-else chain — the dispatcher was deliberately NOT table-driven),
//   2. every pre-catalog usage line is still there, verbatim and in order
//      (the "逐字 diff 闸" from the design: a table that drops a line is a
//      silent documentation loss).
//
//   node --test scripts/test-facet-cli-help.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
// The CLI is i18n'd and these assertions quote the zh catalog; pin the
// locale so an English CI runner reports the same strings.
process.env.FACET_LANG = "zh-CN";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "facet", "cli", "facet.js");
const cli = await import(new URL("../facet/cli/facet.js", import.meta.url).href);

function runCli(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, FACET_LANG: "zh-CN" }, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err?.code ?? 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

// The command block as shipped BEFORE the catalog refactor (2026-12-09). Every
// line here must still appear, in this order, in renderUsage(). New commands
// (packs/cmd) are allowed to be inserted; losing or rewording an old line is not.
const LEGACY_COMMAND_LINES = [
  "  facet install <packRef> [--target claude-code|cursor|zcode|codex|gemini-cli|qwen|opencode|qoder|pi|openclaw|hermes|trae|workbuddy]",
  "                          [--project <dir>] [--base <url>] [--registry <url>]",
  "                          [--write-mcp|--no-write-mcp] [--oauth [--oauth-client <id>]]",
  "  facet update [packRef] [--target <t>] [--base <url>] [--dry-run]   # 重取最新版快照，三向合并（base/ours/theirs）",
  "  facet uninstall <packRef> [--target <t>] [--force]   # 只撤台账登记过的字节（MCP 配置不动）",
  "  facet list [--base <url>] [--line <l>] [--limit <n>] [--json]     # 列目录（不知 id 时用）",
  "  facet search <关键词> [--base <url>] [--line <l>] [--limit <n>] [--json]",
  "  facet auth [packRef] [--target <t>] [--project <dir>] [--write-mcp]",
  "                          [--server <name>] [--status] [--refresh] [--no-open]",
  "  facet connect [--key wgk-…] [--registry <url>] [--clear] [--show] [--no-open]",
  "  facet provider [--base-url <url> --api-key <key> [--model <name>] [--provider <type>]] [--show] [--clear]",
  "                          # 你自己的模型凭证（BYOK）：落 ~/.facet/provider.json（0600）",
  // 2026-12-13 95e4292be：--harness 扩为 dsh|acp|<catalog-id>（任何已装 ACP 入口）。
  // 本断言的语义是「legacy 段落原样保留」——期望值跟随当期真值，不是冻结旧版。
  '  facet chat [--prompt "..." ] [--harness dsh|acp|<catalog-id>] [--pack <packRef> [--agent <id>]]',
  "                          [--mode auto|solo|coordinator] [--base-url <url> --api-key <key> --model <name>]",
  "                          # 在本机跑一轮会话（状态在 ~/.facet/chat）；默认内建 dsh，",
  "                          # 用 provider 解析出的凭证直连，不触达平台",
  "                          # --pack：把包的 persona+技能装进会话工作区再跑（不开控制台/IDE）",
  '  facet run --pack <packRef> --role <roleId> --task "..." [--endpoint <url>] [--a2a-token <t>]',
  "                          # 把一个任务派给包里的岗位：声明 a2a 且给了端点 → 调 A2A；",
  "                          # 否则本地 createSession 跑（同一套 persona+技能物化），并如实报路径",
  "  facet prefs <agent-slug> [--key sk-…] [--wanxing <url>]",
  "                          [--set-callback <url> <secret>] [--set-reap <minutes>]",
  "                          [--clear callback|reap|all] [--show]",
  "  facet router on|off [--direct <skill>[,<skill>…]] [--status]",
  "                          # 本地技能路由开关（harness-skill-router）；--direct 列保持直连的技能",
  "  facet key provision [--target <t>] [--key sk-…] [--router <url>]",
  "                          [--email <e> --password <p>] [--group <id>] [--name <n>]",
  "  facet key status [--key sk-…] [--router <url>]",
  "  facet publish <manifest.json | packRef> [--from <自部署实例>] [--listing <挂牌.json>] [--dry-run]",
  "                          [--market <url>] [--pack-id <官方id>] [--new] [--no-open]",
  '  facet init [--repo <dir>] [--goal "..."] [--out <dir>] [--factory tide|default] [--force]',
  "                          # 扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
  "  facet self-test [--target <t>]    # 凭据自检：三种状态各断言一次（离线，不碰真 ~/.facet）",
  "  facet help | --version",
];

// The dispatcher's accepted set, read from the source. It is a hand-written
// if-else chain on purpose (design D3: help refactor only, no table-driven
// dispatch), so the agreement is asserted against the real chain text. Two
// shapes exist: `opts.command === "x"` and the rawArgs intercepts
// (`if (rawArgs[0] === "x") { … process.exit(…) }`) used by tide/task/metrics
// — those used to be invisible here, which read `metrics` as a ghost command
// (2026-12-22, CI shard 5 red).
async function dispatchedCommands() {
  const src = await readFile(CLI, "utf8");
  const names = new Set([...src.matchAll(/opts\.command === "([^"]+)"/g)].map((m) => m[1]));
  const intercepted = [...src.matchAll(/if \(rawArgs\[0\] === "([^"]+)"\) \{/g)].map((m) => m[1]);
  // `tide`/`task` are dispatcher aliases documented in the notes block, not
  // catalog entries (their surface is owned by tide's own CLI).
  for (const name of intercepted) if (name !== "tide" && name !== "task") names.add(name);
  return names;
}

test("the catalog's command set equals the dispatcher's accepted set", async () => {
  const accepted = await dispatchedCommands();
  // A catalog entry may carry `aliases` (e.g. dashboard ← board). The dispatcher
  // accepts both names; the catalogued set is name + aliases so the two match.
  const catalogued = new Set(cli.COMMANDS.flatMap((c) => [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]));
  assert.deepEqual(
    [...catalogued].sort(),
    [...accepted].sort(),
    "facet help --json must list exactly the commands the dispatcher accepts (no ghost, no omission)",
  );
  assert.ok(accepted.has("packs") && accepted.has("cmd"), "packs/cmd are dispatched");
  assert.ok(accepted.size >= 22, `expected the full surface, got ${accepted.size}`);
});

test("every catalog entry carries the machine-readable fields", () => {
  for (const c of cli.COMMANDS) {
    assert.ok(c.name && typeof c.name === "string", "name");
    assert.ok(c.summary && typeof c.summary === "string", `${c.name}: summary`);
    assert.ok(typeof c.usage === "string" && c.usage.includes(`facet ${c.name}`) || c.name === "help" || c.name === "version", `${c.name}: usage names the command`);
    assert.ok(Array.isArray(c.usageLines) && c.usageLines.length > 0, `${c.name}: usageLines`);
    assert.ok(Array.isArray(c.flags), `${c.name}: flags`);
    assert.ok(Array.isArray(c.subcommands), `${c.name}: subcommands`);
    assert.ok(c.exitCodes && typeof c.exitCodes === "object" && Object.keys(c.exitCodes).length > 0, `${c.name}: exitCodes`);
    assert.ok(Array.isArray(c.examples), `${c.name}: examples`);
    assert.ok(Array.isArray(c.details), `${c.name}: details`);
  }
  // Unique names: two entries with one name would make `<cmd> --help` ambiguous.
  assert.equal(new Set(cli.COMMANDS.map((c) => c.name)).size, cli.COMMANDS.length);
});

test("renderUsage keeps every legacy command line, verbatim and in order", () => {
  cli.setLocale("zh-CN"); // these verify the Chinese SOURCE is intact
  const lines = cli.renderUsage().split("\n");
  let at = 0;
  for (const legacy of LEGACY_COMMAND_LINES) {
    const found = lines.indexOf(legacy, at);
    assert.ok(found >= 0, `missing or reordered: ${JSON.stringify(legacy)}`);
    at = found + 1;
  }
  cli.setLocale("en");
});

test("renderUsage keeps the long notes tail (content unchanged by the split)", () => {
  cli.setLocale("zh-CN"); // verify the Chinese source notes are intact
  const text = cli.renderUsage();
  for (const anchor of [
    "  <packRef>  智能体 id（市场详情页可见）或含 id 的 URL；--pack 另接受本地",
    "  auth 子命令（免键连接，add-universal-keyless-mcp-auth）：按能力表选道—",
    "  init 子命令（facet-init-pack-factory 1.x）：扫目标仓的「远端 main」",
    "目标布局（技能同为 <dotdir>/skills/<skill>/SKILL.md）：",
    "说明：安装即版本快照（不产生订阅）；MCP 需 registry 账号凭据，端点仅打印。",
  ]) {
    assert.ok(text.includes(anchor), `notes tail lost: ${JSON.stringify(anchor)}`);
  }
  assert.ok(text.includes("说明：安装即版本快照（不产生订阅）；MCP 需 registry 账号凭据，端点仅打印。"), "the legacy tail line is still present");
  // …and the tide subcommand note now closes the notes block.
  assert.ok(text.trimEnd().includes("facet tide <status|list|show|events|dispatch|ask|flow|closeout>"), "tide note appended");
  cli.setLocale("en");
});

test("facet help --json is the catalog, parseable, and free of prose", async () => {
  const r = await runCli(["help", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.ok(Array.isArray(doc), "a JSON array, exactly JSON.stringify(COMMANDS)");
  assert.deepEqual(doc.map((c) => c.name).sort(), cli.COMMANDS.map((c) => c.name).sort());
  for (const c of doc) {
    for (const key of ["name", "summary", "usage", "flags", "subcommands", "exitCodes"]) {
      assert.ok(key in c, `${c.name}: missing ${key}`);
    }
  }
  // A machine consumer must not have to strip decoration: every line is JSON
  // or part of it (no "facet v… — …" banner).
  assert.ok(!r.stdout.startsWith("facet v"), "no human banner in the JSON mode");
});

test("facet help still prints the human usage and exits 0", async () => {
  const r = await runCli(["help"]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes("用法：") || r.stdout.includes("Usage:"), "usage header (zh-CN or en)");
  assert.ok(r.stdout.includes("  facet packs [--json]"));
});

test("facet <cmd> --help prints one command only (and its flags + exit codes)", async () => {
  const r = await runCli(["install", "--help"]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.startsWith("facet install"), "starts with the command, not the catalog");
  assert.ok(r.stdout.includes("  facet install <packRef>"), "its own usage");
  assert.ok(!r.stdout.includes("facet publish <manifest.json"), "no other command's usage");
  assert.ok(!r.stdout.includes("  facet chat ["), "no other command's usage");
  assert.ok(r.stdout.includes("--write-mcp"), "flags are listed");
  assert.ok(r.stdout.includes("Exit codes:") || r.stdout.includes("退出码："), "exit codes are listed (en or zh)");
});

test("facet <cmd> --help --json is the same entry, structured", async () => {
  const r = await runCli(["key", "--help", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.name, "key");
  assert.deepEqual(doc.subcommands.map((s) => s.name), ["provision", "status"], "subcommands ride along");
  assert.ok(doc.exitCodes["0"]);
});

test("facet help <cmd> is an alias of <cmd> --help", async () => {
  const a = await runCli(["help", "run"]);
  const b = await runCli(["run", "--help"]);
  assert.equal(a.code, 0);
  assert.equal(a.stdout, b.stdout);
});

test("unknown command's --help is an error pointing at facet help", async () => {
  const r = await runCli(["nonsense", "--help"]);
  assert.notEqual(r.code, 0, "unknown help must not look like success");
  assert.match(r.stderr, /Unknown command|未知命令/);
  assert.match(r.stderr, /facet help/);
  assert.equal(r.stdout.trim(), "", "nothing on stdout that a parser could mistake for help");
});

test("single-command rendering never leaks the rest of the catalog", () => {
  const text = cli.commandHelpText(cli.commandByName("packs"));
  assert.ok(text.includes("facet packs"));
  assert.ok(!text.includes("facet install <packRef>"));
  assert.ok(!text.includes("Usage:\n  facet chat"));
  const json = cli.commandHelpJson(cli.commandByName("cmd"));
  assert.equal(json.name, "cmd");
  assert.ok(json.usage.includes("facet cmd <packRef> <command>"));
});
