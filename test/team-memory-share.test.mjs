// Team-to-team memory sharing — the paas half (team-to-team-memory-sharing
// 3.1/3.3). fd-memory already enforces the assertion, shared-only partition and
// revocation; these tests pin the paas route's job: owner-only, mint the shared
// fleet token + HMAC assertion, and proxy grant/revoke/list/reads without
// widening the door. A mock fd-memory records what actually reached it, so a
// rejected call is asserted to write nothing upstream — "rejected" alone is not
// enough.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import { registerMemoryRoutes } from "../server/routes/memory.js";

const SECRET = "test-gateway-secret";
const FLEET = { id: "fleetA", ownerEmail: "owner@x" };

function verifyAssertion(raw, fleetId) {
  const [payloadB64, sigB64] = String(raw ?? "").split(".");
  if (!payloadB64 || !sigB64) return false;
  const expected = createHmac("sha256", SECRET).update(payloadB64).digest("base64url");
  if (sigB64 !== expected) return false;
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  return payload.fleetId === fleetId && payload.owner === FLEET.ownerEmail && payload.exp * 1000 > Date.now();
}

// A stand-in for fd-memory: records grant bodies and asserts the owner
// assertion the paas route must mint.
function mockMemory() {
  const grants = [];
  const reads = [];
  const listCalls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      const auth = String(req.headers.authorization ?? "");
      const ok = auth === "Bearer fleet-tok";
      const json = (status, doc) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(doc));
      };
      if (u.pathname === "/memory/shared/grant" && req.method === "POST") {
        const doc = JSON.parse(body || "{}");
        if (!ok || !verifyAssertion(doc.assertion, "fleetA") || doc.partition !== "shared") {
          return json(403, { error: "assertion_invalid" });
        }
        grants.push(doc);
        return json(200, { root: "d-fleetA", reader: doc.reader, action: doc.revoke ? "revoke" : "grant", changed: true });
      }
      if (u.pathname === "/memory/shared/grants" && req.method === "GET") {
        if (!ok || !verifyAssertion(u.searchParams.get("assertion"), "fleetA")) return json(403, { error: "assertion_invalid" });
        listCalls.push(u.search);
        return json(200, { root: "d-fleetA", grants: [{ reader_root: "d-fleetB", granted_at: "2026-12-04T00:00:00Z", note: "" }], total: 1 });
      }
      if (u.pathname === "/memory/shared/reads" && req.method === "GET") {
        if (!ok || !verifyAssertion(u.searchParams.get("assertion"), "fleetA")) return json(403, { error: "assertion_invalid" });
        reads.push(u.search);
        return json(200, { root: "d-fleetA", reads: [{ reader_root: "d-fleetB", page_rel: "shared/notes/pub.md", read_at: "2026-12-04T00:00:00Z" }], total: 1 });
      }
      return json(404, { error: "not_found" });
    });
  });
  return { server, grants, reads, listCalls };
}

const fleetDb = { getFleet: (id) => (id === FLEET.id ? FLEET : null) };
const mint = async (_cfg, { packId, memberId, ownerEmail }) => {
  assert.equal(packId, FLEET.id);
  assert.equal(memberId, "shared");
  assert.equal(ownerEmail, FLEET.ownerEmail);
  return "fleet-tok";
};

const ENV_KEYS = ["CELL_MEMORY_ENABLED", "CELL_MEMORY_URL", "CELL_MEMORY_PLATFORM_TOKEN", "CELL_MEMORY_DATA", "FD_MEMORY_GATEWAY_SECRET"];
const SNAPSHOT = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const [k, v] of Object.entries(SNAPSHOT)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function harness(run, { envOverrides = {}, fleet = fleetDb } = {}) {
  const mem = mockMemory();
  await new Promise((r) => mem.server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: `http://127.0.0.1:${mem.server.address().port}`,
    CELL_MEMORY_PLATFORM_TOKEN: "plat",
    CELL_MEMORY_DATA: "/tmp/unused-team-share",
    FD_MEMORY_GATEWAY_SECRET: SECRET,
    ...envOverrides,
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    if (typeof email === "string" && email) req.user = { email };
    next();
  });
  registerMemoryRoutes({ app, getFleetDatabase: () => fleet, mintMemberToken: mint });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ base, mem });
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => mem.server.close(r));
  }
}

const post = (base, path, body, email = "owner@x") =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(email ? { "x-test-user": email } : {}) },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const get = (base, path, email = "owner@x") =>
  fetch(`${base}${path}`, { headers: email ? { "x-test-user": email } : {} })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

test("owner grant reaches fd-memory with the shared partition and a valid assertion", async () => {
  await harness(async ({ base, mem }) => {
    const { status, body } = await post(base, "/api/memory/team-grant", { fleetId: FLEET.id, reader: "d-fleetB", note: "共享给乙队" });
    assert.equal(status, 200);
    assert.equal(body.action, "grant");
    assert.equal(mem.grants.length, 1);
    assert.equal(mem.grants[0].reader, "d-fleetB");
    assert.equal(mem.grants[0].partition, "shared");
    assert.equal(mem.grants[0].note, "共享给乙队");
  });
});

test("revoke rides the same route and is forwarded as revoke", async () => {
  await harness(async ({ base, mem }) => {
    const { status } = await post(base, "/api/memory/team-grant", { fleetId: FLEET.id, reader: "d-fleetB", revoke: true });
    assert.equal(status, 200);
    assert.equal(mem.grants[0].revoke, true);
  });
});

test("non-owner is rejected and writes no grant upstream", async () => {
  await harness(async ({ base, mem }) => {
    const { status, body } = await post(base, "/api/memory/team-grant", { fleetId: FLEET.id, reader: "d-fleetB" }, "other@x");
    assert.equal(status, 403);
    assert.equal(body.code, "not_owner");
    assert.equal(mem.grants.length, 0);
  });
});

test("an unconfigured gateway secret fails closed (no upstream call)", async () => {
  await harness(async ({ base, mem }) => {
    delete process.env.FD_MEMORY_GATEWAY_SECRET;
    const { status, body } = await post(base, "/api/memory/team-grant", { fleetId: FLEET.id, reader: "d-fleetB" });
    assert.equal(status, 503);
    assert.equal(body.code, "memory_unavailable");
    assert.equal(mem.grants.length, 0);
  });
});

test("an unsafe reader root is refused before any upstream call", async () => {
  await harness(async ({ base, mem }) => {
    for (const reader of ["", "fleetB", "d-fleet B", "x-fleetB"]) {
      const { status } = await post(base, "/api/memory/team-grant", { fleetId: FLEET.id, reader });
      assert.equal(status, 400, `reader ${JSON.stringify(reader)} refused`);
    }
    assert.equal(mem.grants.length, 0);
  });
});

test("grant list and read audit proxy with the assertion and never widen to non-owners", async () => {
  await harness(async ({ base, mem }) => {
    const grants = await get(base, `/api/memory/team-grants?fleetId=${FLEET.id}`);
    assert.equal(grants.status, 200);
    assert.equal(grants.body.grants[0].reader_root, "d-fleetB");
    assert.equal(mem.listCalls.length, 1);

    const reads = await get(base, `/api/memory/team-reads?fleetId=${FLEET.id}&limit=7`);
    assert.equal(reads.status, 200);
    assert.equal(reads.body.reads[0].reader_root, "d-fleetB");
    assert.ok(mem.reads[0].includes("limit=7"));

    const denied = await get(base, `/api/memory/team-reads?fleetId=${FLEET.id}`, "other@x");
    assert.equal(denied.status, 403);
    assert.equal(mem.reads.length, 1, "the rejected read never reached fd-memory");
  });
});

test("unknown fleet is 404", async () => {
  await harness(async ({ base, mem }) => {
    const { status } = await post(base, "/api/memory/team-grant", { fleetId: "fleetNope", reader: "d-fleetB" });
    assert.equal(status, 404);
    assert.equal(mem.grants.length, 0);
  });
});
