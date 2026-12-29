// ── test-proposer-gate: 提案泵闸的单测 ──────────────────────────────────────
//
// 覆盖两件事：
//   ① 纯判决：四类输入（无台账 / 全空 / 有缺口 / force）× 载体是否存在；
//   ② CLI 真读台账：临时 sqlite 造 wave_events，断言 stdout 与 exit code，
//      并给出负向对照（同一夹具把 gaps 从空改成非空，判决必须翻面）。
// 运行：node --test scripts/test-proposer-gate.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import Database from "better-sqlite3";
import {
  carrierDirExists,
  gapAxisCounts,
  latestSuggestionsEvent,
  proposerRoundDecision,
} from "./tide-proposer-gate.mjs";

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "tide-proposer-gate.mjs");
const ROUND = path.join(path.dirname(fileURLToPath(import.meta.url)), "tide-proposer-round.sh");
const EMPTY = { gaps: [], covered: ["bench"], depthGaps: [], storyGaps: [], evidenceGaps: [] };

const event = (id, detail) => ({ id, kind: "drive.proposal_suggestions", detail: JSON.stringify(detail) });

test("负例：最新事件各缺口轴全空 → 不起回合（规格『gaps 为空不启动回合』）", () => {
  const d = proposerRoundDecision({ events: [event(23493, EMPTY)], carrierDirExists: true });
  assert.equal(d.run, false);
  assert.equal(d.reason, "no_gaps");
  assert.equal(d.mode, null);
});

test("正例：gaps 非空且载体可读 → run/round", () => {
  const d = proposerRoundDecision({ events: [event(1, { ...EMPTY, gaps: ["video-creation"] })], carrierDirExists: true });
  assert.equal(d.run, true);
  assert.equal(d.reason, "gaps");
  assert.equal(d.mode, "round");
});

test("退场三轴（depth/story/evidence）只进观测，不点火——否则闸与脚本口径分家", () => {
  const axes = [
    [{ domain: "yizuo-platform", depthGap: 3 }],
    [{ product: "tide-dashboard", unlinked: 4, stories: ["s1"] }],
    [{ product: "facet-core", totalMissingScenarios: 9 }],
  ];
  for (const [key, rows] of [["depthGaps", axes[0]], ["storyGaps", axes[1]], ["evidenceGaps", axes[2]]]) {
    const d = proposerRoundDecision({ events: [event(2, { ...EMPTY, [key]: rows })], carrierDirExists: true });
    assert.equal(d.run, false, `${key} 已退场（retirePaperAxes），不得点火`);
    assert.equal(d.reason, "no_gaps");
    assert.equal(d.axis[key], rows.length, `${key} 仍应在判决对象里可观测`);
  }
});

test("真实台账形态（wave_events id=23493）：gaps 0 + 三轴非空 → skip/no_gaps", () => {
  const real = {
    gaps: [],
    covered: ["bench", "data-ontology", "ecommerce"],
    claimed: ["bench", "tide"],
    depthGaps: [{ domain: "yizuo-platform", depthGap: 3 }, { domain: "bench", depthGap: 2 }],
    storyGaps: [{ product: "tide-dashboard", unlinked: 3, stories: ["a"] }],
    evidenceGaps: [{ product: "facet-core", totalMissingScenarios: 32 }],
  };
  const d = proposerRoundDecision({ events: [event(23493, real)], carrierDirExists: false });
  assert.equal(d.run, false);
  assert.equal(d.reason, "no_gaps");
  assert.equal(d.eventId, 23493);
});

test("载体目录缺失（只剩归档副本）→ run 时退到 script 形态，不假装能派卡片回合", () => {
  const d = proposerRoundDecision({ events: [event(3, { ...EMPTY, gaps: ["bench"] })], carrierDirExists: false });
  assert.equal(d.run, true);
  assert.equal(d.mode, "script");
});

test("force 覆盖一切：无台账也起回合（人工厚立案逃生口）", () => {
  const d = proposerRoundDecision({ events: [], force: true, carrierDirExists: false });
  assert.equal(d.run, true);
  assert.equal(d.reason, "forced");
  assert.equal(d.mode, "script");
});

test("无台账事件 → skip/no_ledger_event（读不到就不烧）", () => {
  const d = proposerRoundDecision({ events: [], carrierDirExists: true });
  assert.equal(d.run, false);
  assert.equal(d.reason, "no_ledger_event");
});

test("最新事件坏数据不被当成『空』：落到更旧的可用事件", () => {
  const bad = { id: 9, kind: "drive.proposal_suggestions", detail: "{not json" };
  const older = event(8, { ...EMPTY, gaps: ["erp"] });
  const latest = latestSuggestionsEvent([older, bad]);
  assert.equal(latest.id, 8);
  const d = proposerRoundDecision({ events: [older, bad], carrierDirExists: true });
  assert.equal(d.run, true);
});

test("gapAxisCounts 认 PG 已归一的 detail 对象，也认 JSON 串", () => {
  assert.equal(gapAxisCounts(EMPTY).total, 0);
  assert.equal(gapAxisCounts(JSON.stringify({ gaps: ["a", "b"] })).total, 2);
  assert.equal(gapAxisCounts("{bad"), null);
  assert.equal(gapAxisCounts(null), null);
});

// ── CLI：真读 sqlite 台账 ──────────────────────────────────────────────────

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-"));
  const dbPath = path.join(dir, "tide.db");
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const db = new Database(dbPath);
  db.exec(
    "CREATE TABLE wave_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL)",
  );
  return { dir, dbPath, repo, db };
}

const runGate = (args) => spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });

test("CLI：gaps 空的真实形态 → stdout `skip no_gaps`，exit 0（不点火）", () => {
  const { dir, dbPath, repo, db } = fixture();
  db.prepare("INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?,?,?,?)").run(
    "drive", "drive.proposal_suggestions", JSON.stringify({ gaps: [], depthGaps: [], storyGaps: [], evidenceGaps: [] }), 1,
  );
  mkdirSync(path.join(repo, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
  db.close();
  try {
    const r = runGate(["--repo", repo, "--db", dbPath, "--change", "tide-proposer-sweep"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "skip no_gaps");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI 负向对照：同一夹具把 gaps 从空改成 [bench] → 判决翻成 `run round`", () => {
  const { dir, dbPath, repo, db } = fixture();
  db.prepare("INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?,?,?,?)").run(
    "drive", "drive.proposal_suggestions", JSON.stringify({ gaps: ["bench"] }), 1,
  );
  mkdirSync(path.join(repo, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
  db.close();
  try {
    const r = runGate(["--repo", repo, "--db", dbPath, "--change", "tide-proposer-sweep"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "run round");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：退场轴非空而 gaps 空 → `skip no_gaps`（三纸面轴不点火）", () => {
  const { dir, dbPath, repo, db } = fixture();
  db.prepare("INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?,?,?,?)").run(
    "drive",
    "drive.proposal_suggestions",
    JSON.stringify({
      gaps: [],
      depthGaps: [{ domain: "bench", depthGap: 2 }],
      storyGaps: [{ product: "bench", unlinked: 3, stories: ["s1"] }],
      evidenceGaps: [{ product: "bench", totalMissingScenarios: 4 }],
    }),
    1,
  );
  mkdirSync(path.join(repo, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
  db.close();
  try {
    const r = runGate(["--repo", repo, "--db", dbPath, "--change", "tide-proposer-sweep"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "skip no_gaps");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：同一台账与载体状态复跑两次，输出与上一拍日志行逐字相同", () => {
  const { dir, dbPath, repo, db } = fixture();
  db.prepare("INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?,?,?,?)").run(
    "drive",
    "drive.proposal_suggestions",
    JSON.stringify({ gaps: [], depthGaps: [{ domain: "bench", depthGap: 2 }] }),
    1,
  );
  mkdirSync(path.join(repo, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
  db.close();
  try {
    const args = ["--repo", repo, "--db", dbPath, "--change", "tide-proposer-sweep"];
    const first = runGate(args);
    const second = runGate(args);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(first.stdout, "skip no_gaps\n");
    assert.equal(second.stdout, first.stdout, "复跑输出必须逐字相同");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：载体只有归档副本（live 目录不存在）→ `run script`", () => {
  const { dir, dbPath, repo, db } = fixture();
  db.prepare("INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?,?,?,?)").run(
    "drive", "drive.proposal_suggestions", JSON.stringify({ gaps: ["bench"] }), 1,
  );
  mkdirSync(path.join(repo, "openspec", "changes", "archive", "2026-12-15-tide-proposer-sweep"), { recursive: true });
  db.close();
  try {
    const r = runGate(["--repo", repo, "--db", dbPath, "--change", "tide-proposer-sweep"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "run script");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：台账文件不存在 → `skip no_ledger_event`，exit 0", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-none-"));
  try {
    const r = runGate(["--repo", dir, "--db", path.join(dir, "missing.db")]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "skip no_ledger_event");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：--force 1 无台账也 → `run script`", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-force-"));
  try {
    const r = runGate(["--repo", dir, "--db", path.join(dir, "missing.db"), "--force", "1"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "run script");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI：TIDE_PROPOSER_FORCE=1 环境逃生口 → `run round`（载体 live）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-envforce-"));
  try {
    mkdirSync(path.join(dir, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
    const r = spawnSync(process.execPath, [GATE, "--repo", dir, "--db", path.join(dir, "missing.db")], {
      encoding: "utf8",
      env: { ...process.env, TIDE_PROPOSER_FORCE: "1" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "run round");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("经符号链接调用闸也必须真跑（否则 stdout 空行 → 入口误判 gate 异常）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-link-"));
  try {
    const link = path.join(dir, "gate-link.mjs");
    symlinkSync(GATE, link);
    const r = spawnSync(process.execPath, [link, "--repo", dir, "--db", path.join(dir, "missing.db")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "skip no_ledger_event");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("carrierDirExists 只认 live 目录，归档副本不算可读", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "proposer-gate-carrier-"));
  try {
    writeFileSync(path.join(dir, "marker"), "");
    assert.equal(carrierDirExists(dir, "tide-proposer-sweep"), false);
    mkdirSync(path.join(dir, "openspec", "changes", "archive", "2026-12-15-tide-proposer-sweep", "notes"), { recursive: true });
    assert.equal(carrierDirExists(dir, "tide-proposer-sweep"), false, "归档副本不得算 live");
    mkdirSync(path.join(dir, "openspec", "changes", "tide-proposer-sweep"), { recursive: true });
    assert.equal(carrierDirExists(dir, "tide-proposer-sweep"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── round.sh 入口分支（Scenario：载体只剩归档副本时退到脚本回合 / 无缺口不空烧）──

function roundFixture(gateVerdict) {
  const root = mkdtempSync(path.join(os.tmpdir(), "proposer-round-"));
  const repo = path.join(root, "repo");
  const wt = path.join(root, "wt");
  const logPath = path.join(root, "calls.log");
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  mkdirSync(path.join(wt, "scripts"), { recursive: true });
  const stub = (name) =>
    `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.PROPOSER_ROUND_TEST_LOG, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");\n`;
  writeFileSync(path.join(repo, "scripts", "tide-run-backlog.mjs"), stub("backlog"));
  writeFileSync(path.join(wt, "scripts", "tide-proposer-gate.mjs"), `console.log(${JSON.stringify(gateVerdict)});\n`);
  writeFileSync(path.join(wt, "scripts", "tide-proposer-sweep.mjs"), stub("sweep"));
  writeFileSync(path.join(wt, "scripts", "tide.mjs"), stub("drive"));
  writeFileSync(logPath, "");
  return { root, repo, wt, logPath };
}

const runRound = (fx, extraEnv = {}) =>
  spawnSync("bash", [ROUND, fx.repo, fx.wt], {
    encoding: "utf8",
    env: { ...process.env, PROPOSER_ROUND_TEST_LOG: fx.logPath, ...extraEnv },
  });

test("round.sh：载体缺失 → run script 跑 sweep + drive --first-dispatch，不派卡片回合", () => {
  const fx = roundFixture("run script");
  try {
    const r = runRound(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[proposer-round\] gate: run script/);
    const log = readFileSync(fx.logPath, "utf8");
    assert.match(log, /^sweep --batch 2 --repo /m);
    assert.match(log, /^drive drive --first-dispatch --limit 3$/m);
    assert.doesNotMatch(log, /^backlog /m, "载体缺失不得派读不到 proposal 的卡片回合");
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("round.sh：skip no_gaps → 只记 gate 日志，不派发任何回合", () => {
  const fx = roundFixture("skip no_gaps");
  try {
    const r = runRound(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[proposer-round\] gate: skip no_gaps/);
    assert.match(r.stdout, /\[proposer-round\] round skipped — gate: skip no_gaps/);
    assert.equal(readFileSync(fx.logPath, "utf8"), "", "skip 拍不得调 sweep/drive/backlog");
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("round.sh：run round → 调 tide-run-backlog 提案岗卡片回合，且不再 force-redo 占位卡", () => {
  const fx = roundFixture("run round");
  try {
    const r = runRound(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[proposer-round\] gate: run round/);
    const log = readFileSync(fx.logPath, "utf8");
    assert.match(log, /^backlog .*--changes tide-proposer-sweep .*--role proposer /m);
    assert.doesNotMatch(log, /--force-redo bl-tide-proposer-sweep/);
    assert.doesNotMatch(log, /^sweep /m);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
