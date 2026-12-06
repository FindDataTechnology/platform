// facet-fleet-run-readout — singular client contract: honest failure classes,
// cache, read-only (GET only), and the facet-side block overlay driven by the
// PRODUCTION factory (createRunBridgeClient), not a hand-shaped stub
// (unify-facet-run-domain-clients).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";
import { overlayRunBlocks } from "../facet/fleets-routes.js";

function client(fetchImpl, { baseUrl = "http://rd", token = "t" } = {}) {
  return createRunBridgeClient({ baseUrl, token, fetchImpl });
}
function res(status, body) {
  return { status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) };
}

describe("run-domain client — singular implementation", () => {
  it("exports one client with both read (view) and fetchRun (snapshot)", () => {
    const c = createRunBridgeClient({ baseUrl: "http://rd", token: "t" });
    assert.equal(typeof c.read, "function", "read is a real method on the single client");
    assert.equal(typeof c.fetchRun, "function");
    assert.equal(typeof c.resolveFleetId, "function");
  });

  it("nothing under facet/ imports the retired run-domain-client module", () => {
    const dir = join(import.meta.dirname, "..", "facet");
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".js")) continue;
      const src = readFileSync(join(dir, f), "utf8");
      assert.ok(!src.includes('from "./run-domain-client.js"'), `${f} still imports run-domain-client.js`);
      assert.ok(!src.includes("run-domain-client.js"), `${f} still references run-domain-client.js`);
    }
  });
});

describe("run-domain client — honest failure classes, cache, read-only", () => {
  it("unconfigured when no base/token: zero requests", async () => {
    let called = 0;
    const c = createRunBridgeClient({ baseUrl: "", token: "", fetchImpl: () => { called++; return Promise.resolve(res(200, {})); } });
    const r = await c.read({ ownerEmail: "o@x", packId: "p" });
    assert.deepEqual(r, { ok: false, reason: "unconfigured" });
    assert.equal(called, 0);
  });

  it("404 → no_fleet", async () => {
    const c = client(() => Promise.resolve(res(404, { code: "run_readout_no_fleet" })));
    const r = await c.read({ ownerEmail: "o@x", packId: "p" });
    assert.equal(r.reason, "no_fleet");
  });

  it("5xx / throw → unreachable", async () => {
    const c = client(() => Promise.resolve(res(500, {})));
    assert.equal((await c.read({ ownerEmail: "o@x", packId: "p" })).reason, "unreachable");
    const c2 = client(() => Promise.reject(new Error("ECONNREFUSED")));
    assert.equal((await c2.read({ ownerEmail: "o@x", packId: "p" })).reason, "unreachable");
  });

  it("ok → view; caches (second call no request); only GET sent", async () => {
    let calls = 0; const methods = [];
    const fetchImpl = (_url, opts) => { calls++; methods.push(opts.method); return Promise.resolve(res(200, { blocks: [{ block: "decisions", state: "ready", data: { open: 2 } }] })); };
    const c = client(fetchImpl);
    const r1 = await c.read({ ownerEmail: "o@x", packId: "p" });
    assert.equal(r1.ok, true);
    assert.equal(r1.view.blocks[0].block, "decisions");
    await c.read({ ownerEmail: "o@x", packId: "p" }); // cached
    assert.equal(calls, 1, "cache hit: no second request");
    assert.ok(methods.every((m) => m === "GET"), "read-only: only GET");
  });

  it("missing owner/pack → no_fleet without request", async () => {
    const c = client(() => { throw new Error("should not call"); });
    assert.equal((await c.read({ ownerEmail: "", packId: "p" })).reason, "no_fleet");
  });
});

// ── facet overlay: runtime blocks from run domain, org blocks local, honest absence ──
const baseView = () => ({
  surface: "platform",
  blocks: [
    { block: "team", state: "ready", data: { members: [] } },
    { block: "kpi", state: "absent", absentReason: "no_reported_kpis" },
    { block: "decisions", state: "absent", absentReason: "no_open_decisions" },
    { block: "orchestration", state: "ready", data: {} },
    { block: "spend", state: "absent", absentReason: "no_run_records" },
  ],
});
const fleet = { ownerEmail: "o@x", sourcePackId: "pack-1" };

// The production factory drives these: the overlay path is covered against the
// object 壹座 actually injects (createRunBridgeClient), not a hand-built stub.
const runClientOk = client(() => Promise.resolve(res(200, { blocks: [
  { block: "decisions", state: "ready", data: { open: 3 } },
  { block: "kpi", state: "ready", data: { series: [1] } },
] })));
const runClientUnreachable = client(() => Promise.resolve(res(500, {})));
const runClientNoFleet = client(() => Promise.resolve(res(404, { code: "run_readout_no_fleet" })));
const runClientUnconfigured = createRunBridgeClient({ baseUrl: "", token: "" });

describe("overlayRunBlocks", () => {
  it("run domain ok: runtime blocks overlaid, org blocks untouched", async () => {
    const v = await overlayRunBlocks({ view: baseView(), fleet, runClient: runClientOk });
    const dec = v.blocks.find((b) => b.block === "decisions");
    assert.equal(dec.state, "ready");
    assert.equal(dec.data.open, 3);
    // org blocks kept local
    assert.equal(v.blocks.find((b) => b.block === "team").state, "ready");
    assert.equal(v.runDomain.linked, true);
  });

  it("run domain unreachable: run blocks absent with explicit reason (not 0/running)", async () => {
    const v = await overlayRunBlocks({ view: baseView(), fleet, runClient: runClientUnreachable });
    for (const id of ["decisions", "kpi", "spend"]) {
      const b = v.blocks.find((x) => x.block === id);
      assert.equal(b.state, "absent");
      assert.equal(b.absentReason, "run_domain_unreachable");
    }
    assert.equal(v.runDomain.linked, false);
  });

  it("no fleet / unconfigured → distinct reasons", async () => {
    const v1 = await overlayRunBlocks({ view: baseView(), fleet, runClient: runClientNoFleet });
    assert.equal(v1.blocks.find((b) => b.block === "decisions").absentReason, "no_run_domain_fleet");
    const v2 = await overlayRunBlocks({ view: baseView(), fleet, runClient: runClientUnconfigured });
    assert.equal(v2.blocks.find((b) => b.block === "decisions").absentReason, "run_domain_unconfigured");
  });

  it("share surface: run domain never called, org only", async () => {
    let called = false;
    const runClient = { read: async () => { called = true; return { ok: true, view: { blocks: [] } }; } };
    await overlayRunBlocks({ view: { ...baseView(), surface: "share" }, fleet, runClient });
    assert.equal(called, false, "share must not hit run domain");
  });

  it("no runClient: returns view unchanged (graceful: back to pre-change behavior)", async () => {
    const v = await overlayRunBlocks({ view: baseView(), fleet, runClient: null });
    assert.equal(v.blocks.find((b) => b.block === "decisions").absentReason, "no_open_decisions");
  });
});