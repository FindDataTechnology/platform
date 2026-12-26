// facet/cli/work-duty-executor.mjs 测试
// (openspec: facet-work-duty-executor, plan task 1.2)
//
// 离线：会话由注入的 openSession 或假 ACP stdio agent 承担，不连真网络/真模型。
// 断言分四组：
//   (A1) 执行器形状：name="steward-duty" / kind="harness" / capabilities=["steward-duty"]
//   (A2) 值守卡：healthy 与 issue 都是 success 且证据带 validated/assignee.id/
//        verdict.status/reportPath；unknown/非 JSON/契约缺字段/会话错误一律失败。
//   (A3) 非法 duty 与 NO_ELIGIBLE_ROLE 在打开会话前失败（注入 seam 断言 0 次调用）。
//   (A4) runner 与 work 执行器同一份 round（同 fixture 报告契约一致），且真实 ACP
//        session/new 收到 pack persona 与 mcpServers。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createStewardDutyExecutor,
  draftFromRound,
  normalizeDutySpec,
  readDutyPackManifest,
  DEFAULT_STEWARD_PACK,
  STEWARD_DUTY_CAPABILITY,
  STEWARD_DUTY_EXECUTOR_NAME,
} from "../facet/cli/work-duty-executor.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const RUNNER = path.join(ROOT, "scripts", "steward-duty-run.mjs");

const HEALTHY = {
  status: "healthy",
  summary: "泵心跳新鲜，磁盘 14GiB 可用",
  evidence: [{ command: "read ~/.facet/dispatch/pump.heartbeat", result: "age=120ms" }],
  changes: [],
  escalate: null,
  needsUserDecision: false,
};

const ISSUE = {
  status: "issue",
  summary: "泵心跳 16 分钟未更新",
  evidence: [{ command: "cat ~/.facet/dispatch/pump.heartbeat", result: "age=960000ms" }],
  changes: [],
  escalate: { to: "steward", reason: "泵可能停摆", options: ["重启泵", "先看日志"] },
  needsUserDecision: true,
};

function tmpDir(prefix = "facet-work-duty-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fixture() {
  return { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 };
}

function writePack(dir, { agents, mcpServers = [] } = {}) {
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    agents,
    skills: [],
    mcpServers,
  }, null, 2));
  return packDir;
}

const stewardshipAgents = () => ([
  {
    id: "planner",
    name: "值守规划岗",
    persona: "你是值守规划岗：只读巡检，只输出 JSON 判词。",
    serving: { card: { skills: [{ id: "watch.observe" }, { id: "watch.report" }] } },
  },
  {
    id: "strategist",
    name: "值守策略岗",
    persona: "你是值守策略岗。",
    serving: { card: { skills: [{ id: "watch.observe" }, { id: "watch.report" }, { id: "watch.diagnose" }] } },
  },
  {
    id: "steward",
    name: "主理人",
    persona: "你是主理人。",
    serving: { card: { skills: [{ id: "watch.escalate" }] } },
  },
]);

// A duty card: requires the steward-duty capability so only THIS executor
// matches; the duty spec rides `input.duty`. The kernel's run-card contract
// still requires `input.prompt` (a string) on every card, so a duty card
// carries both — the executor turns the ROUND's duty prompt, never this one.
function dutyCard(id, { cwd, pack, duty = "tide-watch", fixtureInput = null, extra = {} } = {}) {
  const spec = { duty, pack, ...(fixtureInput ? { fixture: fixtureInput } : {}), ...extra };
  return {
    schema: "run-card/1",
    id,
    input: { prompt: `${duty} 值守：只读巡检并按 runbook 输出 JSON 判词`, duty: spec, cwd },
    requires: { kinds: ["harness"], capabilities: [STEWARD_DUTY_CAPABILITY] },
    acceptance: [{ id: "dutied", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
  };
}

// An injected ACP seam: records ctx and answers `text` — no process, no model.
function countingOpener({ text = JSON.stringify(HEALTHY), stopReason = "end_turn", throws = null, calls = null } = {}) {
  return async (ctx) => {
    if (calls) calls.ctxs.push(ctx);
    if (throws) throw throws;
    return {
      chat: { ok: true, exitCode: 0, elapsedMs: 5, harness: "fake" },
      session: {
        async turn(prompt, options) {
          if (calls) calls.turns.push({ prompt, options });
          return { text, stopReason };
        },
      },
    };
  };
}

// ── A1: executor shape ─────────────────────────────────────────────────────

test("A1: createStewardDutyExecutor registers kind=harness + capabilities=[steward-duty]", () => {
  const exec = createStewardDutyExecutor({ env: {} });
  assert.equal(exec.name, STEWARD_DUTY_EXECUTOR_NAME);
  assert.equal(exec.kind, "harness");
  assert.deepEqual(exec.capabilities, [STEWARD_DUTY_CAPABILITY]);
  assert.equal(typeof exec.execute, "function");

  // the plain harness executor stays name="harness"/capabilities=[] — the
  // registry's name-ascending order therefore keeps plain cards on it.
  assert.ok(STEWARD_DUTY_EXECUTOR_NAME.localeCompare("harness") > 0, "steward-duty sorts after harness");
});

test("A1: duty spec normalization — string form, object form, default pack, refusal of missing/unknown duty", () => {
  const cwd = "/tmp/spec-cwd";
  const stringForm = normalizeDutySpec({ duty: "tide-watch" }, { cwd });
  assert.equal(stringForm.ok, true);
  assert.equal(stringForm.duty, "tide-watch");
  assert.equal(stringForm.packRef, DEFAULT_STEWARD_PACK);
  assert.equal(stringForm.packPath, path.join(cwd, DEFAULT_STEWARD_PACK));
  assert.equal(stringForm.harness, null);
  assert.equal(stringForm.fixture, null);
  assert.equal(stringForm.timeoutMs, 360_000);
  assert.equal(stringForm.act, false, "act defaults off (read-only)");

  const objectForm = normalizeDutySpec({
    duty: { duty: "tide-diagnose", pack: "./packs/x/manifest.json", harness: "acp", fixture: { a: 1 }, timeoutMs: 30_000, unavailable: ["scout", ""] },
  }, { cwd });
  assert.equal(objectForm.ok, true);
  assert.equal(objectForm.duty, "tide-diagnose");
  assert.equal(objectForm.packPath, path.join(cwd, "packs/x/manifest.json"));
  assert.equal(objectForm.harness, "acp");
  assert.deepEqual(objectForm.fixture, { a: 1 });
  assert.equal(objectForm.timeoutMs, 30_000);
  assert.deepEqual(objectForm.unavailable, ["scout"]);
  assert.equal(objectForm.act, false);

  // openspec: steward-watch-act — the run gate is explicit boolean true only.
  assert.equal(normalizeDutySpec({ duty: { duty: "tide-watch", act: true } }, { cwd }).act, true);
  assert.equal(normalizeDutySpec({ duty: "tide-watch", act: true }, { cwd }).act, true);
  assert.equal(normalizeDutySpec({ duty: { duty: "tide-watch", act: "true" } }, { cwd }).act, false);

  const missing = normalizeDutySpec({ prompt: "say ok" }, { cwd });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "MISSING_DUTY");
  assert.equal(normalizeDutySpec({}, { cwd }).error.code, "MISSING_DUTY");

  const unknown = normalizeDutySpec({ duty: "nope" }, { cwd });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "UNKNOWN_DUTY");
  assert.match(unknown.error.message, /tide-watch/);
});

test("A1: readDutyPackManifest reports unreadable/broken packs instead of guessing", () => {
  const dir = tmpDir();
  try {
    const missing = readDutyPackManifest(path.join(dir, "nope.json"));
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "MANIFEST_UNREADABLE");

    const broken = path.join(dir, "broken.json");
    fs.writeFileSync(broken, "{not json");
    const bad = readDutyPackManifest(broken);
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, "MANIFEST_UNREADABLE");
    assert.match(bad.error.message, /not valid JSON/);

    const good = path.join(dir, "good.json");
    fs.writeFileSync(good, JSON.stringify({ id: "p", agents: [] }));
    assert.equal(readDutyPackManifest(good).manifest.id, "p");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A2: a duty card settles on the verdict, not on optimism ─────────────────

test("A2: healthy duty card → success, validated, assignee/reportPath/verdict in evidence, report on disk", async () => {
  const dir = tmpDir();
  const reports = path.join(dir, "reports");
  const pack = writePack(dir, { agents: stewardshipAgents() });
  const calls = { ctxs: [], turns: [] };
  try {
    const exec = createStewardDutyExecutor({
      openSession: countingOpener({ calls }),
      env: { STEWARD_DUTY_REPORT_DIR: reports },
    });
    const draft = await exec.execute({ id: "duty-1", card: dutyCard("duty-1", { cwd: dir, pack, fixtureInput: fixture() }) });

    assert.equal(draft.success, true, draft.error);
    assert.equal(draft.validated, true);
    assert.equal(draft.facts.duty, "tide-watch");
    assert.equal(draft.facts.verdictStatus, "healthy");
    assert.equal(draft.facts.assignee, "planner", "watch goes to the capability holder, not a default role");
    assert.equal(draft.assignee.id, "planner");
    assert.equal(draft.verdict.status, "healthy");
    assert.ok(draft.reportPath && fs.existsSync(draft.reportPath), "the run left one auditable report");
    assert.equal(draft.facts.reportPath, draft.reportPath);

    const saved = JSON.parse(fs.readFileSync(draft.reportPath, "utf8"));
    assert.equal(saved.schema, "steward-duty-report/1");
    assert.equal(saved.planned.assignee.id, "planner");
    assert.equal(saved.verdict.status, "healthy");
    assert.equal(saved.verdict.validated, true);

    // the round — not the executor — builds and turns the duty prompt
    assert.equal(calls.ctxs.length, 1);
    assert.match(calls.ctxs[0].prompt, /值守任务/);
    assert.match(calls.ctxs[0].prompt, /tide-watch/);
    assert.equal(calls.turns.length, 1);
    assert.equal(calls.turns[0].prompt, calls.ctxs[0].prompt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2: issue is an execution success — verdict untouched, escalate preserved", async () => {
  const dir = tmpDir();
  const reports = path.join(dir, "reports");
  const pack = writePack(dir, { agents: stewardshipAgents() });
  try {
    const exec = createStewardDutyExecutor({
      openSession: countingOpener({ text: "```json\n" + JSON.stringify(ISSUE) + "\n```" }),
      env: { STEWARD_DUTY_REPORT_DIR: reports },
    });
    const draft = await exec.execute({ id: "duty-2", card: dutyCard("duty-2", { cwd: dir, pack, fixtureInput: fixture() }) });

    assert.equal(draft.success, true, draft.error);
    assert.equal(draft.facts.verdictStatus, "issue", "issue is never rewritten to healthy");
    assert.equal(draft.verdict.status, "issue");
    assert.deepEqual(draft.facts.escalate, ISSUE.escalate);
    assert.equal(draft.facts.needsUserDecision, true);
    assert.equal(draft.facts.assignee, "planner");
    assert.ok(draft.reportPath && fs.existsSync(draft.reportPath));
    const saved = JSON.parse(fs.readFileSync(draft.reportPath, "utf8"));
    assert.equal(saved.verdict.status, "issue");
    assert.deepEqual(saved.verdict.output.escalate, ISSUE.escalate);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2: unknown / non-JSON / contract break / session error all fail — never a pass", async () => {
  const dir = tmpDir();
  const reports = path.join(dir, "reports");
  const pack = writePack(dir, { agents: stewardshipAgents() });
  const env = { STEWARD_DUTY_REPORT_DIR: reports };
  const card = dutyCard("duty-3", { cwd: dir, pack, fixtureInput: fixture() });
  try {
    // status=unknown: a valid verdict, not a pass. The report stays for audit.
    const unknown = await createStewardDutyExecutor({
      openSession: countingOpener({ text: JSON.stringify({ ...HEALTHY, status: "unknown", summary: "读不到泵心跳" }) }),
      env,
    }).execute({ id: "duty-unknown", card });

    assert.equal(unknown.success, false, "unknown is NOT a pass");
    assert.equal(unknown.validated, true, "but it is a valid verdict — kept for audit");
    assert.ok(unknown.reportPath && fs.existsSync(unknown.reportPath));
    assert.match(String(unknown.error), /unknown/i);
    assert.equal(unknown.facts.verdictStatus, "unknown");

    // Non-JSON answer: no contract, no report, no success.
    const prose = await createStewardDutyExecutor({
      openSession: countingOpener({ text: "一切正常，没问题！" }),
      env,
    }).execute({ id: "duty-prose", card });
    assert.equal(prose.success, false);
    assert.equal(prose.validated, false);
    assert.equal(prose.reportPath, null);
    assert.match(String(prose.error), /JSON/i);

    // Contract break (empty evidence): validated:false, no report.
    const broken = await createStewardDutyExecutor({
      openSession: countingOpener({ text: JSON.stringify({ ...HEALTHY, evidence: [] }) }),
      env,
    }).execute({ id: "duty-broken", card });
    assert.equal(broken.success, false);
    assert.equal(broken.validated, false);
    assert.equal(broken.reportPath, null);
    assert.match(String(broken.error), /evidence/);

    // The ACP session itself failed: never a fabricated verdict.
    const thrown = await createStewardDutyExecutor({
      openSession: countingOpener({ throws: new Error("acp agent died") }),
      env,
    }).execute({ id: "duty-throw", card });
    assert.equal(thrown.success, false);
    assert.equal(thrown.validated, false);
    assert.equal(thrown.reportPath, null);
    assert.match(String(thrown.error), /acp agent died/);

    // Report write failure: a run with no auditable artifact is not a success.
    const blocked = path.join(dir, "reports-is-a-file");
    fs.writeFileSync(blocked, "not a directory");
    const writeFailed = await createStewardDutyExecutor({
      openSession: countingOpener(),
      env: { STEWARD_DUTY_REPORT_DIR: blocked },
    }).execute({ id: "duty-writefail", card });
    assert.equal(writeFailed.success, false);
    assert.equal(writeFailed.validated, true, "the answer itself was a valid verdict");
    assert.match(String(writeFailed.error), /REPORT_WRITE_FAILED/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A3: refuse before opening a session ─────────────────────────────────────

test("A3: missing/unknown duty and NO_ELIGIBLE_ROLE fail BEFORE any ACP session (0 calls)", async () => {
  const dir = tmpDir();
  const pack = writePack(dir, { agents: stewardshipAgents() });
  const calls = { ctxs: [], turns: [] };
  const exec = createStewardDutyExecutor({ openSession: countingOpener({ calls }), env: { STEWARD_DUTY_REPORT_DIR: path.join(dir, "reports") } });
  try {
    // no input.duty at all (a plain prompt card shaped like a duty card)
    const noDuty = await exec.execute({
      id: "no-duty",
      card: { schema: "run-card/1", id: "no-duty", input: { prompt: "say ok" }, requires: { kinds: ["harness"], capabilities: [STEWARD_DUTY_CAPABILITY] }, acceptance: [{ id: "x", kind: "command-succeeds" }], budget: {}, allowed_harnesses: [] },
    });
    assert.equal(noDuty.success, false);
    assert.match(String(noDuty.error), /MISSING_DUTY/);

    const unknownDuty = await exec.execute({
      id: "unknown-duty",
      card: dutyCard("unknown-duty", { cwd: dir, pack, duty: "tide-measure" }),
    });
    assert.equal(unknownDuty.success, false);
    assert.match(String(unknownDuty.error), /UNKNOWN_DUTY/);

    // no role holds watch.observe+watch.report → NO_ELIGIBLE_ROLE, no fallback
    const noRolePack = writePack(dir, {
      agents: [
        { id: "steward", persona: "主理人", serving: { card: { skills: [{ id: "watch.escalate" }] } } },
        { id: "scribe", persona: "书记", serving: { card: { skills: [{ id: "watch.record" }] } } },
      ],
    });
    const noRole = await exec.execute({
      id: "no-role",
      card: dutyCard("no-role", { cwd: dir, pack: noRolePack, fixtureInput: fixture() }),
    });
    assert.equal(noRole.success, false);
    assert.match(String(noRole.error), /NO_ELIGIBLE_ROLE/);

    // planner+strategist explicitly unavailable → same refusal
    const unavailable = await exec.execute({
      id: "unavailable",
      card: dutyCard("unavailable", { cwd: dir, pack, fixtureInput: fixture(), extra: { unavailable: ["planner", "strategist"] } }),
    });
    assert.equal(unavailable.success, false);
    assert.match(String(unavailable.error), /NO_ELIGIBLE_ROLE/);

    assert.equal(calls.ctxs.length, 0, "no ACP session may be opened for a refused duty");
    assert.equal(calls.turns.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A3: a broken/absent pack manifest also settles before the session", async () => {
  const dir = tmpDir();
  const pack = writePack(dir, { agents: stewardshipAgents() });
  const calls = { ctxs: [], turns: [] };
  const exec = createStewardDutyExecutor({ openSession: countingOpener({ calls }), env: { STEWARD_DUTY_REPORT_DIR: path.join(dir, "reports") } });
  try {
    const missingPack = await exec.execute({
      id: "missing-pack",
      card: dutyCard("missing-pack", { cwd: dir, pack: path.join(dir, "no-such-pack"), fixtureInput: fixture() }),
    });
    assert.equal(missingPack.success, false);
    assert.match(String(missingPack.error), /MANIFEST_UNREADABLE/);

    // a relative card cwd is an explicit contract error, not a silent resolve
    const relCwd = await exec.execute({
      id: "rel-cwd",
      card: {
        ...dutyCard("rel-cwd", { cwd: dir, pack }),
        input: { duty: "tide-watch", cwd: "relative/dir" },
      },
    });
    assert.equal(relCwd.success, false);
    assert.match(String(relCwd.error), /INVALID_CWD/);

    assert.equal(calls.ctxs.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── A4: one round, two entry points ────────────────────────────────────────

function fakeFacetBin(dir) {
  const bin = path.join(dir, "fake-facet.mjs");
  fs.writeFileSync(bin, [
    "#!/usr/bin/env node",
    "const exit = Number(process.env.FAKE_CHAT_EXIT || 0);",
    "if (exit !== 0) { process.stderr.write('fake facet failure\\n'); process.exit(exit); }",
    "process.stdout.write(String(process.env.FAKE_CHAT_REPLY || '{}') + '\\n');",
  ].join("\n"));
  fs.chmodSync(bin, 0o755);
  return bin;
}

test("A4: runner and the work executor produce the same report for the same fixture", async () => {
  const dir = tmpDir();
  const pack = writePack(dir, { agents: stewardshipAgents() });
  const fixturePath = path.join(dir, "input.json");
  fs.writeFileSync(fixturePath, JSON.stringify(fixture()));
  const runnerOut = path.join(dir, "runner-reports");
  const workOut = path.join(dir, "work-reports");
  try {
    // (1) the real runner CLI, with a stub `facet chat` that answers the duty JSON
    const bin = fakeFacetBin(dir);
    const reply = JSON.stringify({ ok: true, text: JSON.stringify(HEALTHY), elapsedMs: 42, stopReason: "end_turn", harness: "fake" });
    const r = spawnSync(process.execPath, [
      RUNNER, "--duty", "tide-watch", "--fixture", fixturePath,
      "--pack", path.join(pack, "manifest.json"), "--out-dir", runnerOut,
      "--work-dir", path.join(dir, "runner-work"),
    ], { cwd: ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, FACET_BIN: bin, FAKE_CHAT_REPLY: reply } });
    assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
    const runnerReportPath = JSON.parse(String(r.stdout).trim()).report;
    assert.ok(runnerReportPath && fs.existsSync(runnerReportPath));
    const runnerReport = JSON.parse(fs.readFileSync(runnerReportPath, "utf8"));

    // (2) the SAME fixture through the work executor
    const exec = createStewardDutyExecutor({
      openSession: countingOpener({ text: JSON.stringify(HEALTHY) }),
      env: { STEWARD_DUTY_REPORT_DIR: workOut },
    });
    const draft = await exec.execute({
      id: "parity",
      card: dutyCard("parity", { cwd: dir, pack, fixtureInput: fixture() }),
    });
    assert.equal(draft.success, true, draft.error);
    const workReport = JSON.parse(fs.readFileSync(draft.reportPath, "utf8"));

    // same schema / selection / verdict / evidence — one implementation
    assert.equal(workReport.schema, runnerReport.schema);
    assert.equal(workReport.planned.assignee.id, runnerReport.planned.assignee.id);
    assert.equal(workReport.verdict.status, runnerReport.verdict.status);
    assert.deepEqual(workReport.verdict.output.summary, runnerReport.verdict.output.summary);
    assert.deepEqual(workReport.verdict.output.evidence, runnerReport.verdict.output.evidence);
    assert.equal(workReport.inputSource.kind, runnerReport.inputSource.kind, "both read the same fixture");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A fake ACP agent that records the exact `session/new` params and answers a
// duty verdict — so "the pack persona reached the session" is asserted on the
// wire, not on an internal object.
function writeCaptureAgent(dir, capturePath) {
  const file = path.join(dir, "capture-agent.mjs");
  fs.writeFileSync(file, `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const CAP = ${JSON.stringify(capturePath)};
const REPLY = process.env.FAKE_DUTY_REPLY || "{}";
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
  if (msg.method === "session/new") {
    writeFileSync(CAP, JSON.stringify(msg.params || {}));
    return out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-duty-session" } });
  }
  if (msg.method === "session/prompt") {
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: REPLY } } } });
    return out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
  out({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`, { mode: 0o755 });
  return file;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN",
    "FACET_WORK_ACP_SPEC",
    "FACET_MCP_OBLIGATIONS",
    "FACET_MEMORY_TOKEN",
    "FACET_MEMORY_MCP_URL",
    "FACET_LIBRARY_MCP_SCRIPT",
    "YONGYI_TOKEN",
    "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  return { ...env, ...extra };
}

test("A4: the duty session carries the pack persona + mcpServers on session/new (real ACP wire)", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const reports = path.join(dir, "reports");
  const pack = writePack(dir, {
    agents: stewardshipAgents(),
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const agent = writeCaptureAgent(dir, capture);
    const env = cleanEnv({
      FACET_WORK_ACP_SPEC: JSON.stringify({
        command: process.execPath,
        args: [agent],
        env: { FAKE_DUTY_REPLY: JSON.stringify(HEALTHY) },
        harness: "acp",
      }),
      STEWARD_DUTY_REPORT_DIR: reports,
    });
    // No injected seam: this is the real openWorkHarnessSession path.
    const draft = await createStewardDutyExecutor({ env }).execute({
      id: "wire-duty",
      card: dutyCard("wire-duty", { cwd: dir, pack, fixtureInput: fixture() }),
    });

    assert.equal(draft.success, true, draft.error);
    assert.equal(draft.facts.assignee, "planner");

    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.equal(params.cwd, dir);
    assert.match(params._meta?.systemPrompt?.append ?? "", /值守规划岗/, "the resolved role persona rode _meta.systemPrompt.append");
    assert.match(params._meta?.systemPrompt?.append ?? "", /只输出 JSON 判词/);
    const legal = params.mcpServers.filter((row) => row?.name === "legal");
    assert.equal(legal.length, 1, "the pack's MCP row reached session/new");
    assert.equal(legal[0].url, "https://mcp.example/legal");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── pure draft translation ─────────────────────────────────────────────────

test("draftFromRound: unknown and invalid bodies never translate into success", () => {
  const base = { stage: "done", duty: "tide-watch", planned: { assignee: { id: "planner", name: "计划官" } }, assignee: { id: "planner", name: "计划官" }, harness: "fake", report: "/tmp/r.json" };

  const healthy = draftFromRound({ ...base, exitCode: 0, ok: true, status: "healthy", validated: true, output: HEALTHY, errors: [] });
  assert.equal(healthy.success, true);
  assert.equal(healthy.error, undefined);
  assert.equal(healthy.facts.verdictStatus, "healthy");

  const issue = draftFromRound({ ...base, exitCode: 3, ok: true, status: "issue", validated: true, output: ISSUE, errors: [] });
  assert.equal(issue.success, true);
  assert.deepEqual(issue.facts.escalate, ISSUE.escalate);

  const unknown = draftFromRound({ ...base, exitCode: 4, ok: false, status: "unknown", validated: true, output: { ...HEALTHY, status: "unknown" }, errors: [] });
  assert.equal(unknown.success, false);
  assert.match(String(unknown.error), /unknown/);

  const invalid = draftFromRound({ ...base, exitCode: 1, ok: false, status: "invalid", validated: false, output: null, errors: ["ACP turn failed: boom"] });
  assert.equal(invalid.success, false);
  assert.equal(invalid.output, "");
  assert.match(String(invalid.error), /ACP turn failed/);

  const config = draftFromRound({ stage: "resolve", ok: false, duty: "tide-watch", error: { code: "NO_ELIGIBLE_ROLE", message: "no role" } });
  assert.equal(config.success, false);
  assert.match(String(config.error), /NO_ELIGIBLE_ROLE: no role/);
  assert.equal(config.facts.stage, "resolve");
});
