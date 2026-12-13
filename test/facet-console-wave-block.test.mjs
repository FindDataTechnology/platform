// pack-native-dashboard 1.3 — the facet console's wave lane must come from the
// wave ledger, scoped to THIS fleet.
//
// Red-before: the wave block was a static `{absent, "not_declared"}` stub, so
// even a fleet with a live open wave rendered an empty lane. The negative that
// matters most is the cross-talk one: a global "first open wave" would show
// fleet B's wave on fleet A's dashboard (bind-wave-ledger-to-fleet exists
// because exactly that shipped once).
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __testDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-wave-block-test-"));

const { configureWaveLedgerDb, createWave, setWaveClusters, claimCluster, recordReview, releaseCluster } = await import("../lib/wave-ledger.js");
configureWaveLedgerDb(path.join(__testDir, "fleets.db"));
const { buildFleetConsoleView, overlayRunBlocks } = await import("../facet/fleets-routes.js");
// 壹座 的 console 块构建器（2.1/2.5）：wave 块复用 `buildWaveView` 的完整投影。
const { buildConsoleViewModel } = await import("../server/console-blocks/index.js");
const emptyDb = { listMembers: () => [], listEdges: () => [], listDecisions: () => [] };
const fleetOf = (id) => ({
  id,
  name: id,
  state: "active",
  origin: "cast",
  sourcePackId: "p1",
  sourcePackVersion: "1.0.0",
  consoleSlug: null,
});
const registry = { getVersion: () => ({ manifest: { console: { blocks: [{ block: "wave" }] } } }) };
const viewOf = (fleetId) =>
  buildFleetConsoleView({ db: emptyDb, fleet: fleetOf(fleetId), surface: "platform", registry });
const waveBlock = (fleetId) => viewOf(fleetId).blocks.find((b) => b.block === "wave");

test("no wave for this fleet ⇒ absent/not_declared", () => {
  const b = waveBlock("fleet-none");
  assert.equal(b.state, "absent");
  assert.equal(b.absentReason, "not_declared");
});

test("an open wave renders with its clusters, holder and escalations", () => {
  const waveId = createWave({ fleetId: "fleet-a" }).waveId;
  setWaveClusters(waveId, [{ clusterId: "c1", changeIds: ["chg-1"], sharedFiles: ["a.ts", "b.ts"], width: 2 }]);
  claimCluster(waveId, "c1", "agent-1", "implementer", "feat/x");

  const b = waveBlock("fleet-a");
  assert.equal(b.state, "ready");
  assert.equal(b.data.waveId, waveId);
  assert.equal(b.data.status, "open");
  assert.deepEqual(b.data.clusters.map((l) => l.clusterId), ["c1"]);
  assert.deepEqual(b.data.clusters[0].changeIds, ["chg-1"]);
  assert.deepEqual(b.data.clusters[0].sharedFiles, ["a.ts", "b.ts"]);
  assert.equal(b.data.clusters[0].holder, "agent-1");
  assert.equal(b.data.clusters[0].holderRole, "implementer");
  assert.equal(b.data.openEscalations, 0);
  assert.equal(b.data.blockingEscalations, 0);
  assert.ok(Array.isArray(b.data.escalations));
  assert.equal(b.data.escalations.length, 0);
});

test("blocked reviews surface their reasons", () => {
  const waveId = createWave({ fleetId: "fleet-blocked" }).waveId;
  setWaveClusters(waveId, [{ clusterId: "c1", changeIds: ["chg-9"] }]);
  recordReview(waveId, { changeId: "chg-9", clusterId: "c1", reviewer: "r", verdict: "block", reasons: ["spec ambiguous"] });

  const b = waveBlock("fleet-blocked");
  assert.equal(b.data.blocked.count, 1);
  assert.deepEqual(b.data.blocked.reasons, ["spec ambiguous"]);
});

test("cross-fleet isolation — a wave on fleet-b never appears on fleet-a", () => {
  // fleet-a already has its wave from the earlier test; fleet-b gets its own.
  createWave({ fleetId: "fleet-b" });
  const b = waveBlock("fleet-a");
  assert.notEqual(b.data.waveId, waveBlock("fleet-b").data.waveId);
  // A fleet with no wave of its own still reads absent while others have waves.
  assert.equal(waveBlock("fleet-c").state, "absent");
});

test("a run-domain outage must not hide a local wave", async () => {
  // wave lives in the local fleet db, not the run domain. An outage of the run
  // domain (ok:false ⇒ every RUN_OWNED block marked absent) must leave it ready.
  const waveId = createWave({ fleetId: "fleet-overlay" }).waveId;
  const view = viewOf("fleet-overlay");
  const fleet = { ...fleetOf("fleet-overlay"), ownerEmail: "owner@example.com" };
  const runClient = { read: async () => ({ ok: false, reason: "unreachable" }) };
  const overlaid = await overlayRunBlocks({ view, fleet, runClient });
  const b = overlaid.blocks.find((x) => x.block === "wave");
  assert.equal(b.state, "ready");
  assert.equal(b.data.waveId, waveId);
});

// ── 2.1/2.5: the 壹座 console block reuses the ONE wave projection ────────────
//
// Red-before: `buildWave` kept its own narrow projection (clusters + escalations)
// while `server/workbench/index.js::buildWaveView` held reviews / posts /
// completed / metrics / stale. Two shapes over the same tables is exactly what
// this change removes — the console block must carry the full projection, and it
// must only be built when the pack declares `wave`.

const consoleFleet = (id) => ({ id, name: id, state: "active" });
// The builders are PURE: they never open a DB. Stand in the fleet db the route
// would hand in (roster + running turn + spend read).
const consoleDb = ({
  members = [{ id: "m1", title: "实施岗" }],
  running = [],
  spend = { allTime: { runs: 1, turns: 2, usageInput: 100, usageOutput: 50 }, windows: {} },
} = {}) => ({
  listMembers: () => members,
  listRoleStates: () => [],
  listDecisions: () => [],
  spendProjection: () => spend,
  listRunningTurnEvents: () => running,
});
const memberView = (_db, _fleet, m) => ({
  id: m.id,
  title: m.title,
  status: "running",
  statusReason: null,
  kpiSlots: [],
  cadence: null,
  latestReport: null,
  missedRounds: 0,
});
const consoleWaveBlock = ({ fleetId, blocks = [{ block: "wave" }], now = Date.now(), db = consoleDb() }) => {
  const view = buildConsoleViewModel({
    section: { blocks },
    db,
    fleet: consoleFleet(fleetId),
    now,
    memberView,
  });
  return view.blocks.find((b) => b.block === "wave");
};

test("console wave block carries reviews / posts / completed / metrics / stale", () => {
  const waveId = createWave({ fleetId: "fleet-console-full" }).waveId;
  setWaveClusters(waveId, [
    { clusterId: "c1", changeIds: ["chg-a", "chg-b"], sharedFiles: ["a.ts"], width: 2 },
    { clusterId: "c2", changeIds: ["chg-c"], width: 1 },
  ]);
  claimCluster(waveId, "c1", "impl-1", "implementer", "feat/a");
  claimCluster(waveId, "c2", "impl-2", "implementer", "feat/c");
  releaseCluster(waveId, "c2", "impl-2", "merged");
  recordReview(waveId, { changeId: "chg-a", clusterId: "c1", reviewer: "r", verdict: "block", reasons: ["类型不符"] });
  recordReview(waveId, { changeId: "chg-c", clusterId: "c2", reviewer: "r", verdict: "block", reasons: ["r1"] });
  recordReview(waveId, { changeId: "chg-c", clusterId: "c2", reviewer: "r", verdict: "block", reasons: ["r2"] });

  const now = Date.now();
  const b = consoleWaveBlock({
    fleetId: "fleet-console-full",
    now,
    db: consoleDb({ running: [{ memberId: "m1", status: "running", startedAt: now - 30_000 }] }),
  });
  assert.equal(b.state, "ready");
  assert.equal(b.data.waveId, waveId);

  // reviews ride each cluster lane (轮次 + 理由 readable)
  const c1 = b.data.clusters.find((c) => c.clusterId === "c1");
  assert.equal(c1.holder, "impl-1", "the flat holder shape the console declares is preserved");
  assert.equal(c1.reviews.length, 1);
  assert.equal(c1.reviews[0].round, 1);
  assert.equal(c1.reviews[0].verdict, "block");
  assert.deepEqual(c1.reviews[0].reasons, ["类型不符"]);
  const c2 = b.data.clusters.find((c) => c.clusterId === "c2");
  assert.deepEqual(c2.reviews.map((r) => r.round), [1, 2], "第几轮打回可读");

  // completed lanes
  assert.equal(b.data.completed.length, 1);
  assert.equal(b.data.completed[0].clusterId, "c2");
  assert.equal(b.data.completed[0].ci.status, "unknown", "CI 结论取不到就不猜绿");

  // live posts
  assert.equal(b.data.posts.length, 1);
  assert.equal(b.data.posts[0].memberId, "m1");
  assert.equal(b.data.posts[0].state, "running");
  assert.ok(b.data.posts[0].runningMs >= 30_000);
  assert.deepEqual(b.data.posts[0].tokens, { input: 100, output: 50 });

  // review distribution covers EVERY change (0 轮也在内)
  assert.deepEqual(b.data.metrics.reviewRounds, { zero: 1, one: 1, twoPlus: 1 });
  assert.equal(b.data.metrics.reviewRoundsTotal, 3);
  assert.equal(b.data.metrics.reviewRoundsTotal, b.data.clusters.flatMap((c) => c.changeIds).length);

  // staleness
  assert.ok(b.data.stale, "stale 字段必须存在");
  assert.equal(typeof b.data.stale.lastActivityMs, "number");
  assert.equal(b.data.stale.isStale, false, "刚创建的波次不应误标陈旧");
});

test("console wave block marks a long-idle wave stale", () => {
  const wave = createWave({ fleetId: "fleet-console-stale" });
  setWaveClusters(wave.waveId, [{ clusterId: "s1", changeIds: ["chg-s"], width: 1 }]);
  const startedAtMs = Date.parse(wave.startedAt);
  const b = consoleWaveBlock({ fleetId: "fleet-console-stale", now: startedAtMs + 3 * 60 * 60 * 1000 });
  assert.equal(b.state, "ready");
  assert.equal(b.data.stale.isStale, true, "超过 2h 无回合活动必须标陈旧");
  assert.equal(b.data.stale.lastActivityMs, startedAtMs, "无回合活动时回退到 wave.startedAt");
});

test("console wave block is absent/not_declared when the fleet has no open wave", () => {
  const b = consoleWaveBlock({ fleetId: "fleet-console-empty" });
  assert.equal(b.state, "absent");
  assert.equal(b.absentReason, "not_declared", "没波次 ≠ 台账读不出来");
});

test("an unreadable ledger is declaration_unreadable, never collapsed into not_declared", () => {
  // 「没有波次」和「台账读不出来」是两件事：后者必须自报家门，不能被读成前者。
  configureWaveLedgerDb(null);
  try {
    const b = consoleWaveBlock({ fleetId: "fleet-console-full" });
    assert.equal(b.state, "absent");
    assert.equal(b.absentReason, "declaration_unreadable");
  } finally {
    configureWaveLedgerDb(path.join(__testDir, "fleets.db"));
  }
});

test("share surface keeps the wave but drops a post's executor and spend", () => {
  const view = buildConsoleViewModel({
    section: { blocks: [{ block: "wave" }] },
    surface: "share",
    db: consoleDb(),
    fleet: consoleFleet("fleet-console-full"),
    now: Date.now(),
    memberView,
  });
  const b = view.blocks.find((x) => x.block === "wave");
  assert.equal(b.state, "ready");
  assert.equal(b.data.posts.length, 1);
  assert.equal("tokens" in b.data.posts[0], false, "公开页不带花费");
  assert.equal("harness" in b.data.posts[0], false, "公开页不带执行方");
});

test("wave block appears only when the declaration contains wave", () => {
  // This fleet HAS a live wave; a pack that does not declare `wave` must not
  // surface it (no fallback to a cross-fleet global wave).
  const withoutWave = buildConsoleViewModel({
    section: { blocks: [{ block: "team" }] },
    db: consoleDb(),
    fleet: consoleFleet("fleet-console-full"),
    memberView,
  });
  assert.deepEqual(withoutWave.blocks.map((b) => b.block), ["team"]);
  assert.equal(withoutWave.blocks.some((b) => b.block === "wave"), false);

  const withWave = buildConsoleViewModel({
    section: { blocks: [{ block: "team" }, { block: "wave" }] },
    db: consoleDb(),
    fleet: consoleFleet("fleet-console-full"),
    memberView,
  });
  assert.deepEqual(withWave.blocks.map((b) => b.block), ["team", "wave"]);
  assert.equal(withWave.blocks.find((b) => b.block === "wave").state, "ready");
});
