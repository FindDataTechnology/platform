// Voice/meeting: the avatar listens in and answers when called by name
// (openspec: serious-social-voice-meeting-evidence).
//
// Run: node --test scripts/test-zhiyu-voice-meeting.mjs
//
// Story us-zhiyu-voice-meeting / acc-zhiyu-voice-1:
//   Given 一场进行中的语音/会议；When 场主点名分身；
//   Then 分身在该场开口回应，且回应可回流到会话文字记录。
//
// 真跑路径（registerZhiyuRoutes + meeting-agent-routes + 假语音通道 loopback HTTP）：
//   1. 房间 + 两个分身席位（facade，onBehalfOf=场主）+ 会议 open + 场主 join；
//   2. POST /api/zhiyu/meetings/:id/utterance（音频 → 词元通道 STT → room message，
//      per_stream 证据）落进房间；
//   3. room-router 按 @名字 点名命中分身并只唤醒被点名的那个（别的席位不抢话）；
//   4. 分身回应以 kind=agent + replyToSeq 回写进同一会话文字记录；
//   5. 会议 worker 轮询 GET /api/zhiyu/meetings/:id/to-say 拿到该回应 →
//      POST /api/zhiyu/meetings/:id/speak 用目录音色合成 WAV（分身在该场开口）。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import express from "express";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-voice-meeting-"));
// owner-groups.js resolves its snapshot from PLATFORM_DATA_DIR, else the repo.
process.env.PLATFORM_DATA_DIR = path.join(root, "data");

const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
const { cellCredential } = await import("../gateway/cell-credential.js");

const SECRET = "voice-meeting-gw-secret";
const CELL = "0123456789abcdef";
const TOKEN = cellCredential(SECRET, CELL);
const OWNER = "host@voice.test";
const AVATAR = { ref: "voice-test:avatar", display: "我的分身", onBehalfOf: OWNER };
const BYSTANDER = { ref: "voice-test:bystander", display: "旁观分身", onBehalfOf: OWNER };
const STT_TEXT = "@我的分身 这个方案你怎么看？";
const REPLY = "我旁听了全程：方案分两步走，先灰度再全量。";
const WAV = Buffer.from("RIFF-voice-meeting-wav");

// 假语音通道（词元 audio lane 的同一形状）：STT 回一句点名的话，TTS 记录入参并回 WAV。
const voice = { stt: 0, tts: [] };
const fakeVoice = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.url === "/v1/audio/transcriptions") {
      voice.stt += 1;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ text: STT_TEXT }));
    }
    if (req.url === "/v1/audio/speech") {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      voice.tts.push(body);
      res.writeHead(200, { "content-type": "audio/wav" });
      return res.end(WAV);
    }
    res.writeHead(404);
    res.end("{}");
  });
});
await new Promise((r) => fakeVoice.listen(0, "127.0.0.1", r));
test.after(() => fakeVoice.close());

async function boot() {
  const dataRoot = fs.mkdtempSync(path.join(root, "data-"));
  const app = express();
  app.use(express.json());
  const agentCalls = [];
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot,
    resolveUser: (req) =>
      req.headers["x-user"] ? { email: String(req.headers["x-user"]).trim().toLowerCase(), groups: [] } : null,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {
      VOICE_API_BASE: `http://127.0.0.1:${fakeVoice.address().port}`,
      VOICE_API_KEY: "sk-deployment-voice",
      VOICE_CONFIG: JSON.stringify({ enabled: true, ttsModel: "tencent-tts", ttsVoice: "101001", ttsFormat: "wav" }),
    },
    secret: SECRET,
    callAgent: async (member, payload) => {
      agentCalls.push({ ref: member.ref, kind: member.kind, display: member.display, text: payload.text });
      return { text: REPLY };
    },
    settleTurn: async () => {},
    ssePollMs: 60,
    startTimers: false,
    deferNotFound: true,
  });
  zhiyu.registerNotFound?.();
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  srv.keepAliveTimeout = 120_000;
  srv.headersTimeout = 125_000;
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: {
        "x-user": OWNER,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* SSE / bytes */
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  return {
    base,
    zhiyu,
    agentCalls,
    call,
    close: () => {
      srv.close();
      zhiyu.close?.();
    },
  };
}

test("acc-zhiyu-voice-1: 会中场主点名分身 → 分身回应回写会话文字记录，to-say 取到并以目录音色合成语音", async () => {
  const h = await boot();
  try {
    // 1. 房间 + 两个分身席位（facade 邀请策略 auto_accept，入场即 active）
    const room = (await h.call("POST", "/api/zhiyu/rooms", { title: "语音例会" })).body.room;
    assert.ok(room?.id, "room created");
    const policy = await h.call("PUT", "/api/zhiyu/policies/facade", { facadeInvite: "auto_accept" });
    assert.equal(policy.status, 200, policy.text);
    const avatarInv = await h.call("POST", `/api/zhiyu/rooms/${room.id}/invites`, { kind: "facade", ...AVATAR });
    assert.equal(avatarInv.status, 200, avatarInv.text);
    const avatar = avatarInv.body.members.find((m) => m.kind === "facade" && m.ref === AVATAR.ref);
    assert.ok(avatar && avatar.state === "active", "avatar seat accepted");
    const bystanderInv = await h.call("POST", `/api/zhiyu/rooms/${room.id}/invites`, { kind: "facade", ...BYSTANDER });
    assert.equal(bystanderInv.status, 200, bystanderInv.text);

    // 2. 会议 open + 场主 join
    const meeting = (await h.call("POST", `/api/zhiyu/rooms/${room.id}/meetings`, { title: "语音例会" })).body.meeting;
    assert.ok(meeting?.id, "meeting opened");
    const joined = await h.call("POST", `/api/zhiyu/meetings/${meeting.id}/join`, {});
    assert.equal(joined.status, 200, joined.text);

    // 3. 场主在会中说话：音频经词元通道 STT 转写（含「@我的分身」点名）落进房间
    const form = new FormData();
    form.append("audio", new Blob([Buffer.from("RIFF0000WAVE")], { type: "audio/wav" }), "segment.wav");
    form.append("seatRef", OWNER);
    const door = { "x-cloud-gateway-secret": TOKEN, "x-actor-email": OWNER };
    const utt = await fetch(`${h.base}/api/zhiyu/meetings/${meeting.id}/utterance`, {
      method: "POST",
      headers: door,
      body: form,
    });
    const uttBody = await utt.json();
    assert.equal(utt.status, 200, JSON.stringify(uttBody));
    assert.equal(uttBody.delivered?.length, 1, "one utterance message delivered");
    assert.equal(voice.stt, 1, "STT ran once through the deployment voice lane");

    // 4. 会话文字记录：场主原话（per_stream 证据）与分身回应（kind=agent, replyToSeq）
    const log = await h.call("GET", `/api/zhiyu/rooms/${room.id}/messages?limit=100`);
    assert.equal(log.status, 200, log.text);
    const messages = log.body.messages;
    const spoken = messages.find((m) => m.seq === uttBody.delivered[0].seq);
    assert.equal(spoken.kind, "human");
    assert.equal(spoken.content, STT_TEXT);
    assert.equal(spoken.meta.capture.mode, "per_stream");
    assert.equal(spoken.meta.capture.declaredMemberId, OWNER);
    assert.equal(spoken.meta.meetingId, meeting.id);

    const agentRows = messages.filter((m) => m.kind === "agent");
    assert.equal(agentRows.length, 1, "only the named avatar answers in this meeting");
    const reply = agentRows[0];
    assert.equal(reply.content, REPLY);
    assert.equal(reply.replyToSeq, spoken.seq, "reply threads back to the host's utterance");
    assert.equal(reply.senderMemberId, avatar.id, "reply is attributed to the avatar seat");
    assert.equal(reply.meta.mode, "direct", "named → direct mode");

    // 5. 只有被点名的分身被唤醒（旁观分身旁听不抢话）；提示词里带场主刚说的话
    assert.equal(h.agentCalls.length, 1, "exactly one seat woken");
    assert.equal(h.agentCalls[0].ref, AVATAR.ref);
    assert.equal(h.agentCalls[0].kind, "facade");
    assert.equal(h.agentCalls[0].display, AVATAR.display);
    assert.match(h.agentCalls[0].text, /@我的分身 这个方案你怎么看？/, "avatar heard the meeting utterance");

    // 6. 会议 worker 的 to-say 读面拿到该回应（游标幂等）
    const feed = await fetch(`${h.base}/api/zhiyu/meetings/${meeting.id}/to-say`, { headers: door });
    const feedBody = await feed.json();
    assert.equal(feed.status, 200, JSON.stringify(feedBody));
    assert.equal(feedBody.items.length, 1, "the agent reply is the one thing to say");
    assert.equal(feedBody.items[0].seq, reply.seq);
    assert.equal(feedBody.items[0].text, REPLY);
    assert.equal(feedBody.items[0].memberId, avatar.id);
    assert.equal(feedBody.cursor, reply.seq);
    const again = await (
      await fetch(`${h.base}/api/zhiyu/meetings/${meeting.id}/to-say?after=${feedBody.cursor}`, { headers: door })
    ).json();
    assert.equal(again.items.length, 0, "cursor is idempotent");

    // 7. 分身在会中「开口」：speak 用目录三层音色合成 WAV
    const speak = await fetch(`${h.base}/api/zhiyu/meetings/${meeting.id}/speak`, {
      method: "POST",
      headers: { ...door, "content-type": "application/json" },
      body: JSON.stringify({ text: reply.content, seatRef: OWNER }),
    });
    const audio = Buffer.from(await speak.arrayBuffer());
    assert.equal(speak.status, 200, audio.toString().slice(0, 60));
    assert.equal(speak.headers.get("content-type"), "audio/wav");
    assert.equal(speak.headers.get("x-voice-used"), "tencent-tts:101001");
    assert.deepEqual(audio, WAV);
    const lastTts = voice.tts.at(-1);
    assert.equal(lastTts.input, REPLY);
    assert.equal(lastTts.model, "tencent-tts");
    assert.equal(lastTts.voice, "101001");
  } finally {
    h.close();
  }
});