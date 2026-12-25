// Recording minutes end to end over real HTTP:
// platform voice routes + real zhiyu gateway capture-ingest.
//
//   1. POST /api/voice/captures/:id/minutes runs an OpenAI-compatible lane,
//      persists the structured minutes, caches on repeat and regenerates on
//      demand.
//   2. POST /api/voice/captures/:id/zhiyu-room delivers minutes + transcript
//      into a real room (minutes first, fixed recorder seat), is idempotent,
//      supports an edited markdown override, and supports minutes-only retry
//      when the transcript already landed.
//
//   node --test scripts/test-voice-capture-minutes-e2e.mjs

import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, request as httpRequest } from "node:http";
import express from "express";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "minutes-e2e-"));
process.env.DB_PATH = path.join(root, "data.db");
process.env.DSH_HOME = path.join(root, "home");
process.env.LLM_PROVIDERS_STORE = path.join(root, "llm-providers.json");
process.env.PLATFORM_DATA_DIR = path.join(root, "data");
fs.writeFileSync(process.env.LLM_PROVIDERS_STORE, JSON.stringify({ providers: [] }));
// Belt and braces: these tests drive the explicit minutes lane, never the
// deployment's default judge lane.
process.env.VOICE_MINUTES_BASE_URL = "";
process.env.VOICE_MINUTES_MODEL = "";
process.env.VOICE_MINUTES_API_KEY = "";

const SECRET = "minutes-e2e-secret";
const OWNER = "owner@corp.test";
const OTHER = "other@corp.test";
const AS_OWNER = { "x-forwarded-email": OWNER, "x-forwarded-groups": "" };
const AS_OTHER = { "x-forwarded-email": OTHER, "x-forwarded-groups": "" };

const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
const { createVoiceRoute } = await import("../gateway/zhiyu/voice-route.js");
const { registerAuth } = await import("../server/auth.js");
const { cellCredential } = await import("../gateway/cell-credential.js");
const db = await import("../db.js");
const voice = await import("../server/routes/voice.js");
const captureStore = await import("../server/voice-capture.js");
const attribution = await import("../server/speaker-attribution.js");

await db.initDb();
process.env.CELL_USER_EMAIL = OWNER;

const OPEN = [];
after(() => Promise.all(OPEN.map((s) => new Promise((r) => s.close(r)))));

function listen(app) {
  return new Promise((resolve) => {
    const srv = createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      OPEN.push(srv);
      resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` });
    });
  });
}

function call(base, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: Number(new URL(base).port),
        path: p,
        method,
        headers: {
          ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const bufs = [];
        res.on("data", (c) => bufs.push(c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(Buffer.concat(bufs).toString("utf8"));
          } catch {
            /* not json */
          }
          resolve({ status: res.statusCode, body: json });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function platformApp() {
  const ctx = {
    app: express().use(express.json()),
    authMode: "forward_auth",
    authEnabled: true,
    ssoEnabled: false,
    headerTrust: null,
    CLOUD_MODE: true,
    logtoAuth: null,
    broadcasts: [],
    cellId: "cell-minutes",
    chatHistory: { accessSession: () => ({ ok: true }), recordMessage: () => {} },
  };
  ctx.broadcast = (m) => ctx.broadcasts.push(m);
  registerAuth(ctx);
  voice.registerVoiceRoutes(ctx);
  return ctx.app;
}

function makeCapture({ owner = OWNER, text = "我们先确认付款周期从六十天改为三十天，下周五前法务复核合同第三条。", finished = true } = {}) {
  const handle = db.getDb();
  captureStore.ensureVoiceCaptureTables(handle);
  attribution.ensureSpeakerTables(handle);
  const cap = captureStore.createCapture(handle, {
    owner,
    cellId: "cell-minutes",
    title: "合同评审录音",
    speakerMode: "session",
  });
  captureStore.insertChunk(handle, {
    captureId: cap.id,
    seq: 0,
    startMs: 0,
    durationMs: 3000,
    buffer: Buffer.from("a"),
    mime: "audio/m4a",
  });
  captureStore.beginChunk(handle, { captureId: cap.id, seq: 0 });
  captureStore.finishChunk(handle, { captureId: cap.id, seq: 0, ok: true, text, segments: null });
  if (finished) captureStore.finishCapture(handle, { id: cap.id, owner });
  return cap.id;
}

async function boot() {
  // Fake OpenAI-compatible minutes lane. The title changes on every call so a
  // cached answer and a regenerated one are distinguishable.
  const llmCalls = [];
  let generation = 0;
  const llmApp = express();
  llmApp.use(express.json({ limit: "1mb" }));
  llmApp.post("/v1/chat/completions", (req, res) => {
    llmCalls.push({ headers: req.headers, body: req.body });
    generation += 1;
    const title = generation === 1 ? "合同条款评审" : "合同条款评审（修订）";
    res.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              title,
              overview: "团队确认付款周期改为 30 天，法务周五前复核第三条。",
              keyPoints: ["付款周期由 60 天改为 30 天", "法务周五前复核合同第三条"],
              decisions: ["付款周期按 30 天执行"],
              actionItems: [{ task: "复核合同第三条", owner: "法务", due: "周五" }],
              followUps: ["违约金比例是否需要同步调整"],
            }),
          },
        },
      ],
    });
  });
  const llm = await listen(llmApp);
  process.env.VOICE_MINUTES_BASE_URL = `${llm.base}/v1`;
  process.env.VOICE_MINUTES_MODEL = "mock-minutes-model";
  process.env.VOICE_MINUTES_API_KEY = "sk-minutes-mock";

  const gwApp = express();
  gwApp.use(express.json());
  const zhiyu = registerZhiyuRoutes(gwApp, {
    dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "minutes-gw-")),
    resolveUser: () => null,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: process.env,
    secret: SECRET,
    webDist: null,
    callAgent: async () => ({ text: "ok" }),
    settleTurn: async () => {},
    startTimers: false,
    voiceRoute: createVoiceRoute(),
  });
  const gateway = await listen(gwApp);
  process.env.GATEWAY_INTERNAL_URL = gateway.base;
  process.env.CELL_GATEWAY_SECRET = cellCredential(SECRET, "0123456789abcdef");

  const store = zhiyu.store;
  const room = store.roomCreate({ title: "合同评审话题", ownerEmail: OWNER });
  store.memberAdd({ roomId: room.id, kind: "user", ref: OWNER, display: "本人" });

  const platform = await listen(platformApp());
  return { llmCalls, gateway, platform, store, room };
}

const minutesRows = (store, roomId) =>
  store
    .messagesAfter(roomId, 0, { limit: 200 })
    .filter((m) => m.meta?.source === "capture_minutes" || m.meta?.source === "capture");

test("minutes HTTP route: generates, persists, caches, regenerates, and enforces owner/finished gates", async () => {
  const t = await boot();
  try {
    const capId = makeCapture();
    const first = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: { language: "zh-CN" },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.minutes.cached, false);
    assert.equal(first.body.minutes.title, "合同条款评审");
    assert.equal(first.body.minutes.model, "mock-minutes-model");
    assert.match(first.body.minutes.markdown, /^# 合同条款评审/);
    assert.match(first.body.minutes.markdown, /## 待办/);
    assert.match(first.body.minutes.markdown, /复核合同第三条/);
    assert.equal(t.llmCalls.length, 1);
    assert.equal(t.llmCalls[0].body.model, "mock-minutes-model");
    assert.match(t.llmCalls[0].headers.authorization || "", /^Bearer sk-minutes-mock$/);
    const promptText = JSON.stringify(t.llmCalls[0].body.messages);
    assert.match(promptText, /付款周期/, "the real transcript reaches the model");
    assert.match(promptText, /法务复核合同第三条/);

    // Cached read: no second upstream call, answer still complete.
    const cached = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    assert.equal(cached.status, 200, JSON.stringify(cached.body));
    assert.equal(cached.body.minutes.cached, true);
    assert.equal(cached.body.minutes.title, "合同条款评审");
    assert.equal(t.llmCalls.length, 1, "cached request never hits the model");

    // Regenerate bypasses the cache and persists the new answer.
    const regen = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: { regenerate: true },
    });
    assert.equal(regen.status, 200, JSON.stringify(regen.body));
    assert.equal(regen.body.minutes.cached, false);
    assert.equal(regen.body.minutes.title, "合同条款评审（修订）");
    assert.equal(t.llmCalls.length, 2);
    const after = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    assert.equal(after.body.minutes.title, "合同条款评审（修订）", "regenerated answer is the stored one");

    // Owner gate and finished gate.
    const other = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OTHER,
      body: { regenerate: true },
    });
    assert.equal(other.status, 404);
    assert.equal(t.llmCalls.length, 2, "refusals never call the model");

    const liveId = makeCapture({ finished: false });
    const live = await call(t.platform.base, "POST", `/api/voice/captures/${liveId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    assert.equal(live.status, 409);
    assert.equal(live.body.code, "not_finished");
  } finally {
    await t.close?.();
  }
});

test("zhiyu-room end to end: minutes land before the transcript, retry is idempotent, edited override wins", async () => {
  const t = await boot();
  try {
    const capId = makeCapture();
    const generated = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body));

    const sent = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/zhiyu-room`, {
      headers: AS_OWNER,
      body: { roomId: t.room.id, confirm: true },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.messages, 1);
    assert.equal(sent.body.minutesSent, true);
    assert.equal(sent.body.minutes?.duplicate, false);

    let rows = minutesRows(t.store, t.room.id);
    assert.equal(rows.length, 2, "minutes + transcript");
    assert.equal(rows[0].kind, "agent");
    assert.equal(rows[0].content, generated.body.minutes.markdown);
    assert.equal(rows[0].meta?.source, "capture_minutes");
    assert.equal(rows[0].meta?.event, "recording_minutes");
    assert.equal(t.store.memberById(rows[0].senderMemberId)?.ref, "recorder:minutes");
    assert.equal(rows[1].kind, "human");
    assert.match(rows[1].content, /付款周期/);

    // Second click: nothing new appended, no extra upstream minutes call.
    const callsBefore = t.llmCalls.length;
    const again = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/zhiyu-room`, {
      headers: AS_OWNER,
      body: { roomId: t.room.id, confirm: true },
    });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.alreadyInRoom, true);
    assert.equal(again.body.minutesSent, true);
    assert.equal(minutesRows(t.store, t.room.id).length, 2);
    assert.equal(t.llmCalls.length, callsBefore);

    // A second capture sent with an edited markdown overrides the generated text.
    const editedId = makeCapture({ text: "第二条讨论预算上限和交付时间。" });
    await call(t.platform.base, "POST", `/api/voice/captures/${editedId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    const editedMd = "# 预算会（人工修订）\n\n## 要点\n- 预算上限 20 万\n- 交付时间两周";
    const edited = await call(t.platform.base, "POST", `/api/voice/captures/${editedId}/zhiyu-room`, {
      headers: AS_OWNER,
      body: { roomId: t.room.id, confirm: true, minutesMarkdown: editedMd },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.minutesSent, true);
    rows = minutesRows(t.store, t.room.id);
    const editedRow = rows.find((m) => m.meta?.captureId === editedId && m.meta?.event === "recording_minutes");
    assert.equal(editedRow?.content, editedMd, "the edited note is what the room shows");

    // Outsider cannot publish someone else's capture.
    const outsider = await call(t.platform.base, "POST", `/api/voice/captures/${editedId}/zhiyu-room`, {
      headers: AS_OTHER,
      body: { roomId: t.room.id, confirm: true },
    });
    assert.equal(outsider.status, 404);
  } finally {
    await t.close?.();
  }
});

test("transcript first, minutes later: the minutes-only retry appends just the minutes", async () => {
  const t = await boot();
  try {
    const capId = makeCapture({ text: "先把转写送进话题，纪要稍后补上。" });
    const first = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/zhiyu-room`, {
      headers: AS_OWNER,
      body: { roomId: t.room.id, confirm: true },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.messages, 1);
    assert.equal("minutesSent" in first.body, false, "plain transcript payload keeps its old shape");
    assert.equal(minutesRows(t.store, t.room.id).length, 1);

    const generated = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/minutes`, {
      headers: AS_OWNER,
      body: {},
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body));

    const second = await call(t.platform.base, "POST", `/api/voice/captures/${capId}/zhiyu-room`, {
      headers: AS_OWNER,
      body: { roomId: t.room.id, confirm: true },
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.messages, 0, "transcript is not duplicated");
    assert.equal(second.body.transcriptAlreadyInRoom, true);
    assert.equal(second.body.minutesSent, true);
    const rows = minutesRows(t.store, t.room.id);
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((m) => m.meta?.event === "recording_minutes").length, 1);
    assert.equal(rows.filter((m) => m.meta?.source === "capture").length, 1);
  } finally {
    await t.close?.();
  }
});