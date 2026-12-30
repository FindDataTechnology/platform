// Pure-rule tests for the phone fleet status (S-mobile-fleet-status A1/A2).
//
// Pins the failures this round closed:
//   • phones had no way to see machine nodes at all (control plane had only
//     Tide rounds + abilities);
//   • a node that never reported was indistinguishable from "online 0 min ago";
//   • status copied from the server snapshot never flipped on refresh after the
//     silence threshold — it is recomputed from lastSeenAt + now instead;
//   • the phone threshold drifting from the gateway's 30 min DEFAULT_SILENCE_MS.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MOBILE_FLEET_CLIENTS,
  MOBILE_FLEET_CORE_REL,
  MOBILE_FLEET_GATEWAY_REL,
  evaluateMobileFleet,
  parseNumericConstExpr,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  // control-plane now imports ./mobile-time (round 19); ship that file next to
  // the copied sources with a real extension so Node can resolve it.
  const timeSrc = read("packages/core/src/mobile-time.ts");
  const controlSrc = read("packages/core/src/mobile-control-plane.ts")
    .replace(/^import \{ http \} from "\.\/api\/http";$/m, "const http = async (url) => globalThis.__cpHttp(url);")
    .replace('from "./mobile-time"', 'from "./mobile-time.mts"');
  const fleetSrc = read(MOBILE_FLEET_CORE_REL)
    .replace(/^import \{ http \} from "\.\/api\/http";$/m, "const http = async (url) => globalThis.__fleetHttp(url);")
    .replace('from "./mobile-control-plane"', 'from "./mobile-control-plane.mts"');
  assert.ok(!fleetSrc.includes("./api/http"), "http import must be stubbed");
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-fleet-"));
  writeFileSync(path.join(dir, "mobile-time.mts"), timeSrc);
  writeFileSync(path.join(dir, "mobile-control-plane.mts"), controlSrc);
  writeFileSync(path.join(dir, "mobile-fleet.mts"), fleetSrc);
  const mod = await import(pathToFileURL(path.join(dir, "mobile-fleet.mts")).href);
  return mod;
}

const m = await loadKernel();
const MIN = 60 * 1000;
const NOW = 1_800_000_000_000;

test("threshold constant equals the gateway's 30 minutes", () => {
  assert.equal(m.FLEET_SILENCE_MS, 30 * MIN);
  assert.equal(parseNumericConstExpr(read(MOBILE_FLEET_CORE_REL), "FLEET_SILENCE_MS"), "30 * 60 * 1000");
  assert.equal(parseNumericConstExpr(read(MOBILE_FLEET_GATEWAY_REL), "DEFAULT_SILENCE_MS"), "30 * 60 * 1000");
});

test("normalizeFleetNodes: reads roster fields, skips id-less rows, keeps alerts and never fabricates", () => {
  const nodes = m.normalizeFleetNodes({
    machines: [
      {
        deviceId: "d1",
        label: "Mac mini",
        lastSeenAt: 1000,
        health: { silence: "online", alerts: [{ kind: "silent", lastSeenAt: 1 }, { nope: true }], divergenceStreak: 2 },
      },
      { deviceId: "d2", lastSeenAt: null, health: { silence: "weird", alerts: "not-array" } },
      { lastSeenAt: 5000 },
      { device_id: "d3", name: "no-label-field" },
    ],
  });
  assert.deepEqual(
    nodes.map((n) => [n.deviceId, n.label, n.lastSeenAt, n.reportedSilence, n.divergenceStreak]),
    [
      ["d1", "Mac mini", 1000, "online", 2],
      ["d2", "d2", null, null, 0],
      ["d3", "no-label-field", null, null, 0],
    ],
  );
  assert.deepEqual(nodes[0].alerts, [{ kind: "silent", lastSeenAt: 1 }]);
  assert.deepEqual(nodes[1].alerts, []);
  assert.deepEqual(m.normalizeFleetNodes({ machines: [] }), []);
  assert.deepEqual(m.normalizeFleetNodes(null), []);
});

test("status: never_reported is not online; boundary is strictly greater than threshold", () => {
  assert.equal(m.fleetNodeStatus({ lastSeenAt: null }, { now: NOW }), "never_reported");
  assert.equal(m.fleetNodeStatus({ lastSeenAt: NOW - 1 * MIN }, { now: NOW }), "online");
  assert.equal(m.fleetNodeStatus({ lastSeenAt: NOW - 30 * MIN }, { now: NOW }), "online");
  assert.equal(m.fleetNodeStatus({ lastSeenAt: NOW - 30 * MIN - 1 }, { now: NOW }), "silent");
  assert.equal(m.fleetNodeStatus({ lastSeenAt: NOW - 31 * MIN }, { now: NOW }), "silent");
  assert.equal(m.fleetNodeStatus({ lastSeenAt: NOW - 31 * MIN }, { now: NOW, silenceMs: 60 * MIN }), "online");
});

test("A2: the same payload flips online → silent once refresh happens past the threshold", () => {
  const node = { lastSeenAt: NOW - 10 * MIN, alerts: [] };
  assert.equal(m.fleetNodeStatus(node, { now: NOW }), "online");
  assert.equal(m.fleetNodeHasAlert(node, { now: NOW }), false);
  // Same node object, no new server payload: later refresh sees it as abnormal.
  const later = NOW + 25 * MIN;
  assert.equal(m.fleetNodeStatus(node, { now: later }), "silent");
  assert.equal(m.fleetNodeHasAlert(node, { now: later }), true);
});

test("heartbeat minutes: null when never reported, floored, never negative", () => {
  assert.equal(m.fleetMinutesSinceHeartbeat({ lastSeenAt: null }, NOW), null);
  assert.equal(m.fleetMinutesSinceHeartbeat({ lastSeenAt: NOW - 10_000 }, NOW), 0);
  assert.equal(m.fleetMinutesSinceHeartbeat({ lastSeenAt: NOW - 61 * MIN }, NOW), 61);
  assert.equal(m.fleetMinutesSinceHeartbeat({ lastSeenAt: NOW + 5 * MIN }, NOW), 0);
});

test("alerts: server alerts or non-online status make a node abnormal", () => {
  const opts = { now: NOW };
  assert.equal(m.fleetNodeHasAlert({ lastSeenAt: NOW, alerts: [{ kind: "crash_loop" }] }, opts), true);
  assert.equal(m.fleetNodeHasAlert({ lastSeenAt: NOW, alerts: [] }, opts), false);
  assert.equal(m.fleetNodeHasAlert({ lastSeenAt: NOW - 31 * MIN, alerts: [] }, opts), true);
  assert.equal(m.fleetNodeHasAlert({ lastSeenAt: null, alerts: [] }, opts), true);
});

test("sortFleetNodes: abnormal first, then newest heartbeat; never-reported last within its group", () => {
  const mk = (id, lastSeenAt, alerts = []) => ({ deviceId: id, label: id, lastSeenAt, alerts, reportedSilence: null, divergenceStreak: 0 });
  const nodes = [
    mk("online-old", NOW - 20 * MIN),
    mk("never", null),
    mk("online-new", NOW - 2 * MIN),
    mk("silent", NOW - 40 * MIN),
    mk("alert", NOW - 1 * MIN, [{ kind: "merge_rejects" }]),
  ];
  const ids = m.sortFleetNodes(nodes, { now: NOW }).map((n) => n.deviceId);
  // never_reported counts as abnormal (paired but no heartbeat) and, having no
  // timestamp, sinks below alert/silent inside the abnormal group.
  assert.deepEqual(ids, ["alert", "silent", "never", "online-new", "online-old"]);
  // Original array untouched.
  assert.equal(nodes[0].deviceId, "online-old");
});

test("fetchFleetNodes: 200 normalized, 404 absent, 503 unavailable, other error", async () => {
  const body = { machines: [{ deviceId: "d1", label: "Box", lastSeenAt: NOW, health: { silence: "online", alerts: [] } }] };
  globalThis.__cpHttp = async () => ({ ok: true, status: 200, async json() { return {}; } });
  globalThis.__fleetHttp = async (url) => {
    assert.equal(url, "/api/machines");
    return { ok: true, status: 200, async json() { return body; } };
  };
  const rows = await m.fetchFleetNodes();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, "Box");

  globalThis.__fleetHttp = async () => ({ ok: false, status: 404, async json() { return {}; } });
  await assert.rejects(() => m.fetchFleetNodes(), (e) => e.name === "ControlPlaneAbsentError");
  globalThis.__fleetHttp = async () => ({ ok: false, status: 503, async json() { return {}; } });
  await assert.rejects(() => m.fetchFleetNodes(), (e) => e.name === "ControlPlaneUnavailableError");
  globalThis.__fleetHttp = async () => ({ ok: false, status: 500, async json() { return {}; } });
  await assert.rejects(() => m.fetchFleetNodes(), /fleet \/api\/machines 500/);
});

const realInputs = () => {
  const clients = {};
  for (const [client, decl] of Object.entries(MOBILE_FLEET_CLIENTS)) clients[client] = read(decl.file);
  return { coreSource: read(MOBILE_FLEET_CORE_REL), gatewaySource: read(MOBILE_FLEET_GATEWAY_REL), clients };
};

test("parity gate passes on the real workspace", () => {
  const r = evaluateMobileFleet(realInputs());
  assert.equal(r.ok, true, r.problems.join("\n"));
  assert.equal(r.threshold.kernel, r.threshold.gateway);
  assert.equal(r.clients.miniapp.wired, true);
  assert.equal(r.clients.app.wired, true);
});

test("parity gate turns red on threshold drift, missing client wiring, or endpoint literal", () => {
  const drift = realInputs();
  drift.coreSource = drift.coreSource.replace(/30 \* 60 \* 1000/, "20 * 60 * 1000");
  const rd = evaluateMobileFleet(drift);
  assert.equal(rd.ok, false);
  assert.match(rd.problems.join("\n"), /静默阈值与网关不一致/);

  const unwired = realInputs();
  unwired.clients.app = unwired.clients.app.replace(/fetchFleetNodes\s*\(/g, "rawFetch(");
  const ru = evaluateMobileFleet(unwired);
  assert.equal(ru.ok, false);
  assert.match(ru.problems.join("\n"), /app: 没有调用 fetchFleetNodes/);

  const literal = realInputs();
  literal.clients.miniapp = `${literal.clients.miniapp}\nconst legacy = fetch("/api/machines");`;
  const rl = evaluateMobileFleet(literal);
  assert.equal(rl.ok, false);
  assert.match(rl.problems.join("\n"), /miniapp: .*端点字面量 \/api\/machines/);

  const noTab = realInputs();
  noTab.clients.miniapp = noTab.clients.miniapp.replace(/["']fleet["']/g, '"other"');
  assert.equal(evaluateMobileFleet(noTab).ok, false);

  const noKernel = evaluateMobileFleet({ ...realInputs(), coreSource: "" });
  assert.equal(noKernel.ok, false);
  assert.match(noKernel.problems.join("\n"), /机群状态内核缺失/);
  const noGateway = evaluateMobileFleet({ ...realInputs(), gatewaySource: "" });
  assert.equal(noGateway.ok, false);
  assert.match(noGateway.problems.join("\n"), /读不到 .*DEFAULT_SILENCE_MS/);
});
