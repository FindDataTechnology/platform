// ── tide-commitment-metrics.test.mjs ───────────────────────────────────────
//
// 5 个固定指标（路线第 4 步）的读数正确性：
//   · M1 声明覆盖率（活跃 change 分母，archive 不算）；
//   · M2 声明链完整率（lint ok / 声明链；坏的列 failed）；
//   · M3 证据可复现率（run_id + reproduce 都非空才算）；
//   · M4 必需 VC 覆盖率（有效 approve 的 pass Evidence 覆盖 / 必需 VC）；
//   · M5 硬闸拦截数（task_events detail 含 commitment-chain 的 task.merge_admission 行）。
//   node --test test/tide-commitment-metrics.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

import { makeEvidenceId, SCHEMA } from "../lib/commitment-chain.js";
import { COMMITMENT_FILENAME } from "../lib/commitment-chain-store.js";
import {
  METRIC_IDS,
  computeChainMetrics,
  computeMetrics,
  readHardGateBlocks,
} from "../scripts/tide-commitment-metrics.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "scripts", "tide-commitment-metrics.mjs");
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function tmpDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function mkEv(over = {}) {
  const content = {
    vc: "vc:alpha/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node -v",
    ...over,
  };
  return { id: makeEvidenceId(content), ...content };
}

function goodDoc() {
  const ev = mkEv();
  return {
    schema: SCHEMA,
    change: { id: "change:alpha", specs: ["spec:commitment-chain"], head: HEAD, state: "decided" },
    verifyConditions: [
      {
        id: "vc:alpha/unit",
        kind: "command",
        target: "node -v",
        expect: "exit-0",
        bound_to: "spec:commitment-chain",
        state: "active",
      },
    ],
    evidence: [ev],
    decisions: [
      {
        id: "dec:alpha/1",
        issuer: "role:meta-team",
        verdict: "approve",
        cites: [ev.id],
        rationale: "夹具：五段齐全",
        issued_at: "2026-12-21T08:00:00+08:00",
        state: "active",
      },
    ],
  };
}

function badDoc() {
  const ev = mkEv({ vc: "vc:beta/unit", run_id: "" });
  return {
    schema: SCHEMA,
    change: { id: "change:beta", specs: ["spec:commitment-chain"], head: HEAD, state: "verifying" },
    verifyConditions: [
      {
        id: "vc:beta/unit",
        kind: "command",
        target: "node -v",
        expect: "exit-0",
        bound_to: "spec:commitment-chain",
        state: "active",
      },
    ],
    evidence: [ev],
    decisions: [],
  };
}

/** openspec/changes：alpha 好链、beta 坏链、gamma 未声明、archive 不算活跃。 */
function fixture() {
  const root = tmpDir("tide-cc-metrics-");
  const changes = path.join(root, "openspec", "changes");
  for (const [name, doc] of [
    ["alpha", goodDoc()],
    ["beta", badDoc()],
  ]) {
    mkdirSync(path.join(changes, name), { recursive: true });
    writeFileSync(path.join(changes, name, COMMITMENT_FILENAME), JSON.stringify(doc, null, 2));
  }
  mkdirSync(path.join(changes, "gamma"), { recursive: true });
  writeFileSync(path.join(changes, "gamma", "proposal.md"), "# gamma\n");
  mkdirSync(path.join(changes, "archive"), { recursive: true });
  return root;
}

test("M1–M4：声明覆盖率 2/3、链完整率 1/2、证据可复现率 1/2、必需 VC 覆盖率 1/2", () => {
  const root = fixture();
  const m = computeChainMetrics(root, { nowMs: Date.parse("2026-12-21T12:00:00+08:00") });
  assert.deepEqual(
    { ...m.declared_coverage },
    { value: 2 / 3, declared: 2, active_changes: 3 },
    "archive 不计入活跃 change",
  );
  assert.equal(m.chain_completeness.value, 0.5);
  assert.equal(m.chain_completeness.ok, 1);
  assert.equal(m.chain_completeness.declared, 2);
  assert.equal(m.chain_completeness.failed.length, 1);
  assert.equal(m.chain_completeness.failed[0].change, "beta");
  assert.ok(m.chain_completeness.failed[0].violations.includes("A3"));
  assert.deepEqual(m.chain_completeness.failed[0].missing, ["decision"]);
  assert.deepEqual(
    { ...m.evidence_reproducibility },
    { value: 0.5, reproducible: 1, total: 2 },
  );
  assert.deepEqual({ ...m.decision_coverage }, { value: 0.5, covered: 1, required: 2 });
});

test("M5：readHardGateBlocks 只数 task.merge_admission 且 detail 含 commitment-chain 的行", () => {
  const dir = tmpDir("tide-cc-metrics-db-");
  const dbFile = path.join(dir, "tide.db");
  const db = new Database(dbFile);
  db.exec(
    "CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, attempt INTEGER, kind TEXT, detail TEXT, at TEXT)",
  );
  const ins = db.prepare("INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?,?,?,?,?)");
  ins.run("t1", 1, "task.merge_admission", JSON.stringify({ missing: ["commitment-chain"], ok: false }), "2026-12-21T08:00:00+08:00");
  ins.run("t2", 1, "task.merge_admission", JSON.stringify({ missing: [], ok: true }), "2026-12-21T08:01:00+08:00");
  ins.run("t3", 1, "task.gate", JSON.stringify({ note: "commitment-chain" }), "2026-12-21T08:02:00+08:00");
  db.close();

  assert.equal(readHardGateBlocks(dbFile).value, 1);
  assert.equal(readHardGateBlocks(path.join(dir, "nope.db")).value, null);
  assert.equal(readHardGateBlocks("postgres://x/y").value, null);
  assert.equal(readHardGateBlocks(null).value, null);
});

test("CLI --json：5 个指标键齐全、--no-ledger 时 M5 为 null、可配 --db 读夹具台账", () => {
  const root = fixture();
  const r = spawnSync(process.execPath, [CLI, "--root", root, "--no-ledger", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, `stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out.metrics).sort(), [...METRIC_IDS].sort());
  assert.equal(out.metrics.hard_gate_blocks.value, null);
  assert.equal(out.metrics.declared_coverage.declared, 2);

  const dir = tmpDir("tide-cc-metrics-db2-");
  const dbFile = path.join(dir, "tide.db");
  const db = new Database(dbFile);
  db.exec("CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, attempt INTEGER, kind TEXT, detail TEXT, at TEXT)");
  db.prepare("INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?,?,?,?,?)").run(
    "t1",
    1,
    "task.merge_admission",
    JSON.stringify({ missing: ["commitment-chain"] }),
    "2026-12-21T08:00:00+08:00",
  );
  db.close();
  const full = computeMetrics({ root, dbPath: dbFile, nowMs: Date.parse("2026-12-21T12:00:00+08:00") });
  assert.equal(full.metrics.hard_gate_blocks.value, 1);
  assert.equal(full.metrics.declared_coverage.declared, 2);
});