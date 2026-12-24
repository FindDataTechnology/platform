// notify-ledger-bridge — a notification is a message before it is a transport.
//
// Every case here runs against a real temp SQLite ledger (the same store code
// the CLI and read API use) plus a fake bus/sink, so nothing touches PG or the
// network. The negative cases are the point: deliver-before-ledger and a
// throwing ledger must both be visible in the assertions.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { configureChannelRuntime } from "./notification-channels/index.js";
import { handleNotify } from "./notify-mcp-tool.js";
import {
  openAgentMessageDb,
  createAgentMessageStore,
  resetAgentMessageDbCache,
} from "./agent-message-store.js";
import {
  NOTIFY_LEDGER_FROM,
  NOTIFY_LEDGER_TO,
  buildNotifyEnvelope,
  notifySummary,
  recordNotifyInLedger,
  resetNotifyLedgerStore,
} from "./notify-ledger-bridge.js";

/** Temp ledger + a quiet channel runtime (no fetch, no webhook, no SMTP). */
function ledgerFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-ledger-"));
  const sqlitePath = path.join(dir, "agent-messages.db");
  const { db } = openAgentMessageDb({ sqlitePath });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  resetRuntime();
  return {
    store,
    rows: () => store.listAll({ limit: 50 }),
    cleanup() {
      resetRuntime();
      resetAgentMessageDbCache();
      resetNotifyLedgerStore();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function resetRuntime(extra = {}) {
  configureChannelRuntime({
    notifyStore: null,
    broadcastWs: null,
    sseClients: null,
    fetchImpl: async () => {
      throw new Error("network is not available in this test");
    },
    env: () => ({}),
    ...extra,
  });
}

function deps(overrides = {}) {
  return {
    bus: createAgentEventBus(),
    sink: createWorkReportSink(),
    source: { kind: "agent", id: "impl-1" },
    ...overrides,
  };
}

// ── pure ────────────────────────────────────────────────────────────────────

test("buildNotifyEnvelope: alert to topic:ops.alerts with delivery+event anchors", () => {
  const env = buildNotifyEnvelope(
    { id: "dlv-1", event: "task.failed", payload: { taskId: "t1", error: "boom", stage: "gate" }, priority: "normal" },
    { eventId: "evt-9", now: 1_700_000_000_000 },
  );
  assert.equal(env.form, "alert");
  assert.deepEqual(env.from, { kind: "agent", id: "notify" });
  assert.equal(`${env.from.kind}:${env.from.id}`, NOTIFY_LEDGER_FROM);
  assert.deepEqual(env.to, { kind: "topic", id: "ops.alerts" });
  assert.equal(`${env.to.kind}:${env.to.id}`, NOTIFY_LEDGER_TO);
  assert.equal(env.title, "[task.failed] boom");
  assert.deepEqual(env.refs, ["delivery:dlv-1", "event:evt-9"]);
  assert.equal(env.dedupeKey, "notify:dlv-1");
  assert.equal(env.createdAt, 1_700_000_000_000);
  // alert carries an ack obligation with a 30-minute default due.
  assert.equal(env.dueAt, 1_700_000_000_000 + 30 * 60_000);
  assert.match(env.body, /"event":"task\.failed"/);
});

test("buildNotifyEnvelope: keeps caller dedupeKey, maps critical→urgent, title falls back to event", () => {
  const env = buildNotifyEnvelope(
    { id: "dlv-2", event: "custom", payload: { customType: "drill" }, priority: "critical", dedupKey: "dg-7" },
    { now: 1 },
  );
  assert.equal(env.dedupeKey, "dg-7");
  assert.equal(env.priority, "urgent");
  assert.equal(env.title, "[custom] drill");
  assert.deepEqual(env.refs, ["delivery:dlv-2"]);
  assert.equal(notifySummary({ event: "agent.stalled", payload: {} }), "agent.stalled");
  assert.throws(() => buildNotifyEnvelope({ event: "custom" }, {}), /message\.id is required/);
});

// ── A1 … A6: handleNotify files the ledger before it fans out ───────────────

test("A1 handleNotify files form=alert / to=topic:ops.alerts with delivery+event refs", async () => {
  const fx = ledgerFixture();
  try {
    const out = await handleNotify(
      { event: "task.failed", payload: { taskId: "t1", error: "gate red", stage: "gate" }, dedupKey: "dg-a1" },
      deps({ channels: ["websocket"], ledgerStore: fx.store }),
    );

    const rows = fx.rows();
    assert.equal(rows.length, 1, "one alert row in the ledger");
    const [row] = rows;
    assert.equal(row.form, "alert");
    assert.equal(`${row.to.kind}:${row.to.id}`, "topic:ops.alerts");
    assert.equal(`${row.from.kind}:${row.from.id}`, "agent:notify");
    assert.match(row.title, /^\[task\.failed\] /);
    assert.match(row.title, /gate red/);
    assert.deepEqual(row.refs, [`delivery:${out.deliveryId}`, `event:${out.eventId}`]);
    assert.equal(row.dedupeKey, "dg-a1");
    assert.equal(row.state, "open");
    assert.deepEqual(out.ledger, {
      ok: true,
      messageId: row.id,
      created: true,
      occurrences: 1,
    });
  } finally {
    fx.cleanup();
  }
});

test("A2 ordering: ledger insert happens BEFORE deliver (deliver-first fails here)", async () => {
  const fx = ledgerFixture();
  const seq = [];
  resetRuntime({
    broadcastWs: () => {
      seq.push("deliver");
      return 1;
    },
  });
  try {
    const store = {
      insert(envelope) {
        seq.push("insert");
        return fx.store.insert(envelope);
      },
    };
    await handleNotify(
      { event: "task.completed", payload: { taskId: "t2", summary: "done" }, priority: "low" },
      deps({ channels: ["websocket"], ledgerStore: store }),
    );
    assert.deepEqual(seq, ["insert", "deliver"]);
    assert.equal(fx.rows().length, 1);
  } finally {
    fx.cleanup();
  }
});

test("A3 channel not configured: no throw, delivery says not_configured, ledger row still exists", async () => {
  const fx = ledgerFixture();
  try {
    // Mattermost retired (retire-mattermost-native-delivery); `email` is a
    // current channel whose transport is not configured in this fixture, so
    // deliver answers skipped/not_configured instead of throwing.
    const out = await handleNotify(
      { event: "task.failed", payload: { taskId: "t3", error: "boom", stage: "gate" } },
      deps({ channels: ["email"], ledgerStore: fx.store }),
    );
    const email = out.delivery.find((r) => r.channelId === "email");
    assert.equal(email.success, false);
    assert.equal(email.error.code, "not_configured");
    assert.equal(out.ledger.ok, true);
    assert.equal(fx.rows().length, 1);
  } finally {
    fx.cleanup();
  }
});

test("A4 broken ledger: deliver still runs, no throw, ledger.ok=false with the error", async () => {
  const fx = ledgerFixture();
  const seq = [];
  resetRuntime({
    broadcastWs: () => {
      seq.push("deliver");
      return 1;
    },
  });
  try {
    const out = await handleNotify(
      { event: "agent.error", payload: { agentId: "a1", error: "kaboom", context: "unit" } },
      deps({
        channels: ["websocket"],
        ledgerStore: {
          insert() {
            throw new Error("ledger down");
          },
        },
      }),
    );
    assert.deepEqual(seq, ["deliver"], "deliver ran even though the ledger threw");
    assert.equal(out.accepted, true);
    assert.equal(out.ledger.ok, false);
    assert.match(out.ledger.error, /ledger down/);
    assert.equal(fx.rows().length, 0);
  } finally {
    fx.cleanup();
  }
});

test("A5 same dedupKey twice: one row, occurrences=2", async () => {
  const fx = ledgerFixture();
  try {
    const args = { event: "task.failed", payload: { taskId: "t5", error: "same", stage: "gate" }, dedupKey: "dg-a5" };
    const first = await handleNotify(args, deps({ channels: ["websocket"], ledgerStore: fx.store }));
    const second = await handleNotify(args, deps({ channels: ["websocket"], ledgerStore: fx.store }));

    const rows = fx.rows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].occurrences, 2);
    assert.equal(first.ledger.created, true);
    assert.equal(second.ledger.created, false, "second notify merged into the open alert");
    assert.equal(second.ledger.messageId, first.ledger.messageId);
  } finally {
    fx.cleanup();
  }
});

test("A6 store unavailable: degrade-open, notify still delivered", async () => {
  resetRuntime({
    broadcastWs: () => 1,
  });
  try {
    const out = await handleNotify(
      { event: "custom", payload: { customType: "drill" } },
      deps({
        channels: ["websocket"],
        ledgerGetStore: () => {
          throw new Error("cannot import agent-message-store");
        },
      }),
    );
    assert.equal(out.accepted, true);
    assert.equal(out.ledger.ok, false);
    assert.match(out.ledger.error, /cannot import agent-message-store/);
    assert.equal(out.delivery[0].success, true);
  } finally {
    resetRuntime();
    resetNotifyLedgerStore();
  }
});

// A7/A8 pin the stronger form of "ledger first": the row is filed before any
// exit is resolved and before the report sink runs, so a crash further down the
// pipeline costs an exit, never the record. Both go red if the ledger write
// moves after the routing check / delivery.

test("A7 unroutable channel set: throws, but the ledger row is already filed", async () => {
  const fx = ledgerFixture();
  try {
    await assert.rejects(
      () => handleNotify(
        { event: "custom", payload: { customType: "typo-channel" } },
        deps({ channels: ["slack"], ledgerStore: fx.store, newId: () => "dlv-a7" }),
      ),
      /no usable channel/,
    );
    const rows = fx.rows();
    assert.equal(rows.length, 1, "a misconfigured exit set must not lose the record");
    const [row] = rows;
    assert.equal(row.form, "alert");
    assert.equal(`${row.to.kind}:${row.to.id}`, "topic:ops.alerts");
    assert.deepEqual(row.refs.slice(0, 1), ["delivery:dlv-a7"]);
    assert.equal(row.dedupeKey, "notify:dlv-a7");
  } finally {
    fx.cleanup();
  }
});

test("A8 report sink crash: throws after delivery, ledger row still there", async () => {
  const fx = ledgerFixture();
  try {
    await assert.rejects(
      () => handleNotify(
        {
          event: "task.completed",
          payload: { taskId: "t8", summary: "done", memoryPagesCreated: ["default/notes/a.md"] },
        },
        deps({
          channels: ["websocket"],
          ledgerStore: fx.store,
          sink: { submit() { throw new Error("report sink down"); } },
        }),
      ),
      /report sink down/,
    );
    const rows = fx.rows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].form, "alert");
  } finally {
    fx.cleanup();
  }
});

test("recordNotifyInLedger never throws and honours the FACET_NOTIFY_LEDGER=0 rollback gate", async () => {
  const off = await recordNotifyInLedger(
    { id: "dlv-9", event: "custom", payload: { customType: "x" } },
    { env: { FACET_NOTIFY_LEDGER: "0" } },
  );
  assert.deepEqual(off, { ok: false, skipped: "disabled" });

  const broken = await recordNotifyInLedger(
    { id: "dlv-10", event: "custom", payload: { customType: "x" } },
    { store: { insert() { throw new Error("nope"); } }, env: {} },
  );
  assert.equal(broken.ok, false);
  assert.match(broken.error, /nope/);
});
