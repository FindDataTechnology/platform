// us-dashboard-read-honest：GET /api/ability-ops/:ability/:op 统一 read envelope。
import test from "node:test";
import assert from "node:assert/strict";
import { registerAbilityOpsRoutes } from "../facet/ability-ops-routes.js";
import { readEnvelope, readEnvelopeError, defaultAbilityOpsProviders } from "../lib/ability-ops.js";

function fakeApp() {
  const routes = new Map();
  return {
    get: (p, h) => routes.set(p, h),
    async call(p, req = {}) {
      const pathname = p.split("?")[0];
      const segs = pathname.split("/");
      const params = { ability: decodeURIComponent(segs[3] ?? ""), op: decodeURIComponent(segs[4] ?? "") };
      const h = routes.get("/api/ability-ops/:ability/:op");
      if (!h) throw new Error(`no route GET ${pathname}`);
      let status = 200;
      let body = null;
      const headers = {};
      const res = {
        setHeader(k, v) { headers[k.toLowerCase()] = v; },
        status(n) { status = n; return this; },
        json(v) { body = v; return this; },
      };
      const qs = p.includes("?") ? p.slice(p.indexOf("?") + 1) : "";
      const query = Object.fromEntries(new URLSearchParams(qs).entries());
      await h({ params, query: { ...query, ...(req.query ?? {}) }, body: req.body ?? {} }, res);
      return { status, body, headers };
    },
  };
}

const NOW = "2026-12-31T00:00:00.000Z";

test("read envelope: success carries data, sources and sampledAt", async () => {
  const app = fakeApp();
  registerAbilityOpsRoutes(app, {
    now: () => NOW,
    providers: {
      "demo/op": async () => ({ data: { rows: [1, 2] }, sources: [{ id: "s1", label: "来源一" }] }),
    },
  });
  const res = await app.call("/api/ability-ops/demo/op");
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "read-envelope/1");
  assert.deepEqual(res.body.data, { rows: [1, 2] });
  assert.deepEqual(res.body.sources, [{ id: "s1", label: "来源一" }]);
  assert.equal(res.body.sampledAt, NOW);
  assert.equal(res.headers["cache-control"], "no-store");
});

test("read envelope: upstream error is ok:false with reason and code (never data 0)", async () => {
  const app = fakeApp();
  registerAbilityOpsRoutes(app, {
    now: () => NOW,
    providers: {
      "demo/boom": async () => { throw new Error("connection refused"); },
      "demo/soft-error": async () => ({ ok: false, reason: "upstream 503", code: "UPSTREAM_503" }),
    },
  });
  const thrown = await app.call("/api/ability-ops/demo/boom");
  assert.equal(thrown.status, 502);
  assert.equal(thrown.body.ok, false);
  assert.equal(thrown.body.data, null);
  assert.equal(thrown.body.code, "OP_UPSTREAM_ERROR");
  assert.match(thrown.body.reason, /connection refused/);
  assert.equal(thrown.body.sampledAt, NOW);

  const soft = await app.call("/api/ability-ops/demo/soft-error");
  assert.equal(soft.status, 502);
  assert.equal(soft.body.ok, false);
  assert.equal(soft.body.code, "UPSTREAM_503");
});

test("read envelope: honest empty is ok:true with reason and empty data", async () => {
  const app = fakeApp();
  registerAbilityOpsRoutes(app, {
    now: () => NOW,
    providers: { "demo/empty": async () => ({ empty: true, reason: "no rows in range", sources: [{ id: "db" }] }) },
  });
  const res = await app.call("/api/ability-ops/demo/empty");
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.data, []);
  assert.equal(res.body.reason, "no rows in range");
  assert.deepEqual(res.body.sources, [{ id: "db" }]);
});

test("read envelope: missing op is 404 OP_NOT_IMPLEMENTED; bad args is 400", async () => {
  const app = fakeApp();
  registerAbilityOpsRoutes(app, { now: () => NOW, providers: {} });
  const missing = await app.call("/api/ability-ops/demo/nope");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.code, "OP_NOT_IMPLEMENTED");

  const badArgsApp = fakeApp();
  registerAbilityOpsRoutes(badArgsApp, { providers: { "demo/op": async () => ({ data: 1 }) } });
  const bad = await badArgsApp.call("/api/ability-ops/demo/op?args=not-json");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "OP_ARGS_INVALID");
});

test("read envelope: built-in providers answer with real sources and sampledAt", async () => {
  const app = fakeApp();
  registerAbilityOpsRoutes(app, { providers: defaultAbilityOpsProviders });
  const res = await app.call("/api/ability-ops/facet-gateway-operations/gateway.catalog-health");
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.ok(res.body.data && typeof res.body.data.value === "number" && res.body.data.value > 0);
  assert.ok(res.body.sources.length > 0);
  assert.match(res.body.sampledAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("readEnvelope helpers keep the contract shape", () => {
  const ok = readEnvelope({ data: [1], sources: ["x"], sampledAt: NOW });
  assert.equal(ok.schema, "read-envelope/1");
  assert.equal(ok.reason, undefined);
  const err = readEnvelopeError({ reason: "r", code: "C", sampledAt: NOW });
  assert.equal(err.ok, false);
  assert.equal(err.data, null);
  assert.equal(err.code, "C");
});
