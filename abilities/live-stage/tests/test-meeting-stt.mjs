import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { transcribe, status } from "../meeting-stt/index.mjs";

test("default disabled -> chat-only", async () => {
  assert.equal(status({}).mode, "chat-only");
  const r = await transcribe("UklGRg==", { url: "" });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "chat-only");
});

test("real loopback STT HTTP -> transcript", async () => {
  const srv = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      assert.ok(body.audio && body.format === "wav");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "介绍一下万星" }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const r = await transcribe("UklGRg==", { url: `http://127.0.0.1:${srv.address().port}/stt` });
    assert.equal(r.ok, true);
    assert.equal(r.text, "介绍一下万星");
    assert.equal(status({ url: "http://x" }).mode, "stt+chat");
  } finally { srv.close(); }
});

test("unreachable STT endpoint -> explicit chat-only fallback", async () => {
  const r = await transcribe("UklGRg==", { url: "http://127.0.0.1:1/stt", timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "chat-only");
  assert.ok(r.reason);
});
