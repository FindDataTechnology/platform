// REST concept search: human read face over the same searchConcepts used by
// the library MCP. Run: node --test scripts/test-knowledge-search.mjs
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-search-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// fd-knowledge 0.1.4 的 resolveInside 对 root 做 realpathSync——目录必须先存在
// （CI 装 0.1.4 抛 invalid shared path；本地 0.1.3 无此校验恒绿）。
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });
delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
await db.initDb();

const write = (id, frontmatter, body) => store.writeConcept({ id, frontmatter: { type: "Note", title: id, description: id, status: "stable", ...frontmatter }, body });
write("notes/probe-open", { title: "Probe Open" }, "zhiyuknowledgeprobe open marker body");
write("notes/probe-old", { title: "Probe Old", status: "deprecated", superseded_by: "/notes/probe-new" }, "zhiyuknowledgeprobe old marker body");
write("notes/probe-new", { title: "Probe New" }, "replacement page body");
write("notes/probe-legal", { title: "Probe Legal", audience: "legal" }, "zhiyuknowledgeprobe legal marker body");
store.publishConcept("notes/probe-legal", { by: "alice@example.com", groups: ["legal"] });
store.deleteConcept("notes/probe-legal"); // read as another cell: shared copy only
store.rebuildIndex();

const express = (await import("express")).default;
// knowledge-standalone-deploy 2.1: in-process mount is off by default; this probe
// mounts the in-process routes, so it MUST open the migration-window switch.
process.env.PLATFORM_KNOWLEDGE_INPROC = "1";
const { registerKnowledgeRoutes } = await import("../server/routes/knowledge.js");
const app = express();
app.use((req, _res, next) => {
  req.user = { email: req.headers["x-user"] || "tester@example.com", groups: req.headers["x-groups"] ? JSON.parse(req.headers["x-groups"]) : [] };
  next();
});
registerKnowledgeRoutes({ app });
const srv = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
const base = `http://127.0.0.1:${srv.address().port}`;
const search = async (q, groups = []) => {
  const r = await fetch(`${base}/api/knowledge/search?q=${encodeURIComponent(q)}`, { headers: { "x-groups": JSON.stringify(groups) } });
  assert.equal(r.status, 200);
  return r.json();
};

test("1.1 REST search returns the same hit shape as the MCP, with unverified pages kept", async () => {
  const { query, hits } = await search("zhiyuknowledgeprobe", ["legal"]);
  assert.equal(query, "zhiyuknowledgeprobe");
  const hit = hits.find((h) => h.id === "notes/probe-open");
  assert.ok(hit, "the matching concept is returned");
  for (const key of ["id", "title", "snippet", "trust", "stale", "supersededBy", "scope"]) {
    assert.ok(key in hit, `hit carries ${key}`);
  }
  assert.equal(hit.trust, "unverified", "an unreviewed hit is not hidden");
  assert.equal(hit.scope, "own");
});

test("1.1 deprecated hits resolve to the replacement page", async () => {
  const { hits } = await search("zhiyuknowledgeprobe", ["legal"]);
  assert.equal(hits.some((h) => h.id === "notes/probe-old"), false, "the deprecated row is not returned as current");
  const replacement = hits.find((h) => h.id === "notes/probe-new");
  assert.ok(replacement, "the replacement is returned");
  assert.equal(replacement.replacementOf, "notes/probe-old");
});

test("1.1 audience-scoped shared concepts are absent for out-of-audience callers", async () => {
  const legal = await search("zhiyuknowledgeprobe", ["legal"]);
  assert.ok(legal.hits.some((h) => h.id === "notes/probe-legal"), "audience member sees the shared concept");
  const sales = await search("zhiyuknowledgeprobe", ["sales"]);
  assert.equal(sales.hits.some((h) => h.id === "notes/probe-legal"), false, "non-member does not see it");
});

test("1.1 empty query is a no-op, not a whole-bundle dump", async () => {
  const { hits } = await search("");
  assert.deepEqual(hits, []);
});

after(() => srv.close());
