// ── Tide task plan + role stages: unit and fixture-level acceptance ─────────
//
// Pins the contract of tide-task-plan-and-role-stages:
//   1.1  tasks.yaml parse/validate — number/kind/needs/cycle/acceptance, with a
//        NAMED failure for each negative (dangling needs, cycle, unknown kind).
//   1.2  dispatcher fans a plan out to per-task cards; a planless change keeps
//        the legacy single card and the report says `legacy`.
//   2.1  task_ledger gains kind/needs with defaults; an OLD ledger row reads
//        back the defaults after an in-place migration.
//   2.2  needs gate: pending not offered, dangling fails loud into task_events,
//        WIP only counts in-flight implement cards.
//   2.3  wave_reviews gains a nullable task_id; old rows stay change-level.
//   3.1  review/verify cards chain needs (implement → review → verify).
//   3.2  mergeGateFor names every missing evidence (gate / review / verify).
//
// Run: node --test server/tide-task-plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanLedgerEnv, tempLedgerDb } from "../lib/test-ledger-env.js";

import {
  loadTaskPlan,
  loadTaskPlanFile,
  planCardSpecs,
  resolveTaskNeeds,
  findNeedsCycle,
  mergeGateFor,
  normalizeGateDetail,
  verifierGateEvidenceOf,
  ciOnlyGatePendingOf,
  taskCardPackOf,
  taskCardAgentOf,
  TIDE_CARD_PACK_FIELD,
  TIDE_CARD_AGENT_FIELD,
  TASK_PLAN_KINDS,
  validateTaskPlan,
} from "./tide-task-plan.js";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  getTask,
  getWaveDb,
  offerTask,
  claimTask,
  startTask,
  settleTask,
  completeTask,
  listTaskLedger,
  listTaskEvents,
  recordReview,
  listReviews,
  taskLedgerColumnPlan,
  waveReviewColumnPlan,
  TASK_LEDGER_KINDS,
} from "../lib/wave-ledger.js";
import { planOffers } from "./tide-dispatch.js";
import { registerTideCard } from "./tide-dispatch.js";
// F11: the real gate is the upstream whose verdict/checks shape the ci-only
// downgrade consumes — at least one test builds its fixture by RUNNING it.
import { runTideGate } from "./tide-gate.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { TIDE_GATE_CHECKS } from "./tide-task-fields.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tide-task-plan-"));

function freshDb(name = "plan") {
  const { file } = tempLedgerDb({ prefix: `${name}-`, filename: "fleets.db", root: tmpRoot });
  configureWaveLedgerDb(file, { explicit: true });
  return file;
}

function wave(capacity = 3) {
  return createWave({ capacity, wipMultiplier: 2, customId: `wave-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
}

const PASS_CHECKS = TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass" }));
const passGate = () => ({ verdict: "pass", checks: PASS_CHECKS.map((c) => ({ ...c })) });

/** Drive one task to `done` through the real ledger path (gate pass). */
function makeDone(taskId) {
  assert.equal(offerTask(taskId).ok, true, `offer ${taskId}`);
  const claimed = claimTask(taskId, { agent: "test" });
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  assert.equal(startTask(taskId, { agent: "test" }).ok, true);
  assert.equal(settleTask(taskId, { agent: "test", reason: "ok" }).ok, true);
  const completed = completeTask(taskId, { gate: passGate() });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.task.status, "done");
}

const BASE_TASK = {
  repo: "/tmp/repo",
  baseSha: "deadbeef",
  branch: "main",
  acceptance: [{ id: "a", kind: "command-succeeds" }],
};

function mkTask(w, taskId, over = {}) {
  return createTask({
    taskId,
    waveId: w.waveId,
    changeId: "demo",
    ...BASE_TASK,
    ...over,
  });
}

const yaml = (tasks) => `tasks:\n${tasks.map((t) => {
  const lines = [`  - id: "${t.id}"`, `    kind: ${t.kind}`];
  if (t.role) lines.push(`    role: ${t.role}`);
  if (t.change) lines.push(`    change: ${t.change}`);
  if (t.pack !== undefined) lines.push(`    pack: ${JSON.stringify(t.pack)}`);
  if (t.agent !== undefined) lines.push(`    agent: ${JSON.stringify(t.agent)}`);
  lines.push(`    files: [${(t.files ?? ["lib/x.js"]).map((f) => JSON.stringify(f)).join(", ")}]`);
  if (t.acceptance === undefined) {
    lines.push(`    acceptance:`);
    lines.push(`      - id: a1`);
    lines.push(`        kind: command-succeeds`);
    // command-succeeds requires the command (normalized from `command:`), so
    // the fixture default names one; a bare entry is refused (see 1.1 NEGATIVE).
    lines.push(`        target: node --version`);
  } else if (Array.isArray(t.acceptance) && t.acceptance.length) {
    lines.push(`    acceptance:`);
    for (const a of t.acceptance) lines.push(`      - ${JSON.stringify(a)}`);
  }
  if (t.needs !== undefined) lines.push(`    needs: [${t.needs.map((n) => JSON.stringify(n)).join(", ")}]`);
  if (t.cls) lines.push(`    cls: ${t.cls}`);
  return lines.join("\n");
}).join("\n")}\n`;

// ── 1.1 plan contract ───────────────────────────────────────────────────────

test("1.1 a well-formed plan validates and defaults role/cls per kind", () => {
  const plan = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement", change: "demo" },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify", cls: "env-gated" },
  ]), { changeId: "demo" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.deepEqual(plan.tasks.map((t) => t.id), ["1.1", "2.1", "3.1"]);
  assert.equal(plan.tasks[0].role, "tide-implementer");
  assert.equal(plan.tasks[1].role, "tide-reviewer");
  assert.equal(plan.tasks[2].role, "tide-verifier");
  assert.equal(plan.tasks[0].cls, "codeable");
  assert.equal(plan.tasks[2].cls, "env-gated");
  assert.equal(plan.tasks[0].change, "demo");
  assert.deepEqual(plan.tasks[1].needs, ["1.1"], "review auto-chains to implement");
  assert.deepEqual(plan.tasks[2].needs, ["2.1"], "verify auto-chains to review");
});

test("1.1 NEGATIVE: dangling needs is refused and names the unknown id", () => {
  assert.throws(
    () => loadTaskPlan(yaml([{ id: "1.1", kind: "implement", needs: ["9.9"] }]), { changeId: "demo" }),
    (err) => {
      assert.equal(err.code, "TASK_PLAN_INVALID");
      assert.ok(err.errors.some((e) => e.code === "needs_dangling" && e.taskId === "1.1" && /9\.9/.test(e.message)), JSON.stringify(err.errors));
      assert.match(err.message, /needs_dangling|unknown task id '9\.9'/);
      return true;
    },
  );
});

test("1.1 NEGATIVE: a dependency cycle is refused and lists the cycle ids", () => {
  const cycleYaml = `tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
    needs: ["3.1"]
  - id: "3.1"
    kind: verify
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
    needs: ["1.1"]
`;
  assert.throws(
    () => loadTaskPlan(cycleYaml, { changeId: "demo" }),
    (err) => {
      assert.equal(err.code, "TASK_PLAN_INVALID");
      const cycle = err.errors.find((e) => e.code === "needs_cycle");
      assert.ok(cycle, JSON.stringify(err.errors));
      assert.match(cycle.message, /1\.1/);
      assert.match(cycle.message, /3\.1/);
      return true;
    },
  );
  // Pure helper agrees with the validator.
  assert.deepEqual(findNeedsCycle([
    { id: "a", needs: ["b"] },
    { id: "b", needs: ["a"] },
  ])?.slice(0, 1), ["a"]);
});

test("1.1 NEGATIVE: an unknown kind is refused and named", () => {
  assert.throws(
    () => loadTaskPlan(yaml([{ id: "1.1", kind: "audit" }]), { changeId: "demo" }),
    (err) => {
      assert.equal(err.code, "TASK_PLAN_INVALID");
      assert.ok(err.errors.some((e) => e.code === "kind_unknown" && e.taskId === "1.1"), JSON.stringify(err.errors));
      assert.match(err.message, /field kind/);
      return true;
    },
  );
});

test("1.1 NEGATIVE: empty acceptance and an unknown assertion kind are refused", () => {
  const empty = `tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance: []
`;
  assert.throws(() => loadTaskPlan(empty, { changeId: "demo" }), (err) => err.errors.some((e) => e.code === "acceptance_required"));
  const badKind = yaml([{ id: "1.1", kind: "implement", acceptance: [{ id: "a1", kind: "vibes-check" }] }]);
  assert.throws(() => loadTaskPlan(badKind, { changeId: "demo" }), (err) => err.errors.some((e) => e.code === "acceptance_kind_unknown"));
});

test("1.1 duplicate ids are refused; a change mismatch is refused", () => {
  const dup = `tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
  - id: "1.1"
    kind: review
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
`;
  assert.throws(() => loadTaskPlan(dup, { changeId: "demo" }), (err) => err.errors.some((e) => e.code === "id_duplicate"));
  assert.throws(
    () => loadTaskPlan(yaml([{ id: "1.1", kind: "implement", change: "other" }]), { changeId: "demo" }),
    (err) => err.errors.some((e) => e.code === "change_mismatch"),
  );
});

test("1.1 loadTaskPlanFile reads the same validator off disk", () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "file-"));
  const file = path.join(dir, "tasks.yaml");
  fs.writeFileSync(file, yaml([{ id: "1.1", kind: "implement" }]));
  const plan = loadTaskPlanFile(file, { changeId: "demo" });
  assert.equal(plan.tasks[0].id, "1.1");
  assert.throws(() => loadTaskPlanFile(path.join(dir, "missing.yaml"), { changeId: "demo" }), (err) => err.code === "TASK_PLAN_INVALID");
});

// ── 1.1 acceptance `command:` → `target:` (tide-card-acceptance-command-field)
//
// Card authors spell a command-succeeds criterion as `command:` — that is the
// field tasks.md names (tpo 15 cards, mig61, pack-dashboard,
// ledger-repo-repoint). The card transport keeps exactly
// {id, kind, target, expect, rubric} and the evaluator runs `target`, so before
// this change the command was dropped at registration and command-succeeds
// silently judged the WORKER TURN (measured 2026-12-12: tpo 1.1 failed two
// gate rounds on three cards whose commands all pass when run by hand). Same
// normalization as the acceptance.yaml lane (lib/story-evidence-decl.js:71-75).

test("1.1 a card that spells command-succeeds as `command:` parses with acceptance[].target set", () => {
  const plan = loadTaskPlan(`tasks:
  - id: "1.1"
    kind: implement
    files: ["server/tide-task-plan.js"]
    acceptance:
      - id: normalize-tested
        kind: command-succeeds
        command: node --test server/tide-task-plan.test.js
`, { changeId: "tide-card-acceptance-command-field" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const [criterion] = plan.tasks[0].acceptance;
  assert.equal(criterion.target, "node --test server/tide-task-plan.test.js", "command 搬成 target");
  assert.equal("command" in criterion, false, "搬完不留第二种拼写");
  // The card spec the dispatcher writes keeps the same target — criterionOf
  // (server/run-card-bridge.js) forwards target and nothing else.
  const [spec] = planCardSpecs({ plan, changeId: "tide-card-acceptance-command-field" });
  assert.equal(spec.acceptance[0].target, "node --test server/tide-task-plan.test.js");
});

test("1.1 NEGATIVE: command-succeeds with neither command nor target is refused", () => {
  const bare = `tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds }]
`;
  assert.throws(
    () => loadTaskPlan(bare, { changeId: "demo" }),
    (err) => err.errors.some((e) =>
      e.code === "acceptance_target_required" &&
      e.taskId === "1.1" &&
      e.field === "acceptance[0].target"),
    "两个拼写都缺 = 校验红，绝不回落到 worker 回合",
  );
});

// timeoutMs is the only per-assertion budget the evaluator reads (default
// 120_000). Measured 2026-12-20: law-bench add-ontology-event-units 1.5 runs a
// 16-minute pytest suite; the gate judged it fail at the 120s default because
// the normalizer (normalizeCardAcceptance) and the run-card whitelist
// (criterionOf) both rebuilt {id, kind, target, expect} and dropped it. The
// plan parser must keep it, and refuse a value the evaluator would ignore.
test("1.1 timeoutMs on a command-succeeds criterion survives parse and card spec", () => {
  const plan = loadTaskPlan(`tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance:
      - id: long-suite
        kind: command-succeeds
        command: node --test slow.test.js
        timeoutMs: 1800000
`, { changeId: "tide-acceptance-timeoutms" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const [criterion] = plan.tasks[0].acceptance;
  assert.equal(criterion.timeoutMs, 1800000);
  const [spec] = planCardSpecs({ plan, changeId: "tide-acceptance-timeoutms" });
  assert.equal(spec.acceptance[0].timeoutMs, 1800000);
});

test("1.1 NEGATIVE: non-positive / non-numeric timeoutMs is refused", () => {
  for (const bad of ["0", "-5", "abc"]) {
    const text = `tasks:
  - id: "1.1"
    kind: implement
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "true", timeoutMs: ${bad} }]
`;
    assert.throws(
      () => loadTaskPlan(text, { changeId: "demo" }),
      (err) => err.errors.some((e) => e.code === "acceptance_timeout_invalid" && e.field === "acceptance[0].timeoutMs"),
      `timeoutMs=${bad} 应被拒`,
    );
  }
});

// ── 1.1 card-level pack/agent binding (tide-plan-per-card-pack) ────────────
//
// A plan card may name its OWN role pack (`pack:`) and pack agent (`agent:`),
// so one wave can carry a blueprint pack's cards and an implementation pack's
// cards together (needs-chained). Both fields are OPTIONAL: absent means the
// run-level `--pack`/`--agent` exactly as before — the parser never writes a
// default on the old path.

test("1.1 card-level pack/agent: a declaring fixture parses them; an old fixture reads null", () => {
  const declared = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement", pack: "/packs/blueprint", agent: "hc-architect" },
    { id: "1.2", kind: "implement" },
  ]), { changeId: "demo" });
  assert.equal(declared.ok, true, JSON.stringify(declared.errors));
  assert.equal(declared.tasks[0].pack, "/packs/blueprint", "带字段的 fixture 解析出 pack");
  assert.equal(declared.tasks[0].agent, "hc-architect", "带字段的 fixture 解析出 agent");
  assert.equal(declared.tasks[1].pack, null, "未声明 pack → null，绝不写默认值");
  assert.equal(declared.tasks[1].agent, null, "未声明 agent → null");
  // The exact old fixture (no pack/agent lines) still validates and reads null.
  const old = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement" },
    { id: "1.2", kind: "implement" },
  ]), { changeId: "demo" });
  assert.equal(old.ok, true, JSON.stringify(old.errors));
  assert.equal(old.tasks[0].pack, null);
  assert.equal(old.tasks[0].agent, null);
});

test("1.1 an old fixture's card specs are byte-identical to the declaring fixture minus pack/agent", () => {
  const withFields = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement", pack: "/packs/blueprint", agent: "hc-architect" },
    { id: "2.1", kind: "review" },
  ]), { changeId: "demo" });
  const without = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement" },
    { id: "2.1", kind: "review" },
  ]), { changeId: "demo" });
  const strip = (spec) => {
    const { pack, agent, ...rest } = spec;
    return rest;
  };
  // Every pre-existing field (ids, needs chain, role, deliverable, files,
  // acceptance…) must be identical; only the two new keys differ.
  assert.deepEqual(
    planCardSpecs({ plan: without, changeId: "demo" }).map(strip),
    planCardSpecs({ plan: withFields, changeId: "demo" }).map(strip),
  );
  const oldSpecs = planCardSpecs({ plan: without, changeId: "demo" });
  assert.equal(oldSpecs[0].pack, null, "旧 fixture 的卡规范里 pack 只是 null");
  assert.equal(oldSpecs[0].agent, null);
});

test("1.1 NEGATIVE: a wrong-shaped pack/agent is refused and named", () => {
  const numericPack = `tasks:
  - id: "1.1"
    kind: implement
    pack: 123
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
`;
  assert.throws(
    () => loadTaskPlan(numericPack, { changeId: "demo" }),
    (err) => err.errors.some((e) => e.code === "pack_invalid" && e.taskId === "1.1"),
    "pack: 123 必须红 pack_invalid",
  );
  assert.throws(
    () => loadTaskPlan(yaml([{ id: "1.1", kind: "implement", pack: "" }]), { changeId: "demo" }),
    (err) => err.errors.some((e) => e.code === "pack_invalid"),
    "pack: \"\" 必须红 pack_invalid",
  );
  const numericAgent = `tasks:
  - id: "1.1"
    kind: implement
    agent: 7
    files: ["lib/x.js"]
    acceptance: [{ id: a1, kind: command-succeeds, target: "node --version" }]
`;
  assert.throws(
    () => loadTaskPlan(numericAgent, { changeId: "demo" }),
    (err) => err.errors.some((e) => e.code === "agent_invalid" && e.taskId === "1.1"),
    "agent: 7 必须红 agent_invalid",
  );
  assert.throws(
    () => loadTaskPlan(yaml([{ id: "1.1", kind: "implement", agent: "" }]), { changeId: "demo" }),
    (err) => err.errors.some((e) => e.code === "agent_invalid"),
    "agent: \"\" 必须红 agent_invalid",
  );
});

test("1.1 taskCardPackOf/taskCardAgentOf read the card and the ledger row", () => {
  freshDb("card-pack-reader");
  const w = wave();
  mkTask(w, "bl-demo--1.1", {
    card: { title: "demo", source: { tide: { [TIDE_CARD_PACK_FIELD]: "/packs/blueprint", [TIDE_CARD_AGENT_FIELD]: "hc-architect" } } },
  });
  mkTask(w, "bl-demo--1.2", { card: { title: "demo", source: { tide: {} } } });
  const declared = getTask("bl-demo--1.1");
  assert.equal(taskCardPackOf(declared), "/packs/blueprint", "台账行读回卡级 pack");
  assert.equal(taskCardAgentOf(declared), "hc-architect", "台账行读回卡级 agent");
  assert.equal(taskCardPackOf(declared.card), "/packs/blueprint", "同一个 reader 也读裸卡对象");
  const bare = getTask("bl-demo--1.2");
  assert.equal(taskCardPackOf(bare), null, "未声明的行读回 null（回落 run 级）");
  assert.equal(taskCardAgentOf(bare), null);
});

// ── 3.1 card specs: three kinds, chained needs, deterministic ids ──────────

test("3.1 planCardSpecs emits implement/review/verify cards with the needs chain", () => {
  const plan = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement" },
    { id: "1.2", kind: "implement" },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ]), { changeId: "demo" });
  const specs = planCardSpecs({ plan, changeId: "demo" });
  assert.deepEqual(specs.map((s) => s.taskId), ["bl-demo--1.1", "bl-demo--1.2", "bl-demo--2.1", "bl-demo--3.1"]);
  assert.deepEqual(specs[2].needs, ["1.1", "1.2"], "review waits for every implement card");
  assert.deepEqual(specs[3].needs, ["2.1"], "verify waits for review");
  assert.equal(specs[0].deliverable, "required");
  assert.equal(specs[2].deliverable, "none", "a review card's deliverable is its verdict");
  assert.equal(specs[0].role, "tide-implementer");
  assert.equal(specs[2].role, "tide-reviewer");
  assert.equal(specs[3].role, "tide-verifier");
});

test("3.1 an explicit needs list wins over auto-chaining", () => {
  const resolved = resolveTaskNeeds([
    { id: "1.1", kind: "implement", needs: [] },
    { id: "2.1", kind: "review", needs: ["0.9"] },
  ]);
  assert.deepEqual(resolved[1].needs, ["0.9"]);
});

// ── 2.1 ledger columns + migration ─────────────────────────────────────────

test("2.1 the pure column plans name every additive migration", () => {
  const taskPlan = taskLedgerColumnPlan([]);
  assert.equal(taskPlan.length, 2);
  assert.ok(taskPlan.some((sql) => /ADD COLUMN kind TEXT NOT NULL DEFAULT 'implement'/.test(sql)));
  assert.ok(taskPlan.some((sql) => /ADD COLUMN needs TEXT NOT NULL DEFAULT '\[\]'/.test(sql)));
  assert.deepEqual(taskLedgerColumnPlan(["kind", "needs"]), [], "a migrated ledger needs no ALTER");
  const reviewPlan = waveReviewColumnPlan([]);
  assert.equal(reviewPlan.length, 1);
  assert.match(reviewPlan[0], /wave_reviews ADD COLUMN task_id TEXT/);
  assert.deepEqual(waveReviewColumnPlan(["task_id"]), []);
});

test("2.1 an OLD ledger row reads back kind=implement / needs=[] after migration", () => {
  freshDb("migrate");
  const w = wave(1);
  // Simulate a database created before the columns existed: build the real
  // shape once, then drop the two new columns (and the index that was created
  // for them — a pre-change ledger never had it) and write a row without them.
  const conn = getWaveDb();
  conn.exec("DROP INDEX IF EXISTS idx_task_ledger_kind");
  conn.exec("ALTER TABLE task_ledger DROP COLUMN kind");
  conn.exec("ALTER TABLE task_ledger DROP COLUMN needs");
  conn.prepare(`INSERT INTO task_ledger
    (task_id, wave_id, cluster_id, change_id, repo, base_sha, branch, file_whitelist,
     acceptance, deliverable, status, attempt, priority, card, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, ?, ?, '[]', '[]', 'required', 'queued', 0, 0, '{}', ?, ?)`)
    .run("legacy-1", w.waveId, "demo", "/tmp/repo", "deadbeef", "main", Date.now(), Date.now());
  conn.close();
  // A fresh connection runs the migration; the old row gains the defaults.
  const legacy = getTask("legacy-1");
  assert.equal(legacy.kind, "implement");
  assert.deepEqual(legacy.needs, []);
  const listed = listTaskLedger(w.waveId).find((t) => t.taskId === "legacy-1");
  assert.equal(listed.kind, "implement");
  assert.deepEqual(listed.needs, []);
  // New writes carry explicit values.
  mkTask(w, "new-1", { kind: "review", needs: ["legacy-1"] });
  const created = getTask("new-1");
  assert.equal(created.kind, "review");
  assert.deepEqual(created.needs, ["legacy-1"]);
});

test("2.1 ledger kind vocabulary is the plan's plus merge", () => {
  assert.deepEqual(TASK_PLAN_KINDS, ["implement", "review", "verify"]);
  assert.deepEqual([...TASK_LEDGER_KINDS], ["implement", "review", "verify", "operate", "merge"]);
});

// ── 2.2 needs gate + WIP by kind ───────────────────────────────────────────

test("2.2 a review task is NOT offered while its implement dependency is pending", () => {
  freshDb("needs-pending");
  const w = wave();
  mkTask(w, "imp-1", { kind: "implement" });
  mkTask(w, "rev-1", { kind: "review", needs: ["imp-1"] });
  const blocked = offerTask("rev-1");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "needs_pending");
  assert.deepEqual(blocked.pending, ["imp-1"]);
  assert.equal(getTask("rev-1").status, "queued", "a blocked offer leaves the row queued");
  makeDone("imp-1");
  const offered = offerTask("rev-1");
  assert.equal(offered.ok, true, JSON.stringify(offered));
});

test("2.2 a dangling needs id fails loud into task_events (never a silent never-offer)", () => {
  freshDb("needs-dangling");
  const w = wave();
  mkTask(w, "rev-1", { kind: "review", needs: ["ghost-9"] });
  const refused = offerTask("rev-1");
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "needs_dangling");
  assert.deepEqual(refused.missing, ["ghost-9"]);
  const events = listTaskEvents("rev-1").filter((e) => e.kind === "task.needs_dangling");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].detail.dangling, ["ghost-9"]);
});

test("2.2 planOffers WIP headroom counts in-flight implement cards only", () => {
  freshDb("wip-kind");
  const w = wave(1);
  // A review card already in flight must not eat the implement headroom.
  mkTask(w, "rev-live", { kind: "review" });
  assert.equal(offerTask("rev-live").ok, true);
  mkTask(w, "imp-waiting", { kind: "implement" });
  const plan = planOffers({ waveId: w.waveId, capacity: 1, wipMultiplier: 1 });
  assert.equal(plan.wipLimit, 1);
  assert.equal(plan.usage, 0, "only implement cards count toward WIP");
  assert.deepEqual(plan.offered.map((o) => o.taskId), ["imp-waiting"]);
});

// ── 2.3 wave_reviews.task_id ───────────────────────────────────────────────

test("2.3 recordReview accepts taskId; old rows stay change-level (NULL)", () => {
  freshDb("reviews");
  const w = wave();
  recordReview(w.waveId, { changeId: "demo", reviewer: "r", verdict: "pass" });
  recordReview(w.waveId, { changeId: "demo", reviewer: "r", verdict: "pass", taskId: "bl-demo--2.1" });
  const rows = listReviews(w.waveId, { changeId: "demo" });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].taskId, null, "legacy row reads as change-level");
  assert.equal(rows[1].taskId, "bl-demo--2.1");
  assert.equal(rows[1].round, 2, "round still increments per change");
  assert.throws(
    () => recordReview(w.waveId, { changeId: "demo", reviewer: "r", verdict: "block", reasons: [] }),
    /block verdict requires at least one reason/,
  );
});

// ── 3.2 merge admission: three evidences, each named when missing ─────────

function mergeFixture({ gate = "pass", reviewVerdict = "pass", verifyVerdict = "pass", verifyGate = null, dropVerify = false } = {}) {
  const tasks = [
    { taskId: "bl-demo--1.1", changeId: "demo", kind: "implement", status: gate === "pass" ? "done" : "ready", evidenceRef: { verdict: gate } },
    { taskId: "bl-demo--2.1", changeId: "demo", kind: "review", status: "ready", evidenceRef: {} },
  ];
  if (!dropVerify) {
    tasks.push({
      taskId: "bl-demo--3.1",
      changeId: "demo",
      kind: "verify",
      status: "ready",
      evidenceRef: verifyGate ? { gateVerdict: verifyGate, ...(verifyGate === "env_gated_pending" ? { envGatedPending: { taskIds: ["4.1"] } } : {}) } : {},
    });
  }
  const reviews = [
    { taskId: "bl-demo--2.1", verdict: reviewVerdict, round: 1, reasons: reviewVerdict === "block" ? ["spec mismatch"] : [] },
    ...(dropVerify ? [] : [{ taskId: "bl-demo--3.1", verdict: verifyVerdict, round: 1, reasons: [] }]),
  ];
  return { tasks, reviews };
}

test("3.2 merge admission refuses when the implement gate is not pass", () => {
  const f = mergeFixture({ gate: "unknown" });
  const r = mergeGateFor({ changeId: "demo", tasks: f.tasks, reviews: f.reviews });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("bl-demo--1.1:gate"), JSON.stringify(r.missing));
});

test("3.2 merge admission refuses when the review stage has no pass verdict", () => {
  const f = mergeFixture({ reviewVerdict: "block" });
  const r = mergeGateFor({ changeId: "demo", tasks: f.tasks, reviews: f.reviews });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("bl-demo--2.1:review"), JSON.stringify(r.missing));
});

test("3.2 merge admission refuses when the verify card (or its pass) is missing", () => {
  const f = mergeFixture({ dropVerify: true });
  const r = mergeGateFor({ changeId: "demo", tasks: f.tasks, reviews: f.reviews });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("verify"), JSON.stringify(r.missing));
});

test("3.2 all three evidences present → mergeable; env_gated_pending verify is named, never a silent pass", () => {
  const all = mergeFixture();
  const ok = mergeGateFor({ changeId: "demo", tasks: all.tasks, reviews: all.reviews });
  assert.equal(ok.ok, true, JSON.stringify(ok.missing));

  const pending = mergeFixture({ verifyGate: "env_gated_pending", verifyVerdict: null });
  const events = [];
  const r = mergeGateFor({
    changeId: "demo",
    tasks: pending.tasks,
    reviews: pending.reviews,
    recordEvent: (taskId, kind, detail) => events.push({ taskId, kind, detail }),
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(r.envGatedPending, ["4.1"], "未验尾项必须被点名");
  assert.equal(events.length, 1, "每次合并准入判定写一条 task_events");
  assert.equal(events[0].kind, "task.merge_admission");
  assert.equal(events[0].detail.detail.ok, true);
  assert.equal(events[0].taskId, "bl-demo--1.1");
});

test("3.2 a refused admission also writes the event naming what is missing", () => {
  const f = mergeFixture({ reviewVerdict: "block" });
  const events = [];
  mergeGateFor({
    changeId: "demo",
    tasks: f.tasks,
    reviews: f.reviews,
    recordEvent: (taskId, kind, detail) => events.push({ taskId, kind, detail }),
  });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].detail.detail.missing, ["bl-demo--2.1:review"]);
});

// ── 1.2 dispatcher: per-task cards for a plan, legacy marked ───────────────

function gitInit(dir) {
  const run = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(run(["init", "-q"]).status, 0);
  run(["config", "user.email", "tide@test"]);
  run(["config", "user.name", "tide"]);
  fs.writeFileSync(path.join(dir, "README.md"), "fixture\n");
  assert.equal(run(["add", "."]).status, 0);
  assert.equal(run(["commit", "-qm", "init"]).status, 0);
}

function runBacklog(args, env = {}) {
  return spawnSync(process.execPath, [path.join(REPO, "scripts", "tide-run-backlog.mjs"), ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...cleanLedgerEnv(process.env), ...env },
  });
}

test("1.2 a tasks.yaml change fans out to per-task cards; a planless change reports legacy", () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "fixture-repo-"));
  gitInit(dir);
  const changeDir = path.join(dir, "openspec", "changes", "demo");
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "proposal.md"), "# demo\n");
  fs.writeFileSync(path.join(changeDir, "tasks.md"), "- [ ] 1.1 do\n");
  fs.writeFileSync(path.join(changeDir, "tasks.yaml"), yaml([
    { id: "1.1", kind: "implement", acceptance: [{ id: "unit", kind: "command-succeeds", target: "node --version" }] },
    { id: "2.1", kind: "review", acceptance: [{ id: "verdict", kind: "command-succeeds", target: "node --version" }] },
    { id: "3.1", kind: "verify", acceptance: [{ id: "evidence", kind: "output-contains", expect: "pass" }] },
  ]));
  const legacyDir = path.join(dir, "openspec", "changes", "demo-legacy");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "proposal.md"), "# legacy\n");
  fs.writeFileSync(path.join(legacyDir, "tasks.md"), "- [ ] 1.1 do\n");

  const db = path.join(dir, "tide.db");
  const r = runBacklog([
    "--changes", "demo,demo-legacy",
    "--repo", dir,
    "--cwd", dir,
    "--db", db,
    "--dry-run",
  ], { TIDE_PLAN_DUMP: "1" });
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const dumped = r.stdout.split("\n").filter((l) => l.startsWith("TIDE_PLAN ")).map((l) => JSON.parse(l.slice("TIDE_PLAN ".length)));
  const ids = dumped.map((d) => d.taskId);
  assert.ok(ids.includes("bl-demo--1.1"), ids.join(","));
  assert.ok(ids.includes("bl-demo--2.1"), ids.join(","));
  assert.ok(ids.includes("bl-demo--3.1"), ids.join(","));
  assert.ok(ids.includes("bl-demo-legacy"), "legacy keeps the single per-change card");
  const review = dumped.find((d) => d.taskId === "bl-demo--2.1");
  assert.deepEqual(review.needs, ["1.1"]);
  assert.equal(review.kind, "review");
  const verify = dumped.find((d) => d.taskId === "bl-demo--3.1");
  assert.deepEqual(verify.needs, ["2.1"]);
  const impl = dumped.find((d) => d.taskId === "bl-demo--1.1");
  assert.deepEqual(impl.acceptance.map((a) => a.kind), ["command-succeeds"], "task's own acceptance, not tasks.md ticks");
  assert.equal(impl.acceptance.some((a) => a.kind === "file-contains" && /tasks\.md/.test(a.target ?? "")), false);
  assert.match(r.stdout, /legacy/, "the report marks the planless change as legacy");
  assert.match(r.stdout, /bl-demo--1\.1/);
});

test("1.2 a bad plan refuses the dispatch and names the offending task/field", () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "fixture-bad-"));
  gitInit(dir);
  const changeDir = path.join(dir, "openspec", "changes", "demo-bad");
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "proposal.md"), "# bad\n");
  fs.writeFileSync(path.join(changeDir, "tasks.md"), "- [ ] 1.1 do\n");
  fs.writeFileSync(path.join(changeDir, "tasks.yaml"), yaml([
    { id: "1.1", kind: "implement", needs: ["9.9"] },
  ]));
  const r = runBacklog([
    "--changes", "demo-bad", "--repo", dir, "--cwd", dir,
    "--db", path.join(dir, "tide.db"), "--dry-run",
  ]);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stderr, /task 1\.1 field needs/);
  assert.match(r.stderr, /9\.9/);
});

// ── 6.1 negative self-proof: the gates really go red ───────────────────────
//
// A gate that cannot be shown to fail is indistinguishable from a gate that does
// nothing. These two cases are the ones the change exists to close: a delivery
// without a verify stage, and a dependency graph that cannot be dispatched.

test("6.1 NEGATIVE full chain: a plan with no verify card cannot be merged and names the missing stage", () => {
  freshDb("no-verify");
  const w = wave();
  const plan = loadTaskPlan(yaml([
    { id: "1.1", kind: "implement", files: ["lib/x.js"], acceptance: [{ id: "unit", kind: "command-succeeds", target: "node --version" }] },
    { id: "2.1", kind: "review", acceptance: [{ id: "verdict", kind: "command-succeeds", target: "node --version" }] },
  ]), { changeId: "demo" });

  // The REAL card→ledger bridge: the same objects the dispatcher builds, put
  // through registerTideCard, so kind/needs are proven to land in task_ledger.
  for (const spec of planCardSpecs({ plan, changeId: "demo" })) {
    const card = buildTideTaskCard({
      taskId: spec.taskId,
      title: "demo",
      prompt: "fixture",
      waveId: w.waveId,
      changeId: "demo",
      repo: "/tmp/repo",
      baseSha: "deadbeef",
      branch: "main",
      fileWhitelist: spec.files,
      acceptance: spec.acceptance,
      deliverable: spec.deliverable,
      deadlineSeconds: 1800,
    });
    card.source.tide.kind = spec.kind;
    card.source.tide.role = spec.role;
    card.source.tide.needs = spec.needs.map((n) => `bl-demo--${n}`);
    registerTideCard(card);
  }
  assert.equal(getTask("bl-demo--2.1").kind, "review");
  assert.deepEqual(getTask("bl-demo--2.1").needs, ["bl-demo--1.1"], "the review card waits on the implement card");

  makeDone("bl-demo--1.1");
  recordReview(w.waveId, { changeId: "demo", reviewer: "r", verdict: "pass", taskId: "bl-demo--2.1" });

  const refused = mergeGateFor({
    changeId: "demo",
    tasks: listTaskLedger(w.waveId),
    reviews: listReviews(w.waveId, { changeId: "demo" }),
  });
  assert.equal(refused.ok, false, "a missing verify stage must never read as mergeable");
  assert.ok(refused.missing.includes("verify"), JSON.stringify(refused.missing));
  assert.match(refused.missing.join(","), /verify/);
});

test("6.1 NEGATIVE: a cyclic tasks.yaml refuses the dispatch and lists the cycle ids", () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "fixture-cycle-"));
  gitInit(dir);
  const changeDir = path.join(dir, "openspec", "changes", "demo-cycle");
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "proposal.md"), "# cycle\n");
  fs.writeFileSync(path.join(changeDir, "tasks.md"), "- [ ] 1.1 do\n");
  fs.writeFileSync(path.join(changeDir, "tasks.yaml"), yaml([
    { id: "1.1", kind: "implement", needs: ["2.1"] },
    { id: "2.1", kind: "implement", needs: ["1.1"] },
  ]));
  const r = runBacklog([
    "--changes", "demo-cycle", "--repo", dir, "--cwd", dir,
    "--db", path.join(dir, "tide.db"), "--dry-run",
  ]);
  assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  assert.match(r.stderr, /dependency cycle/);
  assert.match(r.stderr, /1\.1 → 2\.1 → 1\.1/);
  assert.doesNotMatch(r.stdout, /TIDE_PLAN/, "nothing was planned");
});

// ── merge-steward-lane 1.1: the verify stage's 止血 seam ─────────────────────
//
// A legacy change carries NO verify ROW, so `mergeGateFor` may accept the same
// evidence `probe-role-dispatch-compliance` reads: the implement card's latest
// `task.gate` detail, byRole=verifier ∧ four checks pass ∨ env_gated_pending.
// Without a `gateDetailOf` reader the old answer must stay byte-for-byte (this
// is the compatibility promise the CLI depends on), and a verify row always
// wins — the fallback channel is never consulted when one exists.

const VERIFIER_CHECKS = ["file-whitelist", "ci", "acceptance", "openspec"];
const passingVerifierChecks = () => VERIFIER_CHECKS.map((id) => ({ id, status: "pass", reason: null, evidence: {} }));
function seamImpl(over = {}) {
  return {
    taskId: "bl-demo--1.1",
    kind: "implement",
    changeId: "demo",
    status: "done",
    evidenceRef: { verdict: "pass", checks: passingVerifierChecks(), missing: [] },
    ...over,
  };
}
const seamReviewTask = () => ({ taskId: "bl-demo--2.1", kind: "review", changeId: "demo", status: "done", evidenceRef: null });
const seamReviewRow = (taskId = "bl-demo--2.1") => ({ taskId, changeId: "demo", verdict: "pass", reasons: [], round: 1 });

test("1.1 no verify row + verifier gate detail (four checks pass) → mergeable via the implement card", () => {
  const detail = { byRole: "verifier", verdict: "pass", missing: [], checks: passingVerifierChecks() };
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [seamImpl(), seamReviewTask()],
    reviews: [seamReviewRow()],
    gateDetailOf: (taskId) => (taskId === "bl-demo--1.1" ? detail : null),
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.equal(r.verifySource, "implement-gate-detail");
  assert.equal(r.evidence.verify[0].kind, "implement-gate-detail");
  assert.equal(r.evidence.verify[0].byRole, "verifier");
});

test("1.1 no verify row + coordinator detail → still missing verify (no self-verification)", () => {
  const detail = { byRole: "coordinator", verdict: "pass", missing: [], checks: passingVerifierChecks() };
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl(), seamReviewTask()], reviews: [seamReviewRow()], gateDetailOf: () => detail });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("verify"), JSON.stringify(r.missing));
  assert.equal(r.verifySource, "missing");
});

test("1.1 no verify row + no gate event at all → missing verify, not a crash", () => {
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl(), seamReviewTask()], reviews: [seamReviewRow()], gateDetailOf: () => null });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["verify"]);
  assert.equal(r.verifySource, "missing");
});

test("1.1 a verify row present → original path, gateDetailOf is never consulted", () => {
  let asked = 0;
  const verifyTask = {
    taskId: "bl-demo--3.1",
    kind: "verify",
    changeId: "demo",
    status: "done",
    evidenceRef: { verdict: "pass", checks: passingVerifierChecks(), missing: [] },
  };
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [seamImpl(), seamReviewTask(), verifyTask],
    reviews: [seamReviewRow(), seamReviewRow("bl-demo--3.1")],
    gateDetailOf: () => { asked += 1; return null; },
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.equal(r.verifySource, "verify-row");
  assert.equal(asked, 0, "回退通道只在没有 verify 行时使用");
});

test("1.1 old callers (no gateDetailOf) get the old answer unchanged", () => {
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl(), seamReviewTask()], reviews: [seamReviewRow()] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["verify"]);
  assert.equal(r.verifySource, "missing");
});

test("1.1 env_gated_pending by a verifier is admitted, and names its tail", () => {
  const detail = {
    byRole: "verifier",
    verdict: "env_gated_pending",
    missing: [],
    checks: passingVerifierChecks(),
    envGatedPending: { taskIds: ["4.1"] },
  };
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl(), seamReviewTask()], reviews: [seamReviewRow()], gateDetailOf: () => detail });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(r.envGatedPending, ["4.1"]);
});

test("1.1 a verifier detail with one failing check is not evidence", () => {
  const checks = passingVerifierChecks();
  checks[1] = { id: "ci", status: "fail", reason: "red", evidence: {} };
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [seamImpl(), seamReviewTask()],
    reviews: [seamReviewRow()],
    gateDetailOf: () => ({ byRole: "verifier", verdict: "pass", checks }),
  });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("verify"), JSON.stringify(r.missing));
});

test("1.1 the durable refusal event carries the new verifySource", () => {
  const events = [];
  mergeGateFor({
    changeId: "demo",
    tasks: [seamImpl(), seamReviewTask()],
    reviews: [seamReviewRow()],
    gateDetailOf: () => ({ byRole: "coordinator", verdict: "pass", checks: passingVerifierChecks() }),
    recordEvent: (taskId, kind, payload) => events.push({ taskId, kind, payload }),
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.detail.verifySource, "missing");
  assert.deepEqual(events[0].payload.detail.missing, ["verify"]);
});

test("1.1/1.2 tide-regate's nested event shape is read (attempt + detail.detail)", () => {
  const nested = { attempt: 2, detail: { byRole: "verifier", verdict: "pass", checks: passingVerifierChecks() } };
  assert.deepEqual(normalizeGateDetail(nested), nested.detail);
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl(), seamReviewTask()], reviews: [seamReviewRow()], gateDetailOf: () => nested });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
});

test("1.1 verifierGateEvidenceOf judges one detail and says why it refused", () => {
  const ok = verifierGateEvidenceOf("t1", { byRole: "verifier", verdict: "pass", checks: passingVerifierChecks() });
  assert.equal(ok.ok, true);
  const noDetail = verifierGateEvidenceOf("t1", null);
  assert.equal(noDetail.ok, false);
  assert.match(noDetail.reason, /task\.gate/);
  const shortSet = verifierGateEvidenceOf("t1", { byRole: "verifier", verdict: "pass", checks: [{ id: "ci", status: "pass" }] });
  assert.equal(shortSet.ok, false, "三检不是四检");
  assert.ok(shortSet.failing.includes("file-whitelist"), JSON.stringify(shortSet.failing));
  assert.equal(verifierGateEvidenceOf("t1", { verdict: "pass", checks: passingVerifierChecks() }).ok, false, "byRole 缺失不等于 verifier");
});

test("doc: a legacy card with no review row still owes 'review' — the 止血 only fixes the verify stage", () => {
  const detail = { byRole: "verifier", verdict: "pass", missing: [], checks: passingVerifierChecks() };
  const r = mergeGateFor({ changeId: "demo", tasks: [seamImpl()], reviews: [], gateDetailOf: () => detail });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["review"]);
  assert.equal(r.verifySource, "implement-gate-detail");
});

// ── F11 tide-merge-gate-ci-pending 1.1: ci 单点无覆盖 → env_gated_pending ────
//
// 真实形态（2026-12-12 dls 三岗链）：lane 分支不在 gitee/main 快照链上，没有
// workflow run 会点名它的 commit → gate 的 ci 探针只能答 `unknown`，其余三检
// pass → 聚合 verdict=unknown → `completeTask` 把卡留在 `ready`（它永不在四检
// 未全满足时写 done），evidence_ref 落 `{verdict:"unknown", checks:[…],
// missing:["ci"]}`。admit 旧口径要 done∧pass，于是永久拒 —— 唯一出路是协调岗先手
// merge 再 regate，正是明令禁止的动作。本段钉三态：真 pass 不变 / ci 单点
// unknown 降级为 env_gated_pending（不是 pass、不是 fail）/ ci+fail 仍拒。

const CI_UNKNOWN_REASON = "no workflow run on this branch (lane outside snapshot chain)";
const ciUnknownChecks = (reason = CI_UNKNOWN_REASON) => [
  { id: "file-whitelist", status: "pass", reason: null },
  { id: "ci", status: "unknown", reason },
  { id: "acceptance", status: "pass", reason: null },
  { id: "openspec", status: "pass", reason: null },
];
/** 一张真实的 ci-unknown 实现卡：status 停在 ready，evidence_ref 是 completeTask 的形状。 */
function ciPendingImpl(over = {}) {
  return {
    taskId: "bl-demo--1.1",
    changeId: "demo",
    kind: "implement",
    status: "ready",
    evidenceRef: { verdict: "unknown", checks: ciUnknownChecks(), missing: ["ci"] },
    ...over,
  };
}
const verifyTaskRow = (taskId = "bl-demo--3.1", gate = "pass") => ({
  taskId,
  changeId: "demo",
  kind: "verify",
  status: "ready",
  evidenceRef: gate ? { gateVerdict: gate } : {},
});

test("F11 1.1 真 gate 形状：ci 单点 unknown + 其余 pass → 按 env_gated_pending 放行并写明原因", async () => {
  // 上游是真 gate：不是手写 payload，而是 runTideGate 在 ci 探针无 run 时的产出。
  const gate = await runTideGate({
    task: { taskId: "bl-demo--1.1", changeId: "demo", fileWhitelist: ["server/tide-task-plan.js"], acceptance: [{ id: "unit", kind: "command-succeeds" }] },
    evidence: { changedFiles: ["server/tide-task-plan.js"] },
    probes: {
      ci: async () => ({ status: "unknown", reason: CI_UNKNOWN_REASON }),
      acceptance: async () => [{ id: "unit", status: "pass", evidence: {} }],
      openspecValidate: async () => ({ status: "pass" }),
    },
  });
  assert.equal(gate.verdict, "unknown", "真 gate：ci 未覆盖时聚合只能是 unknown");
  assert.deepEqual(gate.missing, ["ci"]);

  const impl = ciPendingImpl({ evidenceRef: { verdict: gate.verdict, checks: gate.checks, missing: gate.missing } });
  const events = [];
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [impl, seamReviewTask(), verifyTaskRow()],
    reviews: [seamReviewRow(), seamReviewRow("bl-demo--3.1")],
    recordEvent: (taskId, kind, payload) => events.push({ taskId, kind, payload }),
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(r.missing, []);
  assert.equal(r.gateDowngrades.length, 1);
  assert.equal(r.gateDowngrades[0].taskId, "bl-demo--1.1");
  assert.equal(r.gateDowngrades[0].check, "ci");
  assert.match(r.gateDowngrades[0].reason, /^ci-not-covered: /);
  assert.match(r.gateDowngrades[0].reason, /lane outside snapshot chain/);

  const row = r.evidence.implement[0];
  assert.equal(row.gate, "unknown", "降级不改写 gate 原话：pass 与 env-gated 必须能分辨");
  assert.equal(row.envGatedPending, true);
  assert.equal(row.downgrade.verdict, "env_gated_pending");
  assert.equal(row.downgrade.check, "ci");
  assert.match(row.downgrade.reason, /^ci-not-covered: /);

  // 留痕：合并准入事件带着降级原因（审计读得到「为什么没有 CI 也放行」）。
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "task.merge_admission");
  assert.equal(events[0].payload.detail.ok, true);
  assert.deepEqual(events[0].payload.detail.gateDowngrades, r.gateDowngrades);
});

test("F11 1.1 三态之一：真 pass 走原路，不产生降级", () => {
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [seamImpl(), seamReviewTask(), verifyTaskRow()],
    reviews: [seamReviewRow(), seamReviewRow("bl-demo--3.1")],
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(r.gateDowngrades, []);
  assert.equal(r.evidence.implement[0].downgrade, undefined);
  assert.equal(r.evidence.implement[0].envGatedPending, undefined);
});

test("F11 1.1 三态之三：ci+fail 或任一非 ci 未过 → 仍拒，不降级", () => {
  // (a) ci 与 openspec 双 unknown：verdict 仍是 unknown，但缺口不止 ci。
  const bothUnknown = ciUnknownChecks().map((c) => (c.id === "openspec" ? { ...c, status: "unknown", reason: "strict unavailable" } : c));
  const a = mergeGateFor({
    changeId: "demo",
    tasks: [ciPendingImpl({ evidenceRef: { verdict: "unknown", checks: bothUnknown, missing: ["ci", "openspec"] } }), seamReviewTask(), verifyTaskRow()],
    reviews: [seamReviewRow(), seamReviewRow("bl-demo--3.1")],
  });
  assert.equal(a.ok, false, "非 ci 的 unknown 不是环境门");
  assert.ok(a.missing.includes("bl-demo--1.1:gate"), JSON.stringify(a.missing));
  assert.deepEqual(a.gateDowngrades, []);

  // (b) ci=fail：这是判过的红，聚合 verdict=block，绝不能降级。
  const ciFail = ciUnknownChecks().map((c) => (c.id === "ci" ? { ...c, status: "fail", reason: "CI red" } : c));
  const b = mergeGateFor({
    changeId: "demo",
    tasks: [ciPendingImpl({ evidenceRef: { verdict: "block", checks: ciFail, missing: ["ci"] } }), seamReviewTask(), verifyTaskRow()],
    reviews: [seamReviewRow(), seamReviewRow("bl-demo--3.1")],
  });
  assert.equal(b.ok, false);
  assert.ok(b.missing.includes("bl-demo--1.1:gate"), JSON.stringify(b.missing));
  assert.deepEqual(b.gateDowngrades, []);
  assert.equal(b.evidence.implement[0].envGatedPending, undefined, "拒的时候不许写成 env-gated");
});

test("F11 1.1 ciOnlyGatePendingOf 的负例：非 ci 未过 / ci=fail / 检不全 / 未到 ready 都不降级", () => {
  const openSpecUnknown = ciUnknownChecks().map((c) => (c.id === "openspec" ? { ...c, status: "unknown", reason: "strict unavailable" } : c));
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl(), { verdict: "unknown", checks: openSpecUnknown, missing: ["openspec"] }).pending, false);
  const ciFail = ciUnknownChecks().map((c) => (c.id === "ci" ? { ...c, status: "fail", reason: "CI red" } : c));
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl(), { verdict: "unknown", checks: ciFail, missing: ["ci"] }).pending, false, "ci=fail 是判过的红，不是环境门");
  const shortSet = [{ id: "ci", status: "unknown", reason: CI_UNKNOWN_REASON }];
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl(), { verdict: "unknown", checks: shortSet }).pending, false, "三检不是四检");
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl({ status: "queued" })).pending, false, "未派发的卡没有 gate 可读");
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl({ status: "blocked" })).pending, false);
  assert.equal(ciOnlyGatePendingOf("t", ciPendingImpl(), { verdict: "pass", checks: ciUnknownChecks() }).pending, false, "pass 走原路");

  const ok = ciOnlyGatePendingOf("t", ciPendingImpl());
  assert.equal(ok.pending, true, "只读 evidence_ref（没有 task.gate 读者）也判得出");
  assert.match(ok.reason, /^ci-not-covered: /);
});

test("F11 1.1 第二笔欠账不被 ci 降级覆盖：review 缺 pass 时仍拒，且不写成 env-gated", () => {
  const blockedReview = { taskId: "bl-demo--2.1", changeId: "demo", verdict: "block", reasons: ["spec mismatch"], round: 1 };
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [ciPendingImpl(), seamReviewTask(), verifyTaskRow()],
    reviews: [blockedReview, seamReviewRow("bl-demo--3.1")],
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing.sort(), ["bl-demo--1.1:gate", "bl-demo--2.1:review"]);
  assert.deepEqual(r.gateDowngrades, []);
  const row = r.evidence.implement[0];
  assert.equal(row.ciOnlyUnknown, true, "缺口性质仍被记下（可诊断），但不冒充准入");
  assert.equal(row.envGatedPending, undefined);

  // 没有 verify 行同样是第二笔欠账：不许用 ci 降级凭空补齐 verify 段。
  const noVerify = mergeGateFor({ changeId: "demo", tasks: [ciPendingImpl(), seamReviewTask()], reviews: [seamReviewRow()] });
  assert.equal(noVerify.ok, false);
  assert.deepEqual(noVerify.missing.sort(), ["bl-demo--1.1:gate", "verify"]);
  assert.deepEqual(noVerify.gateDowngrades, []);
});

test("F11 1.1 降级与设备尾巴同档共存：ci 降级不往 verify 的尾巴清单里塞假 id", () => {
  const r = mergeGateFor({
    changeId: "demo",
    tasks: [ciPendingImpl(), seamReviewTask(), verifyTaskRow("bl-demo--3.1", "env_gated_pending")],
    reviews: [seamReviewRow()],
  });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.equal(r.gateDowngrades.length, 1);
  assert.deepEqual(r.envGatedPending, [], "设备尾巴清单只由 verify 行携带，ci 降级不往里塞假 task id");
});

test("F11 1.1 无可读 checks 的卡不降级：没有四检就不许说「除 ci 外全 pass」", () => {
  // 降级要证明「除 ci 外全 pass」，而这份证明只能来自 checks 本身。一份只有
  // verdict/missing、没有任何 check 明细的卡（老 writer 或残缺 evidenceRef）
  // 没有资格拿「没读到反例」当「没有反例」。
  const bare = ciPendingImpl({ evidenceRef: { verdict: "unknown", missing: ["ci"] } });
  const r = ciOnlyGatePendingOf("t", bare);
  assert.equal(r.pending, false);
  assert.equal(r.checks, 0);
  assert.match(r.reason, /没有可读的 checks/);

  // 明细为空数组是同一件事：长度 0 不是「四检全 pass」。
  const empty = ciOnlyGatePendingOf("t", ciPendingImpl({ evidenceRef: { verdict: "unknown", checks: [], missing: ["ci"] } }));
  assert.equal(empty.pending, false);
  assert.match(empty.reason, /没有可读的 checks/);
});

test("F11 1.1 双源一致性：gate 自己的 missing 与 checks 对不上就不降级", () => {
  // checks 只缺 ci（其余三检 pass），但 gate 自己的 missing 说着另一个缺口。
  // 两份证据对不上时，降级不许挑对自己有利的那份读——真 gate 的 missing 是
  // 由同一批 checks 算出来的，对不上即证明这份 detail 不是同一次判定的产物。
  const contradiction = ciOnlyGatePendingOf("t", ciPendingImpl(), {
    verdict: "unknown",
    checks: ciUnknownChecks(),
    missing: ["acceptance"],
  });
  assert.equal(contradiction.pending, false);
  assert.match(contradiction.reason, /gate 自己的 missing=acceptance，不是只有 ci/);

  // 多报一格同样拒：missing 必须恰好是 ["ci"]，不是「包含 ci」。
  const extra = ciOnlyGatePendingOf("t", ciPendingImpl(), {
    verdict: "unknown",
    checks: ciUnknownChecks(),
    missing: ["ci", "openspec"],
  });
  assert.equal(extra.pending, false);
  assert.match(extra.reason, /不是只有 ci/);

  // 正例对照：两份都说「只缺 ci」才降级（真 gate 的形状）。
  const agree = ciOnlyGatePendingOf("t", ciPendingImpl(), {
    verdict: "unknown",
    checks: ciUnknownChecks(),
    missing: ["ci"],
  });
  assert.equal(agree.pending, true);
  assert.match(agree.reason, /^ci-not-covered: /);
});

test("docs-only plan with NO judge rows synthesizes a judge card with NON-EMPTY acceptance (never the crash-loop shape)", async () => {
  // tide-plan-judge-synthesis 1.1 改了契约：无判官行的 implement-only 计划现在也合成
  // 一张 combined 判官卡（否则 admit 的 review/verify 段永远无卡可填）。本测试原本
  // 钉的是「不合成空壳」——那个不变量仍在，只是守卫从「不合成」换成「合成但不空」。
  const { validateTaskPlan, planCardSpecs } = await import("../server/tide-task-plan.js");
  const plan = validateTaskPlan({ tasks: [
    { id: "1.1", kind: "implement", change: "d", files: ["openspec/changes/d/proposal.md"], acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] },
  ]}, { changeId: "d" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.combined, true, "implement-only plan synthesizes the judge card");
  assert.equal(plan.synthesized, true);
  const specs = planCardSpecs({ plan, changeId: "d" });
  assert.equal(specs.length, 2, "implement card + synthesized judge card");
  const judge = specs.find((s) => s.kind === "review" || s.kind === "verify");
  assert.ok(judge, "synthesized judge card exists");
  assert.ok(Array.isArray(judge.acceptance) && judge.acceptance.length > 0, `${judge.id} acceptance empty — buildTideTaskCard would throw`);
});

// ── plan 自洽性：判官卡引用的仓内文件必须有 implement 卡能造出来 ──────────
// 2026-12-14 夜两发实证（1.4/3.1）：verify 卡的 command-succeeds 指向没人被
// 允许创建的脚本——判官只会红，烧两轮才发现。
test("judge file undeclared: verify 卡跑一个不存在的仓内脚本且无 implement 声明 → 拒", () => {
  const plan = {
    tasks: [
      { id: "1.1", kind: "implement", files: ["lib/real.mjs"], acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test lib/real.test.mjs" }] },
      { id: "2.1", kind: "verify", needs: ["1.1"], acceptance: [{ id: "b", kind: "command-succeeds", command: "node scripts/shadow-compare.mjs" }] },
    ],
  };
  const v = validateTaskPlan(plan, { changeId: "demo", repoFileExists: () => false });
  // warn 级：不阻塞派发（在途 change 不能因补卡差一拍被墙死），但必须可见
  assert.equal(v.ok, true, "warn 不应拒绝 plan");
  assert.ok(v.warnings.some((e) => e.code === "judge_file_undeclared" && e.taskId === "2.1"), JSON.stringify(v.warnings));
});

test("judge file undeclared 负例：文件已存在（或 directories 声明覆盖）→ 不误报", () => {
  const plan = {
    tasks: [
      { id: "1.1", kind: "implement", files: ["lib/real.mjs"], acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test lib/real.test.mjs" }] },
      { id: "2.1", kind: "verify", needs: ["1.1"], acceptance: [{ id: "b", kind: "command-succeeds", command: "node scripts/existing-thing.mjs" }] },
    ],
  };
  const withExisting = validateTaskPlan(plan, { changeId: "demo", repoFileExists: (p) => p === "scripts/existing-thing.mjs" });
  // 本测试判的是 judge_file_undeclared 不误报；review_segment_absent 是另一条
  // 有意为之的 warning（本夹具正好是「有 implement 无 review」形态）。
  assert.equal(withExisting.warnings.filter((w) => w.code === "judge_file_undeclared").length, 0, JSON.stringify(withExisting.warnings));
  const covered = validateTaskPlan({ tasks: [
    { id: "1.1", kind: "implement", files: ["scripts/"], acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test lib/x.mjs" }] },
    { id: "2.1", kind: "verify", needs: ["1.1"], acceptance: [{ id: "b", kind: "command-succeeds", command: "node scripts/new-thing.mjs" }] },
  ] }, { changeId: "demo", repoFileExists: () => false });
  assert.equal(covered.warnings.filter((w) => w.code === "judge_file_undeclared").length, 0, JSON.stringify(covered.warnings));
});

test("merge 占位卡不落入 review 段（不得等自己的判词——循环依赖）", () => {
  const tasks = [
    { taskId: "bl-x--1.1", changeId: "x", kind: "implement", status: "done", evidenceRef: { gateVerdict: "pass" } },
    { taskId: "bl-x--merge", changeId: "x", kind: "review", status: "ready" },
  ];
  const r = mergeGateFor({ changeId: "x", tasks, reviews: [], gateDetailOf: () => null });
  // review 段应判「无行」→ missing 含 review（因为真没有 review 卡），
  // 但绝不能出现 "bl-x--merge:review"（那是循环：merge 卡等自己判词）。
  assert.ok(!r.missing.includes("bl-x--merge:review"), JSON.stringify(r.missing));
  assert.ok(!r.evidence.review.some((e) => e.taskId === "bl-x--merge"), JSON.stringify(r.evidence));
});


test("mergeGateFor ignores env-round er-* cards when judging the change gate", () => {
  const v = mergeGateFor({
    changeId: "demo",
    tasks: [
      { taskId: "bl-demo--1.1", changeId: "demo", kind: "implement", status: "done", evidenceRef: { gateVerdict: "pass" } },
      { taskId: "bl-demo--2.1", changeId: "demo", kind: "review", status: "done" },
      { taskId: "bl-demo--3.1", changeId: "demo", kind: "verify", status: "done" },
      { taskId: "er-bl-demo--3.1-r1", changeId: "demo", kind: "implement", status: "failed", evidenceRef: {} },
    ],
    reviews: [
      { taskId: "bl-demo--2.1", verdict: "pass" },
      { taskId: "bl-demo--3.1", verdict: "pass" },
    ],
  });
  assert.ok(!v.missing.includes("er-bl-demo--3.1-r1:gate"), "env-round card must not hold admit hostage");
});
