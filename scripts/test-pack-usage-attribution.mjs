// fix-pack-usage-delegated-attribution: delegated / input-request / ruling
// turns carry no live web user on the origin. They used to record
// user_email = NULL, and COUNT(DISTINCT user_email) ignores NULL — so a pack
// used only through delegation read activeUsers = 0 and never entered the
// weekly-active gate. Attribute those turns to the cell owner instead.
//
// Run: node --test scripts/test-pack-usage-attribution.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "pack-usage-attr-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.CELL_MEMORY_OBSERVE_TAP = "0";

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const db = await import("../db.js");
await db.initDb();
const { attachDshEvents } = await import("../server/dsh-events.js");
const { packUsageAggregate } = await import("../server/usage-telemetry.js");
const { deliverAnswerToSession } = await import("../server/routes/input-requests.js");

function finishDelegatedTurn({ user, owner, sid = "delegated-session" } = {}) {
  const turnStateBySession = new Map();
  const ctx = {
    turnStateBySession,
    cellUserEmail: undefined,
    runtimeOwnerEmail: owner ?? null,
    sendToViewers() {},
    broadcastSessions() {},
  };
  attachDshEvents(ctx);
  turnStateBySession.set(sid, {
    isStreaming: true,
    startedAt: Date.now() - 1000,
    error: false,
    origin: { sessionId: sid, user: user ?? null },
  });
  ctx.finishTurn("ok", sid);
}

test("a delegated turn with no web user is attributed to the cell owner", () => {
  finishDelegatedTurn({ owner: "delegated-owner@x.test" });
  const row = db.getDb().prepare("SELECT user_email FROM pack_usage_events WHERE session_id = ?").get("delegated-session");
  assert.equal(row.user_email, "delegated-owner@x.test");
  // The judge: a pack used only through delegation must have activeUsers > 0.
  const agg = packUsageAggregate(7);
  const ownerRow = db.getDb().prepare("SELECT COUNT(DISTINCT user_email) AS n FROM pack_usage_events WHERE session_id = ?").get("delegated-session");
  assert.equal(ownerRow.n, 1);
  assert.ok(agg.rows.some((r) => r.activeUsers > 0), "the delegated attribution reaches the aggregate");
});

test("negative: a live web user is NOT overwritten by the owner fallback", () => {
  finishDelegatedTurn({ user: "web-user@x.test", owner: "cell-owner@x.test", sid: "delegated-web" });
  const row = db.getDb().prepare("SELECT user_email FROM pack_usage_events WHERE session_id = ?").get("delegated-web");
  assert.equal(row.user_email, "web-user@x.test");
});

test("input-request follow-up turn is attributed to the request owner", async () => {
  const now = new Date().toISOString();
  db.getDb()
    .prepare("INSERT INTO chat_sessions (id, title, created_at, updated_at, path, owner) VALUES (?,?,?,?,?,?)")
    .run("ir-session", "IR", now, now, null, "request-owner@x.test");
  const turn = { isStreaming: false, origin: null };
  const prompts = [];
  const ctx = {
    turnStateFor: () => turn,
    isStreamingFor: () => false,
    webTurnSessions: new Set(),
    sendToViewers() {},
    session: { prompt: async (text) => prompts.push(text) },
  };
  deliverAnswerToSession(ctx, {
    id: "req-1",
    sessionId: "ir-session",
    state: "answered",
    ownerEmail: "request-owner@x.test",
    card: { fields: [] },
    values: {},
  });
  assert.equal(turn.origin?.user, "request-owner@x.test");
  assert.equal(prompts.length, 1, "the answer was delivered");
});
