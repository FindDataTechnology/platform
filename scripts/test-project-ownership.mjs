#!/usr/bin/env node
// ── Project routes are owner-scoped (fix-project-and-trace-ownership 1.1) ────
//
// Projects write a row with an owner and a shared backing directory. Under auth
// the list and the rename must be owner-or-admin; creating a name that already
// belongs to someone else must NOT attach to their project (that would leak the
// id/path and hand out a rename surface). Auth-off keeps the single-user
// contract (one owner, everything visible).
//
//   node --test scripts/test-project-ownership.mjs

import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "project-owner-"));
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PROJECTS_ROOT = path.join(tmpRoot, "projects");
process.env.CRON_STORAGE_PATH = path.join(tmpRoot, "cron");

const db = await import("../db.js");
const documents = await import("../documents.js");
const collections = await import("../collections.js");
const cron = await import("../cron.js");
const { registerMiscRoutes } = await import("../server/routes/misc.js");

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

await db.initDb();

const harness = async ({ authEnabled }) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-user"];
    const groups = String(req.headers["x-test-groups"] ?? "").split(",").filter(Boolean);
    req.user = who ? { email: String(who), groups } : null;
    next();
  });
  registerMiscRoutes({
    app,
    db,
    documents,
    collections,
    cron,
    catalog: {},
    authEnabled,
    isAdminUser: (u) => Boolean(u?.groups?.includes?.("admin")),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (user, method, url, body, groups = "") => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(user ? { "x-test-user": user } : {}),
        ...(groups ? { "x-test-groups": groups } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { call, close: () => server.close() };
};

test("auth on: a project is visible and renameable only by its owner (or admin)", async () => {
  const h = await harness({ authEnabled: true });
  try {
    const created = await h.call("alice@example.com", "POST", "/api/projects", { name: "Alice Project" });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id;

    const aliceList = await h.call("alice@example.com", "GET", "/api/projects");
    assert.ok(aliceList.body.projects.some((p) => p.id === id), "owner sees it");

    const bobList = await h.call("bob@example.com", "GET", "/api/projects");
    assert.ok(!bobList.body.projects.some((p) => p.id === id), "stranger's list must not carry it");
    assert.ok(!JSON.stringify(bobList.body).includes("Alice Project"), "not even the name crosses the wire");

    const bobRename = await h.call("bob@example.com", "PATCH", `/api/projects/${id}`, { name: "Hijacked" });
    assert.equal(bobRename.status, 404, "a stranger cannot rename it (and learns nothing)");

    const adminList = await h.call("ops@example.com", "GET", "/api/projects", undefined, "admin");
    assert.ok(adminList.body.projects.some((p) => p.id === id), "an admin sees it");

    const ownerRename = await h.call("alice@example.com", "PATCH", `/api/projects/${id}`, { name: "Renamed" });
    assert.equal(ownerRename.status, 200, "the owner can rename it");
  } finally { h.close(); }
});

test("auth on: a stranger cannot attach to an existing project by re-posting its name", async () => {
  const h = await harness({ authEnabled: true });
  try {
    const created = await h.call("alice@example.com", "POST", "/api/projects", { name: "Shared Name" });
    assert.equal(created.status, 200);
    const bobSame = await h.call("bob@example.com", "POST", "/api/projects", { name: "Shared Name" });
    assert.equal(bobSame.status, 409, "name collision must not attach the stranger to alice's project");
    assert.ok(!bobSame.body.id, "no id leaks on refusal");
  } finally { h.close(); }
});

test("auth off keeps the single-user contract: every project is visible", async () => {
  const h = await harness({ authEnabled: false });
  try {
    const created = await h.call(null, "POST", "/api/projects", { name: "Desktop Project" });
    assert.equal(created.status, 200);
    const list = await h.call(null, "GET", "/api/projects");
    assert.ok(list.body.projects.some((p) => p.id === created.body.id));
    const rename = await h.call(null, "PATCH", `/api/projects/${created.body.id}`, { name: "Desktop Renamed" });
    assert.equal(rename.status, 200);
  } finally { h.close(); }
});
