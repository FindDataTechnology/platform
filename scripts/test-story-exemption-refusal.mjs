// ── tide-story-exemption-gate 1.2 — 派发面故事豁免闸 ─────────────────────────
// Acceptance: node --test scripts/test-story-exemption-refusal.mjs
//
// 约束 pattern-change-needs-blueprint-story：story: none 是例外，豁免理由必须
// 用约束表格里的机器可读前缀（纯工具/测试基建： / 一次性事故修复： /
// 规格补记（承载 change：<id>）：）。本文件对拍：
//   · 非法豁免（自由文本「机制面」/缺理由/坏规格补记）→ 新派发被拒，理由码
//     story_exemption_invalid（纯函数 + 真实 CLI 进程）；
//   · 三类合法豁免、已声明 stories 的 change → 不拒（纯函数 + 真实 CLI 进程）；
//   · TIDE_STORY_GATE=0 → 字节等价关闸（不读文件、不解析、直接放行；真实进程恢复派发）；
//   · 已有在途卡不打断：拒绝发生在 wave/台账打开之前，已有台账（含真实 sqlite
//     在途行）原样不动。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { cleanLedgerEnv } from "../lib/test-ledger-env.js";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "tide-run-backlog.mjs");
const {
  STORY_EXEMPTION_INVALID,
  isLegalStoryExemptReason,
  storyGateEnabled,
  storyExemptionDispatchGate,
  storyGateRefusalsOf,
} = await import("./tide-run-backlog.mjs");
const {
  configureWaveLedgerDb,
  createWave,
  createTask,
  getWaveDb,
  closeWaveDb,
} = await import("../lib/wave-ledger.js");

const dirs = [];

function proposalWith(reason) {
  return `---\nstory: none\nstory_exempt_reason: ${reason}\n---\n\n# Proposal: fixture\n`;
}

function proposalStories() {
  return "---\nstories: [us-fixture]\n---\n\n# Proposal: fixture\n";
}

function fixtureRepo(changes) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "story-exempt-gate-"));
  dirs.push(repo);
  for (const [id, proposal] of Object.entries(changes)) {
    const cdir = path.join(repo, "openspec", "changes", id);
    fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, "proposal.md"), proposal);
    fs.writeFileSync(path.join(cdir, "tasks.md"), "# Tasks\n\n- [ ] 1.1 do the work\n");
  }
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  return repo;
}

function runCli(repo, changes, { dbPath, env = {} } = {}) {
  return spawnSync(process.execPath, [
    SCRIPT, "--changes", changes.join(","), "--repo", repo, "--cwd", repo,
    "--db", dbPath ?? path.join(repo, "ledger.db"),
    "--dry-run", "--no-role", "--allow-in-flight",
  ], {
    encoding: "utf8",
    env: { ...cleanLedgerEnv(process.env), TIDE_STORY_GATE: "", ...env },
    timeout: 60_000,
  });
}

test.after(() => {
  try { closeWaveDb(); } catch { /* already closed */ }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

// ── 纯判定面 ────────────────────────────────────────────────────────────────

test("非法豁免自由文本「机制面」→ 拒，理由码 story_exemption_invalid", () => {
  const gate = storyExemptionDispatchGate({
    changeId: "bad-change",
    proposalText: proposalWith("机制面"),
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.refused, true);
  assert.equal(gate.code, STORY_EXEMPTION_INVALID);
  assert.equal(gate.code, "story_exemption_invalid");
  assert.equal(gate.changeId, "bad-change");
  assert.equal(gate.reason, "机制面");
  assert.match(gate.message, /纯工具\/测试基建/);
});

test("缺 story_exempt_reason 的 story: none 同样被拒", () => {
  const gate = storyExemptionDispatchGate({
    changeId: "no-reason",
    proposalText: "---\nstory: none\n---\n\n# Proposal\n",
  });
  assert.equal(gate.ok, false);
  assert.equal(gate.code, "story_exemption_invalid");
  assert.equal(gate.reason, null);
});

test("负例：形似规格补记但缺承载 change id / 半角冒号 / 貌似合法的散文 → 一律判非法", () => {
  for (const bad of [
    "规格补记（承载 change：）：散文",
    "规格补记：代码先行",
    "纯工具/测试基建: 半角冒号",
    "一次性事故修复类：带了「类」字的前缀",
    "一次性事故修复但不改行为",
    "机制面",
  ]) {
    assert.equal(isLegalStoryExemptReason(bad), false, bad);
    const gate = storyExemptionDispatchGate({ changeId: "bad", proposalText: proposalWith(`"${bad}"`) });
    assert.equal(gate.ok, false, bad);
    assert.equal(gate.code, "story_exemption_invalid", bad);
  }
});

test("合法豁免三类前缀均不拒", () => {
  const legal = [
    "纯工具/测试基建：补单测",
    "一次性事故修复：恢复既有故事判据",
    "规格补记（承载 change：other-change）：代码先行规格后补",
  ];
  for (const reason of legal) {
    assert.equal(isLegalStoryExemptReason(reason), true, reason);
    const gate = storyExemptionDispatchGate({ changeId: "ok", proposalText: proposalWith(`"${reason}"`) });
    assert.equal(gate.ok, true, reason);
    assert.equal(gate.refused, false, reason);
    assert.equal(gate.code, null, reason);
  }
});

test("已声明 stories / 无故事声明 → 本闸不拒（缺声明归审计，不归派发闸）", () => {
  assert.equal(storyExemptionDispatchGate({ changeId: "storied", proposalText: proposalStories() }).ok, true);
  assert.equal(storyExemptionDispatchGate({ changeId: "no-decl", proposalText: "# Proposal\n" }).ok, true);
});

test("TIDE_STORY_GATE=0 字节等价关闸：不解析、不读文件、直接放行", () => {
  const env = { ...process.env, TIDE_STORY_GATE: "0" };
  assert.equal(storyGateEnabled(env), false);
  assert.equal(storyGateEnabled({}), true);
  const gate = storyExemptionDispatchGate({ changeId: "bad", proposalText: proposalWith("机制面"), env });
  assert.deepEqual(gate, { ok: true, refused: false, code: null });
  // 即使 proposal 根不存在（读不到文件），关闸时也不读、不拒
  const refusals = storyGateRefusalsOf({ changes: ["bad"], repoRoot: "/nonexistent-story-gate-root", env });
  assert.deepEqual(refusals, []);
});

// ── 文件读面：混合 change 只拒非法那条 ──────────────────────────────────────

test("storyGateRefusalsOf：多 change 混合时只拒非法豁免", () => {
  const repo = fixtureRepo({
    "bad-free": proposalWith("机制面"),
    "ok-tool": proposalWith('"纯工具/测试基建：加单测"'),
    "ok-fix": proposalWith('"一次性事故修复：恢复既有判据"'),
    "ok-spec": proposalWith('"规格补记（承载 change：other）：后补"'),
    "ok-story": proposalStories(),
  });
  const refusals = storyGateRefusalsOf({
    changes: ["bad-free", "ok-tool", "ok-fix", "ok-spec", "ok-story"],
    repoRoot: repo,
    env: {},
  });
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].changeId, "bad-free");
  assert.equal(refusals[0].code, "story_exemption_invalid");
});

test("storyGateRefusalsOf：repoRoot 找不到 proposal 时回退 fallbackRoot 读取", () => {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "story-exempt-gate-wt-"));
  dirs.push(worktree);
  const mainRepo = fixtureRepo({ "bad-in-main": proposalWith("机制面") });
  const refusals = storyGateRefusalsOf({
    changes: ["bad-in-main"],
    repoRoot: worktree,
    fallbackRoot: mainRepo,
    env: {},
  });
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].changeId, "bad-in-main");
  assert.equal(refusals[0].code, STORY_EXEMPTION_INVALID);
});

// ── 真实 CLI 进程：拒绝 + 合法放行 + 关闸 + 已有在途台账不被碰 ────────────────

test("真实 CLI：非法豁免新派发被拒（rc=2, story_exemption_invalid）且已有在途台账原样不动", () => {
  const repo = fixtureRepo({ "bad-exempt": proposalWith("机制面") });
  const dbPath = path.join(repo, "ledger.db");
  // 已有在途卡（running）的台账文件：闸拒绝后必须逐字节不变——不删、不回收、不重注册。
  const sentinel = JSON.stringify({
    taskId: "bl-bad-exempt--1.1",
    changeId: "bad-exempt",
    status: "running",
    note: "in-flight card must not be interrupted by the story gate",
  });
  fs.writeFileSync(dbPath, sentinel);
  const before = fs.readFileSync(dbPath, "utf8");
  const beforeStat = fs.statSync(dbPath);

  const r = runCli(repo, ["bad-exempt"], { dbPath });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 2, out);
  assert.match(out, /story_exemption_invalid/);
  assert.match(out, /bad-exempt/);

  // 已拒绝就不该出现派发计划；stdout 不打印 planned 行
  assert.equal(/planned/.test(r.stdout ?? ""), false, `refused run must not print a plan: ${r.stdout}`);

  // 已有在途卡不打断：台账文件字节与 mtime 都不变，也没有 sqlite 旁路文件被建
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.readFileSync(dbPath, "utf8"), before);
  assert.equal(fs.statSync(dbPath).mtimeMs, beforeStat.mtimeMs);
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    assert.equal(fs.existsSync(`${dbPath}${suffix}`), false, `${dbPath}${suffix} should not exist`);
  }
});

test("真实 CLI：真实 sqlite 台账里的 running 在途卡在拒绝后仍在、无新波次", () => {
  const repo = fixtureRepo({ "bad-exempt": proposalWith("机制面") });
  const dbPath = path.join(repo, "real-ledger.db");
  configureWaveLedgerDb(dbPath, { explicit: true });
  const wave = createWave({ customId: "sentinel-wave", fleetId: "sentinel-fleet", capacity: 1 });
  createTask({
    taskId: "bl-bad-exempt--1.1",
    waveId: wave.waveId,
    changeId: "bad-exempt",
    repo,
    baseSha: "0".repeat(40),
    branch: "main",
    fileWhitelist: [],
    acceptance: [{ id: "x", kind: "command-succeeds", command: "true" }],
    card: { source: { tide: {} } },
  });
  getWaveDb().prepare("UPDATE task_ledger SET status = 'running' WHERE task_id = ?").run("bl-bad-exempt--1.1");
  closeWaveDb();

  const beforeBytes = fs.readFileSync(dbPath);
  const beforeStat = fs.statSync(dbPath);
  const r = runCli(repo, ["bad-exempt"], { dbPath });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 2, out);
  assert.match(out, /story_exemption_invalid/);

  // 闸在台账打开之前拒绝：文件逐字节不动。
  assert.equal(Buffer.compare(fs.readFileSync(dbPath), beforeBytes), 0, "refusal must not rewrite the ledger");
  assert.equal(fs.statSync(dbPath).mtimeMs, beforeStat.mtimeMs);

  // 在途行原样：status 仍是 running，波次仍是原来那一个。
  configureWaveLedgerDb(dbPath, { explicit: true });
  const row = getWaveDb().prepare("SELECT status, change_id FROM task_ledger WHERE task_id = ?").get("bl-bad-exempt--1.1");
  assert.equal(row.status, "running");
  assert.equal(row.change_id, "bad-exempt");
  const waveCount = getWaveDb().prepare("SELECT COUNT(*) AS n FROM wave_ledger").get().n;
  assert.equal(waveCount, 1);
  closeWaveDb();
});

test("真实 CLI：无既有台账文件时，拒绝同样不创建 db 文件（闸在台账路径打开之前）", () => {
  const repo = fixtureRepo({ "bad-exempt": proposalWith("机制面") });
  const dbPath = path.join(repo, "fresh-ledger.db");
  assert.equal(fs.existsSync(dbPath), false);
  const r = runCli(repo, ["bad-exempt"], { dbPath });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 2, out);
  assert.match(out, /story_exemption_invalid/);
  assert.equal(fs.existsSync(dbPath), false, `refused run must not create ledger: ${dbPath}`);
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    assert.equal(fs.existsSync(`${dbPath}${suffix}`), false, `${dbPath}${suffix} should not exist`);
  }
});

test("真实 CLI：三类合法豁免（事故修复/工具基建/规格补记）不被拒，plan 照常出台", () => {
  const repo = fixtureRepo({
    "ok-tool": proposalWith('"纯工具/测试基建：加单测"'),
    "ok-fix": proposalWith('"一次性事故修复：恢复既有判据"'),
    "ok-spec": proposalWith('"规格补记（承载 change：other-change）：后补"'),
  });
  const r = runCli(repo, ["ok-tool", "ok-fix", "ok-spec"]);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, out);
  for (const id of ["bl-ok-tool", "bl-ok-fix", "bl-ok-spec"]) {
    assert.match(r.stdout ?? "", new RegExp(id), `plan must name ${id}: ${out}`);
  }
  assert.match(r.stdout ?? "", /nothing dispatched/);
});

test("真实 CLI：TIDE_STORY_GATE=0 恢复现行为——非法豁免照常出台 plan", () => {
  const repo = fixtureRepo({ "bad-exempt": proposalWith("机制面") });
  const r = runCli(repo, ["bad-exempt"], { env: { TIDE_STORY_GATE: "0" } });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, out);
  assert.match(r.stdout ?? "", /bl-bad-exempt/);
  assert.match(r.stdout ?? "", /nothing dispatched/);
  assert.equal(/story_exemption_invalid/.test(out), false, `gate off must not emit the refusal code: ${out}`);
});
