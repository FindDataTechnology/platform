// hosted-workspace — hosted volume create + claim forwarding
// (openspec: hosted-workspace-on-platform 2.2 / 2.3)
//
// Pins the contract the spec states:
//   · create for an owner → directory under WORKSPACE_ROOT, id + handle, NO path
//   · idempotent re-entry → same id + handle, no duplicate/failure
//   · WORKSPACE_ROOT unset → 501, nothing created (rollback)
//   · 自助注册 admission → a non-admin cannot create under another tenant
//   · claim face forwards to the host and passes its verdict through unchanged
//     (two claims: one ok, one reason:"claimed"; service-down → never "ok")
//
// Run: node --test test/hosted-workspace.test.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { registerHostedWorkspaceRoutes } from "../server/routes/hosted-workspace.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-ws-"));

let server;

async function boot({ authEnabled = false, isAdmin = false } = {}) {
  const app = express();
  app.use(express.json());
  // A per-test ctx: authEnabled + isAdmin drive the admission branch; db upsert is
  // a no-op stub (the directory is the deliverable, the row is bookkeeping).
  app.use((req, _res, next) => {
    if (authEnabled && req.headers["x-user"]) {
      req.user = { email: req.headers["x-user"], groups: isAdmin ? ["admin"] : [] };
    }
    next();
  });
  registerHostedWorkspaceRoutes({
    app,
    authEnabled,
    isAdminUser: (u) => Array.isArray(u?.groups) && u.groups.includes("admin"),
    db: { upsertProjectByName: () => ({ id: "x" }) },
  });
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}

before(() => {
  process.env.WORKSPACE_ROOT = path.join(tmpRoot, "workspaces");
  delete process.env.WORKSPACE_SERVICE_URL;
});

after(() => {
  server?.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const post = async (url, body, headers = {}) => {
  const r = await fetch(url + "/api/workspaces/hosted", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

test("create for an owner: directory under WORKSPACE_ROOT, id + handle, no path", async () => {
  const { srv, url } = await boot();
  try {
    const { status, body } = await post(url, { ownerKind: "fleet", ownerId: "acme-ops" });
    assert.equal(status, 200);
    assert.ok(typeof body.id === "string" && body.id.startsWith("ws_"), "returns a workspace id");
    assert.ok(typeof body.handle === "string" && body.handle.length > 0, "returns a claim handle");
    assert.equal("path" in body, false, "never returns the absolute path");
    assert.equal("dir" in body, false);
    const dir = path.join(process.env.WORKSPACE_ROOT, "fleet", "acme-ops");
    assert.ok(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), "directory created");
    assert.equal(JSON.stringify(body).includes(process.env.WORKSPACE_ROOT), false, "response never leaks the root");
  } finally {
    srv.close();
  }
});

test("idempotent re-entry: same id + handle, no duplicate failure", async () => {
  const { srv, url } = await boot();
  try {
    const a = await post(url, { ownerKind: "fleet", ownerId: "dup-owner" });
    const b = await post(url, { ownerKind: "fleet", ownerId: "dup-owner" });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.id, b.body.id, "same id on re-entry");
    assert.equal(a.body.handle, b.body.handle, "same handle on re-entry");
    const count = fs.readdirSync(path.join(process.env.WORKSPACE_ROOT, "fleet")).filter((d) => d === "dup-owner").length;
    assert.equal(count, 1, "exactly one directory, no duplicate");
  } finally {
    srv.close();
  }
});

test("WORKSPACE_ROOT unset: 501 and nothing created (rollback)", async () => {
  const saved = process.env.WORKSPACE_ROOT;
  delete process.env.WORKSPACE_ROOT;
  const { srv, url } = await boot();
  try {
    const { status, body } = await post(url, { ownerKind: "fleet", ownerId: "nope" });
    assert.equal(status, 501);
    assert.ok(body.error, "explains it is unconfigured");
    // nothing under the tmp root's workspaces dir was made for this owner
    const probe = path.join(saved, "fleet", "nope");
    assert.equal(fs.existsSync(probe), false, "no directory created for the unconfigured owner");
  } finally {
    process.env.WORKSPACE_ROOT = saved;
    srv.close();
  }
});

test("traversal / bad segment is refused, not sanitized", async () => {
  const { srv, url } = await boot();
  try {
    for (const bad of ["../etc", "a/b", "", "x".repeat(200), "..", "/abs", ".hidden"]) {
      const { status } = await post(url, { ownerKind: "fleet", ownerId: bad });
      assert.equal(status, 400, `ownerId ${JSON.stringify(bad)} must 400`);
    }
  } finally {
    srv.close();
  }
});

test("自助注册 admission: a non-admin cannot create under another tenant; admin can", async () => {
  const nonAdmin = await boot({ authEnabled: true, isAdmin: false });
  try {
    const self = await post(nonAdmin.url, { ownerKind: "fleet", ownerId: "alice@test" }, { "x-user": "alice@test" });
    assert.equal(self.status, 200, "may create own tenant");
    const other = await post(nonAdmin.url, { ownerKind: "fleet", ownerId: "bob@test" }, { "x-user": "alice@test" });
    assert.equal(other.status, 403, "may NOT create another tenant's workspace");
  } finally {
    nonAdmin.srv.close();
  }
  const admin = await boot({ authEnabled: true, isAdmin: true });
  try {
    const any = await post(admin.url, { ownerKind: "fleet", ownerId: "bob@test" }, { "x-user": "root@test" });
    assert.equal(any.status, 200, "admin may create any tenant");
  } finally {
    admin.srv.close();
  }
});

// ── claim forwarding (2.3) ──────────────────────────────────────────────────
// A fake workspace host that arbitrates exactly like fd-workspace-mcp: one
// holder per unit; a second claim returns 409 {ok:false, reason:"claimed"}.
function fakeHost() {
  const held = new Map(); // `${tenant}/${unit}` -> holder
  const srv = http.createServer((req, res) => {
    const m = /^\/v1\/tenants\/([^/]+)\/(claim|renew|release)\/([^/]+)$/.exec(req.url || "");
    if (!m) {
      res.writeHead(404).end("{}");
      return;
    }
    const [, tenant, action, unit] = m;
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { holder } = JSON.parse(body || "{}");
      const key = `${tenant}/${unit}`;
      const cur = held.get(key);
      if (action === "claim") {
        if (cur && cur !== holder) {
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, reason: "claimed", holder: cur }));
          return;
        }
        held.set(key, holder);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, holder }));
      } else if (action === "release") {
        if (cur === holder) held.delete(key);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}

const postClaim = async (base, id, action, body, headers = {}) => {
  const r = await fetch(`${base}/api/workspaces/hosted/${id}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

test("claim forwards to the host: one wins, a second gets reason:claimed", async () => {
  const host = await fakeHost();
  process.env.WORKSPACE_SERVICE_URL = host.url;
  const { srv, url } = await boot();
  try {
    const a = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "agentA" });
    assert.equal(a.status, 200);
    assert.equal(a.body.ok, true);
    const b = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "agentB" });
    assert.equal(b.status, 409, "second claim conflicts");
    assert.equal(b.body.ok, false);
    assert.equal(b.body.reason, "claimed", "verdict is the host's, passed through");
    // release frees it
    await postClaim(url, "ws_x", "release", { tenant: "acme", unit: "u1", holder: "agentA" });
    const c = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "agentB" });
    assert.equal(c.status, 200, "after release the unit is claimable");
    assert.equal(c.body.ok, true);
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    srv.close();
    host.srv.close();
  }
});

test("claim face unconfigured → 501; service unreachable → 502 never ok", async () => {
  delete process.env.WORKSPACE_SERVICE_URL;
  const { srv, url } = await boot();
  try {
    const unconf = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "a" });
    assert.equal(unconf.status, 501, "no service → not enabled");

    process.env.WORKSPACE_SERVICE_URL = "http://127.0.0.1:1"; // nothing listens
    const unreach = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "a" });
    assert.equal(unreach.status, 502);
    assert.equal(unreach.body.ok, false, "unreachable is never reported as a confirmed claim");
    assert.equal(unreach.body.reason, "service-unreachable");
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    srv.close();
  }
});

// ── metering (spec req 3) ──────────────────────────────────────────────────
// A successful claim emits ONE lease.claimed event to the existing Wanxing
// fleet ingest (shape: {id, source, agent, kind, ts, payload}); release emits
// lease.expired so holder-seconds are computable. Rejected claims and
// unconfigured/down ingest emit nothing and never change the verdict.
function fakeIngest() {
  const events = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        for (const e of JSON.parse(body || "{}").events ?? []) events.push(e);
      } catch { /* ignore */ }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ accepted: events.length }));
    });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, events, url: `http://127.0.0.1:${srv.address().port}` })));
}

test("claim emits one lease.claimed metering event carrying the caller principal", async () => {
  const host = await fakeHost();
  const ingest = await fakeIngest();
  process.env.WORKSPACE_SERVICE_URL = host.url;
  process.env.FLEET_INGEST_URL = ingest.url;
  process.env.FLEET_INGEST_TOKEN = "meter-token";
  const { srv, url } = await boot({ authEnabled: true });
  try {
    const r = await postClaim(url, "ws_x", "claim", { tenant: "alice@test", unit: "u1", holder: "agentA" }, { "x-user": "alice@test" });
    assert.equal(r.status, 200);
    assert.equal(ingest.events.length, 1, "exactly one metering event on claim success");
    const ev = ingest.events[0];
    assert.equal(ev.kind, "lease.claimed");
    assert.equal(ev.source, "platform:hosted-workspace");
    assert.equal(ev.agent, "workspace:alice@test");
    assert.equal(ev.payload.unit, "u1");
    assert.equal(ev.payload.holder, "agentA");
    assert.equal(ev.payload.tenant, "alice@test");
    assert.equal(ev.payload.principal, "alice@test", "caller principal recorded");
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    delete process.env.FLEET_INGEST_URL;
    delete process.env.FLEET_INGEST_TOKEN;
    srv.close();
    host.srv.close();
    ingest.srv.close();
  }
});

test("a rejected claim emits nothing; a successful release emits lease.expired", async () => {
  const host = await fakeHost();
  const ingest = await fakeIngest();
  process.env.WORKSPACE_SERVICE_URL = host.url;
  process.env.FLEET_INGEST_URL = ingest.url;
  process.env.FLEET_INGEST_TOKEN = "meter-token";
  const { srv, url } = await boot();
  try {
    await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "agentA" });
    assert.equal(ingest.events.length, 1);
    const lost = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "agentB" });
    assert.equal(lost.status, 409);
    assert.equal(ingest.events.length, 1, "a rejected claim is not metered");
    const rel = await postClaim(url, "ws_x", "release", { tenant: "acme", unit: "u1", holder: "agentA" });
    assert.equal(rel.status, 200);
    assert.equal(ingest.events.length, 2);
    assert.equal(ingest.events[1].kind, "lease.expired", "release closes the holder-seconds interval");
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    delete process.env.FLEET_INGEST_URL;
    delete process.env.FLEET_INGEST_TOKEN;
    srv.close();
    host.srv.close();
    ingest.srv.close();
  }
});

test("metering is inert when the ingest is unconfigured or unreachable — claim still succeeds", async () => {
  const host = await fakeHost();
  process.env.WORKSPACE_SERVICE_URL = host.url;
  delete process.env.FLEET_INGEST_URL;
  delete process.env.FLEET_INGEST_TOKEN;
  const { srv, url } = await boot();
  try {
    const unconf = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u1", holder: "a" });
    assert.equal(unconf.status, 200, "unconfigured metering never blocks a claim");

    process.env.FLEET_INGEST_URL = "http://127.0.0.1:1";
    process.env.FLEET_INGEST_TOKEN = "t";
    const down = await postClaim(url, "ws_x", "claim", { tenant: "acme", unit: "u2", holder: "b" });
    assert.equal(down.status, 200, "unreachable ingest never blocks a claim");
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    delete process.env.FLEET_INGEST_URL;
    delete process.env.FLEET_INGEST_TOKEN;
    srv.close();
    host.srv.close();
  }
});

