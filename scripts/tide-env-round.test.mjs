// tide env-round: 只补环境门尾巴的可证面。
//
// Every assertion here runs on `node --test` alone — no ledger, no device, no
// provider. The parts that need a real machine (a real CI run, a real device) are
// exactly the tails this change exists to leave unticked; see tasks.md 4.1.
//
// Run: node --test scripts/tide-env-round.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ENV_GATED_PENDING,
  tailIdsOfTask,
  isEnvGatedPending,
  tailEntryOfTask,
  mergeTailEntries,
  nextEnvRoundTaskId,
  roundOfTaskId,
  evidenceRelPath,
  envRoundAcceptance,
  envRoundPrompt,
  tailsOnlyViolations,
  planEnvRound,
  remergeEnvRoundGate,
  upgradeGateFor,
  readTailEvidence,
  envTailsStorePath,
  createEnvTailsStore,
  exportEnvGatedTails,
  queryEnvGatedTails,
  parentTaskIdOf,
} from "./tide-env-round.mjs";
import { buildTideTaskCard, readTideTaskCard, buildTidePrompt, PARENT_TASK_ID_FIELD } from "../server/tide-task-card.js";
import { runTideGate } from "../server/tide-gate.js";
import { buildAcceptanceProbe } from "../server/tide-acceptance-probe.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tide-env-round-"));

/** A settled origin row as the ledger would hand it back after exit 4. */
const ORIGIN = {
  taskId: "bl-demo",
  waveId: "backlog-1",
  changeId: "demo-change",
  status: "ready",
  fileWhitelist: ["lib/a.js"],
  evidenceRef: {
    gateVerdict: ENV_GATED_PENDING,
    envGatedPending: { taskIds: ["4.1", "4.2"], count: 2, verified: [] },
  },
  card: { source: { tide: {} } },
};

const TASKS_MD = [
  "# Tasks",
  "",
  "- [x] 1.1 写 foo 的实现",
  "- [x] 2.1 补单测并跑通 node --test",
  // 判据要真 CI/真机 → the classifier buckets it as a tail, which is what the
  // gate's pending list and the round agree on.
  "- [ ] 4.1 造带环境尾巴的 test change（判据要真 CI/真机），真跑 dispatch → env_gated_pending",
  "- [ ] 4.2 在真机上验证设备链路",
  // Still open, still codeable. env-round must not pick it up no matter what is
  // left unticked: the gate already judged the codeable half.
  "- [ ] 3.1 补一段文档",
].join("\n");

// ── selection ───────────────────────────────────────────────────────────────

test("tailIdsOfTask: only env_gated_pending names tails; every other verdict names none", () => {
  assert.deepEqual(tailIdsOfTask(ORIGIN), ["4.1", "4.2"]);
  assert.equal(isEnvGatedPending(ORIGIN), true);
  for (const verdict of ["pass", "block", "unknown", null, undefined]) {
    const t = { ...ORIGIN, evidenceRef: { gateVerdict: verdict } };
    assert.deepEqual(tailIdsOfTask(t), [], `verdict=${verdict} must not read as a tail carrier`);
    assert.equal(isEnvGatedPending(t), false);
  }
  // Deduplicated, blank ids dropped.
  const dup = { ...ORIGIN, evidenceRef: { gateVerdict: ENV_GATED_PENDING, envGatedPending: { taskIds: ["4.1", "4.1", " ", ""] } } };
  assert.deepEqual(tailIdsOfTask(dup), ["4.1"]);
  // Fallback: newer evidence has gateVerdict but lost envGatedPending (regate);
  // the card's own taskClass still names the env-gated tails.
  const fallback = {
    ...ORIGIN,
    evidenceRef: { gateVerdict: ENV_GATED_PENDING },
    card: { source: { tide: { taskClass: { envGatedTaskIds: ["3.1"] } } } },
  };
  assert.deepEqual(tailIdsOfTask(fallback), ["3.1"]);
});

test("tailEntryOfTask: text comes from tasks.md; a vanished line keeps its id", () => {
  const entry = tailEntryOfTask({ task: ORIGIN, tasksMd: TASKS_MD, now: 1765000000000 });
  assert.equal(entry.taskId, "bl-demo");
  assert.equal(entry.changeId, "demo-change");
  assert.equal(entry.waveId, "backlog-1");
  assert.deepEqual(entry.tails.map((t) => t.id), ["4.1", "4.2"]);
  assert.match(entry.tails[0].text, /真跑 dispatch/);
  assert.equal(entry.exportedAt, new Date(1765000000000).toISOString());

  // The tail was edited out of tasks.md (or ticked early): the id and its place
  // in the list survive with an empty text — it must not silently disappear.
  const shrunk = tailEntryOfTask({ task: ORIGIN, tasksMd: "- [x] 1.1 写 foo 的实现" });
  assert.deepEqual(shrunk.tails, [{ id: "4.1", text: "" }, { id: "4.2", text: "" }]);

  // A non-env-gated task contributes no entry at all.
  assert.equal(tailEntryOfTask({ task: { ...ORIGIN, evidenceRef: { gateVerdict: "pass" } }, tasksMd: TASKS_MD }), null);
});

test("mergeTailEntries: upsert by taskId, first-seen order preserved, no duplicates", () => {
  const a = { taskId: "t1", tails: [{ id: "1" }] };
  const b = { taskId: "t2", tails: [{ id: "2" }] };
  const merged = mergeTailEntries([a, b], [{ taskId: "t1", tails: [{ id: "1" }, { id: "9" }] }]);
  assert.deepEqual(merged.map((e) => e.taskId), ["t1", "t2"]);
  assert.deepEqual(merged[0].tails.map((t) => t.id), ["1", "9"]);
  assert.deepEqual(mergeTailEntries(null, [a]), [a]);
});

test("nextEnvRoundTaskId / roundOfTaskId: monotonic, never reuses an id", () => {
  assert.equal(nextEnvRoundTaskId("bl-demo"), "er-bl-demo-r1");
  assert.equal(nextEnvRoundTaskId("bl-demo", ["er-bl-demo-r1"]), "er-bl-demo-r2");
  assert.equal(nextEnvRoundTaskId("bl-demo", ["er-bl-demo-r1", "er-bl-demo-r2"]), "er-bl-demo-r3");
  assert.throws(() => nextEnvRoundTaskId(""), /ENV_ROUND_ORIGIN_TASK_ID_REQUIRED/);
  assert.equal(roundOfTaskId("er-bl-demo-r3"), 3);
  assert.equal(roundOfTaskId("bl-demo"), null);
});

test("evidenceRelPath / envRoundAcceptance: one file per round, one line per tail", () => {
  const target = evidenceRelPath({ changeId: "demo-change", roundTaskId: "er-bl-demo-r1" });
  assert.equal(target, "openspec/changes/demo-change/env-round/er-bl-demo-r1.md");
  // A per-round file: a shared one would let round 1's VERIFIED line read as
  // round 2's pass.
  assert.notEqual(evidenceRelPath({ changeId: "demo-change", roundTaskId: "er-bl-demo-r2" }), target);
  assert.throws(() => evidenceRelPath({ changeId: "", roundTaskId: "x" }), /ENV_ROUND_CHANGE_ID_REQUIRED/);

  const acc = envRoundAcceptance({ tails: [{ id: "4.1" }, { id: "4.2" }], target });
  assert.deepEqual(acc, [
    { id: "4.1", kind: "file-contains", target, expect: "- 4.1 VERIFIED" },
    { id: "4.2", kind: "file-contains", target, expect: "- 4.2 VERIFIED" },
  ]);
  assert.throws(() => envRoundAcceptance({ tails: [], target: "" }), /ENV_ROUND_EVIDENCE_TARGET_REQUIRED/);
});

// ── the plan: tails only ────────────────────────────────────────────────────

test("planEnvRound: refuses a task the gate never left env_gated_pending", () => {
  for (const verdict of ["pass", "block", "unknown", null]) {
    const r = planEnvRound({
      originTask: { ...ORIGIN, evidenceRef: { gateVerdict: verdict } },
      tasksMd: TASKS_MD,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "ENV_ROUND_NOT_ENV_GATED");
  }
  // env_gated_pending with an empty tail list is also refused (nothing to do).
  const empty = planEnvRound({
    originTask: { ...ORIGIN, evidenceRef: { gateVerdict: ENV_GATED_PENDING, envGatedPending: { taskIds: [] } } },
    tasksMd: TASKS_MD,
  });
  assert.equal(empty.code, "ENV_ROUND_NOT_ENV_GATED");
  assert.match(empty.detail, /没有点名任何尾巴/);
  // No change binding = nowhere to read tails from.
  assert.equal(planEnvRound({ originTask: { ...ORIGIN, changeId: null } }).code, "ENV_ROUND_NO_CHANGE");
});

test("planEnvRound: the round prompt carries tails and NOT the codeable criteria", () => {
  const plan = planEnvRound({ originTask: ORIGIN, tasksMd: TASKS_MD });
  assert.equal(plan.ok, true);
  assert.equal(plan.code, "ENV_ROUND_PLANNED");
  assert.equal(plan.roundTaskId, "er-bl-demo-r1");
  assert.deepEqual(plan.codeableTaskIds, ["3.1"]);
  assert.deepEqual(plan.tails.map((t) => t.id), ["4.1", "4.2"]);

  // Tails are named …
  assert.match(plan.prompt, /· 4\.1/);
  assert.match(plan.prompt, /· 4\.2/);
  // … the codeable half is explicitly declared out of scope, and absent.
  assert.match(plan.prompt, /不要重跑/);
  assert.doesNotMatch(plan.prompt, /· 3\.1/);
  assert.doesNotMatch(plan.prompt, /补一段文档/);
  // Only the tails are acceptance items, all against the round's own file.
  assert.deepEqual(plan.acceptance.map((a) => a.id), ["4.1", "4.2"]);
  assert.deepEqual([...new Set(plan.acceptance.map((a) => a.target))], [plan.evidenceTarget]);
});

test("planEnvRound: fail-closed when a codeable criterion leaks into the prompt", () => {
  // A tail whose own text restates a codeable task: dispatching this card would
  // ask the worker to redo work the change already verified.
  const leaky = [
    "- [ ] 1.1 实现 foo 的纯函数并补单测",
    "- [ ] 4.1 真机验证：实现 foo 的纯函数并补单测",
  ].join("\n");
  const plan = planEnvRound({ originTask: ORIGIN, tasksMd: leaky });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, "ENV_ROUND_PROMPT_LEAKS_CODEABLE");
  assert.deepEqual(plan.violations.map((v) => v.kind), ["codeable-text"]);
});

test("planEnvRound: tasks.md drift (tail now reads codeable) is not a leak", () => {
  // Between dispatch and env-round someone edited 4.1's line and dropped the env
  // keyword. The gate's pending list still says 4.1 is a tail, and that is the
  // authority — the classifier only supplies text. Refusing here would strand a
  // real tail, so the id is excluded from the codeable set and the round goes on.
  const drifted = [
    "- [ ] 1.1 写 foo 的实现",
    "- [ ] 4.1 造 test change 并跑 dispatch",
    "- [ ] 4.2 在真机上验证设备链路",
  ].join("\n");
  const plan = planEnvRound({ originTask: ORIGIN, tasksMd: drifted });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.codeableTaskIds, ["1.1"], "4.1 is a tail by the gate's word, not codeable");
  assert.deepEqual(plan.tails, [{ id: "4.1", text: "" }, { id: "4.2", text: "在真机上验证设备链路" }]);
});

test("tailsOnlyViolations: id matching is boundary-aware, short text is not a leak", () => {
  assert.deepEqual(tailsOnlyViolations("· 1.1 写代码", { codeableIds: ["1.1"] }).map((v) => v.kind), ["codeable-id"]);
  // `1.1` must not match inside `1.10`.
  assert.deepEqual(tailsOnlyViolations("· 1.10 真机", { codeableIds: ["1.1"] }), []);
  // A short fragment is common prose; it cannot prove a leak.
  assert.deepEqual(tailsOnlyViolations("实现 foo", { codeableTexts: ["实现 foo"] }), []);
  assert.equal(tailsOnlyViolations("实现 foo 的纯函数并补单测", { codeableTexts: ["实现 foo 的纯函数并补单测"] }).length, 1);
});

// ── re-merge: upgrade or say what is still owed ─────────────────────────────

const item = (id, status) => ({ id, status, evidence: `${id} ${status}` });
const roundGateWith = (items, verdict = "unknown") => ({
  verdict,
  checks: [{ id: "acceptance", status: "pass", evidence: { items } }],
  missing: [],
});

test("remerge: refuses to upgrade a task the gate did not leave env_gated_pending", () => {
  const r = remergeEnvRoundGate({
    originTask: { ...ORIGIN, evidenceRef: { gateVerdict: "pass" } },
    roundGate: roundGateWith([item("4.1", "pass"), item("4.2", "pass")]),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "ENV_ROUND_NOT_ENV_GATED");
});

test("remerge: a verified tail drops out of pending; a missing one is NAMED, not failed", () => {
  const r = remergeEnvRoundGate({
    originTask: ORIGIN,
    roundGate: roundGateWith([item("4.1", "pass"), item("4.2", "fail")], "block"),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "ENV_ROUND_STILL_PENDING");
  // The whole point: still pending, never a pass, never a silent drop.
  assert.equal(r.verdict, ENV_GATED_PENDING);
  assert.equal(r.upgraded, false);
  assert.deepEqual(r.verified, ["4.1"]);
  assert.deepEqual(r.missing, ["4.2"]);
  assert.match(r.detail[0], /^4\.2: fail/);
  assert.equal(r.gate, undefined);
});

test("remerge: all tails verified -> pass, with the origin checks carried, not re-run", () => {
  const r = remergeEnvRoundGate({
    originTask: ORIGIN,
    roundGate: roundGateWith([item("4.1", "pass"), item("4.2", "pass")]),
    roundTaskId: "er-bl-demo-r1",
    evidenceTarget: "openspec/changes/demo-change/env-round/er-bl-demo-r1.md",
  });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ENV_ROUND_UPGRADED");
  assert.equal(r.verdict, "pass");
  assert.deepEqual(r.verified, ["4.1", "4.2"]);
  assert.deepEqual(r.missing, []);
  // completeTask only accepts a gate whose every check passed.
  assert.equal(r.gate.checks.every((c) => c.status === "pass"), true);
  assert.deepEqual(r.gate.missing, []);
  // The four judged checks are CARRIED — the note says they were not re-run.
  for (const id of ["file-whitelist", "ci", "acceptance", "openspec"]) {
    const c = r.gate.checks.find((x) => x.id === id);
    assert.ok(c, `carried check ${id} present`);
    assert.match(c.evidence.note, /does not re-run/);
  }
  // … plus the explicit round check naming what it verified.
  const rnd = r.gate.checks.find((c) => c.id === "env-round");
  assert.deepEqual(rnd.evidence.verified, ["4.1", "4.2"]);
  assert.equal(r.gate.envGatedPending.count, 0);
});

test("remerge: every tail verified but the round's own gate went red -> no laundering", () => {
  const r = remergeEnvRoundGate({
    originTask: ORIGIN,
    roundGate: roundGateWith([item("4.1", "pass"), item("4.2", "pass")], "block"),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "ENV_ROUND_BLOCKED");
  assert.equal(r.verdict, "block");
  assert.equal(r.gate, undefined);
  assert.deepEqual(r.verified, ["4.1", "4.2"]);
});

test("upgradeGateFor: four carried checks + the round, all pass, no pending tail left", () => {
  const gate = upgradeGateFor({ originTask: ORIGIN, verified: ["4.1"], roundTaskId: "er-bl-demo-r1" });
  assert.equal(gate.verdict, "pass");
  assert.equal(gate.checks.length, 5);
  assert.equal(gate.envGatedPending.taskIds.length, 0);
  assert.equal(gate.taskId, "bl-demo");
  assert.equal(gate.upgradedBy, "er-bl-demo-r1");
});

// ── real files: evidence parsing + the real gate reading them ───────────────

const EVIDENCE = [
  "# env-round er-bl-demo-r1",
  "",
  "- 4.1 VERIFIED CI run https://github.com/x/y/actions/runs/123 (green)",
  "- 4.2 BLOCKED 真机 GONE：需要接入一台 Android 14 设备",
  "",
].join("\n");

const ALL_VERIFIED = [
  "# env-round er-bl-demo-r1",
  "",
  "- 4.1 VERIFIED CI run https://github.com/x/y/actions/runs/123 (green)",
  "- 4.2 VERIFIED Pixel 8 / Android 14，命令与输出见 run 日志",
  "",
].join("\n");

test("readTailEvidence: real read, VERIFIED/BLOCKED split, missing file is empty (not a pass)", () => {
  const dir = tmp();
  const file = path.join(dir, "ev.md");
  fs.writeFileSync(file, EVIDENCE);
  const ev = readTailEvidence(file);
  assert.equal(ev.exists, true);
  assert.deepEqual(ev.verified, ["4.1"]);
  assert.deepEqual(ev.blocked, ["4.2"]);
  assert.match(ev.lines[0].detail, /actions\/runs\/123/);

  const missing = readTailEvidence(path.join(dir, "nope.md"));
  assert.deepEqual(missing, { exists: false, lines: [], verified: [], blocked: [] });
});

test("REAL gate: a written evidence file satisfies the round card; a partial one keeps the tail owed", async () => {
  const dir = tmp();
  const target = evidenceRelPath({ changeId: "demo-change", roundTaskId: "er-bl-demo-r1" });
  const abs = path.join(dir, target);
  fs.mkdirSync(path.dirname(abs), { recursive: true });

  const tails = [{ id: "4.1", text: "真跑 dispatch" }, { id: "4.2", text: "真机验证" }];
  const card = buildTideTaskCard({
    taskId: "er-bl-demo-r1",
    title: "demo-change [env-round r1]",
    prompt: envRoundPrompt({ changeId: "demo-change", originTaskId: "bl-demo", roundTaskId: "er-bl-demo-r1", tails, evidenceTarget: target }),
    waveId: "env-round-1",
    changeId: "demo-change",
    repo: dir,
    baseSha: "b".repeat(40),
    branch: "tide/demo",
    fileWhitelist: [target],
    acceptance: envRoundAcceptance({ tails, target }),
    deadlineSeconds: 60,
    parentTaskId: "bl-demo",
    taskClass: { codeableTaskIds: ["4.1", "4.2"] },
  });
  const task = readTideTaskCard(card);
  assert.equal(task[PARENT_TASK_ID_FIELD], "bl-demo");
  assert.match(buildTidePrompt(card), /尾巴重派: 这是 bl-demo 的环境门尾巴/);

  const probes = () => ({
    acceptance: buildAcceptanceProbe(task, { workspace: dir }),
    ci: async () => ({ status: "unknown", reason: "no CI run configured for a local round" }),
    openspecValidate: async () => ({ status: "unknown", reason: "not wired in this test" }),
  });

  // 1) Only 4.1 written: its item passes, 4.2's fails -> remerge says "still owed 4.2".
  fs.writeFileSync(abs, "- 4.1 VERIFIED CI run 123\n- 4.2 BLOCKED 设备未接\n");
  const partial = await runTideGate({ task, evidence: { changedFiles: [target], workspace: dir }, probes: probes() });
  assert.equal(partial.verdict, "block");
  const owed = remergeEnvRoundGate({ originTask: ORIGIN, roundGate: partial });
  assert.equal(owed.code, "ENV_ROUND_STILL_PENDING");
  assert.deepEqual(owed.verified, ["4.1"]);
  assert.deepEqual(owed.missing, ["4.2"]);
  assert.equal(owed.verdict, ENV_GATED_PENDING);

  // 2) Both written: the acceptance check passes off the real bytes -> upgrade.
  fs.writeFileSync(abs, ALL_VERIFIED);
  const full = await runTideGate({ task, evidence: { changedFiles: [target], workspace: dir }, probes: probes() });
  const acceptance = full.checks.find((c) => c.id === "acceptance");
  assert.equal(acceptance.status, "pass", JSON.stringify(acceptance, null, 2));
  const merged = remergeEnvRoundGate({ originTask: ORIGIN, roundGate: full, roundTaskId: "er-bl-demo-r1", evidenceTarget: target });
  assert.equal(merged.code, "ENV_ROUND_UPGRADED");
  assert.equal(merged.verdict, "pass");
});

test("REAL gate: an unwritten evidence file cannot pass the round card", async () => {
  const dir = tmp();
  const target = evidenceRelPath({ changeId: "demo-change", roundTaskId: "er-bl-demo-r2" });
  const tails = [{ id: "4.1", text: "真跑 dispatch" }];
  const card = buildTideTaskCard({
    taskId: "er-bl-demo-r2",
    prompt: "tail only",
    waveId: "env-round-2",
    changeId: "demo-change",
    repo: dir,
    baseSha: "c".repeat(40),
    branch: "tide/demo",
    fileWhitelist: [target],
    acceptance: envRoundAcceptance({ tails, target }),
    deadlineSeconds: 60,
    taskClass: { codeableTaskIds: ["4.1"] },
  });
  const task = readTideTaskCard(card);
  const gate = await runTideGate({
    task,
    evidence: { changedFiles: [target], workspace: dir },
    probes: { acceptance: buildAcceptanceProbe(task, { workspace: dir }) },
  });
  assert.notEqual(gate.verdict, "pass");
  // A file that is not there cannot be read: the evaluator says "unknown" (it
  // judged nothing), not "fail" — and unknown is still not a pass.
  const acceptance = gate.checks.find((c) => c.id === "acceptance");
  assert.equal(acceptance.status, "unknown");
  const merged = remergeEnvRoundGate({ originTask: ORIGIN, roundGate: gate });
  assert.equal(merged.code, "ENV_ROUND_STILL_PENDING");
  // This round card only carried 4.1, so 4.2 is owed as well: unverified tails
  // are named from the ORIGIN's list, never narrowed to what the round happened
  // to dispatch.
  assert.deepEqual(merged.missing, ["4.1", "4.2"]);
});

// ── the tails ledger face (real FS, survives the wave) ─────────────────────

test("tails ledger: exists beside the db, upserts across waves, queryable after the wave closed", () => {
  const dir = tmp();
  const dbPath = path.join(dir, "tide.db");
  const storePath = envTailsStorePath(dbPath);
  assert.equal(storePath, `${dbPath}.env-gated-tails.json`);
  assert.throws(() => envTailsStorePath(""), /ENV_TAILS_DB_PATH_REQUIRED/);

  const store = createEnvTailsStore(storePath);
  assert.deepEqual(store.read(), [], "no file yet = no tails");

  const first = exportEnvGatedTails({ storePath, tasks: [ORIGIN], tasksMdOf: () => TASKS_MD, store });
  assert.equal(first.written, 1);
  // Real file on disk, not an in-memory fiction.
  const onDisk = JSON.parse(fs.readFileSync(storePath, "utf8"));
  assert.equal(onDisk.entries.length, 1);
  assert.deepEqual(onDisk.entries[0].tails.map((t) => t.id), ["4.1", "4.2"]);

  // A second wave's tails join; re-exporting the first must not duplicate it.
  const other = { ...ORIGIN, taskId: "bl-other", waveId: "backlog-2", changeId: "other-change" };
  exportEnvGatedTails({ storePath, tasks: [other], tasksMdOf: () => "", store });
  exportEnvGatedTails({ storePath, tasks: [ORIGIN], tasksMdOf: () => TASKS_MD, store });
  const all = queryEnvGatedTails({ storePath });
  assert.deepEqual(all.map((e) => e.taskId), ["bl-demo", "bl-other"]);

  // The wave it came from is gone (closed); the list is not.
  assert.deepEqual(queryEnvGatedTails({ storePath, waveId: "backlog-1" }).map((e) => e.taskId), ["bl-demo"]);
  assert.deepEqual(queryEnvGatedTails({ storePath, changeId: "other-change" }).map((e) => e.taskId), ["bl-other"]);
  assert.deepEqual(queryEnvGatedTails({ storePath, waveId: "nope" }), []);

  // No env-gated tasks in a wave = nothing written, no clobber.
  const before = fs.readFileSync(storePath, "utf8");
  const none = exportEnvGatedTails({ storePath, tasks: [{ ...ORIGIN, evidenceRef: { gateVerdict: "pass" } }], store });
  assert.equal(none.written, 0);
  assert.equal(fs.readFileSync(storePath, "utf8"), before);
});

test("tails ledger: a corrupt file is refused, never read as 'no tails'", () => {
  const dir = tmp();
  const storePath = envTailsStorePath(path.join(dir, "tide.db"));
  fs.writeFileSync(storePath, "{not json");
  assert.throws(() => createEnvTailsStore(storePath).read(), /ENV_TAILS_LEDGER_CORRUPT/);
  assert.throws(() => queryEnvGatedTails({ storePath }), /ENV_TAILS_LEDGER_CORRUPT/);
});

// ── provenance on the card ─────────────────────────────────────────────────

test("card: parentTaskId rides on the wire, and a plain card stays byte-identical", () => {
  const base = {
    waveId: "w-1",
    changeId: "demo-change",
    repo: "/repo",
    baseSha: "d".repeat(40),
    branch: "tide/demo",
    fileWhitelist: ["lib/a.js"],
    acceptance: [{ id: "ticks", kind: "file-contains", target: "openspec/changes/demo/tasks.md", expect: "- [x]" }],
    deadlineSeconds: 600,
    prompt: "do the thing",
  };
  const child = buildTideTaskCard({ ...base, taskId: "er-bl-demo-r1", parentTaskId: "bl-demo" });
  assert.equal(child.source.tide[PARENT_TASK_ID_FIELD], "bl-demo");
  assert.equal(readTideTaskCard(child)[PARENT_TASK_ID_FIELD], "bl-demo");
  assert.equal(parentTaskIdOf({ card: child }), "bl-demo");

  const plain = buildTideTaskCard({ ...base, taskId: "bl-plain" });
  assert.equal(PARENT_TASK_ID_FIELD in plain.source.tide, false, "absent parent must not appear on the wire");
  assert.equal(readTideTaskCard(plain)[PARENT_TASK_ID_FIELD], null);
  assert.doesNotMatch(buildTidePrompt(plain), /尾巴重派/);
  assert.equal(parentTaskIdOf({ card: plain }), null);
  // Blank parent is not a parent.
  assert.equal(buildTideTaskCard({ ...base, taskId: "x", parentTaskId: "   " }).source.tide[PARENT_TASK_ID_FIELD], undefined);
});
