import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { queryKnowledge } from "../intro-corpus/knowledge.mjs";

test("disabled by default -> corpus-followup fallback", async () => {
  const r = await queryKnowledge("壹座是什么", { enabled: false });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "corpus-followup");
});

test("real loopback MCP HTTP returns knowledge hits", async () => {
  const srv = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      assert.equal(body.method, "tools/call");
      assert.equal(body.params.name, "memory_query");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { structuredContent: { results: [{ title: "壹座", body: "开源执行底座" }] } } }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp/fd-memory`;
  try {
    const r = await queryKnowledge("壹座是什么", { enabled: true, url });
    assert.equal(r.ok, true);
    assert.equal(r.source, "fd-memory");
    assert.equal(r.hits.length, 1);
  } finally { srv.close(); }
});

test("unreachable endpoint fails loud with fallback", async () => {
  const r = await queryKnowledge("测试", { enabled: true, url: "http://127.0.0.1:1/mcp", timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.fallback, "corpus-followup");
  assert.ok(r.reason);
});
