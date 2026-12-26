// steward-duty-workflow tests (openspec: steward-duty-workflow).
//
// Offline only: telemetry collection runs with injected fs/exec fakes; the
// runner CLI is exercised with a fake `facet` binary (FACET_BIN) so no real
// ACP session, network or account is involved here. The real ACP round is a
// manual verification (scripts/steward-duty-run.mjs --duty tide-watch).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  MEMORY_CONTEXT_HEADING,
  collectTideWatchInput,
  dutyMemoryReport,
  dutyReportFileName,
  injectMemoryContext,
  parseDutyJsonFromText,
  prepareDutyMemory,
  recordRoundMemory,
  runStewardDutyRound,
  runWatchActForDutyRound,
  uniqueReportPath,
  validateDutyOutput,
  watchActActorForRound,
} from "../lib/steward-duty-workflow.js";
import { ACT_POLICY_SCHEMA } from "../lib/steward-watch-act.js";
import { buildDutyPrompt } from "../lib/steward-team-duty.js";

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

function tmpDir(prefix = "steward-duty-wf-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function lastJson(text) {
  // the runner prints one pretty-printed JSON document on stdout
  try { return JSON.parse(String(text).trim()); } catch { return null; }
}

function writeFixture(dir, input) {
  const p = path.join(dir, "input.json");
  fs.writeFileSync(p, JSON.stringify(input));
  return p;
}

// 记忆接线的确定性基线（openspec: steward-team-memory-wiring 1.2）：令牌文件指到
// 一个不存在的路径、共享令牌开关清空。否则本机 ~/.facet/steward-duty/role-tokens.json
// 会让每一轮测试都去连真 fd-memory —— 测试要么绿要么红，不能取决于机器的私钥。
const NO_TOKEN_FILE = path.join(os.tmpdir(), "steward-duty-wf-no-role-tokens.json");
process.env.STEWARD_ROLE_TOKENS_PATH = NO_TOKEN_FILE;
process.env.STEWARD_ALLOW_SHARED_TOKEN = "";
process.env.STEWARD_ESCALATION = "0";

function runRunner(args, env = {}) {
  return spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      STEWARD_ROLE_TOKENS_PATH: NO_TOKEN_FILE,
      STEWARD_ALLOW_SHARED_TOKEN: "",
      STEWARD_ESCALATION: "0",
      FACET_MEMORY_TOKEN: "",
      YONGYI_TOKEN: "",
      YONGYI_TOKEN_DOUBAO: "",
      YONGYI_TOKEN_CLAUDE_CODE: "",
      ...env,
    },
  });
}

// make a fake `facet` binary: prints FAKE_CHAT_REPLY (JSON object) or exits FAKE_CHAT_EXIT
function fakeFacetBin(dir) {
  const bin = path.join(dir, "fake-facet.mjs");
  fs.writeFileSync(bin, [
    "#!/usr/bin/env node",
    "import fs from 'node:fs';",
    "if (process.env.FAKE_CAPTURE_ENV) fs.writeFileSync(process.env.FAKE_CAPTURE_ENV, JSON.stringify({ facetAcpBin: process.env.FACET_ACP_BIN || null, memoryToken: process.env.FACET_MEMORY_TOKEN || null, yongyiDoubao: process.env.YONGYI_TOKEN_DOUBAO || null, argv: process.argv.slice(2) }));",
    "const exit = Number(process.env.FAKE_CHAT_EXIT || 0);",
    "if (exit !== 0) { process.stderr.write('fake facet failure\\n'); process.exit(exit); }",
    "process.stdout.write(String(process.env.FAKE_CHAT_REPLY || '{}') + '\\n');",
  ].join("\n"));
  fs.chmodSync(bin, 0o755);
  return bin;
}

test("parseDutyJsonFromText: plain / fenced / prose-wrapped / non-JSON", () => {
  assert.deepEqual(parseDutyJsonFromText(JSON.stringify(HEALTHY)), { ok: true, value: HEALTHY });
  assert.deepEqual(parseDutyJsonFromText("```json\n" + JSON.stringify(HEALTHY) + "\n```"), { ok: true, value: HEALTHY });
  const prose = parseDutyJsonFromText("值守完成：\n" + JSON.stringify(HEALTHY) + "\n以上。");
  assert.equal(prose.ok, true);
  assert.equal(prose.value.status, "healthy");
  const bad = parseDutyJsonFromText("这不是 JSON");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /no JSON object/);
  assert.equal(parseDutyJsonFromText("").ok, false);
});

test("validateDutyOutput: valid contract passes; missing evidence / bad status / bad escalate fail", () => {
  assert.equal(validateDutyOutput(HEALTHY).ok, true);
  const unknownOk = validateDutyOutput({ ...HEALTHY, status: "unknown", summary: "读不到泵心跳" });
  assert.equal(unknownOk.ok, true, "unknown is a valid status, not a contract error");

  const noEvidence = validateDutyOutput({ ...HEALTHY, evidence: [] });
  assert.equal(noEvidence.ok, false);
  assert.ok(noEvidence.errors.some((e) => e.includes("evidence")));

  const badEvidenceItem = validateDutyOutput({ ...HEALTHY, evidence: [{ command: "x" }] });
  assert.equal(badEvidenceItem.ok, false);

  const badStatus = validateDutyOutput({ ...HEALTHY, status: "green" });
  assert.equal(badStatus.ok, false);

  const badEscalate = validateDutyOutput({ ...HEALTHY, escalate: "steward" });
  assert.equal(badEscalate.ok, false);
  const escalateMissingReason = validateDutyOutput({ ...HEALTHY, status: "issue", escalate: { to: "steward" } });
  assert.equal(escalateMissingReason.ok, false);

  const withIncident = validateDutyOutput({
    ...HEALTHY,
    status: "issue",
    escalate: { to: "steward", incidentKey: "tide-pump-stopped", reason: "泵停摆", options: ["拉起"] },
    needsUserDecision: true,
  });
  assert.equal(withIncident.ok, true, JSON.stringify(withIncident.errors));
  const badIncident = validateDutyOutput({
    ...HEALTHY,
    status: "issue",
    escalate: { to: "steward", incidentKey: "x".repeat(81), reason: "泵停摆" },
    needsUserDecision: true,
  });
  assert.equal(badIncident.ok, false, "over-long incidentKey is a contract error");

  const withActive = validateDutyOutput({
    ...HEALTHY,
    status: "issue",
    activeIncidents: ["tide-host-memory-pressure", "tide-pump-stopped"],
  });
  assert.equal(withActive.ok, true, JSON.stringify(withActive.errors));
  const badActive = validateDutyOutput({ ...HEALTHY, activeIncidents: ["ok", ""] });
  assert.equal(badActive.ok, false, "empty activeIncidents entry is a contract error");
  const badActiveShape = validateDutyOutput({ ...HEALTHY, activeIncidents: "tide-pump-stopped" });
  assert.equal(badActiveShape.ok, false);

  const badChanges = validateDutyOutput({ ...HEALTHY, changes: "none" });
  assert.equal(badChanges.ok, false);

  const badDecision = validateDutyOutput({ ...HEALTHY, needsUserDecision: "no" });
  assert.equal(badDecision.ok, false);

  assert.equal(validateDutyOutput(null).ok, false);
  assert.equal(validateDutyOutput([]).ok, false);
});

test("collectTideWatchInput: parses real-shaped probe outputs and flags red lines", () => {
  const now = 1_798_043_500_000;
  const execLog = [];
  const fakeExec = (file, args) => {
    execLog.push([file, ...args].join(" "));
    if (file === "pgrep" && args.includes("tide-launch")) return { ok: true, code: 0, stdout: "12345\n" };
    if (file === "pgrep" && args.includes("tide-slot-worker")) return { ok: true, code: 0, stdout: "1\n2\n3\n" };
    if (file === "df") return { ok: true, code: 0, stdout: "Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s3s1 239000000 190000000 5242880 97% 1 2 3% /\n" };
    if (file === "sysctl") return { ok: true, code: 0, stdout: "total = 3072.00M  used = 2709.00M  free = 363.00M  (encrypted)\n" };
    if (file === "facet") return { ok: true, code: 0, stdout: JSON.stringify({ ok: true, root: "/x", space: "local", backend: "sqlite", count: 2, tasks: [] }) };
    if (file.endsWith("node") || file.includes("node")) return {
      ok: true, code: 0,
      stdout: "warning line\n" + JSON.stringify({ db: "/x", waves: [
        { waveId: "w1", status: "open", tasks: 3, counts: { queued: 3 }, changes: [{ changeId: "c1" }] },
        { waveId: "w2", status: "closed", tasks: 1, counts: {}, changes: [] },
      ] }),
    };
    return { ok: false, code: 127, stdout: "", error: "unexpected" };
  };
  const input = collectTideWatchInput({
    now,
    home: "/home/tester",
    repoRoot: "/repo",
    env: { TIDE_PG_HOST: "127.0.0.1" },
    nodeBin: "/usr/bin/node",
    readFileSync: () => `${now - 1500}\n`,
    exec: fakeExec,
    loadavg: () => [3.2, 4.1, 5.05],
    hostname: () => "tester-mac",
  });
  assert.equal(input.collectedAt, new Date(now).toISOString());
  assert.equal(input.host, "tester-mac");
  assert.equal(input.pump.heartbeatAgeMs, 1500);
  assert.equal(input.pump.heartbeatFresh, true);
  assert.equal(input.pump.launchAlive, true);
  assert.equal(input.pump.slotWorkers, 3);
  assert.equal(input.disk.ok, true);
  assert.equal(input.disk.availGiB, 5);
  assert.equal(input.disk.usedPercent, 97);
  assert.equal(input.load.load1, 3.2);
  assert.equal(input.swap.ok, true);
  assert.equal(input.swap.usedMiB, 2709);
  assert.equal(input.swap.totalMiB, 3072);
  assert.equal(input.facetWork.ok, true);
  assert.equal(input.facetWork.count, 2);
  assert.equal(input.tide.ok, true);
  assert.equal(input.tide.ledger, "pg");
  assert.equal(input.tide.waves, 2);
  assert.equal(input.tide.openWaves, 1);
  assert.equal(input.tide.open[0].changes[0], "c1");
  assert.deepEqual(input.flags, []);
  assert.ok(execLog.some((c) => c.startsWith("facet work list --json")));
});

test("collectTideWatchInput: stale heartbeat + low disk + failing probes yield honest flags, never a healthy reading", () => {
  const now = 1_798_043_500_000;
  const failingExec = (file) => {
    if (file === "df") return { ok: true, code: 0, stdout: "Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s3s1 228000000 220000000 1572864 92% 1 2 3% /\n" };
    return { ok: false, code: 1, stdout: "", error: `${file} failed` };
  };
  const input = collectTideWatchInput({
    now,
    home: "/home/tester",
    repoRoot: "/repo",
    env: {},
    nodeBin: "/usr/bin/node",
    readFileSync: () => `${now - 16 * 60 * 1000}\n`,
    exec: failingExec,
    loadavg: () => [1, 1, 1],
    hostname: () => "h",
  });
  assert.equal(input.pump.heartbeatAgeMs, 16 * 60 * 1000);
  assert.equal(input.pump.heartbeatFresh, false);
  assert.equal(input.pump.launchAlive, null);
  assert.equal(input.disk.availGiB, 1.5);
  assert.equal(input.swap.ok, false);
  assert.equal(input.facetWork.ok, false);
  assert.equal(input.tide.ok, false);
  assert.ok(input.flags.includes("pump_heartbeat_stale_or_unreadable"));
  assert.ok(input.flags.includes("disk_below_red_line"));
  // missing heartbeat file is also honest (error recorded, not "fresh")
  const missing = collectTideWatchInput({
    now, home: "/home/tester", repoRoot: "/repo", env: {}, nodeBin: "/usr/bin/node",
    readFileSync: () => { throw new Error("ENOENT"); },
    exec: failingExec, loadavg: () => [0, 0, 0], hostname: () => "h",
  });
  assert.equal(missing.pump.heartbeatFresh, false);
  assert.match(missing.pump.error, /pump\.heartbeat/);
});

test("dutyReportFileName: stable stamp + sanitized duty/status", () => {
  const name = dutyReportFileName({ duty: "tide-watch", status: "healthy", now: Date.UTC(2026, 11, 24, 0, 33, 5) });
  assert.match(name, /^\d{8}-\d{6}-tide-watch-healthy\.json$/);
  assert.match(dutyReportFileName({ duty: "a/b", status: "unknown" }), /-a_b-unknown\.json$/);
});

test("runner --plan-only: capability resolution picks planner for tide-watch, degrades by capability, fails honestly", () => {
  const dir = tmpDir();
  const fixture = writeFixture(dir, { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 });

  const ok = runRunner(["--plan-only", "--duty", "tide-watch", "--fixture", fixture, "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  const planned = lastJson(ok.stdout);
  assert.equal(planned.ok, true);
  assert.equal(planned.planned.assignee.id, "planner");
  assert.equal(planned.planned.escalation.role.id, "steward");
  assert.match(planned.prompt, /值守任务/);
  assert.match(planned.prompt, /tide-watch/);
  assert.match(planned.prompt, /输出要求/);

  const degraded = runRunner(["--plan-only", "--duty", "tide-watch", "--fixture", fixture, "--unavailable", "planner", "--json"]);
  assert.equal(degraded.status, 0);
  assert.equal(lastJson(degraded.stdout).planned.assignee.id, "strategist");

  const none = runRunner(["--plan-only", "--duty", "tide-watch", "--fixture", fixture, "--unavailable", "planner,strategist", "--json"]);
  assert.equal(none.status, 2);
  const noneJson = lastJson(none.stdout);
  assert.equal(noneJson.ok, false);
  assert.equal(noneJson.error.code, "NO_ELIGIBLE_ROLE");

  const diagnose = runRunner(["--plan-only", "--duty", "tide-diagnose", "--fixture", fixture, "--json"]);
  assert.equal(diagnose.status, 0);
  assert.equal(lastJson(diagnose.stdout).planned.assignee.id, "strategist");

  const badDuty = runRunner(["--plan-only", "--duty", "nope", "--fixture", fixture, "--json"]);
  assert.equal(badDuty.status, 2);
  assert.equal(lastJson(badDuty.stdout).error.code, "UNKNOWN_DUTY");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("runner with fake facet: exit codes distinguish healthy(0) / issue(3) / unknown(4) / contract or chat failure(1)", () => {
  const dir = tmpDir();
  const fixture = writeFixture(dir, { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 });
  const bin = fakeFacetBin(dir);
  const outDir = path.join(dir, "reports");
  const base = ["--duty", "tide-watch", "--fixture", fixture, "--out-dir", outDir, "--work-dir", path.join(dir, "work")];

  const healthyReply = JSON.stringify({ ok: true, text: JSON.stringify(HEALTHY), elapsedMs: 42, stopReason: "end_turn", harness: "fake" });
  const r0 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: healthyReply });
  assert.equal(r0.status, 0, r0.stderr + r0.stdout);
  const j0 = lastJson(r0.stdout);
  assert.equal(j0.status, "healthy");
  assert.equal(j0.validated, true);
  assert.ok(j0.report && fs.existsSync(j0.report), "healthy report persisted");
  const saved = JSON.parse(fs.readFileSync(j0.report, "utf8"));
  assert.equal(saved.schema, "steward-duty-report/1");
  assert.equal(saved.verdict.status, "healthy");
  assert.equal(saved.planned.assignee.id, "planner");

  // 3 = issue (escalation is a valid verdict, not a crash)
  const issueReply = JSON.stringify({ ok: true, text: "```json\n" + JSON.stringify({
    ...HEALTHY, status: "issue", summary: "泵心跳 16 分钟未更新",
    escalate: { to: "steward", reason: "泵可能停摆", options: ["重启泵", "先查日志"] }, needsUserDecision: true,
  }) + "\n```", elapsedMs: 50, stopReason: "end_turn" });
  const r3 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: issueReply });
  assert.equal(r3.status, 3, r3.stderr + r3.stdout);
  assert.equal(lastJson(r3.stdout).status, "issue");

  // 4 = unknown is NOT a pass: ok=false and exit 4
  const unknownReply = JSON.stringify({ ok: true, text: JSON.stringify({ ...HEALTHY, status: "unknown", summary: "读不到台账" }), elapsedMs: 30, stopReason: "end_turn" });
  const r4 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: unknownReply });
  assert.equal(r4.status, 4, r4.stderr + r4.stdout);
  const j4 = lastJson(r4.stdout);
  assert.equal(j4.status, "unknown");
  assert.equal(j4.ok, false);
  assert.equal(j4.validated, true);

  // 1 = contract broken (evidence empty) → never healthy
  const badReply = JSON.stringify({ ok: true, text: JSON.stringify({ ...HEALTHY, evidence: [] }), elapsedMs: 30, stopReason: "end_turn" });
  const r1 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: badReply });
  assert.equal(r1.status, 1, r1.stderr + r1.stdout);
  const j1 = lastJson(r1.stdout);
  assert.equal(j1.validated, false);
  assert.equal(j1.status, "invalid");
  assert.ok(j1.errors.some((e) => e.includes("evidence")));

  // 1 = non-JSON answer
  const proseReply = JSON.stringify({ ok: true, text: "一切正常，没问题！", elapsedMs: 30, stopReason: "end_turn" });
  const rP = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: proseReply });
  assert.equal(rP.status, 1);
  assert.equal(lastJson(rP.stdout).validated, false);

  // 1 = facet chat itself failed
  const rF = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_EXIT: "9", FAKE_CHAT_REPLY: healthyReply });
  assert.equal(rF.status, 1);
  assert.equal(lastJson(rF.stdout).chatOk, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("runner routes doubao harness through the CDP bridge (FACET_ACP_BIN), unless killed by TIDE_DOUBAO_CDP_BRIDGE=0", () => {
  const dir = tmpDir();
  const fixture = writeFixture(dir, { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 });
  const bin = fakeFacetBin(dir);
  const reply = JSON.stringify({ ok: true, text: JSON.stringify(HEALTHY), elapsedMs: 42, stopReason: "end_turn", harness: "fake" });
  const base = ["--duty", "tide-watch", "--fixture", fixture, "--out-dir", path.join(dir, "reports"), "--work-dir", path.join(dir, "work")];
  const capture = path.join(dir, "captured-env.json");
  const bridge = path.join(ROOT, "scripts", "acp-cdp-bridge.mjs");

  // default --harness doubao → CDP bridge injected into the facet child env
  const r1 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: reply, FAKE_CAPTURE_ENV: capture, TIDE_DOUBAO_CDP_BRIDGE: "" });
  assert.equal(r1.status, 0, r1.stderr + r1.stdout);
  const c1 = JSON.parse(fs.readFileSync(capture, "utf8"));
  assert.equal(c1.facetAcpBin, bridge, "doubao harness must ride the desktop CDP bridge");
  assert.equal(c1.argv[c1.argv.indexOf("--harness") + 1], "doubao");

  // kill switch: TIDE_DOUBAO_CDP_BRIDGE=0 leaves FACET_ACP_BIN unset (native ACP CLI path)
  const r2 = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: reply, FAKE_CAPTURE_ENV: capture, TIDE_DOUBAO_CDP_BRIDGE: "0" });
  assert.equal(r2.status, 0, r2.stderr + r2.stdout);
  assert.equal(JSON.parse(fs.readFileSync(capture, "utf8")).facetAcpBin, null);

  // non-doubao harness untouched
  const r3 = runRunner([...base, "--harness", "claude-acp"], { FACET_BIN: bin, FAKE_CHAT_REPLY: reply, FAKE_CAPTURE_ENV: capture, TIDE_DOUBAO_CDP_BRIDGE: "" });
  assert.equal(r3.status, 0, r3.stderr + r3.stdout);
  assert.equal(JSON.parse(fs.readFileSync(capture, "utf8")).facetAcpBin, null);

  fs.rmSync(dir, { recursive: true, force: true });
});// ── runStewardDutyRound: the ONE round both entry points call ──────────────
// (openspec: facet-work-duty-executor 1.1). The ACP seam is injected, so these
// tests assert the round's own semantics — who is selected, what the prompt
// says, how each answer shape settles, and that a run with no auditable
// artifact is never a success.

const STEWARD_PACK = path.join(ROOT, "packs", "facet-steward-team", "manifest.json");
const stewardManifest = () => JSON.parse(fs.readFileSync(STEWARD_PACK, "utf8"));

function roundFixture() {
  return { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 };
}

// An injected ACP seam: records the ctx it was handed and answers with `text`.
function fakeOpener({ text = JSON.stringify(HEALTHY), stopReason = "end_turn", throws = null, sessionOverrides = null, calls } = {}) {
  return async (ctx) => {
    if (calls) calls.ctxs.push(ctx);
    if (throws) throw throws;
    const session = sessionOverrides ?? {
      async turn(prompt, options) {
        if (calls) calls.turns.push({ prompt, options });
        return { text, stopReason };
      },
    };
    return { session, chat: { ok: true, exitCode: 0, elapsedMs: 7, harness: "fake" } };
  };
}

test("runStewardDutyRound: healthy answer → exit 0, validated, planner selected, report on disk", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "reports");
  const calls = { ctxs: [], turns: [] };
  try {
    const r = await runStewardDutyRound({
      manifest: stewardManifest(),
      fixture: roundFixture(),
      openSession: fakeOpener({ calls }),
      harness: "fake",
      taskId: "duty-task-123",
      workDir: path.join(dir, "work"),
      outDir: out,
      now: Date.parse("2026-12-24T00:33:05+08:00"),
    });
    assert.equal(r.exitCode, 0, JSON.stringify(r.errors));
    assert.equal(r.ok, true);
    assert.equal(r.stage, "done");
    assert.equal(r.status, "healthy");
    assert.equal(r.validated, true);
    assert.equal(r.planned.assignee.id, "planner", "watch comes from the capability holder, not a default role");
    assert.equal(r.escalation.role.id, "steward");

    // The round — not the caller — builds the duty prompt and hands it to the seam.
    assert.equal(calls.ctxs.length, 1);
    assert.match(calls.ctxs[0].prompt, /值守任务/);
    assert.match(calls.ctxs[0].prompt, /tide-watch/);
    assert.equal(calls.ctxs[0].planned.assignee.id, "planner");
    assert.equal(calls.turns.length, 1);
    assert.equal(calls.turns[0].prompt, calls.ctxs[0].prompt, "the seam turns exactly the round's prompt");
    assert.equal(calls.turns[0].options?.taskId, "duty-task-123", "the round passes the task id through to session.turn");

    assert.ok(r.report && fs.existsSync(r.report));
    const saved = JSON.parse(fs.readFileSync(r.report, "utf8"));
    assert.equal(saved.schema, "steward-duty-report/1");
    assert.equal(saved.verdict.status, "healthy");
    assert.equal(saved.planned.assignee.id, "planner");
    assert.equal(saved.chat.ok, true);
    assert.equal(r.inputSource.kind, "fixture");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: issue settles as success (exit 3) with the verdict untouched; unknown is NOT a pass (exit 4)", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "reports");
  const issue = {
    status: "issue",
    summary: "泵心跳 16 分钟未更新",
    evidence: [{ command: "cat ~/.facet/dispatch/pump.heartbeat", result: "age=960000ms" }],
    changes: [],
    escalate: { to: "steward", reason: "泵可能停摆", options: ["重启泵", "先看日志"] },
    needsUserDecision: true,
  };
  try {
    const rIssue = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: "```json\n" + JSON.stringify(issue) + "\n```" }),
      workDir: path.join(dir, "work-issue"), outDir: out,
    });
    assert.equal(rIssue.exitCode, 3);
    assert.equal(rIssue.ok, true, "issue is an execution success");
    assert.equal(rIssue.status, "issue");
    assert.equal(rIssue.output.status, "issue", "never rewritten to healthy");
    assert.deepEqual(rIssue.output.escalate, issue.escalate);

    const unknown = { ...HEALTHY, status: "unknown", summary: "读不到台账" };
    const rUnknown = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify(unknown) }),
      workDir: path.join(dir, "work-unknown"), outDir: out,
    });
    assert.equal(rUnknown.exitCode, 4);
    assert.equal(rUnknown.ok, false, "unknown is never a pass");
    assert.equal(rUnknown.validated, true, "but it is a valid verdict — the report is kept for audit");
    assert.ok(rUnknown.report && fs.existsSync(rUnknown.report));
    const savedUnknown = JSON.parse(fs.readFileSync(rUnknown.report, "utf8"));
    assert.equal(savedUnknown.verdict.status, "unknown", "the report keeps unknown — never rewritten to healthy");
    assert.equal(savedUnknown.verdict.validated, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: contract break / non-JSON / bad stopReason → exit 1, validated:false, no report", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "reports");
  try {
    const broken = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify({ ...HEALTHY, evidence: [] }) }),
      workDir: path.join(dir, "w1"), outDir: out,
    });
    assert.equal(broken.exitCode, 1);
    assert.equal(broken.validated, false);
    assert.equal(broken.report, null, "a contract-breaking answer is not archived as a verdict");
    assert.ok(broken.errors.some((e) => e.includes("evidence")));

    const prose = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: "一切正常，没问题！" }),
      workDir: path.join(dir, "w2"), outDir: out,
    });
    assert.equal(prose.exitCode, 1);
    assert.equal(prose.validated, false);

    const truncated = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify(HEALTHY), stopReason: "max_tokens" }),
      workDir: path.join(dir, "w3"), outDir: out,
    });
    assert.equal(truncated.exitCode, 1);
    assert.equal(truncated.validated, false);
    assert.ok(truncated.errors.some((e) => e.includes("max_tokens")));

    assert.equal(fs.existsSync(out), false, "no report dir is created for failed runs");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: openSession throw / handle without turn / turn throw → exit 1, validated:false", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "reports");
  try {
    const thrown = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ throws: Object.assign(new Error("facet chat failed (exit=9)"), { code: "CHAT_FAILED", chat: { ok: false, exitCode: 9 } }) }),
      workDir: path.join(dir, "w1"), outDir: out,
    });
    assert.equal(thrown.exitCode, 1);
    assert.equal(thrown.validated, false);
    assert.equal(thrown.chatOk, false);
    assert.match(thrown.errors[0], /facet chat failed/);

    const noTurn = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: async () => ({ session: { hello: true } }),
      workDir: path.join(dir, "w2"), outDir: out,
    });
    assert.equal(noTurn.exitCode, 1);
    assert.equal(noTurn.validated, false);
    assert.ok(noTurn.errors.some((e) => e.includes("turn()")));

    const turnThrows = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: async () => ({
        session: { async turn() { throw new Error("ACP transport died"); } },
      }),
      workDir: path.join(dir, "w3"), outDir: out,
    });
    assert.equal(turnThrows.exitCode, 1);
    assert.equal(turnThrows.validated, false);
    assert.match(turnThrows.errors[0], /ACP transport died/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: bare session handle accepted; an unprepared work dir fails structurally (no session opened)", async () => {
  const dir = tmpDir();
  const calls = { ctxs: [], turns: [] };
  const blocker = path.join(dir, "workdir-is-a-file");
  fs.writeFileSync(blocker, "not a directory");
  try {
    // The seam contract: openSession may return a bare session (no {session} wrapper).
    const bare = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: async (ctx) => {
        calls.ctxs.push(ctx);
        return {
          async turn(prompt, options) {
            calls.turns.push({ prompt, options });
            return { text: JSON.stringify(HEALTHY), stopReason: "end_turn" };
          },
        };
      },
      workDir: path.join(dir, "w-bare"), outDir: path.join(dir, "reports"),
    });
    assert.equal(bare.exitCode, 0, JSON.stringify(bare.errors));
    assert.equal(bare.ok, true);
    assert.equal(bare.status, "healthy");
    assert.equal(bare.validated, true);
    assert.equal(calls.turns.length, 1);

    const noDir = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ calls }),
      workDir: blocker, outDir: path.join(dir, "reports"),
    });
    assert.equal(noDir.exitCode, 1, "an unusable work dir is a failed round, not a thrown exception");
    assert.equal(noDir.ok, false);
    assert.equal(noDir.stage, "session");
    assert.equal(noDir.error.code, "WORKDIR_FAILED");
    assert.equal(calls.ctxs.length, 1, "no ACP session is opened when the work dir cannot be prepared");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: a report that cannot be written is a FAILED run (no auditable artifact)", async () => {
  const dir = tmpDir();
  // out-dir points at a FILE → mkdirSync cannot create it.
  const blocked = path.join(dir, "reports-is-a-file");
  fs.writeFileSync(blocked, "not a directory");
  try {
    const r = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener(),
      workDir: path.join(dir, "w1"), outDir: blocked,
    });
    assert.equal(r.validated, true, "the answer itself was a valid verdict");
    assert.equal(r.ok, false, "but the round produced no auditable artifact");
    assert.equal(r.exitCode, 1);
    assert.equal(r.report, null);
    assert.ok(r.errors.some((e) => e.includes("REPORT_WRITE_FAILED")), JSON.stringify(r.errors));

    // --no-write is the explicit opt-out: nothing is written and nothing fails.
    const skipped = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener(), noWrite: true,
      workDir: path.join(dir, "w2"), outDir: blocked,
    });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.exitCode, 0);
    assert.equal(skipped.report, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: unknown duty / no eligible role / --plan-only never open a session", async () => {
  const dir = tmpDir();
  const calls = { ctxs: [], turns: [] };
  try {
    const badDuty = await runStewardDutyRound({
      duty: "nope", manifest: stewardManifest(), fixture: roundFixture(),
      openSession: fakeOpener({ calls }), workDir: path.join(dir, "w1"),
    });
    assert.equal(badDuty.exitCode, 2);
    assert.equal(badDuty.error.code, "UNKNOWN_DUTY");

    const noRole = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), unavailable: ["planner", "strategist"],
      openSession: fakeOpener({ calls }), workDir: path.join(dir, "w2"),
    });
    assert.equal(noRole.exitCode, 2);
    assert.equal(noRole.error.code, "NO_ELIGIBLE_ROLE");

    const planOnly = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), planOnly: true,
      openSession: fakeOpener({ calls }), workDir: path.join(dir, "w3"),
    });
    assert.equal(planOnly.exitCode, 0);
    assert.equal(planOnly.stage, "plan");
    assert.equal(planOnly.planned.assignee.id, "planner");
    assert.equal(planOnly.promptChars, planOnly.prompt.length);

    assert.equal(calls.ctxs.length, 0, "no duty/no role/plan-only must not open an ACP session");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runner and runStewardDutyRound produce the same report for the same fixture (one implementation)", () => {
  const dir = tmpDir();
  const fixture = writeFixture(dir, roundFixture());
  const bin = fakeFacetBin(dir);
  const runnerOut = path.join(dir, "runner-reports");
  try {
    const reply = JSON.stringify({ ok: true, text: JSON.stringify(HEALTHY), elapsedMs: 42, stopReason: "end_turn", harness: "fake" });
    const r = runRunner(
      ["--duty", "tide-watch", "--fixture", fixture, "--out-dir", runnerOut, "--work-dir", path.join(dir, "work")],
      { FACET_BIN: bin, FAKE_CHAT_REPLY: reply },
    );
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const runnerReport = JSON.parse(fs.readFileSync(lastJson(r.stdout).report, "utf8"));

    // Same fixture, same answer, through the shared round directly.
    const roundDir = path.join(dir, "round-reports");
    return runStewardDutyRound({
      manifest: stewardManifest(),
      fixture: roundFixture(),
      harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify(HEALTHY) }),
      workDir: path.join(dir, "work-round"),
      outDir: roundDir,
    }).then((round) => {
      const roundReport = JSON.parse(fs.readFileSync(round.report, "utf8"));
      assert.equal(roundReport.schema, runnerReport.schema);
      assert.equal(roundReport.planned.assignee.id, runnerReport.planned.assignee.id);
      assert.equal(roundReport.verdict.status, runnerReport.verdict.status);
      assert.deepEqual(roundReport.verdict.output.summary, runnerReport.verdict.output.summary);
      assert.deepEqual(roundReport.verdict.output.evidence, runnerReport.verdict.output.evidence);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The report is the round's only auditable artifact (design: 报告落盘失败 = 失败).
// The stamp is second-resolution, so a retry inside the same second maps to the
// SAME file name — it must not erase the round it retries.
test("runStewardDutyRound: same-second rounds keep their own audit reports (no silent overwrite)", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "reports");
  const now = 1766400000000; // one fixed second: both rounds land on the same stamp
  try {
    const first = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify({ ...HEALTHY, summary: "第一轮：泵心跳新鲜" }) }),
      workDir: path.join(dir, "w1"), outDir: out, now,
    });
    const retry = await runStewardDutyRound({
      manifest: stewardManifest(), fixture: roundFixture(), harness: "fake",
      openSession: fakeOpener({ text: JSON.stringify({ ...HEALTHY, summary: "第二轮重试：仍健康" }) }),
      workDir: path.join(dir, "w2"), outDir: out, now,
    });
    assert.equal(first.exitCode, 0);
    assert.equal(retry.exitCode, 0);
    assert.ok(first.report && retry.report, "both rounds persisted a report");
    assert.notEqual(first.report, retry.report, "a same-second retry must not reuse the first round's file");
    assert.ok(fs.existsSync(first.report), "the earlier round's artifact survives the retry");
    assert.equal(JSON.parse(fs.readFileSync(first.report, "utf8")).verdict.output.summary, "第一轮：泵心跳新鲜");
    const files = fs.readdirSync(out).filter((f) => f.endsWith(".json"));
    assert.equal(files.length, 2, `two rounds ⇒ two report files (got ${files.join(", ")})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("uniqueReportPath: a taken name gets -2/-3 …, a free name is untouched", () => {
  const taken = new Set(["/r/x-tide-watch-healthy.json", "/r/x-tide-watch-healthy-2.json"]);
  const exists = (p) => taken.has(p);
  assert.equal(uniqueReportPath("/r/free-tide-watch-healthy.json", { exists }), "/r/free-tide-watch-healthy.json");
  assert.equal(uniqueReportPath("/r/x-tide-watch-healthy.json", { exists }), "/r/x-tide-watch-healthy-3.json",
    "the next free sibling, never an overwrite");
});

// ── 记忆接线（openspec: steward-team-memory-wiring 1.2）──────────────────────
//
// recall 注入 prompt 的位置、env 补丁、报告元数据都是纯结果，这里直接断言；
// runner 的三条降级路径用假 facet 二进制跑完整一轮（不连 fd-memory）。

test("memory: recall block lands after the read-only constraint, before the output contract", () => {
  const prompt = buildDutyPrompt({ duty: "tide-watch", input: { heartbeatAgeMs: 120 } });

  // 没有记忆不产生空标题：prompt 必须字节等价，否则读者会以为「查过了，空白」。
  assert.equal(injectMemoryContext(prompt, ""), prompt);
  assert.equal(injectMemoryContext(prompt, "   \n "), prompt);
  assert.equal(injectMemoryContext("", "- x"), `${MEMORY_CONTEXT_HEADING}\n\n- x`);

  const out = injectMemoryContext(prompt, "- 昨日 issue：磁盘可用降到 1.1GiB（notes/bbbb2222）");
  const readOnly = out.indexOf("默认只读");
  const heading = out.indexOf(MEMORY_CONTEXT_HEADING);
  const contract = out.indexOf("## 输出要求");
  assert.ok(readOnly >= 0 && heading > readOnly && contract > heading, `顺序 只读(${readOnly}) < 记忆(${heading}) < 输出(${contract})`);
  assert.match(out, /- 昨日 issue：磁盘可用降到 1\.1GiB/);
  assert.ok(out.endsWith(prompt.slice(prompt.indexOf("## 输出要求"))), "输出契约原样保留在末尾");
});

test("memory: prepareDutyMemory 三态 —— 关闭 / 无令牌 / 有令牌（令牌进 env，recall 进 prompt）", async () => {
  const prompt = buildDutyPrompt({ duty: "tide-watch", input: {} });

  const disabled = await prepareDutyMemory({
    duty: "tide-watch", role: "planner", prompt, disabled: true,
    env: { STEWARD_ROLE_TOKEN_PLANNER: "tok" },
    fetchImpl: () => { throw new Error("disabled 状态不许发包"); },
  });
  assert.equal(disabled.memory.wired, false);
  assert.equal(disabled.memory.reason, "disabled-by-flag");
  assert.deepEqual(disabled.envPatch, {}, "关闭时 env 一个字节都不动");
  assert.equal(disabled.prompt, prompt);
  assert.equal(disabled.record, null, "关闭时没有写回句柄");

  const noToken = await prepareDutyMemory({
    duty: "tide-watch", role: "planner", prompt, env: {},
    fetchImpl: () => { throw new Error("无令牌不许发包"); },
    home: tmpDir(),
  });
  assert.equal(noToken.memory.wired, false);
  assert.equal(noToken.memory.reason, "no-role-token");
  assert.equal(noToken.memory.role, "planner", "报告仍写明是哪个岗位（缺的是令牌，不是岗位）");
  assert.equal(noToken.prompt, prompt);
  assert.deepEqual(noToken.envPatch, {});
  assert.equal(noToken.record, null);

  // 有令牌 + 注入 client：recall 有界进 prompt，令牌进 env，record 句柄带同一枚令牌
  const calls = [];
  const client = {
    async call(name, args) {
      calls.push({ name, args });
      if (name === "memory_query") {
        return { ok: true, value: { results: [{ path: "notes/q1", title: "昨日 tide-watch issue", snippet: "磁盘 1.1GiB" }], total: 1 } };
      }
      if (name === "memory_recent") {
        return { ok: true, value: { pages: [{ path: "notes/q1", title: "昨日 tide-watch issue", snippet: "磁盘 1.1GiB" }] } };
      }
      return { ok: false, reason: "unexpected-tool" };
    },
  };
  const wired = await prepareDutyMemory({
    duty: "tide-watch", role: "planner", prompt, harness: "doubao",
    env: { STEWARD_ROLE_TOKEN_PLANNER: "tok-planner" },
    client,
    budget: 1200,
  });
  assert.equal(wired.memory.wired, true);
  assert.equal(wired.memory.role, "planner");
  assert.equal(wired.memory.project, "d/facet-steward-team/planner");
  assert.equal(wired.memory.source, "role-env");
  assert.equal(wired.memory.recalled.memories, 1, "两腿同一条页去重后只剩 1");
  assert.ok(wired.memory.contextChars > 0);
  assert.match(wired.prompt, new RegExp(MEMORY_CONTEXT_HEADING));
  assert.match(wired.prompt, /磁盘 1\.1GiB/);
  assert.deepEqual(wired.envPatch, { FACET_MEMORY_TOKEN: "tok-planner", YONGYI_TOKEN_DOUBAO: "tok-planner" });
  assert.deepEqual(wired.record, {
    duty: "tide-watch",
    role: "planner",
    token: "tok-planner",
    url: "http://127.0.0.1:49375/mcp",
    client,
  }, "写回句柄带同一枚令牌与同一个端点");

  // client 抛错同样只降级：wired 仍为 true（身份在），只是没读到东西。
  const throwing = await prepareDutyMemory({
    duty: "tide-watch", role: "planner", prompt,
    env: { STEWARD_ROLE_TOKEN_PLANNER: "tok-planner" },
    client: { async call() { throw new Error("socket hang up"); } },
  });
  assert.equal(throwing.memory.wired, true);
  assert.equal(throwing.memory.recalled.memories, 0);
  assert.ok(throwing.memory.recalled.skipped.some((s) => s.reason === "memory-unreachable"));
  assert.equal(throwing.prompt, prompt, "没有记忆内容就不插空段");
});

test("memory: dutyMemoryReport 只陈述发生过的事（此前 written 恒 false，record 之后才有真值）", async () => {
  const recalled = {
    wired: true, role: "planner", project: "d/facet-steward-team/planner", source: "role-file", reason: null,
    recalled: { memories: 2, knowledge: 0, skipped: [{ source: "fd-knowledge", reason: "no-knowledge-client" }] },
    contextChars: 240,
  };
  const before = dutyMemoryReport({ memory: recalled });
  assert.deepEqual(
    { wired: before.wired, written: before.written, page: before.page, matches: before.recalled.memories },
    { wired: true, written: false, page: null, matches: 2 },
    "还没写，written 就是 false",
  );

  const after = dutyMemoryReport({ memory: recalled, record: { written: true, page: "notes/eeee5555", skipped: [] } });
  assert.equal(after.written, true);
  assert.equal(after.page, "notes/eeee5555");

  // 没有写回句柄（关闭/无令牌）时 recordRoundMemory 不抛，只留原因。
  const off = await recordRoundMemory({ prepared: { memory: { wired: false, reason: "disabled-by-flag" }, record: null }, report: { status: "healthy", validated: true } });
  assert.equal(off.written, false);
  assert.deepEqual(off.skipped, [{ source: "fd-memory", reason: "disabled-by-flag" }]);
});

test("runner memory: --no-memory / 无令牌 / 不可达三条降级路径都不改判词与退出码", () => {
  const dir = tmpDir();
  const fixture = writeFixture(dir, { heartbeatAgeMs: 120, diskFreeGb: 14, diskUsedPercent: 94 });
  const bin = fakeFacetBin(dir);
  const outDir = path.join(dir, "reports");
  const base = ["--duty", "tide-watch", "--fixture", fixture, "--out-dir", outDir, "--work-dir", path.join(dir, "work")];
  const healthyReply = JSON.stringify({ ok: true, text: JSON.stringify(HEALTHY), elapsedMs: 42, stopReason: "end_turn", harness: "fake" });

  // ① --no-memory：显式关闭，报告写明原因
  const off = runRunner([...base, "--no-memory"], { FACET_BIN: bin, FAKE_CHAT_REPLY: healthyReply });
  assert.equal(off.status, 0, off.stderr + off.stdout);
  const offJson = lastJson(off.stdout);
  assert.equal(offJson.memory.wired, false);
  assert.equal(offJson.memory.reason, "disabled-by-flag");
  assert.equal(offJson.memory.written, false);

  // ② 默认开但没有令牌：wired:false + no-role-token，报告照写、判词不变
  const none = runRunner(base, { FACET_BIN: bin, FAKE_CHAT_REPLY: healthyReply });
  assert.equal(none.status, 0, none.stderr + none.stdout);
  const noneJson = lastJson(none.stdout);
  assert.equal(noneJson.memory.wired, false);
  assert.equal(noneJson.memory.reason, "no-role-token");
  assert.equal(noneJson.memory.role, "planner");
  assert.equal(noneJson.memory.written, false);
  const savedReport = JSON.parse(fs.readFileSync(noneJson.report, "utf8"));
  assert.equal(savedReport.memory.reason, "no-role-token", "报告 JSON 里有 memory 元数据");
  assert.equal(savedReport.verdict.status, "healthy");

  // ③ 有令牌但永忆不可达（端口 1 必拒连）：wired:true，读写都 skipped，判词/退出码不变
  const capture = path.join(dir, "captured-env.json");
  const unreachable = runRunner([...base, "--memory-url", "http://127.0.0.1:1/mcp"], {
    FACET_BIN: bin,
    FAKE_CHAT_REPLY: healthyReply,
    FAKE_CAPTURE_ENV: capture,
    STEWARD_ROLE_TOKEN_PLANNER: "tok-planner",
  });
  assert.equal(unreachable.status, 0, unreachable.stderr + unreachable.stdout);
  const uJson = lastJson(unreachable.stdout);
  assert.equal(uJson.memory.wired, true, "身份在：令牌解析成功");
  assert.equal(uJson.memory.role, "planner");
  assert.equal(uJson.status, "healthy", "recall 失败不改判词");
  assert.equal(uJson.memory.written, false, "写回失败不谎报 written");
  // 判事的那一环是子进程 env：acp-obligations 只看它，不看报告里写了什么。
  const childEnv = JSON.parse(fs.readFileSync(capture, "utf8"));
  assert.equal(childEnv.memoryToken, "tok-planner", "FACET_MEMORY_TOKEN 真进了 chat 子进程（义务门据此挂 fd-memory）");
  assert.equal(childEnv.yongyiDoubao, "tok-planner", "harness 专属名也进了子进程");
  // 同一轮里 prompt 真带了有界的记忆段吗？recall 失败时不许出现伪造内容。
  const argvPrompt = childEnv.argv[childEnv.argv.indexOf("--prompt") + 1];
  assert.doesNotMatch(argvPrompt, new RegExp(MEMORY_CONTEXT_HEADING), "recall 全 skipped 时不插空记忆段");
  assert.ok(
    uJson.memory.recalled.skipped.some((s) => s.reason === "memory-unreachable"),
    `recall 降级原因要留痕：${JSON.stringify(uJson.memory.recalled.skipped)}`,
  );
  const uReport = JSON.parse(fs.readFileSync(uJson.report, "utf8"));
  assert.equal(uReport.memory.written, false);
  assert.ok(uReport.memory.skipped.some((s) => s.reason === "memory-unreachable"), "落盘报告里也记着写回失败");

  // ④ --no-memory 时同一枚令牌也不许进子进程 env（关掉就是关掉）
  const offCapture = path.join(dir, "captured-off.json");
  const offWithToken = runRunner([...base, "--no-memory"], {
    FACET_BIN: bin,
    FAKE_CHAT_REPLY: healthyReply,
    FAKE_CAPTURE_ENV: offCapture,
    STEWARD_ROLE_TOKEN_PLANNER: "tok-planner",
  });
  assert.equal(offWithToken.status, 0, offWithToken.stderr + offWithToken.stdout);
  const offChildEnv = JSON.parse(fs.readFileSync(offCapture, "utf8"));
  assert.equal(offChildEnv.memoryToken, null, "--no-memory 不往子进程 env 塞令牌");
  assert.equal(offChildEnv.yongyiDoubao, null);

  fs.rmSync(dir, { recursive: true, force: true });
});
test("runStewardDutyRound: a stalled ACP turn is cut at timeoutMs and cancels/stops the session", async () => {
  const dir = tmpDir();
  const calls = { cancel: 0, stop: 0 };
  try {
    const started = Date.now();
    const r = await runStewardDutyRound({
      manifest: stewardManifest(),
      fixture: roundFixture(),
      harness: "fake",
      timeoutMs: 40,
      noWrite: true,
      workDir: path.join(dir, "work-timeout"),
      outDir: path.join(dir, "reports-timeout"),
      openSession: async () => ({
        session: {
          turn() { return new Promise(() => {}); }, // never settles
          cancel() { calls.cancel += 1; },
          stop() { calls.stop += 1; },
        },
        chat: { ok: true, exitCode: 0, elapsedMs: 1, harness: "fake" },
      }),
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1000, `timeout should fire promptly, took ${elapsed}ms`);
    assert.equal(r.exitCode, 1);
    assert.equal(r.ok, false);
    assert.equal(r.status, "invalid");
    assert.equal(r.chat.error, "TURN_TIMEOUT");
    assert.match(r.errors[0], /timed out after 40ms/);
    assert.equal(calls.cancel, 1);
    assert.equal(calls.stop, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: a stalled openSession is also bounded by the round deadline", async () => {
  const dir = tmpDir();
  try {
    const started = Date.now();
    const r = await runStewardDutyRound({
      manifest: stewardManifest(),
      fixture: roundFixture(),
      harness: "fake",
      timeoutMs: 40,
      noWrite: true,
      workDir: path.join(dir, "work-open-timeout"),
      outDir: path.join(dir, "reports-open-timeout"),
      openSession: () => new Promise(() => {}), // never opens
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1000, `openSession timeout should fire promptly, took ${elapsed}ms`);
    assert.equal(r.exitCode, 1);
    assert.equal(r.status, "invalid");
    assert.equal(r.chat.error, "TURN_TIMEOUT");
    assert.match(r.errors[0], /timed out after 40ms/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── watch.act wiring (openspec: steward-watch-act 1.2) ───────────────────────
const WATCH_SUGGESTED = { type: "tide-requeue", target: "abc123", reason: "pump stalled" };
const WATCH_ISSUE = {
  status: "issue",
  summary: "泵心跳超时",
  evidence: [{ command: "cat pump.heartbeat", result: "age=960000ms" }],
  changes: [],
  escalate: { to: "steward", reason: "泵可能停摆", suggestedAction: WATCH_SUGGESTED },
  needsUserDecision: true,
};

function writeActPolicy(dir, body) {
  const p = path.join(dir, "act-policy.json");
  fs.writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body));
  return p;
}

function execRecorder() {
  const calls = [];
  const exec = (file, argv) => {
    calls.push({ file, argv });
    return { ok: true, exitCode: 0, stdout: "" };
  };
  exec.calls = calls;
  return exec;
}

test("validateDutyOutput: optional escalate.suggestedAction is a contract field, not a hint", () => {
  assert.equal(validateDutyOutput(WATCH_ISSUE).ok, true);
  assert.equal(validateDutyOutput({ ...WATCH_ISSUE, escalate: { to: "steward", reason: "x", suggestedAction: null } }).ok, true);
  for (const bad of ["tide-requeue", [], 7]) {
    const v = validateDutyOutput({ ...WATCH_ISSUE, escalate: { to: "steward", reason: "x", suggestedAction: bad } });
    assert.equal(v.ok, false, `suggestedAction=${JSON.stringify(bad)} must break the contract`);
    assert.ok(v.errors.some((e) => e.includes("escalate.suggestedAction must be null or an object")), v.errors.join("; "));
  }
  for (const key of ["type", "target", "reason"]) {
    const sa = { ...WATCH_SUGGESTED, [key]: "" };
    const v = validateDutyOutput({ ...WATCH_ISSUE, escalate: { to: "steward", reason: "x", suggestedAction: sa } });
    assert.equal(v.ok, false, `bad suggestedAction.${key} must break the contract`);
    assert.ok(v.errors.some((e) => e.includes(`escalate.suggestedAction.${key}`)), `missing error for ${key}: ${v.errors.join("; ")}`);
  }
});

test("watchActActorForRound: the actor is escalate.to resolved against the manifest matrix", () => {
  const manifest = stewardManifest();
  assert.deepEqual(watchActActorForRound({ output: WATCH_ISSUE, manifest }), { id: "steward", capabilities: ["watch.act", "watch.escalate"] });
  assert.deepEqual(
    watchActActorForRound({ output: { ...WATCH_ISSUE, escalate: { to: "planner", reason: "x" } }, manifest }),
    { id: "planner", capabilities: ["watch.observe", "watch.report"] },
  );
  assert.deepEqual(watchActActorForRound({ output: { ...WATCH_ISSUE, escalate: { to: "nobody", reason: "x" } }, manifest }), { id: "nobody", capabilities: [] });
  assert.deepEqual(watchActActorForRound({ output: HEALTHY, manifest }), { id: null, capabilities: [] });
});

test("runWatchActForDutyRound: every gate short of (act+issue+valid contract+suggestion) never reads policy or execs", () => {
  const manifest = stewardManifest();
  const cases = [
    { name: "--act off", args: { act: false, contractOk: true, output: WATCH_ISSUE }, reason: "act-flag-off", enabled: false },
    { name: "contract invalid", args: { act: true, contractOk: false, output: { ...WATCH_ISSUE, evidence: [] } }, reason: "contract-invalid", enabled: true },
    { name: "healthy", args: { act: true, contractOk: true, output: { ...HEALTHY, escalate: { to: "steward", reason: "x", suggestedAction: WATCH_SUGGESTED } } }, reason: "status-healthy", enabled: true },
    { name: "unknown", args: { act: true, contractOk: true, output: { ...WATCH_ISSUE, status: "unknown" } }, reason: "status-unknown", enabled: true },
    { name: "issue without suggestion", args: { act: true, contractOk: true, output: { ...WATCH_ISSUE, escalate: { to: "steward", reason: "x" } } }, reason: "no-suggested-action", enabled: true },
  ];
  for (const c of cases) {
    let policyReads = 0;
    const exec = execRecorder();
    const out = runWatchActForDutyRound({
      ...c.args,
      manifest,
      exec,
      loadPolicy: () => { policyReads += 1; return { mode: "act", allowedActions: ["tide-requeue"], maxActionsPerRound: 1, reason: "policy-loaded" }; },
    });
    assert.equal(out.enabled, c.enabled, `${c.name}: enabled`);
    assert.equal(out.mode, null, `${c.name}: policy mode must stay null when gated`);
    assert.equal(out.reason, c.reason, `${c.name}: gate reason`);
    assert.equal(policyReads, 0, `${c.name}: policy must not be read`);
    assert.equal(exec.calls.length, 0, `${c.name}: exec 0 times`);
    assert.deepEqual(out.decisions, [], `${c.name}: no decisions`);
    assert.deepEqual(out.executed, [], `${c.name}: nothing executed`);
  }
});

test("runWatchActForDutyRound: act + issue + whitelisted action runs exact argv; non-steward/denied stay 0", () => {
  const manifest = stewardManifest();
  const actPolicy = { mode: "act", allowedActions: ["tide-requeue"], maxActionsPerRound: 1, reason: "policy-loaded" };
  const exec = execRecorder();
  const ok = runWatchActForDutyRound({
    output: WATCH_ISSUE,
    contractOk: true,
    act: true,
    manifest,
    exec,
    loadPolicy: () => actPolicy,
  });
  assert.equal(ok.enabled, true);
  assert.equal(ok.mode, "act");
  assert.equal(ok.actor, "steward");
  assert.equal(ok.decisions.length, 1);
  assert.equal(ok.decisions[0].decision, "execute");
  assert.equal(ok.executed.length, 1);
  assert.equal(exec.calls.length, 1);
  assert.equal(exec.calls[0].file, "tide");
  assert.deepEqual(exec.calls[0].argv, ["requeue", "abc123", "--reason", "pump stalled", "--json"]);

  // planner does not hold watch.act -> deny, zero exec
  const execPlanner = execRecorder();
  const deniedActor = runWatchActForDutyRound({
    output: { ...WATCH_ISSUE, escalate: { ...WATCH_ISSUE.escalate, to: "planner" } },
    contractOk: true,
    act: true,
    manifest,
    exec: execPlanner,
    loadPolicy: () => actPolicy,
  });
  assert.notEqual(deniedActor.decisions[0].decision, "execute");
  assert.equal(execPlanner.calls.length, 0);

  // target injection -> deny, zero exec
  const execInject = execRecorder();
  const deniedTarget = runWatchActForDutyRound({
    output: { ...WATCH_ISSUE, escalate: { ...WATCH_ISSUE.escalate, suggestedAction: { ...WATCH_SUGGESTED, target: "abc; rm -rf /" } } },
    contractOk: true,
    act: true,
    manifest,
    exec: execInject,
    loadPolicy: () => actPolicy,
  });
  assert.notEqual(deniedTarget.decisions[0].decision, "execute");
  assert.equal(execInject.calls.length, 0);
});

test("runStewardDutyRound: watch.act defaults off; dry-run lands in report; bad suggestion is contract failure", async () => {
  const dir = tmpDir();
  try {
    const policyPath = writeActPolicy(dir, { schema: ACT_POLICY_SCHEMA, mode: "dry-run", allowedActions: ["tide-requeue"], maxActionsPerRound: 1 });
    const base = {
      manifest: stewardManifest(),
      fixture: roundFixture(),
      harness: "fake",
      noMemory: true,
      consumeInbox: false,
      escalation: false,
      now: Date.parse("2026-12-26T06:10:00+08:00"),
    };
    const off = await runStewardDutyRound({
      ...base,
      openSession: fakeOpener({ text: JSON.stringify(WATCH_ISSUE) }),
      workDir: path.join(dir, "w-off"),
      outDir: path.join(dir, "r-off"),
      actPolicyPath: policyPath,
    });
    assert.equal(off.exitCode, 3, "issue keeps exit 3");
    assert.equal(off.watchAct.enabled, false);
    assert.equal(off.watchAct.reason, "act-flag-off");
    assert.equal(off.watchAct.mode, null);
    assert.deepEqual(off.watchAct.executed, []);
    const savedOff = JSON.parse(fs.readFileSync(off.report, "utf8"));
    assert.equal(savedOff.watchAct.reason, "act-flag-off");

    const on = await runStewardDutyRound({
      ...base,
      openSession: fakeOpener({ text: JSON.stringify(WATCH_ISSUE) }),
      workDir: path.join(dir, "w-on"),
      outDir: path.join(dir, "r-on"),
      act: true,
      actPolicyPath: policyPath,
      now: base.now + 1000,
    });
    assert.equal(on.exitCode, 3, "watch.act never rewrites the verdict");
    assert.equal(on.status, "issue");
    assert.equal(on.watchAct.enabled, true);
    assert.equal(on.watchAct.mode, "dry-run");
    assert.equal(on.watchAct.actor, "steward");
    assert.equal(on.watchAct.decisions.length, 1);
    assert.equal(on.watchAct.decisions[0].decision, "dry-run");
    assert.deepEqual(on.watchAct.decisions[0].argv, ["requeue", "abc123", "--reason", "pump stalled", "--json"]);
    assert.deepEqual(on.watchAct.executed, [], "dry-run must not execute");
    const savedOn = JSON.parse(fs.readFileSync(on.report, "utf8"));
    assert.equal(savedOn.watchAct.mode, "dry-run");
    assert.equal(savedOn.verdict.status, "issue");

    const broken = await runStewardDutyRound({
      ...base,
      openSession: fakeOpener({ text: JSON.stringify({ ...WATCH_ISSUE, escalate: { ...WATCH_ISSUE.escalate, suggestedAction: { type: "tide-requeue", target: "abc123" } } }) }),
      workDir: path.join(dir, "w-bad"),
      outDir: path.join(dir, "r-bad"),
      act: true,
      actPolicyPath: policyPath,
      now: base.now + 2000,
    });
    assert.equal(broken.exitCode, 1, "malformed suggestedAction is a contract failure");
    assert.equal(broken.validated, false);
    assert.equal(broken.status, "invalid");
    assert.equal(broken.report, null, "contract failures write no report");
    assert.equal(broken.watchAct.reason, "contract-invalid");
    assert.deepEqual(broken.watchAct.executed, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
