// meeting-presence 能力测试：分段契约、WAV 形状、容器体检、真回环转写。
//
// 判据都是可观察的：帧进得去、段出得来、字节形状对得上、被拒容器不发上游、真 HTTP 能拿回文字。
// 不 mock 上游：起一个真的 http.createServer 收 multipart，验「发出去的就是我们以为的」。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
process.env.LIVE_STAGE_ROOT = process.env.LIVE_STAGE_ROOT || path.resolve(HERE, "..").replace(/\\/g, "/");

const {
  createSegmenter,
  createEnergyVad,
  encodeWav,
  readWavHeader,
  durationSeconds,
  transcribe,
  sttStatus,
  resolveEndpoint,
  sniffContainer,
  REJECTED_CONTAINERS,
  toInt16,
  downsampleTo,
  createPresence,
  createAnswerGuard,
} = await import("../meeting-presence/index.mjs");

const SR = 16000;
const FRAME = 320; // 20ms @ 16k

/** 造一段「说话」帧：正弦波，幅度够过 rmsThreshold=500。 */
function speechFrames(n, { amp = 8000, freq = 220 } = {}) {
  const out = [];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const f = new Int16Array(FRAME);
    for (let j = 0; j < FRAME; j++) {
      f[j] = Math.round(amp * Math.sin((2 * Math.PI * freq * (phase + j)) / SR));
    }
    phase += FRAME;
    out.push(f);
  }
  return out;
}
const silenceFrames = (n) => Array.from({ length: n }, () => new Int16Array(FRAME));

test("VAD 默认值与 meeting-agent-worker 同源（改了会切出不同长度的段）", () => {
  // 对面仓 src/vad-energy.mjs 的默认值：silenceMs:700, minSpeechMs:300, maxSegmentMs:15000, frameMs:20, rmsThreshold:500
  // 这里用「行为」反推默认值，而不是读源码字符串：只改常量不改行为同样要能抓到。
  // ① 静音 700ms 就该切（不是 400 也不是 1000）
  let vad = createEnergyVad();
  let cutAt = 0;
  for (let i = 0; i < 70; i++) { if (vad.push(new Int16Array(FRAME), SR) && !cutAt) cutAt = (i + 1) * 20; }
  assert.equal(cutAt, 700, "默认 silenceMs 必须是 700");
  // ② 说话 280ms 不够格：既不算 spokeThenPaused（<300），也不算 allSilence（speechMs≠0），所以静 700ms 不切
  vad = createEnergyVad();
  let cut = null;
  for (const f of speechFrames(14)) vad.push(f, SR);
  for (const f of silenceFrames(40)) { const c = vad.push(f, SR); if (c) { cut = c; break; } }
  assert.equal(cut, null, "默认 minSpeechMs 必须是 300：280ms 的话不该切段（与 worker 一致）");
  // ③ 说话 300ms 刚好够格：静 700ms 后切，hadSpeech=true
  vad = createEnergyVad();
  let seg = null;
  for (const f of speechFrames(15)) vad.push(f, SR);
  for (const f of silenceFrames(40)) { const c = vad.push(f, SR); if (c) { seg = c; break; } }
  assert.ok(seg, "300ms 说话 + 静音后应有切点");
  assert.equal(seg.hadSpeech, true, "默认 minSpeechMs 必须是 300（300ms 算话）");
  // ④ 一直说不停，15000ms 会被强制切（不是等 30s，也不是切太早）
  vad = createEnergyVad();
  let capped = null;
  let at = 0;
  for (let i = 0; i < 760; i++) {
    const c = vad.push(speechFrames(1)[0], SR);
    if (c) { capped = c; at = (i + 1) * 20; break; }
  }
  assert.ok(capped, "长说不休必须被强制切段");
  assert.equal(capped.reason, "max", "默认 maxSegmentMs 必须是 15000");
  assert.equal(at, 15000, `强制切点应在 15000ms，实际 ${at}ms`);
});

test("segmenter：切出可解析的 WAV，时长与帧数对得上", () => {
  const seg = createSegmenter();
  let out = null;
  for (const f of speechFrames(60)) seg.push(f);        // 1200ms 说话
  for (const f of silenceFrames(40)) { const s = seg.push(f); if (s) { out = s; break; } } // 静 700ms 切
  assert.ok(out, "应切出一段");
  assert.equal(out.reason, "silence");
  assert.ok(Buffer.isBuffer(out.wav), "wav 必须是 Buffer");
  const h = readWavHeader(out.wav);
  assert.ok(h, "WAV 头必须可解析");
  assert.equal(h.sampleRate, 16000);
  assert.equal(h.channels, 1);
  assert.equal(h.bits, 16);
  assert.equal(h.dataLen, out.wav.length - 44, "data 长度字段必须等于实际数据长度（可 seek）");
  // 段包含 1200ms 说话 + 700ms 静音 = 1900ms
  assert.ok(out.durationMs >= 1860 && out.durationMs <= 1940, `durationMs=${out.durationMs} 应约 1900`);
  // 数据区字节数 = 时长 × 16000 × 2
  const samples = (out.wav.length - 44) / 2;
  assert.equal(samples, Math.round((out.durationMs / 1000) * 16000), "样本数必须与 durationMs 自洽");
  assert.ok(Math.abs(durationSeconds([new Int16Array(samples)]) - out.durationMs / 1000) < 0.001);
});

test("readWavHeader：按 RIFF chunk 走，不假设 44 字节定长（ffmpeg 会在 fmt 与 data 之间插 LIST）", () => {
  const pcm = [Int16Array.from({ length: 160 }, (_, i) => (i % 2 ? 8000 : -8000))];
  const base = encodeWav(pcm);
  // 在 fmt 块之后、data 块之前插一个 LIST/INFO 块（ffmpeg 输出 WAV 的真实形状），再修正 RIFF 长度
  const listBody = Buffer.alloc(12);
  listBody.write("INFOISFT", 0, "ascii");
  const listHead = Buffer.alloc(8);
  listHead.write("LIST", 0, "ascii");
  listHead.writeUInt32LE(listBody.length, 4);
  const withList = Buffer.concat([base.subarray(0, 36), listHead, listBody, base.subarray(36)]);
  withList.writeUInt32LE(withList.length - 8, 4);
  const h = readWavHeader(withList);
  assert.ok(h, "带 LIST 块的 WAV 也必须可解析");
  assert.equal(h.sampleRate, 16000);
  assert.equal(h.channels, 1);
  assert.equal(h.bits, 16);
  assert.equal(h.dataLen, base.length - 44, "dataLen 必须是 data 块声明的字节数，不能把 LIST 块头当长度");
  assert.notEqual(h.dataLen, listBody.length, "旧定长读法会把 LIST 块头的 size 读成 dataLen");

  // 流式写出的 size=0：dataLen 按文件剩余字节算
  const streaming = Buffer.from(base);
  streaming.writeUInt32LE(0, 40);
  assert.equal(readWavHeader(streaming).dataLen, base.length - 44);
  assert.equal(readWavHeader(Buffer.from("not a wav")), null);
});

test("segmenter：纯静音段与过短段都不产出（不发上游就不花一次调用）", () => {
  const seg = createSegmenter();
  for (const f of silenceFrames(80)) assert.equal(seg.push(f), null, "纯静音不该产出段");
  // 100ms 说话 + 静音 → 有切点但太短，丢弃
  const seg2 = createSegmenter();
  let produced = 0;
  for (const f of speechFrames(5)) { if (seg2.push(f)) produced++; }
  for (const f of silenceFrames(40)) { if (seg2.push(f)) produced++; }
  assert.equal(produced, 0, "100ms 的话不足以转写");
  assert.equal(seg2.stats().segments, 0);
});

test("segmenter.flush()：会议结束时残留缓冲能收口", () => {
  const seg = createSegmenter();
  for (const f of speechFrames(80)) assert.equal(seg.push(f), null); // 1600ms，没等到静音
  const last = seg.flush();
  assert.ok(last, "flush 应收口最后一段");
  assert.ok(last.durationMs >= 1600);
});

test("跨通道：48k Float32 经 downsample+toInt16 后与 16k Int16 走同一分段结果", () => {
  // 造 48k 浮点正弦（与 speechFrames 同频同幅），降到 16k 后应当也被切成一段
  const n48 = 48000; // 1 秒
  const f32 = new Float32Array(n48);
  for (let i = 0; i < n48; i++) f32[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / 48000);
  const i16 = toInt16(downsampleTo(f32, 48000, 16000));
  assert.equal(i16.length, 16000);
  // 48k → 16k 后每 20ms 是 320 样本
  const seg = createSegmenter();
  let out = null;
  for (let at = 0; at + FRAME <= i16.length; at += FRAME) {
    const s = seg.push(i16.subarray(at, at + FRAME));
    if (s) out = s;
  }
  for (let i = 0; i < 40 && !out; i++) { const s = seg.push(new Int16Array(FRAME)); if (s) out = s; }
  assert.ok(out, "降采样后必须能切出段");
  assert.ok(out.durationMs >= 950, `durationMs=${out.durationMs} 应接近 1 秒`);
});

test("容器体检：webm/ogg/分片 mp4 就地拒绝，不发上游", async () => {
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const ogg = Buffer.concat([Buffer.from("OggS", "ascii"), Buffer.alloc(20)]);
  assert.equal(sniffContainer(webm), "webm");
  assert.equal(sniffContainer(ogg), "ogg");
  assert.ok(REJECTED_CONTAINERS.includes("webm") && REJECTED_CONTAINERS.includes("ogg"));

  let hits = 0;
  const srv = createServer((_req, res) => { hits++; res.end(JSON.stringify({ text: "不该到这里" })); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/v1/audio/transcriptions`;
    for (const buf of [webm, ogg]) {
      const r = await transcribe(buf, { url });
      assert.equal(r.ok, false);
      assert.equal(r.reason, "unsupported_container");
      assert.equal(r.fallback, "chat-only");
    }
    assert.equal(hits, 0, "被拒容器绝不能发到上游");
    assert.deepEqual(sttStatus({ url }), { enabled: true, mode: "stt+chat", endpoint: "openai" });
  } finally { srv.close(); }
});

test("端点解析：平台 /api/voice、OpenAI 兼容、会议 utterance 三条都认，未配置显式 chat-only", () => {
  assert.equal(resolveEndpoint({}), null);
  assert.deepEqual(resolveEndpoint({ url: "https://x/api/voice" }), { url: "https://x/api/voice/transcriptions", kind: "platform" });
  assert.deepEqual(resolveEndpoint({ url: "https://x/api/voice/" }), { url: "https://x/api/voice/transcriptions", kind: "platform" });
  assert.deepEqual(resolveEndpoint({ url: "https://x" }), { url: "https://x/v1/audio/transcriptions", kind: "openai" });
  assert.deepEqual(resolveEndpoint({ url: "https://x/v1/audio/transcriptions" }), { url: "https://x/v1/audio/transcriptions", kind: "openai" });
  // 会议 utterance 路由是完整端点：不再拼后缀，字段名也改成 audio
  assert.deepEqual(
    resolveEndpoint({ url: "https://x/api/zhiyu/meetings/m1/utterance" }),
    { url: "https://x/api/zhiyu/meetings/m1/utterance", kind: "meeting" },
  );
  assert.equal(sttStatus({}).enabled, false);
  assert.equal(sttStatus({}).mode, "chat-only");
  assert.equal(sttStatus({ url: "https://x/api/voice" }).mode, "stt+chat");
});

test("会议 utterance 端点：字段名是 audio（不是 file），空转写按 delivered:[] 处理", async () => {
  let seen = null;
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { url: req.url, body: Buffer.concat(chunks).toString("latin1") };
      res.writeHead(200, { "content-type": "application/json" });
      // 平台 utterance 路由的返回形状没有 text 字段（它直接落成房间消息）
      res.end(JSON.stringify({ ok: true, delivered: [{ seq: 7 }] }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/api/zhiyu/meetings/m1/utterance`;
    const seg = createSegmenter();
    let s = null;
    for (const f of speechFrames(60)) seg.push(f);
    for (const f of silenceFrames(40)) { const x = seg.push(f); if (x) { s = x; break; } }
    const r = await transcribe(s.wav, { url, gatewaySecret: "gs", actorEmail: "a@b.c" });
    assert.equal(seen.url, "/api/zhiyu/meetings/m1/utterance");
    assert.ok(seen.body.includes('name="audio"'), "会议 utterance 路由必须收 audio 字段");
    assert.ok(!seen.body.includes('name="file"'), "不能发 file 字段：上游会回 field `audio` is required");
    // 这个端点不回 text：必须显式报 empty_transcript，而不是把 delivered 当文本
    assert.equal(r.ok, false);
    assert.equal(r.reason, "empty_transcript");
    assert.equal(r.fallback, "chat-only");
  } finally { srv.close(); }
});

test("真回环转写：multipart 到达上游、带 machine 头、返回文字进管道", async () => {
  let seen = null;
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      seen = {
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        secret: req.headers["x-cloud-gateway-secret"],
        actor: req.headers["x-actor-email"],
        ctype: req.headers["content-type"],
        body,
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "介绍一下壹座", keySource: "shared" }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/api/voice`;
    // 真造一段 WAV（不是手搓假头）
    const seg = createSegmenter();
    let s = null;
    for (const f of speechFrames(60)) seg.push(f);
    for (const f of silenceFrames(40)) { const x = seg.push(f); if (x) { s = x; break; } }
    assert.ok(s, "测试前提：要有一段真 WAV");

    const r = await transcribe(s.wav, { url, token: "tk", gatewaySecret: "gs", actorEmail: "a@b.c" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "介绍一下壹座");
    assert.equal(r.container, "wav");
    assert.equal(r.keySource, "shared");
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/api/voice/transcriptions");
    assert.equal(seen.auth, "Bearer tk");
    assert.equal(seen.secret, "gs");
    assert.equal(seen.actor, "a@b.c");
    assert.match(seen.ctype, /multipart\/form-data/);
    assert.ok(seen.body.includes(Buffer.from("RIFF", "ascii")), "上游收到的必须是真 RIFF 字节");
  } finally { srv.close(); }
});

test("上游 4xx / 不可达 / 空转写：一律显式降级，绝不伪造听懂", async () => {
  const srv = createServer((req, res) => {
    if (req.url.includes("empty")) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: "  " })); return; }
    res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "bad audio" }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const wav = encodeWav([Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 8000 : -8000))]);
  try {
    const bad = await transcribe(wav, { url: `http://127.0.0.1:${port}/v1/audio/transcriptions` });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "http_400");
    assert.equal(bad.fallback, "chat-only");
    const empty = await transcribe(wav, { url: `http://127.0.0.1:${port}/empty` });
    assert.equal(empty.ok, false);
    assert.equal(empty.reason, "empty_transcript");
    const dead = await transcribe(wav, { url: "http://127.0.0.1:1/v1/audio/transcriptions", timeoutMs: 1500 });
    assert.equal(dead.ok, false);
    assert.equal(dead.fallback, "chat-only");
  } finally { srv.close(); }
});

test("createPresence：帧进 → 文本出，转写失败走 onDrop 不进队列", async () => {
  const srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: "你们怎么收费" })); });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/v1/audio/transcriptions`;
  try {
    const texts = [];
    const p = createPresence({ stt: { url }, onText: (t, meta) => texts.push({ t, meta }) });
    for (const f of speechFrames(60)) p.push(f);
    for (const f of silenceFrames(40)) p.push(f);
    for (let i = 0; i < 50 && !texts.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(texts.length, 1);
    assert.equal(texts[0].t, "你们怎么收费");
    assert.ok(texts[0].meta.durationMs >= 1000);
    // 等 pending 清空
    for (let i = 0; i < 50 && p.stats().pending; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(p.stats().pending, 0);
    assert.equal(p.stats().transcribed, 1);
    assert.equal(p.stats().dropped, 0);

    // 未配置端点：有段也不产出文本，进 onDrop
    const drops = [];
    const p2 = createPresence({ stt: {}, onText: () => assert.fail("未配置时不该产文本"), onDrop: (_seg, r) => drops.push(r) });
    for (const f of speechFrames(60)) p2.push(f);
    for (const f of silenceFrames(40)) p2.push(f);
    for (let i = 0; i < 50 && !drops.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(drops.length, 1);
    assert.equal(drops[0].reason, "not_configured");
  } finally { srv.close(); }
});

test("能力契约：门面声明的导出都存在，消费方与验收入口一致", () => {
  const doc = JSON.parse(fs.readFileSync(path.join(HERE, "..", "meeting-presence", "ability.json"), "utf8"));
  assert.equal(doc.schema, "ability/1");
  assert.equal(doc.id, "meeting-presence");
  assert.ok(doc.contract.input && doc.contract.output && doc.contract.boundary);
  assert.ok(doc.consumers.includes("meet.mjs") && doc.consumers.includes("meeting-agent-worker"));
  for (const f of ["index.mjs", "segmenter.mjs", "vad.mjs", "wav.mjs", "stt-client.mjs", "listen.mjs", "answer-guard.mjs"]) {
    assert.ok(doc.exposes.includes(f), `exposes 缺 ${f}`);
    assert.ok(fs.existsSync(path.join(HERE, "..", "meeting-presence", f)), `${f} 不存在`);
  }
});

test("同一答案冷却：同一 id 在冷却期内只答一次；fallback 无 id 永远放行；换 id 或过冷却期照常", () => {
  let t = 1_000;
  const g = createAnswerGuard({ cooldownMs: 90_000, now: () => t });
  const ov = { id: "overview" };
  const px = { id: "price" };
  const fb = { id: null };
  assert.equal(g.allow(ov), true);
  t += 10_000;
  assert.equal(g.allow({ id: "overview" }), false, "10s 后同一 id 必须被压住，不能复读");
  assert.equal(g.allow(fb), true, "fallback 没有 id：永远放行");
  assert.equal(g.allow(px), true, "不同 id 照常回答");
  t += 1_000;
  assert.equal(g.allow(ov), true, "上一条是 price，overview 可再答");
  t += 80_000;
  assert.equal(g.allow(ov), false, "自上次真答起 81s，仍在冷却期内");
  t += 10_000;
  assert.equal(g.allow(ov), true, "满 90s 冷却期后可再答");
  assert.equal(g.stats().skipped, 2);
});

test("meet.mjs 的问答队列接了同一答案冷却（真会议里语音多段会把同一答案连讲 4 遍）", () => {
  const src = fs.readFileSync(path.join(HERE, "..", "meet.mjs"), "utf8");
  assert.ok(src.includes("createAnswerGuard"), "meet.mjs 必须用同一答案冷却");
  assert.ok(src.includes("guard.allow(r)"), "drain 必须过冷却闸");
  assert.ok(src.includes("repeat skipped"), "跳过要留日志");
});

