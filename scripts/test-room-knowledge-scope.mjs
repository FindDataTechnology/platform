// Room seat knowledge scope + refs (openspec: room-knowledge-bridge).
// Run: node --test scripts/test-room-knowledge-scope.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundCollections, boundProject, roomKnowledgeGroups, roomKnowledgeHits } from "../gateway/zhiyu/room-knowledge.js";

const room = { id: "zy_r", ownerEmail: "owner@x" };
const members = [
  { kind: "user", ref: "owner@x", onBehalfOf: null, state: "active" },
  { kind: "user", ref: "member@x", onBehalfOf: null, state: "active" },
  { kind: "guest", ref: "g1", onBehalfOf: null, state: "active" },
];

test("2.1 guest seats get no group; the owner seat gets its own identity", () => {
  assert.deepEqual(roomKnowledgeGroups({ room, members, sender: { ref: "g1", kind: "guest" } }), []);
  assert.deepEqual(roomKnowledgeGroups({ room, members, sender: { ref: "owner@x", kind: "user" } }), ["owner@x"]);
});

test("2.1 member-bound library collections mirror the profile's library: prefix", () => {
  assert.deepEqual(boundCollections({ knowledge: { collections: ["library:legal", "library:ops", "bogus"] } }), ["legal", "ops"]);
});

test("D4 the room reads the bound team space and hides other teams' pages", async () => {
  assert.equal(boundProject({ knowledge: { project: "team-a" } }), "team-a");
  assert.equal(boundProject({ knowledge: {} }), null);
  const all = [
    { id: "a/mine", title: "A", snippet: "" },
    { id: "b/theirs", title: "B", snippet: "" },
    { id: "shared/note", title: "S", snippet: "" },
  ];
  const getConcept = (id) => ({
    id,
    frontmatter: id.startsWith("a/") ? { project: "team-a" } : id.startsWith("b/") ? { project: "team-b" } : {},
  });
  const { refs } = await roomKnowledgeHits({
    query: "q",
    project: "team-a",
    searchConcepts: async () => all,
    getConcept,
  });
  assert.deepEqual(refs, ["a/mine", "shared/note"], "team A's page and the shared page only; team B is invisible");
});

test("D4 an enabled lane with no bound space reads nothing (deny by default)", async () => {
  const out = await roomKnowledgeHits({
    query: "q",
    scopeRequired: true,
    searchConcepts: async () => [{ id: "a/mine", title: "A", snippet: "" }],
  });
  assert.deepEqual(out, { block: "", refs: [] });
});

test("2.1 guest only sees audience-allowed concepts; private concepts are absent", async () => {
  const all = [
    { id: "notes/shared", title: "Shared", snippet: "public wording" },
    { id: "notes/private", title: "Private", snippet: "owner only" },
  ];
  const guest = await roomKnowledgeHits({
    query: "wording",
    groups: [],
    searchConcepts: async () => all,
    getConcept: (id, { groups }) => (id === "notes/private" && !groups.length ? null : { id }),
  });
  assert.deepEqual(guest.refs, ["notes/shared"]);
  assert.ok(guest.block.includes("/knowledge?page=notes%2Fshared"), "the hit links back to the concept");
  assert.ok(!guest.block.includes("Private"), "no existence leak for the private page");
});

test("2.1 bound collections restrict hits before the audience check", async () => {
  const { refs } = await roomKnowledgeHits({
    query: "ops",
    groups: ["owner@x"],
    collections: ["ops"],
    searchConcepts: async () => [{ id: "legal/a", title: "A", snippet: "" }, { id: "ops/b", title: "B", snippet: "" }],
  });
  assert.deepEqual(refs, ["ops/b"]);
});

test("2.2 refs are deduped, capped at 10, and omitted when no concept was used", async () => {
  const hits = Array.from({ length: 12 }, (_, i) => ({ id: `n/${i}`, title: `T${i}`, snippet: "" }));
  const used = await roomKnowledgeHits({ query: "q", searchConcepts: async () => [...hits, hits[0]] });
  assert.equal(used.refs.length, 10, "cap at ten refs");
  assert.equal(new Set(used.refs).size, 10, "deduped");
  const none = await roomKnowledgeHits({ query: "q", searchConcepts: async () => [] });
  assert.deepEqual(none, { block: "", refs: [] }, "no empty reference field");
});

test("2.2 knowledge lookup failures never block a turn", async () => {
  const result = await roomKnowledgeHits({ query: "q", searchConcepts: () => Promise.reject(new Error("library down")) });
  assert.deepEqual(result, { block: "", refs: [] });
});

test("2.2 agent message rows carry deduped refs, and only when concepts were used", async () => {
  const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
  const express = (await import("express")).default;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-room-knowledge-"));
  const app = express();
  const prompts = [];
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    callAgent: async (_member, { text }) => {
      prompts.push(text);
      return { text: "答" };
    },
    settleTurn: async () => {},
    knowledgeBlock: async () => ({ block: "### 资料库命中 / Library hits\n- [A](/knowledge?page=notes%2Fa)：x", refs: ["notes/a", "notes/a", "notes/b"] }),
    memoryBlock: async () => "",
    voiceRoute: async ({ agents }) => ({ basis: "agents", recipients: [{ id: agents[0].id }], receipt: false }),
    ssePollMs: 30,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const post = async (p, body, email = "owner@x") => {
      const r = await fetch(`${base}${p}`, { method: "POST", headers: { "x-user": email, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return r.json();
    };
    const roomId = (await post("/api/zhiyu/rooms", { title: "知识房" })).room.id;
    zhiyu.store.memberAdd({ roomId, kind: "agent", ref: "kn", display: "知识席" });
    await post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "@知识席 查一下" });
    for (let i = 0; i < 60; i += 1) {
      if (zhiyu.store.messagesAfter(roomId, 0, {}).some((m) => m.kind === "agent")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const rows = zhiyu.store.messagesAfter(roomId, 0, {});
    const answer = rows.find((m) => m.kind === "agent");
    assert.ok(answer, "the agent answered");
    assert.deepEqual(answer.meta.knowledgeRefs, ["notes/a", "notes/b"], "refs are deduped on the message row");
    assert.ok(prompts.some((p) => p.includes("资料库命中")), "the block reached the seat prompt");
    assert.ok(!answer.content.includes("资料库命中"), "the model body was not rewritten");
  } finally {
    srv.close();
  }
});

test("2.2 no concept used ⇒ no knowledgeRefs field at all", async () => {
  const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
  const express = (await import("express")).default;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-room-knowledge-empty-"));
  const app = express();
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => ({ email: req.headers["x-user"] || "owner@x", groups: [] }),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    callAgent: async () => ({ text: "答" }),
    settleTurn: async () => {},
    knowledgeBlock: async () => ({ block: "", refs: [] }),
    ssePollMs: 30,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const roomId = (await (await fetch(`${base}/api/zhiyu/rooms`, { method: "POST", headers: { "x-user": "owner@x", "Content-Type": "application/json" }, body: JSON.stringify({ title: "空" }) })).json()).room.id;
    zhiyu.store.memberAdd({ roomId, kind: "agent", ref: "kn", display: "知识席" });
    await fetch(`${base}/api/zhiyu/rooms/${roomId}/messages`, { method: "POST", headers: { "x-user": "owner@x", "Content-Type": "application/json" }, body: JSON.stringify({ content: "@知识席 在吗" }) });
    for (let i = 0; i < 60; i += 1) {
      if (zhiyu.store.messagesAfter(roomId, 0, {}).some((m) => m.kind === "agent")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const answer = zhiyu.store.messagesAfter(roomId, 0, {}).find((m) => m.kind === "agent");
    assert.ok(answer);
    assert.equal("knowledgeRefs" in answer.meta, false, "no empty field on the row");
  } finally {
    srv.close();
  }
});

test("5.1 gateway initializes the knowledge index before searching", () => {
  const src = fs.readFileSync(fileURLToPath(new URL("../gateway/zhiyu/index.js", import.meta.url)), "utf8");
  assert.match(src, /await db\.initDb\(\)/, "gateway must open the index DB; cells do not boot for it");
  assert.match(src, /knowledge\.rebuildIndex\(\)/, "the gateway bundle is not rebuilt by a cell boot");
});

test("5.1 a guest cannot inherit the owner's own-bundle audience", async () => {
  const hits = [{ id: "notes/private", title: "Private", snippet: "legal wording" }];
  const getConcept = () => ({ id: "notes/private", scope: "own", frontmatter: { audience: "legal" } });
  const guest = await roomKnowledgeHits({ query: "wording", groups: [], searchConcepts: async () => hits, getConcept });
  const legal = await roomKnowledgeHits({ query: "wording", groups: ["legal"], searchConcepts: async () => hits, getConcept });
  const admin = await roomKnowledgeHits({ query: "wording", groups: ["platform"], searchConcepts: async () => hits, getConcept });
  assert.deepEqual(guest.refs, []);
  assert.deepEqual(legal.refs, ["notes/private"]);
  assert.deepEqual(admin.refs, ["notes/private"]);
});
