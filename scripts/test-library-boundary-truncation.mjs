// fix-library-boundary-scoped-truncation: the project boundary must apply
// BEFORE `limit`/the 200-doc cap, so a visible doc ranked below the
// account-wide cutoff is still found/listed instead of answering "No matches".
//
// Run: node --test scripts/test-library-boundary-truncation.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(os.tmpdir(), "lib-boundary-"));
const DB = path.join(tmp, "app.db");
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = DB;

const db = await import("../db.js");
const search = await import("../documents-search.js");
await db.initDb();

// Two projects. B is inserted first and its docs repeat the query term, so it
// owns the account-wide top of the FTS ranking and the first 200 list rows.
const B_COUNT = 200;
const A_COUNT = 201;
db.createCollection({ id: "col-a", name: "Team A", description: "", created_at: new Date().toISOString(), project_id: "team-a" });
db.createCollection({ id: "col-b", name: "Team B", description: "", created_at: new Date().toISOString(), project_id: "team-b" });
for (let i = 0; i < B_COUNT; i++) {
  const id = `b-${i}`;
  db.upsertDocument({ id, name: `Bdoc${i}`, type: "md", status: "ready", added_at: new Date().toISOString(), source_text: "contract contract contract contract" });
  db.replaceDocumentChunks(id, `Bdoc${i}`, search.chunkText("contract contract contract contract"));
  db.addDocumentToCollection("col-b", id);
}
for (let i = 0; i < A_COUNT; i++) {
  const id = `a-${i}`;
  db.upsertDocument({ id, name: `Adoc${i}`, type: "md", status: "ready", added_at: new Date().toISOString(), source_text: "contract" });
  db.replaceDocumentChunks(id, `Adoc${i}`, search.chunkText("contract"));
  db.addDocumentToCollection("col-a", id);
}

class McpChild {
  static async start(extraEnv = {}) {
    const child = spawn("node", ["server/library-mcp.js"], {
      env: { ...process.env, DB_PATH: DB, ...extraEnv },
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
      try { msg = JSON.parse(line); } catch { continue; } // tolerate stray log lines on stdout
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
  mcp.call("tools/call", { name, arguments: args }).then((r) => r.result.content[0].text);

const BOUNDARY = { LIBRARY_PROJECT_ID: "team-a", LIBRARY_BOUND: "1" };

test("boundary-scoped search finds a visible doc ranked below the global cutoff", async () => {
  const mcp = await McpChild.start(BOUNDARY);
  const text = await call(mcp, "search_library", { query: "contract", limit: 10 });
  assert.doesNotMatch(text, /No matches/, "a visible match must not read as none");
  assert.match(text, /Adoc\d+/, "team A's doc is returned");
  mcp.stop();
});

test("boundary-scoped list caps the VISIBLE set, not the whole library", async () => {
  const mcp = await McpChild.start(BOUNDARY);
  const text = await call(mcp, "list_library", {});
  assert.match(text, /Documents \(200, listing truncated\)/, "200 visible docs, still more");
  assert.match(text, /Adoc\d+/, "team A's docs are listed");
  assert.doesNotMatch(text, /Bdoc\d+/, "team B's docs are not visible");
  mcp.stop();
});

test("a genuine no-match under the boundary still says so", async () => {
  const mcp = await McpChild.start(BOUNDARY);
  const text = await call(mcp, "search_library", { query: "zzzznomatch" });
  assert.match(text, /No matches/);
  mcp.stop();
});

test("no boundary keeps the pre-change whole-account view", async () => {
  const mcp = await McpChild.start();
  const text = await call(mcp, "list_library", {});
  assert.match(text, /Documents \(200, listing truncated\)/);
  assert.match(text, /Bdoc\d+/, "whole-account listing includes the first-inserted docs");
  mcp.stop();
});

test.after(() => {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});
