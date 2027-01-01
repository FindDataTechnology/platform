// Explicit room conclusion → draft knowledge (openspec: room-knowledge-bridge).
// Run: node --test scripts/test-room-knowledge-promotion.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "room-promote-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
const db = await import("../db.js");
const knowledge = await import("../knowledge-store.js");
const { promoteRoomConclusion, PromotionNotFound } = await import("../zhiyu-promote.js");
await db.initDb();

const rows = new Map();
const bySource = (resource) => knowledge.listConcepts({ includeBody: true })
  .find((c) => (c.frontmatter?.sources || []).some((s) => s?.resource === resource));
const reader = (roomId, seq) => {
  const row = rows.get(`${roomId}/${seq}`);
  if (!row) throw new PromotionNotFound("room row not found");
  return row;
};

test("3.1 first promotion writes a draft with zhiyu provenance", async () => {
  rows.set("zy_r/7", { kind: "agent", content: "结论：口径改为 A。", visibility: "shared" });
  const row = reader("zy_r", 7);
  const { page, created } = promoteRoomConclusion({
    roomId: "zy_r", seq: 7, content: row.content, participants: ["甲", "乙"], bySource,
  });
  assert.equal(created, true);
  assert.equal(page.status, "draft");
  assert.equal(page.trust, "unverified");
  assert.equal(page.frontmatter.sources[0].resource, "zhiyu:zy_r/7");
  assert.ok(page.body.includes("甲、乙"));
  assert.ok(!JSON.stringify(page.frontmatter).includes("verified"));
});

test("3.1 repeat with unchanged content is byte-identical; changed content refreshes in place", () => {
  const file = path.join(tmp, "knowledge", "zhiyu", "zy_r", "7.md");
  const before = fs.readFileSync(file, "utf8");
  const repeat = promoteRoomConclusion({ roomId: "zy_r", seq: 7, content: "结论：口径改为 A。", participants: ["甲", "乙"], bySource });
  assert.equal(repeat.created, false);
  assert.equal(fs.readFileSync(file, "utf8"), before);

  const changed = promoteRoomConclusion({ roomId: "zy_r", seq: 7, content: "结论：口径改为 B。", participants: ["甲", "乙"], bySource });
  assert.equal(changed.page.id, repeat.page.id);
  assert.notEqual(changed.page.generatedAt, repeat.page.generatedAt);
  assert.ok(changed.page.body.includes("口径改为 B"));
});

test("3.1 unreadable source throws and writes nothing", () => {
  const before = knowledge.listConcepts({ includeBody: true }).length;
  assert.throws(() => reader("zy_r", 999), PromotionNotFound);
  assert.equal(knowledge.listConcepts({ includeBody: true }).length, before);
});

test("3.2 a non-member gets 404 and creates no concept", async () => {
  const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
  const express = (await import("express")).default;
  const app = express();
  const promoted = [];
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "zy-promote-route-")),
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    callAgent: async () => ({ text: "答" }),
    settleTurn: async () => {},
    promoteRoom: { bySource, write: (input) => { promoted.push(input); return { ...input }; } },
    ssePollMs: 20,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const post = async (p, email, body = {}) => {
      const r = await fetch(`${base}${p}`, { method: "POST", headers: { "x-user": email, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const roomId = (await post("/api/zhiyu/rooms", "owner@x", { title: "私密房" })).body.room.id;
    const row = zhiyu.store.messageAppend({ roomId, kind: "agent", content: "不可外传的结论", meta: { event: "decision" } });
    const stranger = await post(`/api/zhiyu/rooms/${roomId}/messages/${row.seq}/promote`, "stranger@x");
    assert.equal(stranger.status, 404, "non-member cannot confirm the room exists");
    assert.deepEqual(promoted, [], "no concept was written");
    const owner = await post(`/api/zhiyu/rooms/${roomId}/messages/${row.seq}/promote`, "owner@x");
    assert.equal(owner.status, 200, "a room member can promote");
    assert.match(promoted[0].frontmatter.sources[0].resource, /^zhiyu:zy_/);
  } finally {
    srv.close();
  }
});
