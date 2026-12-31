// host 数据客户端（us-dashboard-read-honest）：envelope → data / error / empty / provenance。
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorkbenchData, wiredWidgetsForData } from "../src/workbench/data-client.ts";

function spec() {
  return {
    groups: [
      {
        id: "g",
        widgets: [
          { id: "static-text", type: "text", static: true, text: "hi" },
          { id: "metric-a", type: "metric", ability: "ability-a", op: "a.metric" },
          { id: "table-b", type: "table", ability: "ability-b", op: "b.table" },
          { id: "table-c", type: "table", ability: "ability-c", op: "c.table" },
          { id: "unwired", type: "table", ability: "ability-unknown", op: "x.table" },
        ],
      },
    ],
  };
}

const ABILITIES = ["ability-a", "ability-b", "ability-c"];

function mockFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push(String(url));
    return handler(String(url), init);
  };
  impl.calls = calls;
  return impl;
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("wiredWidgetsForData skips static, unwired and missing ability", () => {
  const ids = wiredWidgetsForData(spec(), ABILITIES).map((w) => w.id);
  assert.deepEqual(ids, ["metric-a", "table-b", "table-c"]);
});

test("success envelope fills data + provenance (sources/sampledAt)", async () => {
  const fetchImpl = mockFetch(async (url) => {
    if (url.includes("ability-a")) {
      return jsonResponse(200, { ok: true, data: { value: 42, label: "A" }, sources: [{ id: "s", label: "来源" }], sampledAt: "2026-12-31T00:00:00.000Z" });
    }
    if (url.includes("ability-b")) {
      return jsonResponse(200, { ok: true, data: [{ id: "r1" }], sources: ["packs"], sampledAt: "2026-12-31T00:00:01.000Z" });
    }
    return jsonResponse(200, { ok: true, data: { value: 7 }, sources: [], sampledAt: "2026-12-31T00:00:02.000Z" });
  });
  const out = await loadWorkbenchData(spec(), { abilities: ABILITIES, fetchImpl });
  assert.deepEqual(out.data["metric-a"], { value: 42, label: "A" });
  assert.deepEqual(out.data["table-b"], [{ id: "r1" }]);
  assert.equal(out.states["metric-a"], undefined);
  assert.equal(fetchImpl.calls.length, 3);
  assert.ok(fetchImpl.calls.every((u) => u.startsWith("/api/ability-ops/")));
  assert.deepEqual(out.provenance["metric-a"].sources, [{ id: "s", label: "来源" }]);
  assert.equal(out.provenance["metric-a"].sampledAt, "2026-12-31T00:00:00.000Z");
});

test("HTTP error / ok:false sets error state with reason and no data (never 0)", async () => {
  const fetchImpl = mockFetch(async (url) => {
    if (url.includes("ability-a")) return jsonResponse(404, { ok: false, reason: "op 未实现：ability-a/a.metric", code: "OP_NOT_IMPLEMENTED" });
    if (url.includes("ability-b")) return jsonResponse(502, { ok: false, reason: "upstream down", code: "OP_UPSTREAM_ERROR" });
    return jsonResponse(500, {});
  });
  const out = await loadWorkbenchData(spec(), { abilities: ABILITIES, fetchImpl });
  assert.match(out.states["metric-a"].error.reason, /op 未实现/);
  assert.equal(out.states["metric-a"].error.code, "OP_NOT_IMPLEMENTED");
  assert.equal(out.data["metric-a"], undefined);
  assert.equal(out.states["table-b"].error.reason, "upstream down");
  assert.equal(out.data["table-b"], undefined);
  assert.equal(out.states["table-c"].error.reason, "HTTP 500");
  assert.equal(out.data["table-c"], undefined);
});

test("network failure sets error state OP_FETCH_FAILED", async () => {
  const fetchImpl = mockFetch(async () => { throw new Error("Failed to fetch"); });
  const out = await loadWorkbenchData({ groups: [{ id: "g", widgets: [{ id: "w", type: "metric", ability: "ability-a", op: "a.metric" }] }] }, { abilities: ABILITIES, fetchImpl });
  assert.equal(out.states.w.error.code, "OP_FETCH_FAILED");
  assert.match(out.states.w.error.reason, /Failed to fetch/);
  assert.equal(out.data.w, undefined);
});

test("honest empty keeps ok:true + reason and records provenance", async () => {
  const fetchImpl = mockFetch(async () => jsonResponse(200, { ok: true, data: [], sources: [{ id: "db" }], sampledAt: "2026-12-31T01:00:00.000Z", reason: "no rows in range" }));
  const out = await loadWorkbenchData({ groups: [{ id: "g", widgets: [{ id: "w", type: "table", ability: "ability-a", op: "a.metric" }] }] }, { abilities: ABILITIES, fetchImpl });
  assert.equal(out.states.w.empty.reason, "no rows in range");
  assert.equal(out.states.w.error, undefined);
  assert.deepEqual(out.data.w, []);
  assert.equal(out.provenance.w.reason, "no rows in range");
  assert.equal(out.provenance.w.sampledAt, "2026-12-31T01:00:00.000Z");
});
