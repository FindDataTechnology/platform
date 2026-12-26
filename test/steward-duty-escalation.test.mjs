// ── steward-duty escalation delivery tests ───────────────────────────────────
//
// opsen: steward-duty-workflow escalation loop — a validated duty verdict with
// escalate / needsUserDecision must reach the steward inbox (the one shared
// agent_messages ledger), dedupe repeats, and never change the verdict itself.
//
// Run: node --test test/steward-duty-escalation.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  STEWARD_TEAM_STEWARD_ADDRESS,
  buildDutyEscalationEnvelope,
  escalationIncidentKey,
  escalationNeeded,
  recordDutyEscalation,
  resolveDutyEscalationsOnHealthy,
  listDutyEscalations,
  dutyEscalationIncidentKey,
} from "../lib/steward-duty-escalation.js";
import { openAgentMessageDb, createAgentMessageStore, resetAgentMessageDbCache } from "../lib/agent-message-store.js";
import { formatAddress } from "../lib/agent-message.js";
import { runStewardDutyRound } from "../lib/steward-duty-workflow.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK = JSON.parse(fs.readFileSync(path.join(ROOT, "packs/facet-steward-team/manifest.json"), "utf8"));

const ISSUE = {
  status: "issue",
  summary: "磁盘可用 2.4GiB，低于阈值 5GiB",
  evidence: [{ command: "df -h /", result: "Avail 2.4GiB" }],
  changes: [],
  escalate: { to: "steward", reason: "磁盘余量不足，需要决定是否立刻清理", options: ["立刻清理", "等到下次窗口"] },
  needsUserDecision: true,
};

function tmpDir(prefix = "steward-escalation-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sqliteStore(dir) {
  const sqlitePath = path.join(dir, "agent-messages.db");
  const handle = openAgentMessageDb({ sqlitePath });
  const store = createAgentMessageStore(handle.db);
  return { store, sqlitePath };
}

test("escalationNeeded: only escalate / needsUserDecision verdicts are delivered", () => {
  assert.equal(escalationNeeded(ISSUE), true);
  assert.equal(escalationNeeded({ ...ISSUE, escalate: null, needsUserDecision: true }), true);
  assert.equal(escalationNeeded({ ...ISSUE, escalate: null, needsUserDecision: false }), false);
  assert.equal(escalationNeeded(null), false);
});

test("buildDutyEscalationEnvelope: stable shape, alert obligation, deterministic dedupe", () => {
  const a = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: ISSUE,
    assignee: "planner",
    reportPath: "/tmp/report.json",
    taskId: "task-1",
    now: 1_800_000_000_000,
  });
  const e = a.envelope;
  assert.equal(formatAddress(e.from), "agent:facet-steward-team/planner");
  assert.equal(formatAddress(e.to), STEWARD_TEAM_STEWARD_ADDRESS);
  assert.equal(e.form, "alert");
  assert.equal(e.priority, "high");
  assert.match(e.title, /值守升级：tide-watch（issue）/);
  assert.ok(e.refs.includes("duty:tide-watch"));
  assert.ok(e.refs.includes("report:/tmp/report.json"));
  assert.ok(e.refs.includes("task:task-1"));
  assert.ok(e.dedupeKey.startsWith("steward-duty:tide-watch:fp_"));

  const same = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: ISSUE,
    assignee: "planner",
    reportPath: "/tmp/other-report.json",
    taskId: "task-2",
    now: 1_900_000_000_000,
  });
  assert.equal(same.envelope.dedupeKey, e.dedupeKey, "same question+options collapse to one dedupe key");

  const different = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: { ...ISSUE, escalate: { ...ISSUE.escalate, reason: "新问题：泵心跳停了" } },
  });
  assert.notEqual(different.envelope.dedupeKey, e.dedupeKey);
});

test("incidentKey: same unresolved incident merges across drifting wording and options", () => {
  const withIncident = (reason, options, incidentKey = "tide-pump-stopped") => ({
    ...ISSUE,
    summary: `${reason}（本轮快照：age=27.9h, working=0）`,
    escalate: { to: "steward", incidentKey, reason, options },
  });
  const first = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: withIncident("Tide 泵停摆约 27.3 小时，dispatch 未加载", ["拉起泵", "继续观察"]),
  });
  const second = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: withIncident("Tide 泵已停摆约 27.9 小时（17/18 dead），plist 未 bootstrap", ["立即 bootstrap", "先诊断"]),
  });
  assert.equal(escalationIncidentKey(withIncident("x", [])), "tide-pump-stopped");
  assert.equal(second.envelope.dedupeKey, first.envelope.dedupeKey, "stable incidentKey dominates drifting text");
  assert.ok(first.envelope.refs.includes("incident:tide-pump-stopped"));
  assert.match(first.envelope.body, /incident: tide-pump-stopped/);
  assert.equal(first.summary.incidentKey, "tide-pump-stopped");

  const other = buildDutyEscalationEnvelope({
    duty: "tide-watch",
    output: withIncident("磁盘只剩 1 GiB", ["清理"], "disk-low"),
  });
  assert.notEqual(other.envelope.dedupeKey, first.envelope.dedupeKey, "different incidentKey stays separate");
});

test("healthy round auto-resolves this duty's open alerts only", () => {
  const dir = tmpDir();
  try {
    const { store } = sqliteStore(dir);
    const incident = { ...ISSUE, escalate: { ...ISSUE.escalate, incidentKey: "tide-pump-stopped" } };
    const first = recordDutyEscalation({
      duty: "tide-watch", output: incident, reportPath: "/tmp/r1.json", now: 1_800_000_000_000, store,
    });
    const repeat = recordDutyEscalation({
      duty: "tide-watch",
      output: { ...ISSUE, summary: "age=28.1h 变了措辞", escalate: { ...incident.escalate, reason: "泵仍停摆 28.1h，dispatch 未加载" } },
      reportPath: "/tmp/r2.json",
      now: 1_800_000_100_000,
      store,
    });
    assert.equal(repeat.id, first.id, "same incidentKey merges into one open alert");
    assert.equal(repeat.occurrences, 2);

    // A second duty's alert must survive this duty's healthy round.
    const otherDuty = recordDutyEscalation({
      duty: "disk-watch", output: ISSUE, reportPath: "/tmp/d1.json", now: 1_800_000_200_000, store,
    });
    assert.notEqual(otherDuty.id, first.id);

    const resolved = resolveDutyEscalationsOnHealthy({
      duty: "tide-watch",
      output: { status: "healthy", summary: "泵已恢复", evidence: [{ command: "probe", result: "fresh" }], changes: [], escalate: null, needsUserDecision: false },
      now: 1_800_000_300_000,
      store,
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.resolved, 1);
    assert.deepEqual(resolved.ids, [first.id]);
    assert.equal(store.getById(first.id).state, "resolved");
    assert.equal(store.getById(first.id).resolvedBy, STEWARD_TEAM_STEWARD_ADDRESS);
    assert.equal(store.getById(otherDuty.id).state, "open", "other duty alert untouched");

    const notHealthy = resolveDutyEscalationsOnHealthy({ duty: "tide-watch", output: ISSUE, store });
    assert.equal(notHealthy.resolved, 0);
    assert.equal(notHealthy.skipped, "not-healthy");

    const healthyWithEscalation = resolveDutyEscalationsOnHealthy({
      duty: "tide-watch",
      output: { ...ISSUE, status: "healthy" },
      store,
    });
    assert.equal(healthyWithEscalation.resolved, 0);
    assert.equal(healthyWithEscalation.skipped, "escalation-requested");
  } finally {
    resetAgentMessageDbCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("activeIncidents: a still-issue round closes only escalations whose incident is no longer active", () => {
  const dir = tmpDir();
  try {
    const { store } = sqliteStore(dir);
    const memory = recordDutyEscalation({
      duty: "tide-watch",
      output: { ...ISSUE, escalate: { to: "steward", incidentKey: "tide-host-memory-pressure", reason: "内存低" } },
      now: 1_800_000_000_000,
      store,
    });
    const board = recordDutyEscalation({
      duty: "tide-watch",
      output: { ...ISSUE, escalate: { to: "steward", incidentKey: "tide-board-probe-timeout", reason: "board-probe 超时" } },
      now: 1_800_000_100_000,
      store,
    });
    const listed = listDutyEscalations({ duty: "tide-watch", store });
    assert.equal(listed.length, 2);
    assert.equal(dutyEscalationIncidentKey(listed.find((m) => m.id === memory.id)), "tide-host-memory-pressure");
    assert.equal(dutyEscalationIncidentKey(listed.find((m) => m.id === board.id)), "tide-board-probe-timeout");

    const reconciled = resolveDutyEscalationsOnHealthy({
      duty: "tide-watch",
      output: {
        ...ISSUE,
        activeIncidents: ["tide-host-memory-pressure"],
        escalate: { to: "steward", incidentKey: "tide-host-memory-pressure", reason: "内存仍低" },
      },
      now: 1_800_000_200_000,
      store,
    });
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.resolved, 1);
    assert.deepEqual(reconciled.ids, [board.id], "resolved board-probe, kept still-active memory alert");
    assert.equal(store.getById(memory.id).state, "open");
    assert.equal(store.getById(board.id).state, "resolved");

    const legacy = resolveDutyEscalationsOnHealthy({ duty: "tide-watch", output: ISSUE, store });
    assert.equal(legacy.resolved, 0);
    assert.equal(legacy.skipped, "not-healthy");
  } finally {
    resetAgentMessageDbCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recordDutyEscalation: queues into agent_messages, dedupes unresolved repeats, degrades when no store", () => {
  const dir = tmpDir();
  try {
    const { store } = sqliteStore(dir);
    const first = recordDutyEscalation({
      duty: "tide-watch",
      output: ISSUE,
      assignee: "planner",
      reportPath: "/tmp/r1.json",
      env: { STEWARD_ESCALATION: "1" },
      now: 1_800_000_000_000,
      store,
    });
    assert.equal(first.ok, true);
    assert.equal(first.queued, true);
    assert.equal(first.created, true);
    assert.equal(first.merged, false);
    assert.equal(first.to, STEWARD_TEAM_STEWARD_ADDRESS);

    const again = recordDutyEscalation({
      duty: "tide-watch",
      output: ISSUE,
      assignee: "planner",
      reportPath: "/tmp/r2.json",
      env: { STEWARD_ESCALATION: "1" },
      now: 1_800_000_100_000,
      store,
    });
    assert.equal(again.queued, true);
    assert.equal(again.created, false);
    assert.equal(again.merged, true);
    assert.equal(again.occurrences, 2);
    assert.equal(again.id, first.id, "same open issue → same inbox item, occurrences++");

    const rows = store.listAll({});
    assert.equal(rows.length, 1);
    assert.equal(rows[0].form, "alert");
    assert.equal(rows[0].state, "open");
    assert.equal(formatAddress(rows[0].to), STEWARD_TEAM_STEWARD_ADDRESS);
    assert.equal(formatAddress(rows[0].from), "agent:facet-steward-team/planner");
    assert.match(rows[0].body, /needsUserDecision: true/);
    assert.match(rows[0].body, /A\. 立刻清理/);

    const skipped = recordDutyEscalation({
      duty: "tide-watch",
      output: ISSUE,
      env: {},
      store: null,
    });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.queued, false);
    assert.equal(skipped.skipped, "no-message-store");

    const notNeeded = recordDutyEscalation({
      duty: "tide-watch",
      output: { ...ISSUE, escalate: null, needsUserDecision: false },
      env: {},
      store,
    });
    assert.equal(notNeeded.queued, false);
    assert.equal(notNeeded.skipped, "no-escalation-requested");
  } finally {
    resetAgentMessageDbCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runStewardDutyRound: issue verdict delivers escalation and writes it into the report", async () => {
  const dir = tmpDir();
  process.env.STEWARD_ROLE_TOKENS_PATH = path.join(dir, "no-role-tokens.json");
  try {
    const { store } = sqliteStore(dir);
    const outDir = path.join(dir, "reports");
    const workDir = path.join(dir, "work");
    fs.mkdirSync(workDir, { recursive: true });
    const openSession = async () => ({
      session: {
        async turn() {
          return { text: JSON.stringify(ISSUE), stopReason: "end_turn" };
        },
      },
    });
    const result = await runStewardDutyRound({
      duty: "tide-watch",
      manifest: PACK,
      openSession,
      workDir,
      outDir,
      noMemory: true,
      consumeInbox: false,
      escalationStore: store,
      env: { STEWARD_ESCALATION: "1" },
      now: 1_800_000_000_000,
    });
    assert.equal(result.exitCode, 3);
    assert.equal(result.ok, true);
    assert.equal(result.status, "issue");
    assert.equal(result.escalationDelivery.queued, true);
    assert.equal(result.escalationDelivery.created, true);
    const onDisk = JSON.parse(fs.readFileSync(result.report, "utf8"));
    assert.equal(onDisk.escalationDelivery.queued, true);
    assert.equal(onDisk.escalationDelivery.to, STEWARD_TEAM_STEWARD_ADDRESS);
    const inbox = store.listAll({});
    assert.equal(inbox.length, 1);
    assert.ok(inbox[0].body.includes(result.report), "inbox body points at the persisted report");
  } finally {
    resetAgentMessageDbCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("runStewardDutyRound: healthy round auto-resolves the duty's open alert and records it", async () => {
  const dir = tmpDir();
  process.env.STEWARD_ROLE_TOKENS_PATH = path.join(dir, "no-role-tokens.json");
  try {
    const { store } = sqliteStore(dir);
    const queued = recordDutyEscalation({
      duty: "tide-watch",
      output: { ...ISSUE, escalate: { ...ISSUE.escalate, incidentKey: "disk-low" } },
      reportPath: "/tmp/earlier-report.json",
      now: 1_800_000_000_000,
      store,
    });
    assert.equal(queued.created, true);
    const healthy = {
      status: "healthy",
      summary: "磁盘余量恢复正常，18 槽位存活",
      evidence: [{ command: "df -h /", result: "Avail 12GiB" }],
      changes: [],
      escalate: null,
      needsUserDecision: false,
    };
    const outDir = path.join(dir, "reports");
    const workDir = path.join(dir, "work");
    fs.mkdirSync(workDir, { recursive: true });
    const result = await runStewardDutyRound({
      duty: "tide-watch",
      manifest: PACK,
      openSession: async () => ({
        session: { async turn() { return { text: JSON.stringify(healthy), stopReason: "end_turn" }; } },
      }),
      workDir,
      outDir,
      noMemory: true,
      consumeInbox: false,
      escalationStore: store,
      env: { STEWARD_ESCALATION: "1" },
      now: 1_800_000_060_000,
    });
    assert.equal(result.status, "healthy");
    assert.equal(result.escalationResolution.ok, true);
    assert.equal(result.escalationResolution.resolved, 1);
    const onDisk = JSON.parse(fs.readFileSync(result.report, "utf8"));
    assert.equal(onDisk.escalationResolution.resolved, 1);
    assert.equal(store.getById(queued.id).state, "resolved");
  } finally {
    resetAgentMessageDbCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
