#!/usr/bin/env node
// ── List-mutation refresh events (refresh-mutated-lists-on-events) ──────────
//
// Pins the seam: every path that changes a user-visible list emits the
// existing WS event, and the mounted lists consume it instead of waiting for
// a manual reload.
//   - reject broadcasts `skills_changed` (promote already did) — same shape.
//   - the socket re-dispatches both events as window events.
//   - the affected surfaces listen (candidates, owner inbox, cockpit).
//
//   node --test scripts/test-mutation-refresh-events.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";
import http from "node:http";
import { readFileSync } from "node:fs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-refresh-"));
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.PLATFORM_DATA_DIR = tmp;

const dbModule = await import("../db.js");
await dbModule.initDb();
const { createSkillEvolutionRoutes } = await import("../server/skill-evolution-routes.js");

const broadcasts = [];
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { email: "owner@test", groups: [] };
  next();
});
createSkillEvolutionRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", broadcast: (m) => broadcasts.push(m) });
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, resolve));
const call = (method, p, body) =>
  fetch(`http://127.0.0.1:${server.address().port}${p}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const seedCandidate = (id) =>
  dbModule.getDb()
    .prepare(
      `INSERT INTO skill_candidates (id, name, description, body, evidence, status, proposed_by, created_at)
       VALUES (?, ?, 'd', 'b', '{}', 'candidate', 'owner@test', '2026-01-01')`,
    )
    .run(id, id);

const src = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("reject broadcasts skills_changed so candidate lists re-read", async () => {
  seedCandidate("reject-me");
  broadcasts.length = 0;
  const res = await call("POST", "/api/skill-evolution/candidates/reject-me/reject", { reason: "narrow" });
  assert.equal(res.status, 200);
  assert.ok(
    broadcasts.some((m) => m.type === "skills_changed"),
    "reject must emit the same refresh event as promote",
  );
});

test("promote and reject emit one skills_changed each (accept/reject parity)", () => {
  const route = src("server/skill-evolution-routes.js");
  for (const marker of ['router.post("/candidates/:id/promote"', 'router.post("/candidates/:id/reject"']) {
    const at = route.indexOf(marker);
    assert.ok(at > 0, `${marker} exists`);
    assert.match(route.slice(at), /type: "skills_changed"/);
  }
  assert.equal((route.match(/type: "skills_changed"/g) ?? []).length, 2);
});

test("the socket re-dispatches both events as window events", () => {
  const ws = src("web/src/hooks/useWebSocket.ts");
  assert.match(ws, /CustomEvent\("skills_changed"\)/);
  assert.match(ws, /CustomEvent\("decision_revoked"/);
});

test("every affected surface consumes its event", () => {
  assert.match(src("web/src/components/skills/SkillCandidatesView.tsx"), /addEventListener\("skills_changed"/);
  assert.match(src("web/src/pages/InboxPage.tsx"), /addEventListener\("decision_revoked"/);
  assert.match(src("web/src/pages/FleetsPage.tsx"), /addEventListener\("decision_revoked"/);
});
