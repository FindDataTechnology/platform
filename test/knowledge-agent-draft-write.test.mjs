// us-zk-agent-draft-write: a fleet member writes its turn artifact into the
// knowledge library through the local knowledge MCP (library-mcp.js) as a
// provenance-stamped draft, idempotently per sourceRef, rejected without
// sourceRef, hidden from search until a human reviews it.
// Real path: real stdio MCP child + real HTTP in-process routes + real disk.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(os.tmpdir(), "knowledge-agent-draft-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
await db.initDb();

const express = (await import("express")).default;
process.env.PLATFORM_KNOWLEDGE_INPROC = "1";
const { registerKnowledgeRoutes } = await import("../server/routes/knowledge.js");
const app = express();
app.use((req, _res, next) => {
  req.user = { email: "reviewer@example.com", groups: [] };
  next();
});
registerKnowledgeRoutes({ app });
const srv = await new Promise((resolve) => {
  const s = app.listen(0, () => resolve(s));
});
const base = `http://127.0.0.1:${srv.address().port}`;

class McpChild {
  static async start(extraEnv = {}) {
    const child = spawn(process.execPath, ["server/library-mcp.js"], {
      env: { ...process.env, DB_PATH: path.join(tmp, "app.db"), KNOWLEDGE_DIR: path.join(tmp, "knowledge"), ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcp = new McpChild(child);
    child.stdout.on("data", mcp.#onData);
    child.stderr.on("data", () => {});
    await mcp.call("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "t", version: "0" },
    });
    await mcp.notify("notifications/initialized", {});
    return mcp;
  }
  #child;
  #buf = "";
  #pending = new Map();
  #nextId = 1;
  constructor(child) {
    this.#child = child;
  }
  #onData = (chunk) => {
    this.#buf += chunk.toString();
    for (;;) {
      const nl = this.#buf.indexOf("\n");
      if (nl < 0) break;
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && this.#pending.has(msg.id)) {
        this.#pending.get(msg.id)(msg);
        this.#pending.delete(msg.id);
      }
    }
  };
  call(method, params) {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      this.#pending.set(id, resolve);
      this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method, params) {
    this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    return Promise.resolve();
  }
  stop() {
    this.#child.kill();
  }
}

const callTool = (mcp, name, args = {}) =>
  mcp.call("tools/call", { name, arguments: args }).then((r) => r.result);

const listPages = async () => {
  const r = await fetch(`${base}/api/knowledge/pages`);
  assert.equal(r.status, 200);
  return (await r.json()).pages;
};

const search = async (q) => {
  const r = await fetch(`${base}/api/knowledge/search?q=${encodeURIComponent(q)}`);
  assert.equal(r.status, 200);
  return (await r.json()).hits;
};

test("A1: agent writes a draft with sourceRef; visible in pages, hidden from search until review", async () => {
  const mcp = await McpChild.start({ LIBRARY_AGENT_ACTOR: "agent:fleet-member/1" });
  try {
    const marker = "zhiyudraftprobe001";
    const res = await callTool(mcp, "create_knowledge_page", {
      title: "晨报 2026-12-28 日报",
      body: `今日异常清单: ${marker}`,
      sourceRef: "fleet-run:run-1/turn-1/daily-report",
      status: "draft",
    });
    assert.equal(res.isError, undefined, res.content?.[0]?.text);
    const text = res.content[0].text;
    assert.match(text, /status=draft/);
    assert.match(text, /trust=unverified/);
    const idMatch = text.match(/\[id: ([^\]]+)\]/);
    assert.ok(idMatch, `tool result carries the page id: ${text}`);
    const id = idMatch[1];

    // GET /api/knowledge/pages shows the page with status=draft and provenance.
    const pages = await listPages();
    const page = pages.find((p) => p.id === id);
    assert.ok(page, `page ${id} is listed`);
    assert.equal(page.status, "draft");
    assert.equal(page.frontmatter?.source_ref, "fleet-run:run-1/turn-1/daily-report");

    // Unreviewed draft is not returned by default search (REST and MCP).
    let hits = await search(marker);
    assert.ok(!hits.some((h) => h.id === id), "unreviewed draft stays out of REST search");
    const mcpSearch = await callTool(mcp, "search_library", { query: marker });
    assert.ok(!mcpSearch.content[0].text.includes(id), "unreviewed draft stays out of MCP search");

    // Human review makes it searchable.
    const verify = await fetch(`${base}/api/knowledge/pages/${encodeURIComponent(id)}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(verify.status, 200);
    const verified = await verify.json();
    assert.equal(verified.page.trust, "human-reviewed");
    hits = await search(marker);
    assert.ok(hits.some((h) => h.id === id), "reviewed draft is searchable");
  } finally {
    mcp.stop();
  }
});

test("A2: same sourceRef is idempotent — updates the existing page, no duplicate", async () => {
  const mcp = await McpChild.start({ LIBRARY_AGENT_ACTOR: "agent:fleet-member/1" });
  try {
    const sourceRef = "fleet-run:run-2/turn-4/contract-draft";
    const before = (await listPages()).length;
    const first = await callTool(mcp, "create_knowledge_page", {
      title: "合同初稿 v1",
      body: "第一版合同正文 zhiyudraftprobe002",
      sourceRef,
      status: "draft",
    });
    assert.equal(first.isError, undefined, first.content?.[0]?.text);
    const id1 = first.content[0].text.match(/\[id: ([^\]]+)\]/)[1];

    const second = await callTool(mcp, "create_knowledge_page", {
      title: "合同初稿 v2",
      body: "第二版合同正文 zhiyudraftprobe002",
      sourceRef,
      status: "draft",
    });
    assert.equal(second.isError, undefined, second.content?.[0]?.text);
    assert.match(second.content[0].text, /duplicate=true/);
    const id2 = second.content[0].text.match(/\[id: ([^\]]+)\]/)[1];
    assert.equal(id2, id1, "second write returns the existing page id");

    const pages = await listPages();
    assert.equal(pages.length, before + 1, "only one new page exists");
    const matches = pages.filter((p) => p.frontmatter?.source_ref === sourceRef);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, id1);
    assert.equal(matches[0].title, "合同初稿 v2");
    const stored = store.getConcept(id1);
    assert.match(stored.body, /第二版合同正文/);
    assert.equal(stored.status, "draft");
  } finally {
    mcp.stop();
  }
});

test("A3: missing sourceRef is rejected and names source_ref", async () => {
  const mcp = await McpChild.start({ LIBRARY_AGENT_ACTOR: "agent:fleet-member/1" });
  try {
    const before = (await listPages()).length;
    const res = await callTool(mcp, "create_knowledge_page", {
      title: "无来源日报",
      body: "这一页不该进知库",
      status: "draft",
    });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /source_ref/);
    const blank = await callTool(mcp, "create_knowledge_page", {
      title: "空白来源日报",
      body: "这一页也不该进知库",
      sourceRef: "   ",
    });
    assert.equal(blank.isError, true);
    assert.match(blank.content[0].text, /source_ref/);
    const after = await listPages();
    assert.equal(after.length, before, "rejected writes leave no page behind");
    assert.ok(!after.some((p) => p.title === "无来源日报" || p.title === "空白来源日报"));
  } finally {
    mcp.stop();
  }
});

test.after(() => {
  srv.close();
  rmSync(tmp, { recursive: true, force: true });
});