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
  collectTideWatchInput,
  dutyReportFileName,
  parseDutyJsonFromText,
  runStewardDutyRound,
  uniqueReportPath,
  validateDutyOutput,
} from "../lib/steward-duty-workflow.js";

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

function runRunner(args, env = {}) {
  return spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
}

// make a fake `facet` binary: prints FAKE_CHAT_REPLY (JSON object) or exits FAKE_CHAT_EXIT
function fakeFacetBin(dir) {
  const bin = path.join(dir, "fake-facet.mjs");
  fs.writeFileSync(bin, [
    "#!/usr/bin/env node",
    "import fs from 'node:fs';",
    "if (process.env.FAKE_CAPTURE_ENV) fs.writeFileSync(process.env.FAKE_CAPTURE_ENV, JSON.stringify({ facetAcpBin: process.env.FACET_ACP_BIN || null, argv: process.argv.slice(2) }));",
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
    if (file === "curl") return { ok: true, code: 0, stdout: JSON.stringify({ ok: true, schema: "tide-runtime/v1", observedAt: now, ageMs: 2000, stale: false, degraded: false, summary: { working: 2, preparing: 1, liveSessions: 2 } }) };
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
  assert.equal(input.runtime.ok, true);
  assert.equal(input.runtime.schema, "tide-runtime/v1");
  assert.equal(input.runtime.summary.working, 2);
  assert.equal(input.runtime.summary.preparing, 1);
  assert.deepEqual(input.flags, []);
  assert.ok(execLog.some((c) => c.startsWith("facet work list --json")));
  assert.ok(execLog.some((c) => c.startsWith("curl -sS -m 10 http://127.0.0.1:3155/api/tide/runtime?view=summary")));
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
});
// ── runStewardDutyRound: the ONE round both entry points call ──────────────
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
