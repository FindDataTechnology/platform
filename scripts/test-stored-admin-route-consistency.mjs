#!/usr/bin/env node
// ── stored-admin route consistency (fix-stored-admin-route-consistency) ──────
//
// The defect: /api/auth/me and /api/roles* answer "admin" through
// makeIsAdminUser (admin group ∪ stored admin flag), but the vendor / market /
// onboarding routes still derived admin from adminGroups only. A user who was
// granted admin via /settings/roles (stored flag, no group) was therefore 403
// on those routes while the rest of the gateway called them admin.
//
// These tests pass the composed predicate (`isAdminUser`) the gateway now
// threads into each register call. Run against the pre-fix code the parameter
// is ignored and every stored-admin case is 403 ⇒ red; after the fix it is
// 200 ⇒ green. Vendor membership/ownership gating is asserted unchanged.
//
//   node --test scripts/test-stored-admin-route-consistency.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { test, after } from "node:test";

import { createPackRegistry } from "../gateway/packs.js";
import { registerVendorRoutes } from "../gateway/vendors.js";
import { registerOnboardingRoutes } from "../gateway/vendor-onboarding.js";
import { registerMarketRoutes } from "../gateway/market.js";
import { createRoleStore, makeIsAdminUser } from "../gateway/roles.js";

const tmp = mkdtempSync(path.join(tmpdir(), "stored-admin-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const registry = createPackRegistry({ file: path.join(tmp, "packs.db") });

// Stored-flag admin: the flag lives in the role store; groups stay empty.
const roleStore = createRoleStore({ file: path.join(tmp, "roles.json"), env: {} });
const STORED_ADMIN = "stored@admin.test";
roleStore.set(STORED_ADMIN, { admin: true });
const isAdminUser = makeIsAdminUser({ adminGroups: ["admins"], store: roleStore });

const resolveUser = (req) => {
  const raw = req.headers["x-test-session"];
  if (!raw) return null;
  try {
    const doc = JSON.parse(raw);
    return typeof doc?.email === "string" ? { email: doc.email, groups: doc.groups ?? [] } : null;
  } catch {
    return null;
  }
};
const rejectUnauthenticated = (_req, res) => res.status(401).json({ error: "Authentication required" });

const fake = { probeAnswer: ["t1", "t2"], writerCalls: [] };
const writer = {
  configured: true,
  async write(args) {
    fake.writerCalls.push(args);
    return { path: `/${args.serverName}/` };
  },
};
const probe = async () => fake.probeAnswer;
const sub2api = {
  async readUser(userId) {
    return { balance: 0, status: "active", email: userId };
  },
  async adjustBalance() {
    return { ok: true };
  },
};

const app = express();
app.use(express.json({ limit: "1mb" }));
const ADMIN = ["admins"];
// The gateway now passes BOTH adminGroups (legacy) and the composed predicate.
registerVendorRoutes(app, { vendors: registry.vendors, resolveUser, rejectUnauthenticated, adminGroups: ADMIN, isAdminUser });
registerOnboardingRoutes(app, {
  vendors: registry.vendors,
  onboarding: registry.onboarding,
  resolveUser,
  rejectUnauthenticated,
  adminGroups: ADMIN,
  isAdminUser,
  deps: { writer, probe, tiers: { free: { servers: 99, publishesPerHour: 10 } }, log: { warn() {} } },
});
registerMarketRoutes(app, {
  registry,
  vendors: registry.vendors,
  market: registry.market,
  resolveUser,
  rejectUnauthenticated,
  adminGroups: ADMIN,
  isAdminUser,
  deps: { sub2api, shareRate: 0.3 },
});

// The vendor is owned by someone else; STORED_ADMIN is neither owner nor member.
const OWNER = "owner@acme.test";
const ORDINARY = "ordinary@else.test";
const server = http.createServer(app);
const base = await new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${server.address().port}`)));
after(() => {
  server.closeAllConnections?.();
  server.close();
  registry.close();
});

const H = (email, groups = []) => ({ "x-test-session": JSON.stringify({ email, groups }), "Content-Type": "application/json" });
const post = (p, email, body, groups = []) => fetch(`${base}${p}`, { method: "POST", headers: H(email, groups), body: JSON.stringify(body) });
const get = (p, email, groups = []) => fetch(`${base}${p}`, { headers: H(email, groups) });
const goodMaterial = () => ({
  serverEndpoint: "https://mcp.acme.test/mcp",
  license: "MIT",
  domain: { name: "acme-supply" },
  surface: { tools: [{ name: "t1" }, { name: "t2" }], commercialTools: ["t1", "t2"] },
});

const mk = await post("/api/vendors", OWNER, { slug: "acme", displayName: "Acme", contact: "ops@acme.test" });
assert.equal(mk.status, 201);

test("stored admin (no group) can read a vendor it does not own", async () => {
  const r = await get("/api/vendors/acme", STORED_ADMIN);
  assert.equal(r.status, 200, "stored-admin should pass the vendor member-or-admin lane");
  assert.equal((await r.json()).role, "admin");
});

test("stored admin (no group) can read vendor earnings", async () => {
  const r = await get("/api/vendors/acme/earnings", STORED_ADMIN);
  assert.equal(r.status, 200, "stored-admin should pass the market earnings admin lane");
});

test("stored admin (no group) can submit onboarding for a vendor it does not own", async () => {
  const r = await post("/api/vendors/acme/onboarding", STORED_ADMIN, { serverName: "admin-tools", material: goodMaterial() });
  assert.equal(r.status, 200, "stored-admin should pass the onboarding admin bind");
  assert.equal((await r.json()).submission.status, "onboarded");
});

test("ordinary user (no group, no stored flag) still 403 on all three lanes", async () => {
  assert.equal((await get("/api/vendors/acme", ORDINARY)).status, 403);
  assert.equal((await get("/api/vendors/acme/earnings", ORDINARY)).status, 403);
  const onb = await post("/api/vendors/acme/onboarding", ORDINARY, { serverName: "intruder", material: goodMaterial() });
  assert.equal(onb.status, 403);
  assert.equal((await onb.json()).code, "vendor-membership-required");
});

test("vendor owner membership gating is unchanged", async () => {
  assert.equal((await get("/api/vendors/acme", OWNER)).status, 200);
});
