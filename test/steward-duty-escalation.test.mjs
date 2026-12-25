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
  escalationNeeded,
  recordDutyEscalation,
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