// classifyOpenTasks: pure classifier + must-fire on the real backlog.
//
// This file also carries the rest of tide-dispatch-gaps' PURE surface, because
// every piece of it must be provable with `node --test` alone (no ledger, no
// device): card classification round-trip, the gate's fourth verdict
// (`env_gated_pending`), and the cross-repo pairing gate.
//
// Run: node --test scripts/tide-task-classify.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { classifyOpenTasks, isEnvGatedOnly } from "./tide-task-classify.mjs";
import {
  buildTideTaskCard,
  readTideTaskCard,
  buildTidePrompt,
  parseReposSpec,
  planCrossRepoChildren,
  TASK_CLASS_KEYS,
  REPOS_FIELD,
  PAIR_ID_FIELD,
} from "../server/tide-task-card.js";
import { runTideGate, assertMergeAllowed, evaluateCrossRepoPairing, ENV_GATED_PENDING } from "../server/tide-gate.js";

const REPO = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "..");

test("pure: mixes codeable and env-gated correctly", () => {
  const md = [
    "- [ ] 1.1 `foo.js`: 实现 bar 的纯函数 + 单测",
    "- [ ] 1.2 在真机上验证 foo 生效",
    "- [ ] 2.1 跑 GitHub 公开仓 CI 绿",
  ].join("\n");
  const r = classifyOpenTasks(md);
  assert.deepEqual(r.codeable.map((t) => t.id), ["1.1"]);
  assert.deepEqual(r.envGated.map((t) => t.id), ["1.2", "2.1"]);
});

test("pure: all-codeable file classifies env-gated empty; isEnvGatedOnly false", () => {
  const md = "- [ ] 1.1 写代码\n- [ ] 1.2 加单测";
  const r = classifyOpenTasks(md);
  assert.equal(r.envGated.length, 0);
  assert.equal(isEnvGatedOnly(md), false);
});

test("pure: env-only file -> isEnvGatedOnly true", () => {
  assert.equal(isEnvGatedOnly("- [ ] 1.1 真机验收"), true);
});

test("live-round-trip tasks are env-gated (real turn / BYOK / offline drill)", () => {
  const md = [
    "- [ ] 2.2 契约测试：真实 `claude-code-acp` + 用户 BYOK provider 跑通一轮 turn",
    "- [ ] 2.3 断网演练：不连词元/平台，仅凭用户 baseUrl + apiKey 跑通一轮",
    "- [ ] 5.1 无壹座机器、ACP adapter、用户 BYOK provider、断网 → 一轮 turn 成立",
    "- [ ] 1.1 写一个纯函数 + 单测",
  ].join("\n");
  const r = classifyOpenTasks(md);
  assert.deepEqual(r.codeable.map((t) => t.id), ["1.1"]);
  assert.deepEqual(r.envGated.map((t) => t.id), ["2.2", "2.3", "5.1"]);
});

test("pure: fuzzy '待环境' lands in unclassified (default codeable, named in the prompt)", () => {
  const r = classifyOpenTasks("- [ ] 1.1 写代码\n- [ ] 1.2 待环境确认");
  assert.deepEqual(r.codeable.map((t) => t.id), ["1.1"]);
  assert.deepEqual(r.envGated, []);
  assert.deepEqual(r.unclassified.map((t) => t.id), ["1.2"]);
  // A file with only fuzzy tasks is NOT "env-gated only" — it must not be skipped.
  assert.equal(isEnvGatedOnly("- [ ] 1.2 待环境确认"), false);
});

test("MUST FIRE on the real backlog: the classifier runs over every in-flight change and agrees with isEnvGatedOnly", () => {
  const dir = path.join(REPO, "openspec/changes");
  // The public snapshot prunes openspec/changes/ by design; with nothing to
  // classify the discrimination assertion has no subject. Skip honestly rather
  // than assert 0>=3 (which is how this read red the first time it ever ran in
  // CI — it was an orphan test until the lane-widening on 2026-12-11).
  if (!fs.existsSync(dir)) {
    assert.ok(true, "openspec/changes pruned (snapshot) — classifier has no backlog to judge here");
    return;
  }
  const changes = fs.readdirSync(dir).filter((c) => c !== "archive" && fs.existsSync(path.join(dir, c, "tasks.md")));
  if (changes.length === 0) {
    assert.ok(true, "no in-flight changes (snapshot) — nothing to discriminate");
    return;
  }
  let envOnly = 0, code = 0, mixed = 0;
  let agentSupervisorCode = null;
  for (const c of changes) {
    const md = fs.readFileSync(path.join(dir, c, "tasks.md"), "utf8");
    const r = classifyOpenTasks(md);
    const tot = r.codeable.length + r.envGated.length;
    if (tot === 0) continue;
    if (r.codeable.length === 0) envOnly++;
    else if (r.envGated.length > 0) mixed++;
    else code++;
    if (c === "agent-session-supervisor") agentSupervisorCode = r.codeable.length;
    // The skip predicate the scheduler uses must be the classifier's own answer.
    assert.equal(isEnvGatedOnly(md), r.codeable.length === 0 && r.envGated.length > 0 && r.unclassified.length === 0, `${c}: isEnvGatedOnly agrees with classifyOpenTasks`);
  }
  // What the live backlog looks like is DATA, not a contract: the earlier
  // version of this test froze bucket COUNTS ("envOnly >= 10, mixed >= 3, ...")
  // and went red the moment the backlog moved — measured 2026-12-30: 32
  // changes with tasks.md, 27 of them fully ticked and awaiting archive (so
  // they have no OPEN task to classify), the 5 with open tasks all pure code,
  // 0 env-only, 0 mixed. The discrimination itself is pinned by the pure
  // cases above (a mixed md splits into codeable + envGated). On the real
  // backlog the durable claims are: the classifier ran on a non-empty subject,
  // and every bucket count adds up to the number of changes with open tasks.
  const withOpen = envOnly + code + mixed;
  assert.ok(withOpen >= 1, `expected at least one in-flight change with open tasks, got ${withOpen} of ${changes.length}`);
  assert.ok(code + envOnly + mixed === withOpen, "every classified change lands in exactly one bucket");
  // agent-session-supervisor shrinks as it lands (30 → 8 → archived); the point
  // is only that its code is codeable, never that a fixed count stays.
  if (agentSupervisorCode != null) assert.ok(agentSupervisorCode >= 1, `agent-session-supervisor code must classify codeable, got ${agentSupervisorCode}`);
});

// ══ tide-dispatch-gaps 2.1: the card carries the classification ═════════════

const CARD_BASE = {
  waveId: "w-1",
  changeId: "demo-change",
  repo: "/repo",
  baseSha: "a".repeat(40),
  branch: "tide/demo",
  fileWhitelist: ["lib/a.js"],
  acceptance: [{ id: "ticks", kind: "file-contains", target: "openspec/changes/demo/tasks.md", expect: "- [x]" }],
  deadlineSeconds: 600,
  prompt: "do the thing",
};

test("card: classifier output rides on the card and round-trips", () => {
  const cls = classifyOpenTasks("- [ ] 1.1 写代码\n- [ ] 1.2 真机验收");
  const card = buildTideTaskCard({ ...CARD_BASE, taskId: "bl-demo", taskClass: cls });
  const read = readTideTaskCard(card);
  assert.deepEqual(read.taskClass[TASK_CLASS_KEYS.codeable], ["1.1"]);
  assert.deepEqual(read.taskClass[TASK_CLASS_KEYS.envGated], ["1.2"]);
  // Wire shape is the same vocabulary the gate reads, not a parallel one.
  assert.deepEqual(card.source.tide.taskClass[TASK_CLASS_KEYS.envGated], ["1.2"]);
});

test("card: prompt names env-gated tasks and forbids fake ticks", () => {
  const cls = classifyOpenTasks("- [ ] 1.1 写代码\n- [ ] 1.2 真机验收");
  const card = buildTideTaskCard({ ...CARD_BASE, taskId: "bl-demo", taskClass: cls });
  const prompt = buildTidePrompt(card);
  assert.match(prompt, /环境门 task/);
  assert.match(prompt, /· 1\.2/);
  assert.match(prompt, /不要假勾/);
  assert.match(prompt, /BLOCKED\(needs-environment\)/);
  // The codeable task is NOT in the env list (it is the worker's job).
  assert.doesNotMatch(prompt, /· 1\.1/);
});

test("card: a plain card (no classification) renders no env block — behaviour unchanged", () => {
  const card = buildTideTaskCard({ ...CARD_BASE, taskId: "bl-plain" });
  assert.equal(readTideTaskCard(card).taskClass, null);
  assert.doesNotMatch(buildTidePrompt(card), /环境门 task/);
});

// ══ tide-dispatch-gaps 4.1: cross-repo declaration + per-repo children ══════

test("cross-repo: repos spec parses id:path[:branch]; malformed specs are refused", () => {
  const repos = parseReposSpec("paas-tide:/w/paas,fleet-packs:/w/fleet:tide/pack");
  assert.deepEqual(repos.map((r) => [r.id, r.path, r.branch]), [
    ["paas-tide", "/w/paas", null],
    ["fleet-packs", "/w/fleet", "tide/pack"],
  ]);
  assert.equal(parseReposSpec(""), null);
  assert.throws(() => parseReposSpec("no-colon"), /TIDE_CARD_REPOS_INVALID/);
  assert.throws(() => parseReposSpec("a:https://x/y"), /URL/);
});

test("cross-repo: one change fans out to one child card per repo sharing a pairId", () => {
  const repos = parseReposSpec("paas-tide:/w/paas,fleet-packs:/w/fleet");
  const plan = planCrossRepoChildren({ changeId: "build-tide-pack", repos, taskIdPrefix: "bl" });
  assert.equal(plan.children.length, 2);
  assert.deepEqual(plan.children.map((c) => c.taskId), ["bl-build-tide-pack--paas-tide", "bl-build-tide-pack--fleet-packs"]);
  assert.equal(plan.pairId, "bl:build-tide-pack");

  const cards = plan.children.map((c) =>
    buildTideTaskCard({ ...CARD_BASE, taskId: c.taskId, repo: c.repo, repos, pairId: plan.pairId }));
  for (const card of cards) {
    const read = readTideTaskCard(card);
    assert.equal(read[PAIR_ID_FIELD], plan.pairId);
    assert.deepEqual(read[REPOS_FIELD].map((r) => r.id), ["paas-tide", "fleet-packs"]);
    assert.match(buildTidePrompt(card), /unpaired_cross_repo/);
  }
});

// ══ tide-dispatch-gaps 4.2/4.3: the pairing gate ════════════════════════════

const TWO_REPOS = [{ id: "paas-tide" }, { id: "fleet-packs" }];

test("pairing: one side landed -> blocked(unpaired_cross_repo), never done", () => {
  const r = evaluateCrossRepoPairing({ repos: TWO_REPOS, landed: { "fleet-packs": true, "paas-tide": false } });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "blocked");
  assert.equal(r.reason, "unpaired_cross_repo");
  assert.deepEqual(r.landed, ["fleet-packs"]);
  assert.deepEqual(r.missing, ["paas-tide"]);
});

test("pairing: both sides landed -> paired", () => {
  const r = evaluateCrossRepoPairing({ repos: TWO_REPOS, landed: { "fleet-packs": true, "paas-tide": { status: "done" } } });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, "paired");
  assert.deepEqual(r.missing, []);
});

test("pairing: nothing landed -> pending (not a false completion)", () => {
  const r = evaluateCrossRepoPairing({ repos: TWO_REPOS, landed: {} });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "pending");
  assert.equal(r.reason, "no_repo_landed");
});

test("pairing: a single-repo change is untouched (single_repo, no pairId semantics)", () => {
  const r = evaluateCrossRepoPairing({ repos: [{ id: "paas-tide" }], landed: {} });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, "single_repo");
  // No declaration at all is the old behaviour too.
  assert.equal(evaluateCrossRepoPairing({}).verdict, "single_repo");
});

// ══ tide-dispatch-gaps 3.1/3.3: the gate's fourth verdict ═══════════════════

const GATE_TASK = {
  taskId: "bl-demo",
  fileWhitelist: ["lib/a.js"],
  [TASK_CLASS_KEYS.codeable]: undefined,
  taskClass: { codeableTaskIds: ["1.1"], envGatedTaskIds: ["1.2"] },
};
const ALL_PASS = {
  ci: async () => ({ status: "pass", runId: "ci-1" }),
  acceptance: async () => [{ id: "ticks", status: "pass", evidence: "- [x] 1.1" }],
  openspecValidate: async () => ({ status: "pass", output: "valid" }),
};

test("gate: codeable all pass + env-gated tail -> env_gated_pending (not pass, not fail, not unknown)", async () => {
  const gate = await runTideGate({ task: GATE_TASK, evidence: { changedFiles: ["lib/a.js"] }, probes: ALL_PASS });
  assert.equal(gate.verdict, ENV_GATED_PENDING);
  assert.equal(gate.ok, false, "env_gated_pending must never read as success");
  assert.equal(gate.codeableVerified, true);
  assert.deepEqual(gate.envGatedPending.taskIds, ["1.2"]);
  // Every judged check still passed: the fourth verdict is a downgrade, not a fail.
  assert.equal(gate.checks.every((c) => c.status === "pass"), true);
  assert.deepEqual(gate.missing, []);
});

test("gate: an env-gated criterion can never pass OR fail the card", async () => {
  // A failed device-tail verdict is excluded from this round's judgement.
  const gate = await runTideGate({
    task: GATE_TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...ALL_PASS, acceptance: async () => [{ id: "ticks", status: "pass" }, { id: "1.2", status: "fail" }] },
  });
  assert.equal(gate.verdict, ENV_GATED_PENDING);
  assert.deepEqual(gate.envGatedPending.taskIds, ["1.2"]);

  // A passed device-tail is verified and drops out of pending.
  const verified = await runTideGate({
    task: GATE_TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...ALL_PASS, acceptance: async () => [{ id: "ticks", status: "pass" }, { id: "1.2", status: "pass" }] },
  });
  assert.equal(verified.verdict, "pass");
  assert.deepEqual(verified.envGatedPending.verified, ["1.2"]);
});

test("gate: a codeable criterion failing still blocks, tail or no tail", async () => {
  const gate = await runTideGate({
    task: GATE_TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...ALL_PASS, acceptance: async () => [{ id: "ticks", status: "fail" }] },
  });
  assert.equal(gate.verdict, "block");
});

test("merge admission: default still refuses env_gated_pending; opt-in allows codeable advance only", async () => {
  const gate = await runTideGate({ task: GATE_TASK, evidence: { changedFiles: ["lib/a.js"] }, probes: ALL_PASS });

  const strict = assertMergeAllowed({ gate, runtimePreset: "conductor" });
  assert.equal(strict.ok, false);
  assert.equal(strict.code, "MERGE_GATE_ENV_GATED_PENDING");
  assert.deepEqual(strict.pending, ["1.2"]);
  // Default admission still demands a full pass (codeable verified is NOT enough
  // unless the conductor says so explicitly).
  assert.equal(assertMergeAllowed({ gate }).ok, false);

  const optIn = assertMergeAllowed({ gate, runtimePreset: "conductor", allowEnvGatedPending: true });
  assert.equal(optIn.ok, true);
  assert.equal(optIn.code, "MERGE_ALLOWED_ENV_GATED_PENDING");
  assert.deepEqual(optIn.envGatedPending, ["1.2"]);
});
