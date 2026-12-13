// surface-facet-org-in-owner-overview 4.3: whose inventory does the owner
// overview present? A hosted cell is single-owner. The gateway/admin identities
// that sample or probe it authenticate with their own mailbox, and reading the
// supply-domain org for that caller made the owner's board freeze at the
// operator's own teams (measured 2026-12-08: operator saw 4 teams, tenant had
// 88 cell fleets + 5 org teams). Red before the fix: the route read user.email.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes, ownerInventoryEmail } from "../server/routes/fleets.js";

const TENANT = "tenant@local";
const OPERATOR = "operator@local";
const ADMIN_GROUPS = ["platform:platform-admin"];

async function setup({ caller = OPERATOR, groups = ADMIN_GROUPS, admin = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-overview-identity-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "tenant-1", name: "Tenant team", ownerEmail: TENANT });
  db.createFleet({ id: "operator-1", name: "Operator team", ownerEmail: OPERATOR });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  // The gateway has already authenticated the caller; the route must still
  // answer for the cell's tenant.
  app.use((req, _res, next) => {
    req.user = { email: caller, groups };
    next();
  });
  createFleetRoutes(app, {
    authEnabled: true,
    cellUserEmail: TENANT,
    isAdminUser: (u) => admin && (u?.groups ?? []).includes(ADMIN_GROUPS[0]),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    get: (p) => fetch(`${base}${p}`),
    close: () => new Promise((r) => server.close(r)),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("ownerInventoryEmail: cell tenant wins over the caller's mailbox", () => {
  assert.equal(ownerInventoryEmail({ cellUserEmail: TENANT }, { email: OPERATOR }), TENANT);
  // Self-hosted: no cellUserEmail → caller identity.
  assert.equal(ownerInventoryEmail({}, { email: OPERATOR }), OPERATOR);
  assert.equal(ownerInventoryEmail(null, { email: OPERATOR }), OPERATOR);
  // Blank/whitespace cellUserEmail must not shadow the caller.
  assert.equal(ownerInventoryEmail({ cellUserEmail: "  " }, { email: OPERATOR }), OPERATOR);
});

test("GET /overview: an admin operator reads the tenant's inventory", async () => {
  const h = await setup();
  try {
    const res = await h.get("/api/fleets/overview");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.owner, TENANT, "response names the inventory owner");
    assert.equal(body.total, 1, "only the tenant's fleet is counted");
    const ids = (body.fleets ?? []).map((f) => f.id);
    assert.deepEqual(ids, ["tenant-1"]);
    assert.ok(!ids.includes("operator-1"), "the operator's own fleet never leaks in");
  } finally {
    await h.close();
    h.cleanup();
  }
});

test("GET /overview: a non-admin stranger still gets 403", async () => {
  const h = await setup({ caller: "stranger@local", groups: ["user"], admin: false });
  try {
    const res = await h.get("/api/fleets/overview");
    assert.equal(res.status, 403);
  } finally {
    await h.close();
    h.cleanup();
  }
});

test("GET /overview: the supply-domain org is read as the tenant too", async () => {
  // Stub facet: it answers for whoever x-facet-user names, and records who that
  // was — the whole point is WHICH identity the overview asks as.
  const seen = [];
  const stub = express();
  stub.get("/api/fleets", (req, res) => {
    let email = "";
    try {
      const raw = String(req.headers["x-facet-user"] ?? "");
      email = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")).email ?? "";
    } catch {
      email = "";
    }
    seen.push({ email, token: String(req.headers["x-facet-token"] ?? "") });
    const fleets =
      email === TENANT
        ? [{ id: "facet-tenant", name: "Org only team", state: "draft", sourcePackId: "pack-Z" }]
        : [{ id: "facet-operator", name: "Operator org team", state: "draft", sourcePackId: "pack-Q" }];
    res.json({ fleets });
  });
  const stubServer = await new Promise((resolve) => {
    const s = stub.listen(0, "127.0.0.1", () => resolve(s));
  });
  const prevBase = process.env.FACET_BASE_URL;
  const prevToken = process.env.FACET_INTERNAL_TOKEN;
  process.env.FACET_BASE_URL = `http://127.0.0.1:${stubServer.address().port}`;
  process.env.FACET_INTERNAL_TOKEN = "test-token";
  const h = await setup();
  try {
    const res = await h.get("/api/fleets/overview");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(seen.map((s) => s.email), [TENANT], "facet was asked as the tenant");
    assert.equal(seen[0].token, "test-token");
    const ids = (body.fleets ?? []).map((f) => f.id);
    assert.ok(ids.includes("facet-tenant"), "the tenant's org-only team surfaces");
    assert.ok(ids.includes("tenant-1"));
    assert.ok(!ids.includes("facet-operator"), "the operator's org never leaks in");
    const orgOnly = body.fleets.find((f) => f.id === "facet-tenant");
    assert.equal(orgOnly.origin, "facet");
    assert.equal(orgOnly.deployment, "not-deployed");
  } finally {
    await h.close();
    h.cleanup();
    await new Promise((r) => stubServer.close(r));
    if (prevBase === undefined) delete process.env.FACET_BASE_URL;
    else process.env.FACET_BASE_URL = prevBase;
    if (prevToken === undefined) delete process.env.FACET_INTERNAL_TOKEN;
    else process.env.FACET_INTERNAL_TOKEN = prevToken;
  }
});

