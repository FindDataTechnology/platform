// capture-ingest minutes block: one AI-minutes message per capture, posted
// before the transcript under a fixed recorder seat, idempotent on retry, and
// refused without touching the room when malformed.
//
//   node --test scripts/test-capture-ingest-minutes.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { cellCredential } from "../gateway/cell-credential.js";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import { createVoiceRoute } from "../gateway/zhiyu/voice-route.js";

const SECRET = "minutes-ingest-secret";
const CELL_ID = "0123456789abcdef";
const TOKEN = cellCredential(SECRET, CELL_ID);
const HEADER = "x-cloud-gateway-secret";
const OWNER = "owner@x";

async function boot() {
  const app = express();
  app.use(express.json());
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: `/tmp/zym-minutes-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    resolveUser: () => null,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    secret: SECRET,
    webDist: null,
    callAgent: async () => ({ text: "（答复）" }),
    settleTurn: null,
    startTimers: false,
    voiceRoute: createVoiceRoute(),
  });
  const srv = createServer(app);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const store = zhiyu.store;
  const room = store.roomCreate({ title: "录音话题", ownerEmail: OWNER });
  store.memberAdd({ roomId: room.id, kind: "user", ref: OWNER, display: "本人" });
  const post = async (body, actor = OWNER) => {
    const r = await fetch(`${base}/api/zhiyu/capture-ingest/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", [HEADER]: TOKEN, "x-actor-email": actor },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { store, room, post, close: () => new Promise((r) => srv.close(r)) };
}

const msg = () => ({
  content: "付款周期从 60 天改为 30 天",
  memberRef: OWNER,
  capture: { streamId: "cap_1#seat", mode: "per_stream", seatOwnerMemberId: OWNER },
});

test("minutes lands first under the recorder seat, then the transcript; retry does not duplicate", async () => {
  const t = await boot();
  try {
    const minutes = { title: "合同评审", markdown: "# 合同评审\n\n**概要** 确定付款周期。\n\n## 待办\n- [ ] 法务复核" };
    const first = await t.post({ captureId: "cap_1", title: "合同评审", minutes, messages: [msg()] });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.delivered.length, 1);
    assert.equal(first.body.minutes?.duplicate, false);
    // The router may solicit a reply from a seat it knows about; only the rows
    // this ingest wrote are under test here.
    const ours = (list) =>
      list.filter((m) => m.meta?.source === "capture_minutes" || m.meta?.source === "capture");
    const rows = ours(t.store.messagesAfter(t.room.id, 0, { limit: 50 }));
    assert.equal(rows.length, 2, "minutes + one transcript message");
    assert.equal(rows[0].kind, "agent");
    assert.equal(rows[0].content, minutes.markdown);
    assert.equal(rows[0].meta?.source, "capture_minutes");
    assert.equal(rows[0].meta?.event, "recording_minutes");
    assert.equal(rows[0].meta?.captureId, "cap_1");
    const seat = t.store.memberById(rows[0].senderMemberId);
    assert.equal(seat?.ref, "recorder:minutes");
    assert.equal(rows[1].kind, "human");
    assert.equal(rows[1].content, "付款周期从 60 天改为 30 天");

    // Minutes-only retry (the transcript already landed in the topic): exactly
    // one message added, and the duplicate flag tells the caller so.
    const again = await t.post({ captureId: "cap_1", minutes, messages: [] });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.minutes?.duplicate, true);
    const after = ours(t.store.messagesAfter(t.room.id, 0, { limit: 50 }));
    assert.equal(after.length, 2, "no second minutes message");
    assert.equal(after.filter((m) => m.meta?.event === "recording_minutes").length, 1);
  } finally {
    await t.close();
  }
});

test("transcript-only payload is unchanged: no minutes key, no recorder seat", async () => {
  const t = await boot();
  try {
    const out = await t.post({ captureId: "cap_2", messages: [msg()] });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal("minutes" in out.body, false);
    const rows = t.store.messagesAfter(t.room.id, 0, { limit: 50 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "human");
    assert.equal(Boolean(t.store.memberFor(t.room.id, "agent", "recorder:minutes")), false);
  } finally {
    await t.close();
  }
});

test("malformed minutes are refused before any write, and not-a-member is still 403", async () => {
  const t = await boot();
  try {
    const cases = [
      [{ captureId: "cap_3", minutes: { markdown: "  " } }, 400, "bad_minutes"],
      [{ captureId: "cap_3", minutes: "not an object" }, 400, "bad_minutes"],
      [{ minutes: { markdown: "# ok" } }, 400, "capture_id_required"],
      [{ captureId: "cap_3", minutes: { markdown: "x".repeat(32_001) } }, 400, "minutes_too_long"],
      [{ captureId: "cap_3" }, 400, null],
    ];
    for (const [body, status, code] of cases) {
      const out = await t.post(body);
      assert.equal(out.status, status, JSON.stringify(body).slice(0, 80));
      if (code) assert.equal(out.body.code, code);
    }
    const outsider = await t.post({ captureId: "cap_3", minutes: { markdown: "# x" } }, "stranger@x");
    assert.equal(outsider.status, 403);
    assert.equal(t.store.messagesAfter(t.room.id, 0, { limit: 50 }).length, 0, "no refusal wrote a row");
  } finally {
    await t.close();
  }
});
