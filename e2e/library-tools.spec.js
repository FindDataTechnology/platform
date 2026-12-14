import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Library index + MCP tools integration (rebuild-knowledge-as-file-library).
//
// Self-contained on purpose: this spec does NOT round-trip through the
// playwright webServer. It runs the REAL ingest in-process (documents.js
// against a private SQLite file), then drives the library MCP child
// (stdio JSON-RPC) over that same file — worker process and its spawned
// children share one filesystem view, which cannot be assumed across the
// webServer boundary in every environment. The REST surface is covered by
// documents-react.spec.js (UI) against the webServer.

const MARKER = "WUMPUS-CORPUS-MARKER-778899";

test.describe("library index + tools", () => {
  let dbDir;
  let db;
  let search;
  let documents;
  let files;
  let docId;
  let fileDocId;

  test.beforeAll(async () => {
    dbDir = mkdtempSync(path.join(os.tmpdir(), "paas-lib-tools-"));
    process.env.DB_PATH = path.join(dbDir, "app.db");
    // UPLOADS_DIR resolves through paths.js at import time; pointing
    // PLATFORM_DATA_DIR at the same temp root keeps upload originals inside
    // the sandbox (fetch_document_file reads them from there).
    process.env.PLATFORM_DATA_DIR = dbDir;
    db = await import("../db.js");
    await db.initDb();
    search = await import("../documents-search.js");
    documents = await import("../documents.js");
    files = await import("../server/routes/files.js");
    await documents.initStore({ broadcast: () => {} });

    // Real ingest through the production path: local extraction + chunking.
    const r = await documents.addDocument({
      type: "markdown",
      name: "searchable.md",
      content: `# Searchable Doc\n\nThe quick brown fox jumps over the lazy dog near the riverbank.\n\n## Notes\n\n${MARKER} body text that must never be injected wholesale into a prompt.`,
    });
    expect(r.status).toBe("ready");
    docId = r.id;

    // A document WITH a retained original (composer-attachment shape): the
    // extraction pipeline plus saveUploadFile storing the bytes the way the
    // POST /api/documents route does.
    const r2 = await documents.addDocument({
      type: "markdown",
      name: "with-original.md",
      content: "# Has Original\n\nplain body",
    });
    fileDocId = r2.id;
    const stored = await files.saveUploadFile(Buffer.from("PK-ORIGINAL-BYTES-0xA"), "合同终稿.docx", fileDocId);
    expect(stored.rel).toContain(fileDocId);
  });

  test.afterAll(() => {
    rmSync(dbDir, { recursive: true, force: true });
  });

  test("ingest chunks are searchable through the MCP tools", async () => {
    const mcp = await McpChild.start(dbDir);
    const tools = await mcp.call("tools/list", {});
    const toolNames = tools.result.tools.map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "list_library",
        "search_library",
        "read_document",
        "fetch_document_file",
        "read_page",
        "write_page",
        "verify_page",
        "link_pages",
      ]),
    );

    const list = await mcp.call("tools/call", { name: "list_library", arguments: {} });
    expect(list.result.content[0].text).toContain("searchable.md");
    expect(list.result.content[0].text).toContain("status=ready");

    const hit = await mcp.call("tools/call", {
      name: "search_library",
      arguments: { query: "riverbank" },
    });
    expect(hit.result.content[0].text).toContain("searchable.md");
    expect(hit.result.content[0].text).toContain("riverbank");

    const none = await mcp.call("tools/call", {
      name: "search_library",
      arguments: { query: "京都" },
    });
    // The answer opens with the rung header on purpose (library-semantic-rung
    // R3): an empty result and an empty result BECAUSE the semantic lane was
    // down must not read the same. So assert both halves instead of anchoring
    // "No matches" to the first character — the header precedes it.
    expect(none.result.content[0].text).toMatch(/^\(rung: keyword/);
    expect(none.result.content[0].text).toContain("No matches");

    const page = await mcp.call("tools/call", {
      name: "read_document",
      arguments: { doc_id: docId },
    });
    expect(page.result.content[0].text).toContain("Searchable Doc");
    expect(page.result.content[0].text).toContain("[end of document]");

    const bad = await mcp.call("tools/call", {
      name: "read_document",
      arguments: { doc_id: "does-not-exist" },
    });
    expect(bad.result.isError).toBe(true);
    await mcp.stop();
  });

  test("fetch_document_file lands the retained original in the workspace", async () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), "paas-lib-ws-"));
    const mcp = await McpChild.start(dbDir, { AGENT_WORKSPACE: ws });

    const got = await mcp.call("tools/call", {
      name: "fetch_document_file",
      arguments: { doc_id: fileDocId },
    });
    expect(got.result.isError).toBeFalsy();
    expect(got.result.content[0].text).toContain("Saved original");
    // The retained bytes reach the workspace under the sanitized doc name
    // (CJK collapses per the files.js rule); content must be byte-identical.
    const { readdirSync, readFileSync } = await import("node:fs");
    const names = readdirSync(ws);
    expect(names).toHaveLength(1);
    expect(readFileSync(path.join(ws, names[0])).toString()).toBe("PK-ORIGINAL-BYTES-0xA");

    // A doc without a retained original errors explicitly and never falls
    // back to writing extracted text as a fake file.
    const none = await mcp.call("tools/call", {
      name: "fetch_document_file",
      arguments: { doc_id: docId },
    });
    expect(none.result.isError).toBe(true);
    expect(none.result.content[0].text).toContain("was not retained");
    expect(none.result.content[0].text).toContain("read_document");
    expect(readdirSync(ws)).toHaveLength(1);

    const unknown = await mcp.call("tools/call", {
      name: "fetch_document_file",
      arguments: { doc_id: "does-not-exist" },
    });
    expect(unknown.result.isError).toBe(true);

    await mcp.stop();
    rmSync(ws, { recursive: true, force: true });
  });

  test("deleting the document removes its chunks from search", async () => {
    await documents.removeDocument(docId);
    expect(search.searchLibrary("riverbank")).toEqual([]);
    const mcp = await McpChild.start(dbDir);
    const hit = await mcp.call("tools/call", {
      name: "search_library",
      arguments: { query: "riverbank" },
    });
    // Same header contract as above: the rung line opens every answer.
    expect(hit.result.content[0].text).toMatch(/^\(rung: keyword/);
    expect(hit.result.content[0].text).toContain("No matches");
    await mcp.stop();
  });

  test("@doc:/@collection: expansions carry light context, not source text", async () => {
    // Body larger than the 220-char summary window, with the marker placed
    // well past it — its absence proves only the bounded summary is injected.
    const filler = "R".repeat(600);
    const r = await documents.addDocument({
      type: "markdown",
      name: "expand-me.md",
      content: `# Expand Me\n\nShort intro line.\n\n${filler}\n\n${MARKER} deep in the body.`,
    });
    db.createCollection({
      id: "col-x",
      name: "Xpand Set",
      description: null,
      created_at: new Date().toISOString(),
    });
    db.addDocumentToCollection("col-x", r.id);

    const { expandDocRefs } = await import("../server/skills.js");
    const docOut = await expandDocRefs({ db }, `@doc:${r.id} please summarize`);
    expect(docOut).toContain("summary:");
    expect(docOut).toContain("mcp__library__read_document");
    expect(docOut).not.toContain(MARKER); // body beyond the summary stays out
    expect(docOut).not.toContain(filler);
    expect(docOut).toContain("please summarize"); // the user's words stay

    const colOut = await expandDocRefs({ db }, `@collection:col-x and go`);
    expect(colOut).toContain("1 document(s)");
    expect(colOut).toContain("mcp__library__search_library");

    const unknown = await expandDocRefs({ db }, "@doc:missing-id what is this");
    expect(unknown).toContain("unavailable");
  });

  test("project boundary: a scoped child sees its project ∪ shared only", async () => {
    // Self-contained documents: the delete test earlier in this file removes
    // the shared fixtures, so this case mints its own (the FK from
    // collection_documents to documents would otherwise fail).
    const aDoc = await documents.addDocument({ type: "markdown", name: "boundary-a.md", content: "# A\n\nalpha only body" });
    const bDoc = await documents.addDocument({ type: "markdown", name: "boundary-b.md", content: "# B\n\nbeta only body" });
    // Two projects; one collection each; plus an unattributed (shared) one.
    const stamp = Date.now();
    const pA = db.upsertProjectByName(`projA-${stamp}`, `/projects/projA-${stamp}`);
    const pB = db.upsertProjectByName(`projB-${stamp}`, `/projects/projB-${stamp}`);
    db.createCollection({ id: `col-a-${stamp}`, name: "A only", description: null, created_at: new Date().toISOString(), project_id: pA.id });
    db.createCollection({ id: `col-b-${stamp}`, name: "B only", description: null, created_at: new Date().toISOString(), project_id: pB.id });
    db.createCollection({ id: `col-shared-${stamp}`, name: "Shared", description: null, created_at: new Date().toISOString(), project_id: null });
    db.addDocumentToCollection(`col-a-${stamp}`, aDoc.id);
    db.addDocumentToCollection(`col-b-${stamp}`, bDoc.id);

    // A child scoped to project A must NOT see project B's document at all.
    const scoped = await McpChild.start(dbDir, { LIBRARY_PROJECT_ID: pA.id });
    const list = await scoped.call("tools/call", { name: "list_library", arguments: {} });
    const text = list.result.content[0].text;
    expect(text).toContain("A only");
    expect(text).toContain("Shared");
    expect(text).not.toContain("B only");

    // Reading project B's doc answers exactly like an unknown id (no existence
    // leak), and its collection is likewise "does not exist".
    const peek = await scoped.call("tools/call", { name: "read_document", arguments: { doc_id: bDoc.id } });
    expect(peek.result.isError).toBe(true);
    expect(peek.result.content[0].text).toContain("does not exist");
    const badCol = await scoped.call("tools/call", { name: "list_library", arguments: { collection: `col-b-${stamp}` } });
    expect(badCol.result.isError).toBe(true);
    expect(badCol.result.content[0].text).toContain("does not exist");

    // The in-boundary doc still reads normally.
    const ok = await scoped.call("tools/call", { name: "read_document", arguments: { doc_id: aDoc.id } });
    expect(ok.result.isError).toBeFalsy();
    expect(ok.result.content[0].text).toContain("alpha only body");

    // No scope env = the pre-change whole-account view (both projects visible).
    const unscoped = await McpChild.start(dbDir);
    const all = await unscoped.call("tools/call", { name: "list_library", arguments: {} });
    expect(all.result.content[0].text).toContain("B only");

    // Collection whitelist (3.2): a KB-pinned member sees exactly the pinned
    // collections ∪ shared — narrower than a project boundary.
    const pinned = await McpChild.start(dbDir, { LIBRARY_COLLECTIONS: `col-a-${stamp}` });
    const pinnedList = await pinned.call("tools/call", { name: "list_library", arguments: {} });
    const ptext = pinnedList.result.content[0].text;
    expect(ptext).toContain("A only");
    expect(ptext).toContain("Shared");
    expect(ptext).not.toContain("B only");
    // Out-of-whitelist read answers like an unknown id.
    const ppeek = await pinned.call("tools/call", { name: "read_document", arguments: { doc_id: bDoc.id } });
    expect(ppeek.result.isError).toBe(true);
    expect(ppeek.result.content[0].text).toContain("does not exist");
  });
});

// Minimal MCP stdio client for the spec: newline-delimited JSON-RPC, one
// pending promise per id. Mirrors what dsh-mcp-client does on the real path.
class McpChild {
  static async start(dbDir, extraEnv = {}) {
    const child = spawn("node", ["server/library-mcp.js"], {
      env: { ...process.env, DB_PATH: path.join(dbDir, "app.db"), ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcp = new McpChild(child);
    child.stdout.on("data", mcp.#onData);
    child.stderr.on("data", () => {}); // db.js open line etc. — stderr is fine
    const init = await mcp.call("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "e2e-probe", version: "0" },
    });
    expect(init.result.serverInfo.name).toBe("library");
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
    return this.#send(method, params, false);
  }

  notify(method, params) {
    return this.#send(method, params, true);
  }

  #send(method, params, isNotification) {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      if (!isNotification) this.#pending.set(id, resolve);
      this.#child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", ...(isNotification ? {} : { id }), method, params }) + "\n",
      );
      if (isNotification) resolve();
    });
  }

  async stop() {
    this.#child.kill();
    await new Promise((r) => this.#child.once("exit", r));
  }
}
