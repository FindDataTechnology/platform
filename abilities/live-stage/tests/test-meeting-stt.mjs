// meeting-stt 兼容壳测试：转写唯一实现在 meeting-presence，旧导入路径只转发不复制实现。
// 判据：同一函数引用 + 经兼容壳仍能走真回环 HTTP 拿回文字 / 未配置与不可达显式降级。
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import * as legacy from "../meeting-stt/index.mjs";
import * as presence from "../meeting-presence/index.mjs";

test("meeting-stt 只是转发：transcribe / status 与 meeting-presence 是同一个函数", () => {
  assert.equal(legacy.transcribe, presence.transcribe, "不能有第二份 transcribe 实现");
  assert.equal(legacy.status, presence.sttStatus, "不能有第二份 status 实现");
});

test("default disabled -> chat-only", async () => {
  assert.equal(legacy.status({}).mode, "chat-only");
  const r = await legacy.transcribe("UklGRg==", { url: "" });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "chat-only");
});

test("real loopback STT HTTP -> transcript（经兼容壳走 multipart 到 OpenAI 兼容端点）", async () => {
  let seen = null;
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { url: req.url, body: Buffer.concat(chunks) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "介绍一下万星" }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const wav = presence.encodeWav([Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 8000 : -8000))]);
    const url = `http://127.0.0.1:${srv.address().port}/v1/audio/transcriptions`;
    const r = await legacy.transcribe(wav, { url });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.text, "介绍一下万星");
    assert.equal(seen.url, "/v1/audio/transcriptions");
    assert.ok(seen.body.includes(Buffer.from("RIFF", "ascii")), "上游收到的必须是真 RIFF 字节");
    assert.equal(legacy.status({ url }).mode, "stt+chat");
  } finally { srv.close(); }
});

test("unreachable STT endpoint -> explicit chat-only fallback", async () => {
  const wav = presence.encodeWav([Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 8000 : -8000))]);
  const r = await legacy.transcribe(wav, { url: "http://127.0.0.1:1/v1/audio/transcriptions", timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "chat-only");
  assert.ok(r.reason);
});
