// ── tide-regate-block-transition 1.1 ────────────────────────────────────────
//
// MEASURED 2026-12-14 05:25: 19 ready cards carried a fresh `block` verdict from
// `tide-regate` and were still `ready`. The rework round only collects
// `status='blocked'`, so those cards could never be reworked: every regate
// re-judged the same block, verdicts piled up (one card 9x) and the state never
// moved. Root cause: `tide-regate` wrote a `task.gate` EVENT and never walked
// the state machine — the ready→blocked edge lived only inside completeTask.
//
// What this file pins (each one a real sqlite ledger, real transitions):
//   · 正例: block on a ready card → blocked + `task.gate_settled(verdict=fail)`
//   · 负例: `unknown` → stays ready (an unproven judgement never blocks)
//   · 负例: `--merge` card → unchanged (its block is the admission summary the
//           steward round collects; blocking it steals the card)
//   · 负例: already blocked → no second transition (the event is still written
//           by the caller, which is what the verdict-streak counter eats)
//   · 负例: offered/leased → untouched (only the ready edge is regate's)
//   · 同源: completeTask's own decision still walks the same plan (refactor guard)
//   · 接线: tide-regate actually calls the settle, in the non-dry-run path,
//           AFTER the gate event + evidence refresh
//   · 真 CLI: one real `node scripts/tide-regate.mjs` run on a failing card
//             lands the row in blocked, not just the event log
//
// Run: node --test scripts/test-tide-regate-block-transition.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as ledger from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SCRIPT = path.join(HERE, "tide-regate.mjs");

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix = "regate-block-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

/** Point the in-process ledger at a throwaway sqlite file and open a wave. */
function freshLedger() {
  const dir = scratch();
  ledger.configureWaveLedgerDb(path.join(dir, "tide.db"));
  const wave = ledger.createWave({ capacity: 4 });
  return { dir, waveId: wave.waveId };
}

function newTask(waveId, { taskId, kind = "implement", repo = REPO } = {}) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId: "tide-regate-block-transition",
    kind,
    repo,
    baseSha: "ef433ce4e3213cbdebc2ce8c670880a652d9072c",
    branch: "tide/regate-block",
    fileWhitelist: ["scripts/tide-regate.mjs"],
    acceptance: [{ id: "a1", kind: "command-succeeds", command: "node -e \"\"" }],
    deliverable: kind === "implement" ? "required" : "none",
  });
}

/** queued → offered → leased → running → ready: the real chain, no shortcut. */
function toReady(taskId, agent = "w1") {
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent });
  ledger.startTask(taskId, { agent });
  const settled = ledger.settleTask(taskId, { agent, reason: "ok" });
  assert.equal(settled.ok, true, `settleTask(${taskId}): ${settled.code ?? settled.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "ready");
}

/** A REAL block verdict shape: every check named, one of them failing. */
function blockGate() {
  return {
    verdict: "block",
    checks: TIDE_GATE_CHECKS.map((id, i) => ({
      id,
      status: i === 0 ? "block" : "pass",
      reason: i === 0 ? "acceptance: command failed (exit 1)" : null,
    })),
    missing: [],
  };
}

function unknownGate() {
  return {
    verdict: "unknown",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "unknown", reason: "ci: no run yet" })),
    missing: ["ci"],
  };
}

function eventsOf(taskId, kind) {
  const db = ledger.getWaveDb();
  return db.prepare("SELECT kind, detail, attempt FROM task_events WHERE task_id = ? AND kind = ? ORDER BY id").all(taskId, kind);
}

// ── ① 正例：block 判词落状态 ─────────────────────────────────────────────────

test("block on a ready card walks ready→blocked and files task.gate_settled(fail)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");
  assert.equal(ledger.getTask("bl-x--1.1").status, "ready");

  const out = ledger.settleGateBlock("bl-x--1.1", { gate: blockGate() });

  assert.equal(out.ok, true);
  assert.equal(out.transitioned, true, `expected a transition, got ${JSON.stringify(out)}`);
  assert.equal(out.code, "ready_to_blocked");
  assert.equal(out.from, "ready");
  assert.equal(out.to, "blocked");
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked", "the rework round reads status, not events");

  // The event is completeTask's shape verbatim: downstream (admit's
  // evidenceRef.gateVerdict, the streak counter) must not need a second reader.
  const settled = eventsOf("bl-x--1.1", "task.gate_settled");
  assert.equal(settled.length, 1);
  const detail = JSON.parse(settled[0].detail);
  assert.equal(detail.verdict, "fail");
  assert.equal(detail.checks.length, TIDE_GATE_CHECKS.length);

  const hop = eventsOf("bl-x--1.1", "task.transition").map((e) => JSON.parse(e.detail)).at(-1);
  assert.deepEqual({ from: hop.from, to: hop.to }, { from: "ready", to: "blocked" });
  assert.equal(hop.reason, "regate_block");
  assert.equal(hop.byRole, "verifier", "the regate provenance must survive the transition");
});

// ── ② 负例：unknown 不动 ───────────────────────────────────────────────────

test("unknown verdict keeps the card ready (an unproven judgement never blocks)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  const out = ledger.settleGateBlock("bl-x--1.1", { gate: unknownGate() });

  assert.equal(out.ok, true);
  assert.equal(out.transitioned, false);
  assert.equal(out.code, "verdict_not_block");
  assert.equal(ledger.getTask("bl-x--1.1").status, "ready");
  assert.equal(eventsOf("bl-x--1.1", "task.gate_settled").length, 0);
});

// ── ③ 负例：merge 卡豁免 ───────────────────────────────────────────────────

test("a --merge card's block never transitions (the steward round owns it)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-x--merge", kind: "review" });
  toReady("bl-x--merge");

  const out = ledger.settleGateBlock("bl-x--merge", { gate: blockGate() });

  assert.equal(out.transitioned, false);
  assert.equal(out.code, "merge_card_exempt");
  assert.equal(ledger.getTask("bl-x--merge").status, "ready", "admitOk+mergeDue must still see this card");
  assert.equal(eventsOf("bl-x--merge", "task.gate_settled").length, 0);
});

// ── ④ 负例：已 blocked no-op（幂等） ───────────────────────────────────────

test("re-blocking an already blocked card is a no-op (one transition, one settled event)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  assert.equal(ledger.settleGateBlock("bl-x--1.1", { gate: blockGate() }).transitioned, true);
  const again = ledger.settleGateBlock("bl-x--1.1", { gate: blockGate() });

  assert.equal(again.ok, true);
  assert.equal(again.transitioned, false);
  assert.equal(again.code, "already_blocked");
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked");
  assert.equal(eventsOf("bl-x--1.1", "task.gate_settled").length, 1, "a second settle event would fake a second round");
});

// ── ⑤ 负例：非 ready 的卡不归 regate 管 ────────────────────────────────────

test("an offered card is left to its claim (only the ready edge is regate's)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-x--1.1" });
  ledger.offerTask("bl-x--1.1");
  assert.equal(ledger.getTask("bl-x--1.1").status, "offered");

  const out = ledger.settleGateBlock("bl-x--1.1", { gate: blockGate() });

  assert.equal(out.transitioned, false);
  assert.equal(out.code, "not_ready");
  assert.equal(ledger.getTask("bl-x--1.1").status, "offered");
});

// ── ⑥ 纯决定表 ────────────────────────────────────────────────────────────

test("gateBlockTransitionOf: the decision is pure and names every refusal", () => {
  const cases = [
    [{ taskId: "bl-a--1.1", status: "ready", verdict: "block" }, "transition"],
    [{ taskId: "bl-a--1.1", status: "ready", verdict: "fail" }, "transition"],
    [{ taskId: "bl-a--merge", status: "ready", verdict: "block" }, "skip"],
    [{ taskId: "bl-a--1.1", status: "ready", verdict: "unknown" }, "skip"],
    [{ taskId: "bl-a--1.1", status: "ready", verdict: "env_gated_pending" }, "skip"],
    [{ taskId: "bl-a--1.1", status: "blocked", verdict: "block" }, "skip"],
    [{ taskId: "bl-a--1.1", status: "leased", verdict: "block" }, "skip"],
    [{ taskId: "bl-a--1.1", status: "done", verdict: "block" }, "skip"],
  ];
  for (const [input, action] of cases) {
    assert.equal(ledger.gateBlockTransitionOf(input).action, action, JSON.stringify(input));
  }
  assert.equal(ledger.gateBlockTransitionOf({ taskId: "bl-a--1.1", status: "ready", verdict: "block" }).target, "blocked");
  assert.equal(ledger.MERGE_CARD_SUFFIX, "--merge");
});

// ── ⑦ 同源守卫：completeTask 仍走同一份决定 ─────────────────────────────────

test("completeTask still blocks through the same plan (refactor did not fork the decision)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-y--1.1" });
  toReady("bl-y--1.1");

  const out = ledger.completeTask("bl-y--1.1", { gate: blockGate() });

  assert.equal(out.ok, true);
  assert.equal(out.target, "blocked");
  assert.equal(ledger.getTask("bl-y--1.1").status, "blocked");
  const settled = eventsOf("bl-y--1.1", "task.gate_settled");
  assert.equal(settled.length, 1);
  assert.equal(JSON.parse(settled[0].detail).verdict, "fail");

  // unknown through the settle path keeps the card ready — same word as regate.
  const { waveId: w2 } = freshLedger();
  newTask(w2, { taskId: "bl-z--1.1" });
  toReady("bl-z--1.1");
  const unk = ledger.completeTask("bl-z--1.1", { gate: unknownGate() });
  assert.equal(unk.ok, true);
  assert.equal(unk.target, "ready");
  assert.equal(ledger.getTask("bl-z--1.1").status, "ready");
});

// ── ⑧ 接线：regate 真的调用它（不是「函数存在但没人读」） ──────────────────

test("tide-regate re-opens blocked cards whose fresh verdict is env_gated_pending", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /gate\.verdict === "env_gated_pending" && task\.status === "blocked"/);
  assert.match(src, /taskTransitionById\(taskId, "ready"/);
});

test("refreshEvidenceGate carries envGatedPending.taskIds (tide env-round depends on it)", () => {
  const { waveId } = freshLedger();
  newTask(waveId, { taskId: "bl-env--3.1" });
  assert.equal(ledger.refreshEvidenceGate("bl-env--3.1", {
    verdict: "env_gated_pending",
    missing: [],
    checks: [],
    envGatedPending: { taskIds: ["3.1", "3.1", "3.2"], count: 2 },
  }).ok, true);
  const ref = ledger.getTask("bl-env--3.1").evidenceRef;
  assert.equal(ref.gateVerdict, "env_gated_pending");
  assert.deepEqual(ref.envGatedPending.taskIds, ["3.1", "3.2"]);
});

test("tide-regate passes gate.envGatedPending through to the event and evidence refresh", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /envGatedPending: gate\.envGatedPending/);
  assert.match(src, /refreshEvidenceGate\(taskId, \{[^}]*envGatedPending: gate\.envGatedPending/);
});

test("tide-regate wires the settle after the gate event and evidence refresh, never in dry-run", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const call = src.indexOf("settleGateBlock(taskId, { gate, byRole })");
  assert.ok(call > 0, "tide-regate must call settleGateBlock");
  const guard = src.lastIndexOf("if (!dryRun && gate.verdict === \"block\")", call);
  assert.ok(guard > 0 && guard < call, "the transition must sit inside the non-dry-run block branch");
  const gateEvent = src.indexOf('recordTaskEvent(taskId, "task.gate", detail)');
  const evidence = src.indexOf("refreshEvidenceGate(taskId, {");
  assert.ok(gateEvent > 0 && gateEvent < call, "the audit event is written before the state moves");
  assert.ok(evidence > 0 && evidence < call, "admit's evidence snapshot is refreshed before the state moves");
});

// ── ⑧b 验证笔记不得复活幽灵 change 目录 ────────────────────────────────────
// 2026-12-23 CI shard3：tide-regate 在公开快照树（无 openspec/changes）跑 verifier
// 时回落到 openspec/changes/<id>/notes 造出幽灵目录，排在后面的 test-zhiyu-site
// in-flight 闸因此判 CHANGE_DIRS_PRESENT>0 而红。
test("verifier note never resurrects active/ for a change that is neither active nor archived", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(!/:\s*path\.join\(active, "notes"\)/.test(src), "无归档命中时不得回落到 active/notes");
  assert.match(src, /note write skipped: change .* neither active nor archived/);
});

// ── ⑨ 真 CLI：整条路走一遍 ────────────────────────────────────────────────

test("real tide-regate run: a failing ready card comes back blocked", () => {
  const dir = scratch("regate-cli-");
  const dbFile = path.join(dir, "tide.db");
  const workdir = path.join(dir, "work");
  execFileSync("mkdir", ["-p", workdir]);

  ledger.configureWaveLedgerDb(dbFile);
  const wave = ledger.createWave({ capacity: 2 });
  ledger.createTask({
    taskId: "bl-cli--1.1",
    waveId: wave.waveId,
    changeId: "tide-regate-block-transition",
    kind: "implement",
    // A non-git workspace: git reads answer null, the acceptance command really
    // fails, so the gate has one real `block` check (anyFail ⇒ verdict block).
    repo: workdir,
    baseSha: "ef433ce4e3213cbdebc2ce8c670880a652d9072c",
    branch: "tide/regate-block",
    fileWhitelist: ["scripts/tide-regate.mjs"],
    acceptance: [{ id: "boom", kind: "command-succeeds", command: "node -e \"process.exit(1)\"" }],
    deliverable: "required",
  });
  toReady("bl-cli--1.1");

  const run = runRegate(["bl-cli--1.1", "--db", dbFile]);
  assert.equal(run.code, 1, `block verdict is exit 1:\n${run.out}`);

  ledger.configureWaveLedgerDb(dbFile);
  assert.equal(ledger.getTask("bl-cli--1.1").status, "blocked", `card must be blocked after a block verdict:\n${run.out}`);
  assert.match(run.out, /blocked: ready → blocked/);

  // The one regression that would make this a paper transition: the merge card
  // judged in the same shape must NOT move.
  const wave2 = ledger.createWave({ capacity: 2 });
  ledger.createTask({
    taskId: "bl-cli--merge",
    waveId: wave2.waveId,
    changeId: "tide-regate-block-transition",
    kind: "review",
    repo: workdir,
    baseSha: "ef433ce4e3213cbdebc2ce8c670880a652d9072c",
    branch: "tide/regate-block",
    fileWhitelist: [],
    acceptance: [{ id: "boom", kind: "command-succeeds", command: "node -e \"process.exit(1)\"" }],
    deliverable: "none",
  });
  toReady("bl-cli--merge");

  const mergeRun = runRegate(["bl-cli--merge", "--db", dbFile]);
  assert.equal(mergeRun.code, 1, `merge card still blocks:\n${mergeRun.out}`);
  ledger.configureWaveLedgerDb(dbFile);
  assert.equal(ledger.getTask("bl-cli--merge").status, "ready", "steward face keeps its card");
  assert.match(mergeRun.out, /blocked transition skipped: merge_card_exempt/);
});

/**
 * Run the real CLI through this interpreter. `FACET_BROWSER_BASE_URL` is pinned
 * so the browser-base resolution never probes the network: this file must judge
 * the transition, not the cluster.
 */
function runRegate(args) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, FACET_BROWSER_BASE_URL: "http://127.0.0.1:9/unwired" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 3, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}
