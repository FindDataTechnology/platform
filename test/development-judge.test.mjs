import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildJudgeContext,
  buildJudgePrompt,
  judgeConfigOf,
  normalizeJudgeVerdict,
  parseJudgeVerdict,
  runJudgeGate,
  runJudgeGateAsync,
} from "../lib/development-judge.js";
import { loadDevModeSnapshot, validateDevModeManifest } from "../lib/development-modes.js";
import { saveSprintRecord } from "../lib/facet-sprint.js";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function baseMethod(gate) {
  return {
    id: "hybrid",
    name: "Hybrid",
    stages: [{ id: "specify", title: "Specify", intent: "行为规格" }],
    gates: [gate],
  };
}

test("parseJudgeVerdict accepts strict JSON, fenced JSON, embedded prose and decision tokens", () => {
  const bare = parseJudgeVerdict('{"approved":true,"summary":"证据充分","score":88,"findings":[{"severity":"low","message":"补充注释","file":"a.js","line":3}]}');
  assert.equal(bare.ok, true);
  assert.equal(bare.verdict.approved, true);
  assert.equal(bare.verdict.summary, "证据充分");
  assert.equal(bare.verdict.score, 88);
  assert.equal(bare.verdict.findings[0].file, "a.js");

  const fenced = parseJudgeVerdict('评审如下：\n```json\n{"decision":"reject","reason":"缺少测试输出"}\n```\n请处理后重试。');
  assert.equal(fenced.ok, true);
  assert.equal(fenced.verdict.approved, false);
  assert.equal(fenced.verdict.summary, "缺少测试输出");

  const embedded = parseJudgeVerdict('first {"approved":false,"summary":"旧结论"} then {"verdict":"approve","summary":"最终通过"}');
  assert.equal(embedded.ok, true);
  assert.equal(embedded.verdict.approved, true);
  assert.equal(embedded.verdict.summary, "最终通过");

  assert.equal(normalizeJudgeVerdict({ approved: true }).verdict.approved, true);
  assert.equal(normalizeJudgeVerdict({ approved: "false" }).verdict.approved, false);
  assert.equal(normalizeJudgeVerdict({ decision: "pass" }).verdict.approved, true);
});

test("parseJudgeVerdict fails closed on empty or malformed output", () => {
  for (const raw of ["", "   ", "looks good to me", '{"summary":"no verdict"}', '{"approved":"maybe"}', "[]", '{"approved":true']) {
    const parsed = parseJudgeVerdict(raw);
    assert.equal(parsed.ok, false, `expected invalid: ${raw}`);
    assert.ok(parsed.error);
  }
});

test("method validation accepts judge command/harness config and rejects invalid declarations", () => {
  const tmp = tmpDir("facet-judge-mode-");
  try {
    const base = {
      schema: "tide-development-mode/1",
      id: "judge-mode",
      name: "Judge Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 1, limit: 1 },
      method: baseMethod({
        id: "review",
        stage: "specify",
        title: "评审",
        type: "judge",
        required: true,
        judge: { command: "node judge.mjs", rubric: "检查行为规格与证据", timeoutMs: 120000 },
      }),
    };
    const valid = validateDevModeManifest(base, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.deepEqual(valid.normalized.method.gates[0].judge, {
      command: "node judge.mjs",
      rubric: "检查行为规格与证据",
      timeoutMs: 120000,
    });
    const harnessValid = validateDevModeManifest({
      ...base,
      method: baseMethod({ id: "review", stage: "specify", title: "评审", type: "judge", required: true, judge: { harness: "doubao" } }),
    }, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(harnessValid.ok, true, JSON.stringify(harnessValid.errors));
    assert.equal(harnessValid.normalized.method.gates[0].judge.harness, "doubao");

    const autoWithJudge = validateDevModeManifest({
      ...base,
      method: baseMethod({ id: "auto", stage: "specify", title: "自动", type: "auto", required: true, check: "result-done", judge: { harness: "doubao" } }),
    }, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(autoWithJudge.ok, false);
    assert.ok(autoWithJudge.errors.some((e) => /judge is only allowed for judge gates/.test(e)));

    const bad = validateDevModeManifest({
      ...base,
      method: baseMethod({
        id: "review",
        stage: "specify",
        title: "评审",
        type: "judge",
        required: true,
        judge: { command: "node judge.mjs", harness: "doubao", timeoutMs: 10, extra: "x" },
      }),
    }, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /judge\.extra is not supported/.test(e)));
    assert.ok(bad.errors.some((e) => /mutually exclusive/.test(e)));
    assert.ok(bad.errors.some((e) => /judge\.timeoutMs must be an integer/.test(e)));

    const empty = validateDevModeManifest({
      ...base,
      method: baseMethod({ id: "review", stage: "specify", title: "评审", type: "judge", required: true, judge: {} }),
    }, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(empty.ok, false);
    assert.ok(empty.errors.some((e) => /must provide command or harness/.test(e)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("builtin hybrid mode declares an executable doubao judge for method-review", () => {
  const snapshot = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT });
  const gate = snapshot.method.gates.find((g) => g.id === "method-review");
  assert.ok(gate);
  assert.equal(gate.type, "judge");
  assert.equal(gate.judge.harness, "doubao");
  assert.match(gate.judge.rubric, /Given\/When\/Then/);
  assert.equal(gate.judge.timeoutMs, 600000);
});

test("runJudgeGate executes external command with context stdin/env and parses verdict", () => {
  const wt = tmpDir("facet-judge-wt-");
  try {
    const gate = { id: "review", stage: "specify", title: "评审", type: "judge", required: true, description: "检查文档", judge: { command: "judge-cmd", rubric: "证据优先" } };
    assert.equal(judgeConfigOf(gate).command, "judge-cmd");
    const context = buildJudgeContext({
      sprint: { sprintId: "s1", name: "Sprint", status: "running", modeSnapshot: { id: "hybrid", method: baseMethod(gate) } },
      packet: { id: "pkt-001", title: "包", objective: "目标", status: "verify_failed", worktree: wt, gateResults: [{ id: "review", status: "pending" }] },
      gate,
      worktree: wt,
    });
    assert.equal(context.schema, "tide-judge-context/1");
    assert.equal(context.packet.worktree, wt);
    let seen = null;
    const ok = runJudgeGate({
      gate,
      context,
      executeCommand: (args) => {
        seen = args;
        return { status: 0, stdout: '{"approved":true,"summary":"通过","score":90,"findings":[]}', stderr: "" };
      },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.approved, true);
    assert.equal(ok.verdict.score, 90);
    assert.equal(ok.runner.kind, "command");
    assert.equal(seen.cwd, wt);
    assert.match(seen.input, /tide-judge-context\/1/);
    assert.equal(seen.env.TIDE_JUDGE_GATE, "review");
    assert.match(seen.env.TIDE_JUDGE_CONTEXT, /pkt-001/);

    const prompt = buildJudgePrompt({ context, gate, rubric: "证据优先" });
    assert.match(prompt, /独立 judge/);
    assert.match(prompt, /证据优先/);
    assert.match(prompt, /tide-judge-context\/1/);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("runJudgeGate harness path parses facet chat --json output and fails closed on bad reviewer output", () => {
  const wt = tmpDir("facet-judge-harness-");
  try {
    const gate = { id: "review", stage: "specify", title: "评审", type: "judge", required: true, judge: { harness: "doubao" } };
    const context = buildJudgeContext({ packet: { id: "pkt-001", worktree: wt }, gate, worktree: wt });
    let promptSeen = "";
    const ok = runJudgeGate({
      gate,
      context,
      executeHarness: (args) => {
        promptSeen = args.prompt;
        return { status: 0, stdout: 'log line\n{"ok":true,"text":"```json\\n{\\"decision\\":\\"approve\\",\\"summary\\":\\"模型评审通过\\"}\\n```"}\n', stderr: "" };
      },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.verdict.approved, true);
    assert.equal(ok.runner.kind, "harness");
    assert.equal(ok.runner.harness, "doubao");
    assert.match(promptSeen, /tide-judge-context\/1/);

    const badChat = runJudgeGate({
      gate,
      context,
      executeHarness: () => ({ status: 0, stdout: '{"ok":false,"error":{"message":"harness unavailable"}}\n', stderr: "" }),
    });
    assert.equal(badChat.ok, false);
    assert.equal(badChat.code, "JUDGE_HARNESS_OUTPUT_INVALID");

    const badVerdict = runJudgeGate({
      gate,
      context,
      executeHarness: () => ({ status: 0, stdout: '{"ok":true,"text":"I think it is fine"}\n', stderr: "" }),
    });
    assert.equal(badVerdict.ok, false);
    assert.equal(badVerdict.code, "JUDGE_VERDICT_INVALID");
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("runJudgeGate fails closed on command exit, timeout, missing config and conflicting config", () => {
  const wt = tmpDir("facet-judge-fail-");
  try {
    const gate = { id: "review", stage: "specify", title: "评审", type: "judge", required: true, judge: { command: "judge-cmd" } };
    const context = buildJudgeContext({ packet: { id: "pkt-001", worktree: wt }, gate, worktree: wt });
    const nonZero = runJudgeGate({ gate, context, executeCommand: () => ({ status: 2, stdout: "", stderr: "boom" }) });
    assert.equal(nonZero.ok, false);
    assert.equal(nonZero.code, "JUDGE_COMMAND_FAILED");
    assert.match(nonZero.message, /boom/);

    const timedOut = runJudgeGate({ gate, context, executeCommand: () => ({ status: null, error: new Error("ETIMEDOUT"), stdout: "" }) });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.code, "JUDGE_COMMAND_TIMEOUT");

    const unconfigured = runJudgeGate({ gate: { id: "review", type: "judge" }, context });
    assert.equal(unconfigured.ok, false);
    assert.equal(unconfigured.code, "JUDGE_NOT_CONFIGURED");

    const conflict = runJudgeGate({ gate, context, harness: "doubao" });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, "JUDGE_CONFIG_CONFLICT");

    const noWorktree = runJudgeGate({ gate, context: buildJudgeContext({ packet: {}, gate }) });
    assert.equal(noWorktree.ok, false);
    assert.equal(noWorktree.code, "JUDGE_WORKTREE_MISSING");
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

function makeJudgeSprint({ command, worktree }) {
  const store = tmpDir("facet-judge-store-");
  const gate = {
    id: "method-review",
    stage: "specify",
    title: "方法链评审",
    type: "judge",
    required: true,
    description: "确认探索结论、领域模型与行为规格一致",
    ...(command ? { judge: { command } } : {}),
  };
  const record = {
    schema: "facet-sprint/1",
    sprintId: "sprint-judge-test",
    name: "judge test",
    repoRoot: REPO_ROOT,
    status: "running",
    packets: [{
      id: "pkt-001",
      title: "实现 judge 测试包",
      objective: "验证 judge gate",
      status: "verify_failed",
      resultMarker: "DONE",
      worktree,
      documents: [],
      documentResults: [],
      gateResults: [{
        id: "method-review",
        stage: "specify",
        title: gate.title,
        type: "judge",
        required: true,
        status: "pending",
        blocking: true,
        detail: "需要 judge 裁决",
      }],
      gateApprovals: {},
      gateApprovalLog: [],
    }],
    modeSnapshot: {
      id: "hybrid",
      name: "Hybrid",
      method: baseMethod(gate),
    },
  };
  saveSprintRecord(record, { dir: store });
  return store;
}

function runSprintCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  return sprintMain(argv, {
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

function writeJudgeScript(dir, body) {
  const file = path.join(dir, "judge.sh");
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

test("sprint judge approves via external command, writes audit metadata and unblocks packet", async () => {
  const wt = tmpDir("facet-judge-worktree-");
  const scriptDir = tmpDir("facet-judge-script-");
  try {
    const script = writeJudgeScript(scriptDir, `cat >/dev/null\nprintf '%s\\n' '{"approved":true,"summary":"探索、模型与行为规格一致","score":91,"findings":[]}'`);
    const store = makeJudgeSprint({ command: script, worktree: wt });
    const r = await runSprintCli(["judge", "--id", "sprint-judge-test", "--packet", "pkt-001", "--gate", "method-review", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.approved, true);
    assert.equal(r.out.statusChanged, true);
    assert.equal(r.out.packetStatus, "awaiting_integration");
    assert.equal(r.out.approval.by, "judge:command");
    assert.match(r.out.approval.note, /score=91/);
    assert.equal(r.out.gateResult.status, "passed");
    assert.equal(r.out.gateResult.judge.approved, true);
    assert.equal(r.out.gateResult.judge.score, 91);

    const saved = JSON.parse(fs.readFileSync(path.join(store, "sprint-judge-test.json"), "utf8"));
    assert.equal(saved.packets[0].gateApprovals["method-review"].approved, true);
    assert.equal(saved.packets[0].gateJudgeRuns.length, 1);
    assert.equal(saved.packets[0].gateJudgeRuns[0].ok, true);
    assert.equal(saved.packets[0].gateJudgeRuns[0].verdict.summary, "探索、模型与行为规格一致");
    assert.equal(saved.packets[0].gateApprovalLog.length, 1);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(scriptDir, { recursive: true, force: true });
  }
});

test("sprint judge rejects, fails closed on invalid verdict, and requires configuration", async () => {
  const wt = tmpDir("facet-judge-worktree2-");
  const scriptDir = tmpDir("facet-judge-script2-");
  try {
    const rejectScript = writeJudgeScript(scriptDir, `cat >/dev/null\nprintf '%s\\n' '{"decision":"reject","summary":"缺少测试证据","findings":[{"severity":"high","message":"没有运行结果"}]}'`);
    const rejectStore = makeJudgeSprint({ command: rejectScript, worktree: wt });
    const rejected = await runSprintCli(["judge", "--id", "sprint-judge-test", "--packet", "pkt-001", "--gate", "method-review", "--dir", rejectStore]);
    assert.equal(rejected.code, 0, JSON.stringify(rejected));
    assert.equal(rejected.out.ok, true);
    assert.equal(rejected.out.approved, false);
    assert.equal(rejected.out.packetStatus, "verify_failed");
    assert.equal(rejected.out.statusChanged, false);
    assert.equal(rejected.out.gateResult.status, "pending");
    assert.equal(rejected.out.gateResult.blocking, true);
    assert.equal(rejected.out.judge.findings[0].message, "没有运行结果");

    const invalidScript = writeJudgeScript(scriptDir, "cat >/dev/null\nprintf '%s\\n' 'not a json verdict'");
    const invalidStore = makeJudgeSprint({ command: invalidScript, worktree: wt });
    const invalid = await runSprintCli(["judge", "--id", "sprint-judge-test", "--packet", "pkt-001", "--gate", "method-review", "--dir", invalidStore]);
    assert.equal(invalid.code, 1);
    assert.equal(invalid.out.ok, false);
    assert.equal(invalid.out.error.code, "JUDGE_VERDICT_INVALID");
    const invalidSaved = JSON.parse(fs.readFileSync(path.join(invalidStore, "sprint-judge-test.json"), "utf8"));
    assert.equal(invalidSaved.packets[0].status, "verify_failed");
    assert.equal(invalidSaved.packets[0].gateApprovals["method-review"], undefined);
    assert.equal(invalidSaved.packets[0].gateJudgeRuns.length, 1);
    assert.equal(invalidSaved.packets[0].gateJudgeRuns[0].ok, false);
    assert.equal(invalidSaved.packets[0].gateJudgeRuns[0].code, "JUDGE_VERDICT_INVALID");

    const unconfiguredStore = makeJudgeSprint({ command: null, worktree: wt });
    const unconfigured = await runSprintCli(["judge", "--id", "sprint-judge-test", "--packet", "pkt-001", "--gate", "method-review", "--dir", unconfiguredStore]);
    assert.equal(unconfigured.code, 1);
    assert.equal(unconfigured.out.error.code, "JUDGE_NOT_CONFIGURED");

    const nonJudgeGate = await runSprintCli(["judge", "--id", "sprint-judge-test", "--packet", "pkt-001", "--gate", "missing-gate", "--dir", unconfiguredStore]);
    assert.equal(nonJudgeGate.code, 1);
    assert.equal(nonJudgeGate.err.error.code, "GATE_NOT_FOUND");
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(scriptDir, { recursive: true, force: true });
  }
});

test("runJudgeGateAsync parses strict verdicts and judge.auto is validated", async () => {
  const gate = {
    id: "method-review",
    stage: "specify",
    title: "方法链评审",
    type: "judge",
    required: true,
    judge: { command: "judge-cmd", auto: true },
  };
  const tmp = tmpDir("facet-judge-auto-");
  try {
    const manifest = {
      schema: "tide-development-mode/1",
      id: "judge-mode",
      name: "Judge Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 1, limit: 1 },
      method: baseMethod(gate),
    };
    const valid = validateDevModeManifest(manifest, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.equal(valid.normalized.method.gates[0].judge.auto, true);
    const invalid = structuredClone(manifest);
    invalid.id = "judge-mode";
    invalid.method.gates[0].judge.auto = "yes";
    const bad = validateDevModeManifest(invalid, { expectedId: "judge-mode", modeDir: tmp, repoRoot: tmp });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.some((e) => e.includes("judge.auto must be a boolean")), true, JSON.stringify(bad.errors));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const calls = [];
  const context = buildJudgeContext({
    sprint: { sprintId: "s1", name: "S1", status: "running", mode: "hybrid" },
    packet: { id: "pkt-001", title: "Auto judge", worktree: "/tmp/worktree", status: "running" },
    gate,
    worktree: "/tmp/worktree",
  });
  const result = await runJudgeGateAsync({
    gate,
    context,
    executeCommand: async (args) => {
      calls.push(args);
      return {
        status: 0,
        stdout: JSON.stringify({ approved: true, summary: "异步评审通过", score: 95, findings: [] }),
        stderr: "",
      };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "judge-cmd");
  assert.equal(result.ok, true);
  assert.equal(result.approved, true);
  assert.equal(result.verdict.summary, "异步评审通过");
  assert.equal(judgeConfigOf(gate).auto, true);

  const failed = await runJudgeGateAsync({
    gate,
    context,
    executeCommand: async () => ({ status: 2, stdout: "", stderr: "boom" }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "JUDGE_COMMAND_FAILED");
});