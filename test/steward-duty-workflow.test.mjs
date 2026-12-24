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