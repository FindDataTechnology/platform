// ── tide-commitment-chain-gate.test.mjs ────────────────────────────────────
//
// tide-commitment-chain-gate 1.2 验收（A7 硬闸接入 mergeGateFor / tide admit）：
//   (G3) 未声明 commitment.json → admit 判据原样（可合）；声明了坏链 → mergeGateFor
//        的 missing 追加 `commitment-chain`、`tide admit` exit 1 且 --json 键集仍是八个、
//        人读行报不可合；链 ok → 可合；
//   (G4) 硬闸只读：admit 判定前后 commitment.json 与 change 目录不变。
//   node --test test/tide-commitment-chain-gate.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { makeEvidenceId, SCHEMA } from "../lib/commitment-chain.js";
import { COMMITMENT_FILENAME } from "../lib/commitment-chain-store.js";
import * as ledger from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const CHANGE = "bl-cc-gate";
const CAP = "commitment-chain";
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

/** 夹具 openspec 根：openspec/changes/<change>/specs/<cap>/ + 可选 commitment.json。 */
function openspecFixture(changeId, commitment = null) {
  const root = tmpDir("tide-cc-root-");
  const changeDir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(path.join(changeDir, "specs", CAP), { recursive: true });
  writeFileSync(path.join(changeDir, "specs", CAP, "spec.md"), "# delta\n");
  if (commitment) {
    writeFileSync(path.join(changeDir, COMMITMENT_FILENAME), JSON.stringify(commitment, null, 2));
  }
  return { root, changeDir };
}

function makeEv(over = {}) {
  const content = {
    vc: "vc:bl-cc-gate/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node --test lib/commitment-chain.test.mjs",
    ...over,
  };
  return { id: makeEvidenceId(content), ...content };
}

/** 五段齐全的链；change.id / change.specs 省略，由 change 目录补全。 */
function goodChain() {
  const ev = makeEv();
  return {
    schema: SCHEMA,
    change: { head: HEAD, state: "landed" },
    verifyConditions: [
      {
        id: "vc:bl-cc-gate/unit",
        kind: "command",
        target: "node --test lib/commitment-chain.test.mjs",
        expect: "exit-0",
        bound_to: `spec:${CAP}`,
        state: "active",
      },
    ],
    evidence: [ev],
    decisions: [
      {
        id: "dec:bl-cc-gate/1",
        issuer: "role:tide-verifier",
        verdict: "approve",
        cites: [ev.id],
        rationale: "夹具：五段齐全",
        issued_at: "2026-12-21T08:05:00.000Z",
        state: "active",
      },
    ],
  };
}

// ── 台账夹具（同 test/tide-admit.test.mjs 的真行形状）──────────────────────
function freshLedger() {
  const dir = tmpDir("tide-cc-ledger-");
  const db = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(db);
  return { dir, db };
}

function passingGate() {
  return {
    verdict: "pass",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass", reason: null, evidence: {} })),
    missing: [],
  };
}

function newTask(waveId, { taskId, kind = "implement" }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId: CHANGE,
    kind,
    repo: REPO,
    baseSha: HEAD,
    branch: "tide/dogfood",
    fileWhitelist: ["scripts/tide.mjs"],
    acceptance: [{ id: "a1", kind: "command-succeeds" }],
    deliverable: kind === "implement" ? "required" : "none",
  });
}

function toReady(taskId, agent = "w1") {
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent });
  ledger.startTask(taskId, { agent });
  const settled = ledger.settleTask(taskId, { agent, reason: "ok" });
  assert.equal(settled.ok, true, `settleTask(${taskId})`);
}

function seedAdmittableChange() {
  const w = ledger.createWave({ customId: "wave-cc-gate" });
  const waveId = w.waveId;
  // implement done ∧ gate pass
  newTask(waveId, { taskId: "bl-cc-gate--1.1" });
  toReady("bl-cc-gate--1.1");
  const done = ledger.completeTask("bl-cc-gate--1.1", { gate: passingGate() });
  assert.equal(done.ok, true);
  // review pass
  newTask(waveId, { taskId: "bl-cc-gate--2.1", kind: "review" });
  ledger.recordReview(waveId, {
    changeId: CHANGE,
    reviewer: "tide-reviewer",
    verdict: "pass",
    reasons: [],
    taskId: "bl-cc-gate--2.1",
  });
  // verify pass
  newTask(waveId, { taskId: "bl-cc-gate--3.1", kind: "verify" });
  ledger.recordReview(waveId, {
    changeId: CHANGE,
    reviewer: "tide-verifier",
    verdict: "pass",
    taskId: "bl-cc-gate--3.1",
  });
}

function runAdmit(args, dbFile, env = {}) {
  return spawnSync(process.execPath, [TIDE, "admit", ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
}

function snapshotDir(dir) {
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) return [`${path.relative(dir, p)}/`, ...walk(p)];
        return [`${path.relative(dir, p)}:${statSync(p).mtimeMs}`];
      });
  return walk(dir);
}

// ── G3：A7 硬闸 ───────────────────────────────────────────────────────────
test("(G3) 未声明 commitment.json → admit 判据原样（可合）；声明坏链 → 不可合且 missing 含 commitment-chain；链 ok → 可合", () => {
  const { db } = freshLedger();
  seedAdmittableChange();
  const { root, changeDir } = openspecFixture(CHANGE);
  const env = { TIDE_OPENSPEC_LOCAL_ROOT: root };

  // 基线：没声明 v0 链 → 存量判据原样放行
  const baseline = runAdmit(["--change", CHANGE, "--json"], db, env);
  assert.equal(baseline.status, 0, `基线应可合，stderr=${baseline.stderr}`);
  assert.equal(JSON.parse(baseline.stdout).ok, true);

  // 声明坏链（缺 decision）：不可合
  const bad = goodChain();
  bad.decisions = [];
  writeFileSync(path.join(changeDir, COMMITMENT_FILENAME), JSON.stringify(bad, null, 2));
  const blocked = runAdmit(["--change", CHANGE, "--json"], db, env);
  assert.equal(blocked.status, 1, `坏链应 exit 1，实得 ${blocked.status}，stderr=${blocked.stderr}`);
  const out = JSON.parse(blocked.stdout);
  assert.deepEqual(
    Object.keys(out).sort(),
    ["archived", "changeId", "envGatedPending", "evidence", "missing", "nextActions", "ok", "verifySource"],
    "--json 键集仍是 spec 承诺的八个",
  );
  assert.equal(out.ok, false);
  assert.ok(out.missing.includes("commitment-chain"), JSON.stringify(out.missing));
  const human = runAdmit(["--change", CHANGE], db, env);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /不可合/);
  assert.match(human.stdout, /commitment-chain/);

  // 换回完整链 → 可合
  writeFileSync(path.join(changeDir, COMMITMENT_FILENAME), JSON.stringify(goodChain(), null, 2));
  const restored = runAdmit(["--change", CHANGE, "--json"], db, env);
  assert.equal(restored.status, 0, `完整链应可合，stderr=${restored.stderr}`);
  const back = JSON.parse(restored.stdout);
  assert.equal(back.ok, true);
  assert.deepEqual(back.missing, []);
});

test("(G3) mergeGateFor：commitment 非 ok 追加 commitment-chain；null 不改判据", async () => {
  const { mergeGateFor } = await import("../server/tide-task-plan.js");
  const base = mergeGateFor({ changeId: "x", tasks: [], reviews: [] });
  assert.equal(base.missing.includes("commitment-chain"), false);
  const blocked = mergeGateFor({
    changeId: "x",
    tasks: [],
    reviews: [],
    commitment: { declared: true, ok: false, missing: [], violations: [] },
  });
  assert.ok(blocked.missing.includes("commitment-chain"));
  assert.equal(blocked.ok, false);
});

// ── G4：硬闸只读 ──────────────────────────────────────────────────────────
test("(G4) admit 读链只读：判定前后 commitment.json 与 change 目录不变", () => {
  const { db } = freshLedger();
  seedAdmittableChange();
  const { root, changeDir } = openspecFixture(CHANGE, goodChain());
  const before = snapshotDir(changeDir);
  const r = runAdmit(["--change", CHANGE, "--json"], db, { TIDE_OPENSPEC_LOCAL_ROOT: root });
  assert.equal(r.status, 0, `stderr=${r.stderr}`);
  assert.deepEqual(snapshotDir(changeDir), before);
});