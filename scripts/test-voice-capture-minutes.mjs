// Capture minutes (capture-minutes): prompt/parse invariants, long-transcript
// map-reduce, OpenAI-compatible caller, and persistence/invalidation.
//
//   node --test scripts/test-voice-capture-minutes.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import Database from "better-sqlite3";

const {
  MINUTES_LIMITS,
  MinutesError,
  buildMinutesTranscript,
  chunkTranscript,
  createOpenAiChatCaller,
  generateCaptureMinutes,
  minutesToMarkdown,
  normalizeMinutes,
  normalizeMinutesMarkdown,
  resolveMinutesLane,
} = await import("../server/capture-minutes.js");

const {
  ensureVoiceCaptureTables,
  createCapture,
  finishCapture,
  insertChunk,
  beginChunk,
  finishChunk,
  correctCapture,
  getCapture,
  saveCaptureMinutes,
  markCaptureZhiyuDelivered,
} = await import("../server/voice-capture.js");

const OWNER = "owner@x.test";
const NOW = Date.UTC(2026, 11, 26, 2, 0, 0);

const GOOD_MINUTES = {
  title: "合同条款评审",
  overview: "团队确认了合同第 3 条的修改方向，并约定周五前完成法务复核。",
  keyPoints: ["第 3 条付款周期需要从 60 天改为 30 天", "对方要求在合同里补充保密条款"],
  decisions: ["付款周期按 30 天执行"],
  actionItems: [{ task: "法务复核合同第 3 条", owner: "李四", due: "周五" }],
  followUps: ["是否接受对方提出的违约金比例"],
};

function makeCapture(handle, { text = "我们先确认付款周期。", owner = OWNER } = {}) {
  const cap = createCapture(handle, { owner, cellId: "cell-test", title: "合同评审", now: NOW, speakerMode: "session" });
  insertChunk(handle, { captureId: cap.id, seq: 0, startMs: 0, durationMs: 30_000, buffer: Buffer.from("a"), mime: "audio/m4a", now: NOW });
  beginChunk(handle, { captureId: cap.id, seq: 0, now: NOW });
  finishChunk(handle, { captureId: cap.id, seq: 0, ok: true, text, now: NOW });
  finishCapture(handle, { id: cap.id, owner, now: NOW });
  return getCapture(handle, { id: cap.id, owner, now: NOW });
}

test("normalizeMinutes: fenced JSON, clamping, fallback title, and Markdown sections", () => {
  const m = normalizeMinutes(
    {
      title: "  ",
      overview: " 确认了范围与排期。 ",
      keyPoints: [" 范围：先做录音 ", "", { text: "排期：两周" }, 42],
      decisions: "采用方案 A",
      actionItems: ["补测试", { task: "发纪要", owner: "王五", due: "明天" }, { owner: "无任务" }],
      followUps: ["预算是否够"],
    },
    { fallbackTitle: "周会录音", durationSeconds: 125 },
  );
  assert.equal(m.title, "周会录音");
  assert.deepEqual(m.keyPoints, ["范围：先做录音", "排期：两周"]);
  assert.deepEqual(m.decisions, ["采用方案 A"]);
  assert.deepEqual(m.actionItems, [
    { task: "补测试", owner: "", due: "" },
    { task: "发纪要", owner: "王五", due: "明天" },
  ]);
  assert.match(m.markdown, /^# 周会录音/);
  assert.match(m.markdown, /> 录音 2:05 · AI 整理，请核对关键信息/);
  assert.match(m.markdown, /## 要点\n- 范围：先做录音\n- 排期：两周/);
  assert.match(m.markdown, /## 待办\n- \[ \] 补测试\n- \[ \] 发纪要（负责人：王五，截止：明天）/);
});

test("normalizeMinutes rejects non-object/empty answers instead of inventing a note", () => {
  assert.throws(() => normalizeMinutes(null), (e) => e instanceof MinutesError && e.code === "minutes_unparseable");
  assert.throws(() => normalizeMinutes({ title: "只有标题" }), (e) => e.code === "minutes_unparseable");
});

test("normalizeMinutes: English values get English section headings", () => {
  const m = normalizeMinutes({
    title: "Weekly sync",
    overview: "The team confirmed the rollout date.",
    keyPoints: ["Ship on Friday"],
    actionItems: [{ task: "Update the checklist", owner: "Alex", due: "Thu" }],
  });
  assert.equal(m.language, "en");
  assert.match(m.markdown, /## Key points/);
  assert.match(m.markdown, /## Action items/);
  assert.match(m.markdown, /- \[ \] Update the checklist（owner: Alex，due: Thu）/);
});

test("buildMinutesTranscript: timestamps, owner becomes 我, email locals lose domains", () => {
  const out = buildMinutesTranscript(
    { owner: OWNER, mergedText: "fallback", used: { minutes: 1 } },
    {
      merged: {
        segments: [
          { seq: 0, startMs: 0, text: "先说结论", speaker: OWNER },
          { seq: 1, startMs: 65_000, text: "我补充一点", speaker: "li@corp.test" },
        ],
      },
    },
  );
  assert.match(out.text, /\[0:00\] 我：先说结论/);
  assert.match(out.text, /\[1:05\] li：我补充一点/);
  assert.equal(out.speakerCount, 2);
  assert.ok(out.durationSeconds >= 66);
});

test("generateCaptureMinutes: single call uses transcript + JSON, stub sees grounded prompt", async () => {
  const calls = [];
  const callChat = async (messages, meta) => {
    calls.push({ messages, meta });
    return "```json\n" + JSON.stringify(GOOD_MINUTES) + "\n```";
  };
  const capture = { id: "cap_x", owner: OWNER, title: "合同评审", mergedText: "付款周期从 60 天改为 30 天，李四周五前复核。", used: { minutes: 2 } };
  const view = { merged: { segments: [{ startMs: 0, text: capture.mergedText, speaker: OWNER }] } };
  const minutes = await generateCaptureMinutes({ capture, view, callChat, now: NOW, language: "zh-CN" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].meta.stage, "final");
  const user = calls[0].messages.find((m) => m.role === "user").content;
  assert.match(user, /转写正文/);
  assert.match(user, /付款周期从 60 天改为 30 天/);
  assert.match(calls[0].messages[0].content, /只输出一个 JSON 对象/);
  assert.equal(minutes.title, "合同条款评审");
  assert.equal(minutes.generatedAt, NOW);
  assert.match(minutes.markdown, /## 待办/);
});

test("generateCaptureMinutes: long transcript maps chunks then reduces notes", async () => {
  const long = Array.from({ length: 900 }, (_, i) => `[${String(Math.floor(i / 4)).padStart(2, "0")}:00] 说话人${i % 3}：第${i}句讨论了预算、排期与负责人安排，确定下周一给出结论。`).join("\n");
  assert.ok(long.length > MINUTES_LIMITS.directTranscriptChars);
  const calls = [];
  const callChat = async (messages, meta) => {
    assert.ok(Array.isArray(messages) && messages.length > 0, "the model always receives a prompt");
    calls.push(meta);
    if (meta.stage === "map") return `- 第${meta.index + 1}段要点：预算与排期`;
    return JSON.stringify({ title: "长会纪要", overview: "合并后的概要。", keyPoints: ["汇总要点"], actionItems: [], decisions: [], followUps: [] });
  };
  const capture = { id: "cap_long", owner: OWNER, title: "长会", mergedText: "", used: { minutes: 30 } };
  const view = { merged: { segments: [{ startMs: 0, text: long, speaker: OWNER }] } };
  const minutes = await generateCaptureMinutes({ capture, view, callChat, now: NOW });
  const maps = calls.filter((c) => c.stage === "map");
  const finals = calls.filter((c) => c.stage === "final");
  assert.ok(maps.length >= 2, "long transcript is split into multiple map calls");
  assert.equal(finals.length, 1, "exactly one reducer call");
  assert.equal(minutes.title, "长会纪要");
});

test("chunkTranscript keeps every character once (no dropped middle)", () => {
  const src = Array.from({ length: 1200 }, (_, i) => `line-${i}`).join("\n");
  const chunks = chunkTranscript(src, 500, 5);
  assert.equal(chunks.length, 5);
  assert.equal(chunks.join("\n").replace(/\n+/g, "\n"), src.replace(/\n+/g, "\n"));
});

test("createOpenAiChatCaller speaks /chat/completions, carries bearer, surfaces upstream errors safely", async () => {
  const seen = [];
  const srv = createServer((req, res) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      if (body.model === "bad") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "lane_down" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "{\"ok\":true}" } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;
  try {
    const call = createOpenAiChatCaller({ baseUrl, model: "minutes-1", apiKey: "sk-secret" });
    const out = await call([{ role: "user", content: "hi" }], { maxTokens: 123 });
    assert.equal(out, "{\"ok\":true}");
    assert.equal(seen[0].url, "/v1/chat/completions");
    assert.equal(seen[0].auth, "Bearer sk-secret");
    assert.equal(seen[0].body.model, "minutes-1");
    assert.equal(seen[0].body.max_tokens, 123);

    const bad = createOpenAiChatCaller({ baseUrl, model: "bad", apiKey: "sk-secret" });
    await assert.rejects(
      () => bad([{ role: "user", content: "hi" }]),
      (e) => e instanceof MinutesError && e.code === "minutes_upstream_error" && e.status === 502 && !e.message.includes("sk-secret"),
    );
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test("resolveMinutesLane prefers VOICE_MINUTES_* then falls back to the judge lane", () => {
  const explicit = resolveMinutesLane({
    env: { VOICE_MINUTES_BASE_URL: " http://127.0.0.1:9/v1 ", VOICE_MINUTES_MODEL: "m1", VOICE_MINUTES_API_KEY: "k1" },
    judgeLaneResolver: () => ({ baseUrl: "http://judge", model: "j1" }),
  });
  assert.deepEqual(explicit, { providerId: "env-minutes", baseUrl: "http://127.0.0.1:9/v1", model: "m1", apiKey: "k1" });

  const judged = resolveMinutesLane({
    env: {},
    judgeLaneResolver: () => ({ providerId: "roster", baseUrl: "http://judge/v1", model: "glm-5.3-flash", apiKey: "sk-j" }),
  });
  assert.equal(judged.model, "glm-5.3-flash");
  assert.equal(judged.baseUrl, "http://judge/v1");

  const broken = resolveMinutesLane({ env: {}, judgeLaneResolver: () => { throw new Error("no roster"); } });
  assert.equal(broken, null);
});

test("storage: column migration is additive; minutes persist; correction invalidates minutes; delivery anchors split", () => {
  const db = new Database(":memory:");
  ensureVoiceCaptureTables(db);
  ensureVoiceCaptureTables(db);
  const cols = db.prepare("PRAGMA table_info(voice_captures)").all().map((c) => c.name);
  for (const c of ["minutes_json", "minutes_generated_at", "minutes_model", "zhiyu_room_id", "zhiyu_minutes_room_id"]) {
    assert.ok(cols.includes(c), `missing column ${c}`);
  }
  const cap = makeCapture(db);
  assert.equal(cap.minutes, null);
  const saved = saveCaptureMinutes(db, {
    id: cap.id,
    owner: OWNER,
    minutes: { ...GOOD_MINUTES, markdown: minutesToMarkdown(GOOD_MINUTES) },
    model: "minutes-1",
    now: NOW + 1000,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.capture.minutes.title, GOOD_MINUTES.title);
  assert.equal(saved.capture.minutesModel, "minutes-1");
  assert.equal(saved.capture.minutesGeneratedAt, NOW + 1000);

  markCaptureZhiyuDelivered(db, { id: cap.id, roomId: "zy_aaaa", transcript: true, minutes: false });
  let row = getCapture(db, { id: cap.id, owner: OWNER, now: NOW });
  assert.equal(row.zhiyuRoomId, "zy_aaaa");
  assert.equal(row.zhiyuMinutesRoomId, null, "transcript-only send must not claim minutes were delivered");
  markCaptureZhiyuDelivered(db, { id: cap.id, roomId: "zy_aaaa", minutes: true });
  row = getCapture(db, { id: cap.id, owner: OWNER, now: NOW });
  assert.equal(row.zhiyuMinutesRoomId, "zy_aaaa");

  const corrected = correctCapture(db, { id: cap.id, owner: OWNER, text: "订正后的文本", now: NOW + 2000 });
  assert.equal(corrected.ok, true);
  assert.equal(corrected.capture.minutes, null, "old minutes must not survive a transcript correction");
  assert.equal(corrected.capture.mergedText, "订正后的文本");
});

test("normalizeMinutesMarkdown clamps and normalizes CRLF without inventing text", () => {
  assert.equal(normalizeMinutesMarkdown("  \r\n  "), "");
  assert.equal(normalizeMinutesMarkdown("a\r\nb"), "a\nb");
  assert.equal(normalizeMinutesMarkdown("x".repeat(MINUTES_LIMITS.markdownChars + 100)).length, MINUTES_LIMITS.markdownChars);
});
