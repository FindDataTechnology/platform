import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(os.tmpdir(), "knowledge-mcp-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
await db.initDb();

store.createConcept({
  type: "Decision",
  title: "Refund policy",
  body: "Refunds within 7 days.",
  id: "decisions/refund",
  by: "agent:x/1",
});
store.createConcept({
  type: "Note",
  title: "Other project note",
  body: "project-scoped",
  id: "notes/other",
  by: "agent:x/1",
});
store.updateConceptFrontmatter("notes/other", { project: "projB" });

class McpChild {
  static async start(extraEnv = {}) {
    const child = spawn("node", ["server/library-mcp.js"], {
      env: { ...process.env, DB_PATH: path.join(tmp, "app.db"), ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcp = new McpChild(child);
    child.stdout.on("data", mcp.#onData);
    child.stderr.on("data", () => {});
    await mcp.call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    await mcp.notify("notifications/initialized", {});
    return mcp;
  }
  #child;
  #buf = "";
  #pending = new Map();
  #nextId = 1;
  constructor(child) { this.#child = child; }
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
  stop() { this.#child.kill(); }
}

const call = (mcp, name, args = {}) =>
  mcp.call("tools/call", { name, arguments: args }).then((r) => r.result);

test("tool roster includes the four knowledge tools", async () => {
  const mcp = await McpChild.start();
  const tools = await mcp.call("tools/list", {});
  const names = tools.result.tools.map((t) => t.name);
  for (const n of ["read_page", "write_page", "create_knowledge_page", "verify_page", "link_pages"]) assert.ok(names.includes(n), n);
  mcp.stop();
});

test("agent writes a draft, reads it, and cannot self-verify", async () => {
  const mcp = await McpChild.start({ LIBRARY_AGENT_ACTOR: "agent:test/1" });
  const w = await call(mcp, "write_page", { id: "notes/agent-draft", type: "Note", title: "Draft", body: "hello" });
  assert.equal(w.isError, undefined);
  assert.match(w.content[0].text, /status=draft/);
  assert.match(w.content[0].text, /trust=unverified/);

  const r = await call(mcp, "read_page", { id: "notes/agent-draft" });
  assert.match(r.content[0].text, /hello/);

  const v = await call(mcp, "verify_page", { id: "notes/agent-draft" });
  assert.equal(v.isError, true);
  assert.match(v.content[0].text, /human identity/);

  const bad = await call(mcp, "write_page", { id: "notes/agent-draft", verified: { by: "human:x", at: "2026-12-01" } });
  assert.equal(bad.isError, true);
  mcp.stop();
});

test("a human actor can verify", async () => {
  const mcp = await McpChild.start({ LIBRARY_HUMAN_ACTOR: "human:alice" });
  const v = await call(mcp, "verify_page", { id: "decisions/refund" });
  assert.equal(v.isError, undefined);
  assert.match(v.content[0].text, /human-reviewed/);
  mcp.stop();
});

test("link_pages maintains backlinks", async () => {
  const mcp = await McpChild.start();
  const l = await call(mcp, "link_pages", { from: "notes/agent-draft", to: "decisions/refund" });
  assert.match(l.content[0].text, /Target exists: yes/);
  assert.deepEqual(store.getConcept("decisions/refund").backlinks.map((b) => b.fromId), ["notes/agent-draft"]);
  mcp.stop();
});

test("project boundary hides another project's concept", async () => {
  const mcp = await McpChild.start({ LIBRARY_PROJECT_ID: "projA" });
  const r = await call(mcp, "read_page", { id: "notes/other" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /does not exist/);
  mcp.stop();
});

test("project boundary also filters knowledge search hits", async () => {
  const mcp = await McpChild.start({ LIBRARY_PROJECT_ID: "projA" });
  const s = await call(mcp, "search_library", { query: "project-scoped" });
  assert.equal(s.isError, undefined);
  assert.doesNotMatch(s.content[0].text, /notes\/other/);
  mcp.stop();
});

test("search_library returns concept hits with trust metadata", async () => {
  const mcp = await McpChild.start();
  const s = await call(mcp, "search_library", { query: "refund" });
  assert.match(s.content[0].text, /kind|\[id: decisions\/refund\]/);
  assert.match(s.content[0].text, /trust=/);
  mcp.stop();
});

test.after(() => {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});
