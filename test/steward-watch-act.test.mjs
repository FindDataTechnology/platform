// ── steward watch.act 策略门控执行器测试（openspec: steward-watch-act 1.1）──
//
// 全部离线：策略文件走注入 fs，tide 调用走注入 exec —— 不碰真二进制、不碰真 HOME。
// 每个负例都断言「判定为 deny 且 exec 调用次数 = 0」：只有 exec 计数器能证明
// 「默认只读」不是一句口号。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACT_POLICY_SCHEMA,
  ACT_POLICY_MODES,
  ACTION_CATALOG,
  ACTION_TYPES,
  DEFAULT_MAX_ACTIONS_PER_ROUND,
  MAX_ACTIONS_PER_ROUND_CEILING,
  TIDE_BIN,
  WATCH_ACT_CAPABILITY,
  actionSpec,
  actPolicyPath,
  cleanActReason,
  createWatchActState,
  decideWatchAction,
  executeWatchAction,
  isHardDeniedType,
  loadActPolicy,
  runWatchActions,
  validateWatchActTarget,
} from "../lib/steward-watch-act.js";

// ── 注入的替身 ──────────────────────────────────────────────────────────────

function fakeFs({ files = {}, fail = {} } = {}) {
  const reads = [];
  return {
    reads,
    readFileSync(p) {
      reads.push(p);
      if (fail[p]) {
        const err = new Error(`fake fs: ${fail[p]} on ${p}`);
        err.code = fail[p];
        throw err;
      }
      if (!Object.hasOwn(files, p)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = "ENOENT";
        throw err;
      }
      return files[p];
    },
  };
}

/** 记录调用的 exec：result 可以是返回值，也可以是 {throws: Error}。 */
function recorder(result = { status: 0, stdout: "ok" }) {
  const calls = [];
  function exec(file, argv, opts) {
    calls.push({ file, argv, opts });
    if (result && result.throws) throw result.throws;
    return result;
  }
  exec.calls = calls;
  return exec;
}

const STEWARD = { id: "steward", capabilities: ["watch.escalate", WATCH_ACT_CAPABILITY] };
const PLANNER = { id: "planner", capabilities: ["watch.observe", "watch.report"] };
const STRATEGIST = { id: "strategist", capabilities: ["watch.observe", "watch.report", "watch.diagnose"] };

const ACTION = { type: "tide-requeue", target: "abc123", reason: "pump stalled" };

function policy(over = {}) {
  return {
    schema: ACT_POLICY_SCHEMA,
    mode: "act",
    allowedActions: ["tide-requeue", "tide-pool-resume", "tide-pool-promote"],
    deniedActions: [],
    maxActionsPerRound: 2,
    present: true,
    source: "file",
    ...over,
  };
}

// ── 策略加载：缺失 / 不可读 / 坏 JSON / 未知 schema / 非法 mode → advise ─────

test("loadActPolicy: every broken state falls back to advise and refuses to execute", () => {
  const cases = [
    { name: "missing file", fs: fakeFs({}), reason: "policy-missing" },
    { name: "unreadable file", fs: fakeFs({ fail: { "/p/policy.json": "EACCES" } }), reason: "policy-unreadable:EACCES" },
    { name: "bad JSON", fs: fakeFs({ files: { "/p/policy.json": "{ not json" } }), reason: "policy-invalid-json" },
    {
      name: "unknown schema",
      fs: fakeFs({ files: { "/p/policy.json": JSON.stringify({ schema: "steward-act-policy/9", mode: "act", allowedActions: ["tide-requeue"] }) } }),
      reason: "policy-unknown-schema",
    },
    {
      name: "invalid mode",
      fs: fakeFs({ files: { "/p/policy.json": JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "aggressive", allowedActions: ["tide-requeue"] }) } }),
      reason: "policy-invalid-mode",
    },
    {
      name: "not an object",
      fs: fakeFs({ files: { "/p/policy.json": JSON.stringify(["act"]) } }),
      reason: "policy-not-object",
    },
  ];

  for (const c of cases) {
    const p = loadActPolicy({ path: "/p/policy.json", fs: c.fs });
    assert.equal(p.mode, "advise", `${c.name}: mode must degrade to advise`);
    assert.equal(p.reason, c.reason, `${c.name}: reason names the break`);
    assert.equal(p.allowedActions.length, 0, `${c.name}: advise carries no allowance`);

    const exec = recorder();
    const audit = executeWatchAction({ action: ACTION, policy: p, actor: STEWARD, exec });
    assert.equal(audit.decision, "advise", `${c.name}: decision is advise`);
    assert.equal(audit.executed, false, `${c.name}: not executed`);
    assert.equal(exec.calls.length, 0, `${c.name}: exec called 0 times`);
  }
});

test("loadActPolicy: real file on disk loads mode/allowedActions/deniedActions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steward-act-policy-"));
  const file = path.join(dir, "act-policy.json");
  try {
    fs.writeFileSync(file, JSON.stringify({
      schema: ACT_POLICY_SCHEMA,
      mode: "act",
      allowedActions: ["tide-requeue", "tide-pool-resume"],
      deniedActions: ["tide-pool-promote"],
      maxActionsPerRound: 3,
    }));

    const p = loadActPolicy({ path: file });
    assert.equal(p.mode, "act");
    assert.equal(p.present, true);
    assert.equal(p.source, "file");
    assert.equal(p.path, file);
    assert.deepEqual(p.allowedActions, ["tide-requeue", "tide-pool-resume"]);
    assert.deepEqual(p.deniedActions, ["tide-pool-promote"]);
    assert.equal(p.maxActionsPerRound, 3);

    // deniedActions 优先于 allowedActions：同时写进两边的动作仍然 deny。
    fs.writeFileSync(file, JSON.stringify({
      schema: ACT_POLICY_SCHEMA,
      mode: "act",
      allowedActions: ["tide-pool-promote"],
      deniedActions: ["tide-pool-promote"],
    }));
    const conflict = loadActPolicy({ path: file });
    const decision = decideWatchAction({ action: { ...ACTION, type: "tide-pool-promote" }, policy: conflict, actor: STEWARD });
    assert.equal(decision.decision, "deny");
    assert.equal(decision.code, "ACTION_DENIED");
    assert.ok(Object.isFrozen(conflict.allowedActions), "loaded policy is frozen — callers cannot widen it in place");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("actPolicyPath: STEWARD_ACT_POLICY_PATH wins over the ~/.facet default", () => {
  assert.equal(
    actPolicyPath({ env: { STEWARD_ACT_POLICY_PATH: "/tmp/custom.json", HOME: "/home/u" } }),
    "/tmp/custom.json",
  );
  assert.equal(
    actPolicyPath({ env: { HOME: "/home/u" } }),
    path.join("/home/u", ".facet", "data", "steward-duty", "act-policy.json"),
  );

  // 覆盖生效也证明「读的是覆盖路径」，不是写死的 HOME。
  const file = "/tmp/custom.json";
  const fake = fakeFs({ files: { [file]: JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "act", allowedActions: ["tide-requeue"] }) } });
  const p = loadActPolicy({ fs: fake, env: { STEWARD_ACT_POLICY_PATH: file, HOME: "/home/u" } });
  assert.deepEqual(fake.reads, [file]);
  assert.equal(p.mode, "act");
});

test("loadActPolicy: maxActionsPerRound defaults to 1, clamps to 5, ignores non-integers", () => {
  const load = (raw) => loadActPolicy({
    path: "/p/policy.json",
    fs: fakeFs({ files: { "/p/policy.json": JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "act", allowedActions: ["tide-requeue"], ...raw }) } }),
  });

  assert.equal(DEFAULT_MAX_ACTIONS_PER_ROUND, 1);
  assert.equal(load({}).maxActionsPerRound, 1, "absent → default 1");
  assert.equal(load({ maxActionsPerRound: 99 }).maxActionsPerRound, MAX_ACTIONS_PER_ROUND_CEILING, "clamped to ceiling");
  assert.ok(load({ maxActionsPerRound: 99 }).warnings.some((w) => /上限/.test(w)), "clamping is reported, not silent");
  assert.equal(load({ maxActionsPerRound: "3" }).maxActionsPerRound, 1, "string is not an integer");
  assert.equal(load({ maxActionsPerRound: 0 }).maxActionsPerRound, 1, "zero is not a valid cap");
  assert.equal(load({ maxActionsPerRound: -2 }).maxActionsPerRound, 1);
  assert.equal(load({ mode: "ACT" }).mode, "act", "mode is case-normalized");
  assert.equal(load({ mode: " Dry-Run " }).mode, "dry-run");
  assert.deepEqual([...ACT_POLICY_MODES], ["advise", "dry-run", "act"]);
});

// ── 能力门 / 策略门 ─────────────────────────────────────────────────────────

test("actor without watch.act is denied — planner, strategist, scout, scribe, bare role strings", () => {
  const actors = [
    PLANNER,
    STRATEGIST,
    { id: "scribe", capabilities: ["watch.record"] },
    { id: "scout", capabilities: [] },
    { id: "steward" },
    "steward",
    null,
    undefined,
  ];
  for (const actor of actors) {
    const exec = recorder();
    const audit = executeWatchAction({ action: ACTION, policy: policy(), actor, exec });
    assert.equal(audit.decision, "deny", `actor ${JSON.stringify(actor)} must be denied`);
    assert.equal(audit.code, "ACTOR_NOT_AUTHORIZED");
    assert.equal(exec.calls.length, 0);
  }
});

test("capability may also arrive as a plain array or via actor.skills", () => {
  for (const actor of [[WATCH_ACT_CAPABILITY], { id: "steward", skills: [WATCH_ACT_CAPABILITY] }]) {
    const exec = recorder();
    const audit = executeWatchAction({ action: ACTION, policy: policy(), actor, exec });
    assert.equal(audit.decision, "execute");
    assert.equal(exec.calls.length, 1);
  }
});

test("no policy at all → advise, zero exec", () => {
  const exec = recorder();
  const audit = executeWatchAction({ action: ACTION, actor: STEWARD, exec });
  assert.equal(audit.decision, "advise");
  assert.equal(audit.code, "POLICY_MISSING");
  assert.equal(exec.calls.length, 0);
});

test("mode advise → advise even with a whitelist, zero exec", () => {
  const exec = recorder();
  const audit = executeWatchAction({ action: ACTION, policy: policy({ mode: "advise" }), actor: STEWARD, exec });
  assert.equal(audit.decision, "advise");
  assert.equal(audit.executed, false);
  assert.equal(exec.calls.length, 0);
});

// ── 类型：硬编码拒绝表 + 闭合目录 ───────────────────────────────────────────

test("hardcoded deny list beats allowedActions — psql / git-merge / pool-pause / cancel never run", () => {
  const dangerous = ["psql", "sql", "git-merge", "git-merge-main", "pool-pause", "tide-pool-pause", "pool-drain", "cancel", "tide-cancel", "kill", "sudo", "edit-file", "shell"];
  const permissive = policy({ allowedActions: dangerous, deniedActions: [] });
  for (const type of dangerous) {
    assert.equal(isHardDeniedType(type), true, `${type} must be on the hardcoded deny list`);
    const exec = recorder();
    const audit = executeWatchAction({ action: { type, target: "abc123", reason: "x" }, policy: permissive, actor: STEWARD, exec });
    assert.equal(audit.decision, "deny", `${type} must be denied even when whitelisted`);
    assert.match(audit.code, /HARD_DENIED|UNKNOWN/, `${type} deny code names the reason`);
    assert.equal(exec.calls.length, 0, `${type}: exec called 0 times`);
  }
  // 正常动作名不会被误伤。
  for (const type of ACTION_TYPES) assert.equal(isHardDeniedType(type), false, `${type} must stay allowed by the hard list`);
});

test("the action catalog is a closed set of exactly three tide subcommands", () => {
  assert.deepEqual([...ACTION_TYPES], ["tide-requeue", "tide-pool-resume", "tide-pool-promote"]);
  assert.equal(Object.getPrototypeOf(ACTION_CATALOG), null, "null prototype: no inherited members can be mistaken for actions");
  for (const type of ACTION_TYPES) assert.equal(ACTION_CATALOG[type].type, type);
});

test("actions outside the catalog are denied (allowedActions cannot widen it)", () => {
  const exec = recorder();
  const audit = executeWatchAction({
    action: { type: "tide-anything", target: "abc", reason: "x" },
    policy: policy({ allowedActions: ["tide-requeue", "tide-anything"] }),
    actor: STEWARD,
    exec,
  });
  assert.equal(audit.decision, "deny");
  assert.equal(audit.code, "ACTION_TYPE_UNKNOWN");
  assert.equal(exec.calls.length, 0);
});

test("whitelist miss and explicit deny both say so", () => {
  const miss = decideWatchAction({ action: ACTION, policy: policy({ allowedActions: ["tide-pool-resume"] }), actor: STEWARD });
  assert.equal(miss.decision, "deny");
  assert.equal(miss.code, "ACTION_NOT_ALLOWED");

  const denied = decideWatchAction({ action: ACTION, policy: policy({ deniedActions: ["tide-requeue"] }), actor: STEWARD });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.code, "ACTION_DENIED");
});

// ── 原型链注入：未知动作是 deny，不是崩 ────────────────────────────────────

test("prototype-chain names are unknown actions — deny, never TypeError", () => {
  const poisoned = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "__defineGetter__", "prototype"];
  for (const type of poisoned) {
    assert.equal(actionSpec(type), null, `${type} is not in the catalog`);
    const t = validateWatchActTarget(type, "abc123");
    assert.equal(t.ok, false, `${type} target validation refuses instead of throwing`);

    const exec = recorder();
    const audit = executeWatchAction({ action: { type, target: "abc123", reason: "x" }, policy: policy({ allowedActions: poisoned }), actor: STEWARD, exec });
    assert.equal(audit.decision, "deny", `${type} must be denied`);
    assert.equal(audit.code, "ACTION_TYPE_UNKNOWN");
    assert.equal(exec.calls.length, 0);
  }
  // 非字符串 type 也不能把判定打崩。
  for (const type of [null, undefined, 42, {}, []]) {
    assert.equal(decideWatchAction({ action: { type, target: "abc" }, policy: policy(), actor: STEWARD }).decision, "deny");
  }
});

// ── target 校验：shell 元字符 / 路径穿越 / 空白 ─────────────────────────────

test("shell metacharacters, traversal and whitespace in target are denied with zero exec", () => {
  const bad = [
    "abc; rm -rf /",
    "$(whoami)",
    "`id`",
    "../../etc/passwd",
    "abc/def",
    "a b",
    "abc\n",
    " abc",
    "abc|cat",
    "abc>out",
    "-rf",
    "abc&",
    "abc'quote",
    'abc"quote',
  ];
  for (const target of bad) {
    const exec = recorder();
    const audit = executeWatchAction({ action: { ...ACTION, target }, policy: policy(), actor: STEWARD, exec });
    assert.equal(audit.decision, "deny", `target ${JSON.stringify(target)} must be denied`);
    assert.match(audit.code, /^TARGET_/, `target ${JSON.stringify(target)} deny code names the gate`);
    assert.equal(exec.calls.length, 0);
  }

  assert.equal(validateWatchActTarget("tide-requeue", "abc123").ok, true);
  assert.equal(validateWatchActTarget("tide-requeue", "Tide.Task_1:2").ok, true);
  assert.equal(validateWatchActTarget("tide-requeue", "x".repeat(129)).ok, false, "length is bounded");
  assert.equal(validateWatchActTarget("tide-requeue", "").ok, false);
});

test("changeId target follows its own stricter rule (lowercase, hyphenated, ≤96)", () => {
  const resume = (target) => decideWatchAction({ action: { type: "tide-pool-resume", target, reason: "r" }, policy: policy(), actor: STEWARD });
  assert.equal(resume("steward-watch-act").decision, "execute");
  assert.equal(resume("Steward-Watch-Act").decision, "deny", "uppercase changeId is not a changeId");
  assert.equal(resume("-leading-dash").decision, "deny");
  assert.equal(resume("a".repeat(97)).decision, "deny");
  assert.equal(resume("a".repeat(96)).decision, "execute");
});

// ── 轮内上限 ───────────────────────────────────────────────────────────────

test("maxActionsPerRound caps the round and the denial carries a reason", () => {
  const p = policy({ maxActionsPerRound: 1 });
  const state = createWatchActState();
  const exec = recorder();

  const first = executeWatchAction({ action: ACTION, policy: p, actor: STEWARD, state, exec });
  assert.equal(first.decision, "execute");
  const second = executeWatchAction({ action: { ...ACTION, target: "def456" }, policy: p, actor: STEWARD, state, exec });

  assert.equal(second.decision, "deny");
  assert.equal(second.code, "MAX_ACTIONS_REACHED");
  assert.match(second.reason, /maxActionsPerRound=1/);
  assert.equal(exec.calls.length, 1, "the second action never reaches exec");
  assert.equal(state.actionsExecuted, 1);
});

test("a failed execution still counts toward the cap (no unbounded retry)", () => {
  const p = policy({ maxActionsPerRound: 1 });
  const state = createWatchActState();
  const exec = recorder({ throws: Object.assign(new Error("boom"), { status: 1, stderr: "boom" }) });

  const first = executeWatchAction({ action: ACTION, policy: p, actor: STEWARD, state, exec });
  assert.equal(first.ok, false);
  assert.equal(state.actionsExecuted, 1);

  const second = executeWatchAction({ action: ACTION, policy: p, actor: STEWARD, state, exec });
  assert.equal(second.code, "MAX_ACTIONS_REACHED");
  assert.equal(exec.calls.length, 1);
});

// ── dry-run ────────────────────────────────────────────────────────────────

test("dry-run records the argv and never calls exec", () => {
  const exec = recorder();
  const audit = executeWatchAction({ action: ACTION, policy: policy({ mode: "dry-run" }), actor: STEWARD, exec });

  assert.equal(audit.decision, "dry-run");
  assert.deepEqual(audit.argv, ["requeue", "abc123", "--reason", "pump stalled", "--json"]);
  assert.equal(audit.executed, false);
  assert.equal(audit.ok, null, "not executed is neither success nor failure");
  assert.equal(exec.calls.length, 0);
});

test("dry-run still caps at maxActionsPerRound so the plan can't exceed the act budget", () => {
  const p = policy({ mode: "dry-run", maxActionsPerRound: 1 });
  const out = runWatchActions({ actions: [ACTION, { ...ACTION, target: "def456" }], policy: p, actor: STEWARD, exec: recorder() });
  assert.deepEqual(out.decisions.map((d) => d.decision), ["dry-run", "deny"]);
  assert.equal(out.decisions[1].code, "MAX_ACTIONS_REACHED");
});

// ── act：固定 argv、无 shell、失败留痕 ──────────────────────────────────────

test("act mode runs exactly `tide requeue <taskId> --reason <reason> --json` with no shell", () => {
  const exec = recorder();
  const audit = executeWatchAction({ action: ACTION, policy: policy(), actor: STEWARD, exec });

  assert.equal(audit.decision, "execute");
  assert.equal(audit.executed, true);
  assert.equal(audit.ok, true);
  assert.equal(audit.exitCode, 0);

  assert.equal(exec.calls.length, 1);
  const call = exec.calls[0];
  assert.equal(call.file, TIDE_BIN, "binary is the fixed `tide`");
  assert.ok(Array.isArray(call.argv), "argv is an array — never a concatenated command line");
  assert.deepEqual(call.argv, ["requeue", "abc123", "--reason", "pump stalled", "--json"]);
  assert.equal(call.opts?.shell, undefined, "no shell option is ever passed");
  assert.equal(typeof call.opts?.timeoutMs, "number", "a timeout is always imposed");
});

test("pool resume / pool promote use their own fixed argv", () => {
  const resumeExec = recorder();
  const resume = executeWatchAction({ action: { type: "tide-pool-resume", target: "steward-watch-act", reason: "pool stuck" }, policy: policy(), actor: STEWARD, exec: resumeExec });
  assert.deepEqual(resumeExec.calls[0].argv, ["pool", "resume", "steward-watch-act", "--json"], "resume carries no --reason flag");
  assert.equal(resume.ok, true);

  const promoteExec = recorder();
  executeWatchAction({ action: { type: "tide-pool-promote", target: "task-7", reason: "promote" }, policy: policy(), actor: STEWARD, exec: promoteExec });
  assert.deepEqual(promoteExec.calls[0].argv, ["pool", "promote", "task-7", "--json"]);
});

test("non-zero exit is recorded as ok:false with a stderr excerpt and never thrown", () => {
  const err = Object.assign(new Error("Command failed"), { status: 2, stderr: "fatal: task not found\nhint: check the id" });
  const exec = recorder({ throws: err });

  let audit;
  assert.doesNotThrow(() => {
    audit = executeWatchAction({ action: ACTION, policy: policy(), actor: STEWARD, exec });
  });

  assert.equal(audit.executed, true);
  assert.equal(audit.ok, false);
  assert.equal(audit.exitCode, 2);
  assert.match(audit.stderr, /task not found/);
  assert.match(audit.reason, /退出码 2/);
});

test("thrown error without a status still yields an audit record (exitCode null)", () => {
  const exec = recorder({ throws: Object.assign(new Error("spawn tide ENOENT"), { code: "ENOENT" }) });
  const audit = executeWatchAction({ action: ACTION, policy: policy(), actor: STEWARD, exec });
  assert.equal(audit.ok, false);
  assert.equal(audit.exitCode, null);
  assert.match(audit.stderr, /spawn tide ENOENT/);
});

test("exec returning a non-zero status object (no throw) is also ok:false", () => {
  const audit = executeWatchAction({ action: ACTION, policy: policy(), actor: STEWARD, exec: recorder({ status: 1 }) });
  assert.equal(audit.ok, false);
  assert.equal(audit.exitCode, 1);
  assert.match(audit.stderr, /退出码 1/);
});

test("long stderr is excerpted, not dumped whole", () => {
  const err = Object.assign(new Error("x"), { status: 1, stderr: "e".repeat(4000) });
  const audit = executeWatchAction({ action: ACTION, policy: policy(), actor: STEWARD, exec: recorder({ throws: err }) });
  assert.ok(audit.stderr.length <= 501, `stderr excerpt was ${audit.stderr.length} chars`);
  assert.match(audit.reason, /退出码 1/);
});

// ── reason 清洗 ────────────────────────────────────────────────────────────

test("reason is collapsed to one line, capped at 200 chars, never empty", () => {
  assert.equal(cleanActReason("a\nb\r\nc\td"), "a b c d");
  assert.equal(cleanActReason("  spaced  "), "spaced");
  assert.equal(cleanActReason("\u0000\u0007"), "");
  assert.equal(cleanActReason("x".repeat(500)).length, 200);

  const exec = recorder();
  executeWatchAction({ action: { ...ACTION, reason: "line1\nline2\u0000evil" }, policy: policy(), actor: STEWARD, exec });
  assert.deepEqual(exec.calls[0].argv, ["requeue", "abc123", "--reason", "line1 line2 evil", "--json"]);

  const noReason = executeWatchAction({ action: { ...ACTION, reason: "" }, policy: policy(), actor: STEWARD, exec: recorder() });
  assert.ok(noReason.argv.includes("unspecified-reason"), "an empty reason is named, not silently dropped");
});

// ── 双重开关 + 报告形状 ────────────────────────────────────────────────────

test("runWatchActions: disabled means zero decisions and zero exec", () => {
  const exec = recorder();
  const out = runWatchActions({ actions: [ACTION], policy: policy(), actor: STEWARD, exec, enabled: false });
  assert.deepEqual(out, { enabled: false, mode: "act", decisions: [], executed: [] });
  assert.equal(exec.calls.length, 0);
});

test("runWatchActions produces the report's watchAct shape", () => {
  const exec = recorder();
  const out = runWatchActions({ actions: [ACTION], policy: policy(), actor: STEWARD, exec, now: () => "2026-12-24T00:00:00.000Z" });

  assert.equal(out.enabled, true);
  assert.equal(out.mode, "act");
  assert.equal(out.decisions.length, 1);
  assert.deepEqual(out.decisions[0], {
    type: "tide-requeue",
    target: "abc123",
    decision: "execute",
    code: "ALLOWED",
    reason: "allowed",
    argv: ["requeue", "abc123", "--reason", "pump stalled", "--json"],
  });
  assert.equal(out.executed.length, 1);
  assert.deepEqual(Object.keys(out.executed[0]).sort(), ["argv", "at", "decision", "exitCode", "ok", "target", "type"]);
  assert.equal(out.executed[0].at, "2026-12-24T00:00:00.000Z");
  assert.equal(out.executed[0].ok, true);
});

test("runWatchActions with advise policy only records advise decisions", () => {
  const exec = recorder();
  const out = runWatchActions({ actions: [ACTION, { ...ACTION, target: "b" }], policy: policy({ mode: "advise" }), actor: STEWARD, exec });
  assert.equal(out.decisions.length, 2);
  assert.ok(out.decisions.every((d) => d.decision === "advise"));
  assert.deepEqual(out.executed, []);
  assert.equal(exec.calls.length, 0);
});

// ── 1.2 接线：duty round 的接缝调用真策略加载器 ──────────────────────────────
//
// 1.1 证明「判定与执行」本身安全；这里证明「接进 duty round 之后」仍然安全：
// 策略文件缺失/坏 JSON/白名单不含该动作时，经接缝的 exec 调用次数仍是 0，
// 决策落进报告的 watchAct.decisions（而不是被静默吞掉）。

import { runWatchActForDutyRound } from "../lib/steward-duty-workflow.js";

const DUTY_ISSUE = {
  status: "issue",
  summary: "泵心跳 16 分钟未更新",
  evidence: [{ command: "read pump.heartbeat", result: "age=960000ms" }],
  changes: [],
  escalate: { to: "steward", reason: "泵可能停摆", suggestedAction: ACTION },
  needsUserDecision: true,
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("duty seam with the real policy loader: broken/mismatched policy → advise or deny, exec 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steward-act-seam-"));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "packs", "facet-steward-team", "manifest.json"), "utf8"));
  try {
    const cases = [
      { name: "missing file", file: null, mode: "advise", code: "POLICY_ADVISE" },
      { name: "bad JSON", body: "{ not json", mode: "advise", code: "POLICY_ADVISE" },
      { name: "unknown schema", body: JSON.stringify({ schema: "steward-act-policy/9", mode: "act", allowedActions: ["tide-requeue"] }), mode: "advise", code: "POLICY_ADVISE" },
      { name: "type not whitelisted", body: JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "act", allowedActions: ["tide-pool-resume"], maxActionsPerRound: 1 }), mode: "act", code: "ACTION_NOT_ALLOWED" },
      { name: "denied by policy", body: JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "act", allowedActions: ["tide-requeue"], deniedActions: ["tide-requeue"] }), mode: "act", code: "ACTION_DENIED" },
    ];

    for (const c of cases) {
      const policyPath = path.join(dir, `${c.name.replace(/\s+/g, "-")}.json`);
      if (c.body !== undefined) fs.writeFileSync(policyPath, c.body);
      const exec = recorder();
      const out = runWatchActForDutyRound({
        output: DUTY_ISSUE,
        contractOk: true,
        act: true,
        manifest,
        policyPath,
        exec,
      });
      assert.equal(out.mode, c.mode, `${c.name}: mode`);
      assert.equal(out.decisions.length, 1, `${c.name}: one decision recorded`);
      assert.notEqual(out.decisions[0].decision, "execute", `${c.name}: must not execute`);
      assert.equal(out.decisions[0].code, c.code, `${c.name}: decision code`);
      assert.deepEqual(out.executed, [], `${c.name}: nothing executed`);
      assert.equal(exec.calls.length, 0, `${c.name}: exec called 0 times`);
    }

    // 正对照：同一个接缝在白名单命中时确实执行（否则上面的全 0 可能只是没接线）
    const okPath = path.join(dir, "ok.json");
    fs.writeFileSync(okPath, JSON.stringify({ schema: ACT_POLICY_SCHEMA, mode: "act", allowedActions: ["tide-requeue"], maxActionsPerRound: 1 }));
    const okExec = recorder();
    const ok = runWatchActForDutyRound({ output: DUTY_ISSUE, contractOk: true, act: true, manifest, policyPath: okPath, exec: okExec });
    assert.equal(ok.decisions[0].decision, "execute");
    assert.equal(ok.executed.length, 1);
    assert.equal(okExec.calls.length, 1);
    assert.deepEqual(okExec.calls[0].argv, ["requeue", "abc123", "--reason", "pump stalled", "--json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
