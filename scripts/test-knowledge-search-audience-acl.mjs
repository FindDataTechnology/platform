// Regression for fix-knowledge-search-audience-acl.
//
// The library search face must honour the shared-bundle audience ACL. Before
// the fix `searchLibrary` never passed `groups` to `searchConcepts`, and
// `library-mcp.js` filtered concept hits only by project boundary — so a
// restricted shared page (e.g. audience=owner@example.com) was visible to any
// user's agent. Here the shared copy exists while the caller's own bundle does
// not (the "another cell" shape): a non-member must not see it, the audience
// member must.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-search-acl-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// fd-knowledge 0.1.4 的 resolveInside 对 root 做 realpathSync——目录必须先存在，
// 否则 ENOENT → "invalid shared path"（本地 0.1.3 无此校验，CI 装 0.1.4 才红）。
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });
delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;
delete process.env.LIBRARY_GROUPS;

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const search = await import("../documents-search.js");
await db.initDb();

const OWNER = "owner@example.com";
const QUERY = "ZHIYULOOPPRIVATE";
const TITLE = "Private room note";

store.writeConcept({
  id: "notes/private",
  frontmatter: {
    type: "Note",
    title: TITLE,
    description: "restricted",
    status: "stable",
    audience: OWNER,
    generated: { by: `human:${OWNER}`, at: new Date().toISOString() },
  },
  body: `${QUERY} is only for the room owner audience.`,
});
store.publishConcept("notes/private", { by: OWNER, groups: [OWNER] });
store.deleteConcept("notes/private"); // read as another cell: shared copy only

const conceptIds = (hits) => hits.filter((h) => h.kind === "concept").map((h) => h.id);

test("trusted internal caller (no groups) keeps v1 access", () => {
  assert.ok(conceptIds(search.searchLibrary(QUERY)).includes("notes/private"));
});

test("searchLibrary scopes the shared page by groups", () => {
  assert.equal(
    conceptIds(search.searchLibrary(QUERY, { groups: ["someone-else@corp.com"] })).includes("notes/private"),
    false,
  );
  assert.ok(conceptIds(search.searchLibrary(QUERY, { groups: [OWNER] })).includes("notes/private"));
});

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
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // tolerate non-JSON stdout noise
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

test("library-mcp hides the restricted page from a non-member's groups", async () => {
  const mcp = await McpChild.start({ LIBRARY_GROUPS: "someone-else@corp.com" });
  try {
    const s = await call(mcp, "search_library", { query: QUERY });
    assert.doesNotMatch(s.content[0].text, /notes\/private|Private room note/);
  } finally {
    mcp.stop();
  }
});

test("library-mcp shows the restricted page to the audience member", async () => {
  const mcp = await McpChild.start({ LIBRARY_GROUPS: OWNER });
  try {
    const s = await call(mcp, "search_library", { query: QUERY });
    assert.match(s.content[0].text, /notes\/private/);
  } finally {
    mcp.stop();
  }
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
