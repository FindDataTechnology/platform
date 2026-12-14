// archive-linked-fleet-on-run-domain 真边界反测 — 运行域的 facet 服务写允许表（x-facet-token +
// x-facet-owner）必须放行 state=archived 的 PATCH。EX15 生产实测：归档按钮 → 运行域 401
// （allowlist 只有 active/paused）→ facet 502 → 本地与运行域双双停在 paused。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";
import { AUTH_EXEMPT_SERVICE } from "../server/auth.js";

const TOKEN = "facet-service-token";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-svc-write-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "fl_svc", name: "投研交易舱", ownerEmail: "owner@x", state: "paused", sourcePackId: "pack_1" });
  setFleetDatabase(db);
  process.env.FACET_INTERNAL_TOKEN = TOKEN;
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@x", authEnabled: true });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        patch: (id, body, extraHeaders = {}) =>
          fetch(`${base}/api/fleets/${id}`, {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              "x-facet-token": TOKEN,
              "x-facet-owner": "owner@x",
              ...extraHeaders,
            },
            body: JSON.stringify(body),
          }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })),
        del: (id, owner = "owner@x", extraHeaders = {}) =>
          fetch(`${base}/api/fleets/${id}`, {
            method: "DELETE",
            headers: {
              "content-type": "application/json",
              "x-facet-token": TOKEN,
              "x-facet-owner": owner,
              ...extraHeaders,
            },
          }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })),
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("service write allowlist admits PATCH state=archived (EX15: was 401)", async () => {
  const h = await setup();
  try {
    const r = await h.patch("fl_svc", { state: "archived" });
    assert.equal(r.status, 200);
    assert.equal(r.body.fleet.state, "archived");
  } finally {
    await h.close();
  }
});

test("repeat archive over the service channel is terminal 409, not a second write", async () => {
  const h = await setup();
  try {
    await h.patch("fl_svc", { state: "archived" });
    const r = await h.patch("fl_svc", { state: "archived" });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /archived/i);
  } finally {
    await h.close();
  }
});

test("write stays narrowed: a state write carrying an extra key is refused", async () => {
  const h = await setup();
  try {
    const r = await h.patch("fl_svc", { state: "active", name: "改名" });
    assert.equal(r.status, 401);
  } finally {
    await h.close();
  }
});

test("service channel admits fleet DELETE (linked-fleet deletion propagation 4.3)", async () => {
  const h = await setup();
  try {
    const r = await h.del("fl_svc");
    assert.equal(r.status, 200);
    assert.equal(r.body.dissolved, true);
    assert.equal(r.body.fleet.state, "archived");
  } finally {
    await h.close();
  }
});

test("service DELETE still enforces owner match: another owner is refused 403", async () => {
  const h = await setup();
  try {
    const r = await h.del("fl_svc", "intruder@y");
    assert.equal(r.status, 403);
  } finally {
    await h.close();
  }
});

test("service DELETE does not widen to member/credential subroutes", async () => {
  const h = await setup();
  try {
    const r = await h.del("fl_svc/credentials/bench");
    assert.equal(r.status, 401);
  } finally {
    await h.close();
  }
});

const gateExempt = (method, path) => AUTH_EXEMPT_SERVICE.some((e) => e.method === method && e.re.test(path));

test("session gate exempts only the fleet-detail DELETE, not subroutes or other methods", () => {
  assert.equal(gateExempt("DELETE", "/api/fleets/fl_svc"), true);
  assert.equal(gateExempt("DELETE", "/api/fleets/fl_svc/members"), false);
  assert.equal(gateExempt("DELETE", "/api/fleets/fl_svc/credentials/bench"), false);
  assert.equal(gateExempt("GET", "/api/fleets/fl_svc"), false);
  assert.equal(gateExempt("PUT", "/api/fleets/fl_svc"), false);
});