// human board — the three read faces a person reads (openspec: add-human-tide-board 1.1).
//
// The contract these tests pin, in the words the spec uses:
//   · attention groups MUST come back failed → blocked → 待裁决 → 在跑, counts
//     equal to the ledger rows in each state (not more, not fewer);
//   · failed carries a verdict summary + recovery path, blocked carries the
//     missing items, running carries progress;
//   · 介入按钮只读服务端 `intervention.available` — the same queue under a
//     hosted posture must answer false, with a reason, and identical rows;
//   · activity is `at` desc, change-filtered, limit default 100 / hard cap 200,
//     `total` untruncated;
//   · stories are the buildBoard document passed through untouched (verdict is
//     not recomputed here) and grouped by declared domain, empty domain included;
//   · honest reads: a MISSING ledger is 空态 (ok:true + empty.reason), an
//     UNREADABLE one is 误差态 (ok:false + error.reason, no counts at all).
//
// Run: node --test facet/tide-human-board.test.mjs
//
// The route tests at the bottom assemble a REAL temp ledger (createWave +
// createTask) and a real express app — the read path is exercised end to end,
// not against a hand-written payload. The stories route gets a fixture board
// through the documented `buildBoardFn` seam (the real buildBoard is exercised
// by scripts/probe-human-board.mjs on the operator's ledger, task 3.1).

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import {
  ATTENTION_GROUPS,
  buildActivityFeed,
  buildAttentionQueue,
  buildStoryPanorama,
  gateSnapshotOf,
  interventionFor,
  normalizeActivityLimit,
  parseSince,
  postureFromIdentity,
  readActivityFeed,
  readAttentionQueue,
} from "./tide-human-board.js";
import { registerTideOverviewRoutes, createStoriesCache } from "./tide-overview-routes.js";
import * as ledger from "../lib/wave-ledger.js";

const require = createRequire(import.meta.url);

// ── fixtures shaped like the real ledger rows (snake_case from SQL) ─────────

const NOW = 1_797_000_000_000;

function taskRow(over = {}) {
  return {
    task_id: "bl-x",
    wave_id: "wave-1",
    change_id: "ch-x",
    repo: "/repo",
    kind: "implement",
    status: "queued",
    attempt: 1,
    priority: 0,
    evidence_ref: null,
    updated_at: NOW - 60_000,
    created_at: NOW - 600_000,
    ...over,
  };
}

function evidence({ verdict = "fail", missing = [], checks = [] } = {}) {
  return JSON.stringify({ verdict, missing, checks, settledAt: new Date(NOW - 120_000).toISOString() });
}

function fixtureTasks() {
  return [
    taskRow({ task_id: "bl-fail-low", status: "failed", priority: 0, updated_at: NOW - 10_000, evidence_ref: evidence({ checks: [{ id: "acceptance", status: "fail", reason: "2 assertions failed" }] }) }),
    taskRow({ task_id: "bl-fail-high", status: "failed", priority: 5, updated_at: NOW - 20_000, evidence_ref: evidence({ checks: [{ id: "ci", status: "unknown", reason: "no CI run" }] }) }),
    taskRow({ task_id: "bl-blocked", change_id: "ch-b", status: "blocked", evidence_ref: evidence({ missing: ["ci", "acceptance"], checks: [{ id: "ci", status: "unknown", reason: "no CI run" }, { id: "acceptance", status: "fail", reason: "1 acceptance failed" }] }) }),
    taskRow({ task_id: "bl-review-ready", change_id: "ch-c", kind: "review", status: "ready" }),
    taskRow({ task_id: "bl-verify-offered", change_id: "ch-c", kind: "verify", status: "offered" }),
    // NOT attention: a done/mplement card and a review card that is already running
    // (running wins — a review card is never counted twice).
    taskRow({ task_id: "bl-done", status: "done" }),
    taskRow({ task_id: "bl-review-running", change_id: "ch-d", kind: "review", status: "running" }),
    taskRow({ task_id: "bl-run", change_id: "ch-e", status: "running", updated_at: NOW - 5_000 }),
  ];
}

// ── attention projection ────────────────────────────────────────────────────

test("attention: groups come back in the fixed order with exact counts", () => {
  const out = buildAttentionQueue({ tasks: fixtureTasks(), now: NOW, dbFile: "x.db" });
  assert.equal(out.ok, true);
  assert.deepEqual(out.groups.map((g) => g.id), [...ATTENTION_GROUPS]);
  assert.deepEqual(
    out.groups.map((g) => g.id),
    ["failed", "blocked", "awaiting-verdict", "running"],
  );
  assert.deepEqual(out.counts, {
    failed: 2,
    blocked: 1,
    "awaiting-verdict": 2,
    running: 2, // bl-run + bl-review-running — the review card is NOT double-counted
    awaitingVerdict: 2,
  });
  assert.equal(out.total, 7);
  // done cards never appear anywhere.
  const ids = out.groups.flatMap((g) => g.items.map((i) => i.taskId));
  assert.ok(!ids.includes("bl-done"));
  assert.equal(new Set(ids).size, ids.length, "a card must not appear in two groups");
  // Within a group: priority desc, then longest-waiting first.
  assert.deepEqual(out.groups[0].items.map((i) => i.taskId), ["bl-fail-high", "bl-fail-low"]);
});

test("attention: failed carries verdict summary + recovery, blocked missing items, running progress", () => {
  const claims = [{ task_id: "bl-run", attempt: 1, started_at: NOW - 900_000, heartbeat_at: NOW - 15_000, lease_expires_at: NOW + 60_000 }];
  const out = buildAttentionQueue({ tasks: fixtureTasks(), claims, now: NOW });
  const failed = out.groups.find((g) => g.id === "failed").items.find((i) => i.taskId === "bl-fail-high");
  assert.equal(failed.verdict.verdict, "fail");
  assert.equal(failed.verdict.open[0].id, "ci");
  assert.ok(failed.verdict.settledAt);
  assert.ok(failed.recovery.commands.some((c) => c.startsWith("tide ask bl-fail-high")));
  assert.equal(failed.missing, undefined, "missing belongs to blocked, not failed");

  const blocked = out.groups.find((g) => g.id === "blocked").items[0];
  assert.deepEqual(blocked.missing, ["ci", "acceptance"]);
  assert.deepEqual(blocked.blockers.map((b) => b.id), ["ci", "acceptance"]);
  assert.ok(blocked.recovery.commands.includes("tide requeue bl-blocked"));

  const running = out.groups.find((g) => g.id === "running").items.find((i) => i.taskId === "bl-run");
  assert.equal(running.progress.claimSeen, true);
  assert.equal(running.progress.elapsedMs, 900_000);
  assert.equal(running.progress.heartbeatAgeMs, 15_000);
  assert.equal(running.progress.leaseExpired, false);

  const noClaim = out.groups.find((g) => g.id === "running").items.find((i) => i.taskId === "bl-review-running");
  assert.equal(noClaim.progress.claimSeen, false);
  assert.equal(noClaim.progress.lastSeenMs, 60_000);
});

test("attention: readable but nothing to worry about is ok:true + empty.reason (not an error)", () => {
  const out = buildAttentionQueue({ tasks: [taskRow({ task_id: "bl-done", status: "done" })], now: NOW });
  assert.equal(out.ok, true);
  assert.equal(out.error, undefined);
  assert.equal(out.total, 0);
  assert.deepEqual(out.groups.map((g) => g.items), [[], [], [], []]);
  assert.deepEqual(out.empty, { reason: "no_attention_items" });
  assert.ok(out.sources.includes("task_ledger"));
  assert.equal(out.sampledAt, NOW);
});

// ── the intervention gate (b7 巡检① 的纯函数层) ────────────────────────────

test("intervention availability: posture decides, the queue content never changes", () => {
  const local = buildAttentionQueue({ tasks: fixtureTasks(), now: NOW, posture: { localMode: true } });
  const hosted = buildAttentionQueue({ tasks: fixtureTasks(), now: NOW, posture: { localMode: false, reason: "login_configured" } });

  assert.equal(local.intervention.available, true);
  assert.equal(hosted.intervention.available, false);
  assert.equal(hosted.intervention.reason, "login_configured", "hosted MUST carry the reason");

  // Negative: a card being failed/blocked is NOT what grants the buttons —
  // the server posture is. Same rows, different availability.
  assert.deepEqual(local.counts, hosted.counts);
  assert.deepEqual(
    local.groups.map((g) => g.items.map((i) => i.taskId)),
    hosted.groups.map((g) => g.items.map((i) => i.taskId)),
  );
  for (const g of hosted.groups) {
    for (const row of g.items) {
      assert.equal(row.available, undefined, "rows must not carry their own availability (no front-end re-judgement)");
    }
  }

  // Unknown posture is the safe default: false + a reason, never true.
  const unknown = buildAttentionQueue({ tasks: fixtureTasks(), now: NOW });
  assert.equal(unknown.intervention.available, false);
  assert.equal(unknown.intervention.reason, "posture_unknown");
  assert.deepEqual(interventionFor(null), { available: false, reason: "posture_unknown" });
  assert.deepEqual(interventionFor({ localMode: true }), { available: true, reason: "local_mode" });
});

// ── activity projection ─────────────────────────────────────────────────────

function eventRow(id, at, over = {}) {
  return {
    id,
    at,
    kind: "task.transition",
    task_id: `bl-t${id}`,
    change_id: "ch-a",
    wave_id: "wave-1",
    task_kind: "implement",
    attempt: 1,
    detail: JSON.stringify({ from: "ready", to: "running", reason: "claim" }),
    ...over,
  };
}

test("activity: at desc, id desc tie-break, untruncated total under the filter", () => {
  const events = [
    eventRow(1, NOW - 3000),
    eventRow(2, NOW - 1000, { change_id: "ch-b" }),
    eventRow(3, NOW - 2000),
  ];
  const out = buildActivityFeed({ events, now: NOW, limit: 50 });
  assert.equal(out.ok, true);
  assert.deepEqual(out.events.map((e) => e.id), [2, 3, 1], "newest first regardless of input order");
  assert.equal(out.total, 3);
  assert.equal(out.count, 3);
  assert.deepEqual(out.sources, ["task_events", "task_ledger"]);
  assert.equal(out.events[0].changeId, "ch-b");
  assert.equal(out.events[0].role, "tide-implementer");
  assert.equal(out.events[0].outcome, "running");
  assert.equal(out.events[0].reason, "claim");

  const filtered = buildActivityFeed({ events, now: NOW, change: "ch-b" });
  assert.equal(filtered.total, 1);
  assert.deepEqual(filtered.events.map((e) => e.id), [2]);

  const since = buildActivityFeed({ events, now: NOW, since: NOW - 2500 });
  assert.deepEqual(since.events.map((e) => e.id), [2, 3]);
});

test("activity: limit defaults to 100 and the hard ceiling is 200 (never the full table)", () => {
  assert.equal(normalizeActivityLimit(null), 100);
  assert.equal(normalizeActivityLimit("0"), 100);
  assert.equal(normalizeActivityLimit("nan"), 100);
  assert.equal(normalizeActivityLimit("50"), 50);
  assert.equal(normalizeActivityLimit("9999"), 200);

  const many = Array.from({ length: 250 }, (_, i) => eventRow(i + 1, NOW - i * 10));
  const dflt = buildActivityFeed({ events: many, now: NOW });
  assert.equal(dflt.limit, 100);
  assert.equal(dflt.count, 100);
  assert.equal(dflt.total, 250, "total is the untruncated count, not the page size");

  const capped = buildActivityFeed({ events: many, now: NOW, limit: 10_000 });
  assert.equal(capped.limit, 200);
  assert.equal(capped.count, 200);
  assert.ok(capped.events.every((e, i) => i === 0 || capped.events[i - 1].at >= e.at));
});

test("activity: empty is an honest empty, not an error", () => {
  const out = buildActivityFeed({ events: [], now: NOW });
  assert.equal(out.ok, true);
  assert.equal(out.count, 0);
  assert.deepEqual(out.empty, { reason: "no_events" });
});

// ── story panorama (passthrough, never a second verdict) ────────────────────

function storyFixture(over = {}) {
  return {
    id: "us-a",
    title: "注意力队列",
    domains: ["fleet"],
    verdict: "ready",
    declaredStatus: "ready",
    scenarios: [
      { id: "sc-1", covered: false, evidence: [] },
      { id: "sc-2", covered: true, evidence: [{ path: "x" }] },
    ],
    changes: [{ changeId: "ch-a", gateVerdict: "pass", reviewVerdict: null }],
    reasons: [{ code: "STORY_SCENARIO_UNCOVERED", scenario: "sc-1" }],
    missingEvidence: ["sc-1"],
    repoUnresolved: [],
    ...over,
  };
}

function boardFixture() {
  const passthrough = [storyFixture(), storyFixture({ id: "us-b", title: "无领域故事", domains: [], verdict: "blocked", declaredStatus: "ready" })];
  return {
    ok: true,
    root: "/repo",
    gateSource: "ledger",
    unresolvedRepos: [],
    boards: [
      {
        product: { id: "tide", name: "tide", vision: "v", version: 4 },
        sourceFile: "product-blueprints/tide.yaml",
        parseError: null,
        validation: { errors: [], warnings: [] },
        kpis: { total: 2 },
        stories: passthrough,
      },
    ],
  };
}

test("stories: every story survives, grouped by declared domain (no domain → empty group)", () => {
  const board = boardFixture();
  const out = buildStoryPanorama({ board, now: NOW });
  assert.equal(out.ok, true);
  assert.equal(out.totals.stories, 2);
  assert.equal(out.products[0].stories, board.boards[0].stories, "the buildBoard rows are passed through, not rebuilt");
  assert.deepEqual(out.groups.map((g) => g.domain), ["fleet", null]);
  assert.deepEqual(out.groups[1].storyIds, ["tide/us-b"]);
  assert.equal(out.sampledAt, NOW);
  assert.ok(out.sources.includes("product-blueprints"));
  assert.ok(out.sources.includes("task_ledger"), "a ledger-backed verdict names the ledger tables it read");
  assert.deepEqual(out.verdictSource, { kind: "ledger", ok: true });

  // 无证据不显示成 pass: the fixture's uncovered scenario rides through with its
  // verdict untouched — this projection must never upgrade it.
  const blocked = out.products[0].index.find((s) => s.storyId === "us-b");
  assert.equal(blocked.declaredStatus, "ready");
  assert.equal(blocked.verdict, "blocked");
  assert.equal(blocked.scenarios.covered, 1);
  assert.equal(blocked.scenarios.total, 2);
  assert.deepEqual(blocked.scenarios.open, ["sc-1"]);
  assert.equal(out.totals.blocked, 1);
});

test("stories: an unreadable ledger is surfaced as verdictSource.ok=false, not as zero", () => {
  const board = { ...boardFixture(), gateSource: "unavailable: ledger_unreadable" };
  const out = buildStoryPanorama({ board, now: NOW });
  assert.equal(out.ok, true, "blueprints parsed — the story document exists");
  assert.equal(out.verdictSource.ok, false);
  assert.match(out.verdictSource.reason, /unavailable/);
  assert.ok(!out.sources.includes("task_ledger"), "a ledger it could not read must not be named as a source");
});

test("stories: a blueprint parse error is ok:false WITH the partial set (never swallowed)", () => {
  const board = boardFixture();
  board.boards.push({
    product: { id: "broken", name: "broken" },
    sourceFile: "product-blueprints/broken.yaml",
    parseError: "bad indentation at line 4",
    validation: null,
    kpis: null,
    stories: [],
  });
  const out = buildStoryPanorama({ board, now: NOW });
  assert.equal(out.ok, false);
  assert.equal(out.error.reason, "blueprint_parse_error");
  assert.equal(out.error.products[0].product, "broken");
  assert.equal(out.totals.stories, 2, "the parsed stories are still returned");
});

// ── honest reads: ledger-unreadable is an ERROR, ledger-missing is EMPTY ────

test("ledger-unreadable: attention and activity answer ok:false, never a fake zero", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-board-corrupt-"));
  const corrupt = path.join(dir, "tide.db");
  fs.writeFileSync(corrupt, "this is not a sqlite file\n".repeat(10));

  for (const out of [readAttentionQueue({ dbFile: corrupt, posture: { localMode: true } }), readActivityFeed({ dbFile: corrupt })]) {
    assert.equal(out.ok, false, "an unreadable ledger must not read as 'nothing to worry about'");
    assert.ok(String(out.error.reason).length > 0);
    assert.equal(out.groups, undefined, "no empty groups on the error path");
    assert.equal(out.counts, undefined, "no zero counts on the error path");
    assert.equal(out.events, undefined);
    assert.equal(out.count, undefined);
  }

  // The contrast the spec demands: a MISSING ledger is the empty state, and it
  // is distinguishable from the error state above.
  const missing = readAttentionQueue({ dbFile: path.join(dir, "nope.db"), posture: { localMode: true } });
  assert.equal(missing.ok, true);
  assert.deepEqual(missing.empty, { reason: "tide_db_missing", path: path.join(dir, "nope.db") });
  assert.equal(missing.total, 0);
});

test("gateSnapshotOf: malformed evidence is an honest null, never a guessed verdict", () => {
  assert.equal(gateSnapshotOf(null), null);
  assert.equal(gateSnapshotOf("{not json"), null);
  assert.deepEqual(gateSnapshotOf(evidence({ verdict: "pass", checks: [{ id: "ci", status: "pass" }] })), {
    verdict: "pass",
    settledAt: new Date(NOW - 120_000).toISOString(),
    missing: [],
    open: [],
  });
  assert.equal(parseSince("nonsense"), null);
  assert.equal(parseSince(String(NOW)), NOW);
});

test("truncateAskPrompt: 200-character summary, code points counted", () => {
  const long = "追".repeat(250);
  const cut = ledger.truncateAskPrompt(long);
  assert.equal(Array.from(cut.text).length, 200);
  assert.equal(cut.truncated, true);
  const short = ledger.truncateAskPrompt("改一下失败项");
  assert.deepEqual(short, { text: "改一下失败项", truncated: false });
});

// ── task.ask 入账 (real ledger write) ──────────────────────────────────────

function tempLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-board-ledger-"));
  const file = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(file);
  const wave = ledger.createWave({ capacity: 3 });
  return { dir, file, waveId: wave.waveId };
}

function addTask(file, waveId, { taskId, changeId = "ch-x", kind = "implement", status = "queued", evidenceRef = null, priority = 0, updatedAt = NOW }) {
  ledger.createTask({
    taskId,
    waveId,
    changeId,
    repo: "/tmp/repo",
    baseSha: "deadbeef",
    branch: "drive/test",
    acceptance: [{ id: "t1", kind: "command-succeeds", command: "true" }],
    kind,
    priority,
  });
  if (status !== "queued" || evidenceRef) setTaskState(file, taskId, { status, evidenceRef, updatedAt, priority });
}

// createTask opens the ledger from the configured path; write the read-state
// columns directly (the projection is what this test judges, not the state
// machine, whose own suite already pins every edge).
function setTaskState(file, taskId, { status, evidenceRef = null, updatedAt = NOW, priority = 0 }) {
  const Database = require("better-sqlite3");
  const db = new Database(file);
  try {
    db.prepare("UPDATE task_ledger SET status = ?, evidence_ref = ?, updated_at = ?, priority = ? WHERE task_id = ?")
      .run(status, evidenceRef, updatedAt, priority, taskId);
  } finally {
    db.close();
  }
}

test("recordAskEvent: task.ask lands with session, 200-char prompt and an eventId", () => {
  const { file, waveId } = tempLedger();
  addTask(file, waveId, { taskId: "bl-ask-1" });

  const withSession = ledger.recordAskEvent("bl-ask-1", {
    sessionId: "sess-42",
    harness: "doubao",
    cwd: "/tmp/repo",
    prompt: "把失败的 acceptance 修好",
  });
  assert.equal(withSession.ok, true);
  assert.equal(typeof withSession.eventId, "number");

  const events = ledger.listTaskEvents("bl-ask-1").filter((e) => e.kind === "task.ask");
  assert.equal(events.length, 1);
  // spec (有会话的 ask 可追溯): the detail carries BOTH taskId and the sessionId.
  assert.equal(events[0].detail.taskId, "bl-ask-1");
  assert.equal(events[0].detail.sessionId, "sess-42");
  assert.equal(events[0].detail.missing_session, false);
  assert.equal(events[0].detail.harness, "doubao");
  assert.equal(events[0].detail.cwd, "/tmp/repo");

  // No session is a fact, not a reason to skip the row.
  const noSession = ledger.recordAskEvent("bl-ask-1", { prompt: "人".repeat(300) });
  assert.equal(noSession.ok, true);
  const last = ledger.listTaskEvents("bl-ask-1").filter((e) => e.kind === "task.ask").at(-1);
  assert.equal(last.detail.missing_session, true);
  assert.equal(last.detail.sessionId, null);
  assert.equal(Array.from(last.detail.prompt).length, 200);
  assert.equal(last.detail.promptTruncated, true);
  assert.ok(last.id > withSession.eventId);

  assert.deepEqual(ledger.recordAskEvent("bl-nope", { prompt: "x" }), { ok: false, code: "not_found" });
});

// ── stories TTL cache (add-human-tide-board 2.2 / review BLOCK 2) ──────────
// The stories face rebuilt buildBoard on every request (6.5–22s, event loop
// blocked). The cache must actually save the rebuild, must expire by TTL, and
// must report the CACHE time as sampledAt — a hit is never stamped as fresh.

test("stories cache: hits within TTL skip the rebuild, a miss after TTL rebuilds", async () => {
  let clock = 1_000_000;
  let builds = 0;
  const cache = createStoriesCache({ ttlMs: 30_000, now: () => clock });
  const build = async () => ({ n: ++builds });

  const first = await cache.load("k", build);
  assert.equal(first.cached, false);
  assert.equal(first.board.n, 1);
  assert.equal(first.at, 1_000_000, "sampledAt is the build moment");

  clock += 10_000;
  const hit = await cache.load("k", build);
  assert.equal(hit.cached, true);
  assert.equal(hit.board.n, 1, "a hit must not rebuild");
  assert.equal(hit.at, 1_000_000, "a hit reports the CACHE time, not the request time");
  assert.equal(builds, 1);

  clock += 30_000; // 40s after the build → expired
  const fresh = await cache.load("k", build);
  assert.equal(fresh.cached, false);
  assert.equal(fresh.board.n, 2);
  assert.equal(builds, 2);

  // A different key is a different board: product filters must never cross-hit.
  const other = await cache.load("other", build);
  assert.equal(other.board.n, 3);
});

test("stories cache: concurrent misses share ONE build (no stampede)", async () => {
  let builds = 0;
  const cache = createStoriesCache({ ttlMs: 30_000, now: () => 5_000 });
  const build = async () => {
    builds += 1;
    await new Promise((r) => setTimeout(r, 20));
    return { n: builds };
  };
  const [a, b] = await Promise.all([cache.load("k", build), cache.load("k", build)]);
  assert.equal(builds, 1);
  assert.equal(a.board.n, 1);
  assert.equal(b.board.n, 1);
});

// ── routes over a REAL temp ledger (assembled, not mocked) ─────────────────

async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

test("routes: attention/activity/stories are mounted, authenticated and honest", async () => {
  const { file, waveId } = tempLedger();
  addTask(file, waveId, { taskId: "bl-r-fail", changeId: "ch-r", priority: 9 });
  setTaskState(file, "bl-r-fail", {
    status: "failed",
    evidenceRef: evidence({ checks: [{ id: "acceptance", status: "fail", reason: "boom" }] }),
  });
  addTask(file, waveId, { taskId: "bl-r-blocked", changeId: "ch-r" });
  setTaskState(file, "bl-r-blocked", {
    status: "blocked",
    evidenceRef: evidence({ missing: ["ci"], checks: [{ id: "ci", status: "unknown", reason: "no run" }] }),
  });
  addTask(file, waveId, { taskId: "bl-r-review", changeId: "ch-r", kind: "review" });
  setTaskState(file, "bl-r-review", { status: "ready" });

  const board = boardFixture();
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    dbFile: file,
    posture: { localMode: true },
    buildBoardFn: async () => board,
  });

  // The same app behind an anonymous resolveUser: the three faces must 401.
  const hosted = express();
  registerTideOverviewRoutes(hosted, {
    resolveUser: () => null,
    dbFile: file,
    posture: { localMode: false, reason: "login_configured" },
    buildBoardFn: async () => board,
  });

  const server = await listen(app);
  const hostedServer = await listen(hosted);
  const base = `http://127.0.0.1:${server.address().port}`;
  const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
  try {
    const attention = await fetch(`${base}/api/tide/attention`).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(attention.status, 200);
    assert.deepEqual(attention.body.groups.map((g) => g.id), [...ATTENTION_GROUPS]);
    assert.deepEqual(attention.body.counts.failed, 1);
    assert.deepEqual(attention.body.counts.blocked, 1);
    assert.deepEqual(attention.body.counts["awaiting-verdict"], 1);
    assert.equal(attention.body.intervention.available, true);

    const activity = await fetch(`${base}/api/tide/activity?change=ch-r&limit=2`).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(activity.status, 200);
    assert.equal(activity.body.limit, 2);
    assert.ok(activity.body.count <= 2);
    assert.ok(activity.body.total >= activity.body.count);
    assert.ok(activity.body.sources.includes("task_events"));
    assert.ok(activity.body.events.every((e) => e.changeId === "ch-r"));

    const stories = await fetch(`${base}/api/tide/stories`).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(stories.status, 200);
    assert.equal(stories.body.totals.stories, 2);
    assert.equal(stories.body.gateSource, "ledger");
    assert.equal(stories.body.cached, false, "the first request builds");

    // Second request inside the TTL: the SAME buildBoard result, honestly
    // marked cached — and sampledAt is the build time, not "now".
    const again = await fetch(`${base}/api/tide/stories`).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(again.status, 200);
    assert.equal(again.body.cached, true, "the second request inside TTL is a cache hit");
    assert.equal(again.body.sampledAt, stories.body.sampledAt);
    assert.equal(again.body.totals.stories, 2);

    for (const route of ["/api/tide/attention", "/api/tide/activity", "/api/tide/stories"]) {
      const anon = await fetch(`${hostedBase}${route}`);
      assert.equal(anon.status, 401, `${route} must stay authenticated in hosted posture`);
    }
  } finally {
    await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => hostedServer.close(r))]);
  }
});

test("routes: an unreadable ledger answers 503 with error.reason (not 200 + zeros)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-board-route-corrupt-"));
  const corrupt = path.join(dir, "tide.db");
  fs.writeFileSync(corrupt, "garbage".repeat(100));

  const app = express();
  registerTideOverviewRoutes(app, {
    resolveUser: () => null,
    dbFile: corrupt,
    posture: { localMode: false, reason: "login_configured" },
  });
  // The REAL production mount shape (facet/index.js passes no posture): the
  // attention face must still tell the truth. A localMode identity (via:"local"
  // is only minted by that fallback) means buttons are permitted; a hosted
  // login identity means they are not. Without this the dashboard silently
  // reported posture_unknown forever.
  const localMount = express();
  registerTideOverviewRoutes(localMount, {
    resolveUser: () => ({ email: "owner@local", groups: [], via: "local" }),
    dbFile: corrupt,
  });
  const sessionMount = express();
  registerTideOverviewRoutes(sessionMount, {
    resolveUser: () => ({ email: "someone@corp", groups: [], via: "session" }),
    dbFile: corrupt,
  });
  const localServer = await listen(localMount);
  const sessionServer = await listen(sessionMount);
  try {
    const localAttention = await fetch(`http://127.0.0.1:${localServer.address().port}/api/tide/attention`).then((r) => r.json());
    assert.deepEqual(localAttention.intervention, { available: true, reason: "loopback_no_login" });
    const sessionAttention = await fetch(`http://127.0.0.1:${sessionServer.address().port}/api/tide/attention`).then((r) => r.json());
    assert.equal(sessionAttention.intervention.available, false);
    assert.equal(sessionAttention.intervention.reason, "authenticated_non_local");
    assert.deepEqual(postureFromIdentity(null), { localMode: false, reason: "posture_unknown" });
  } finally {
    await Promise.all([new Promise((r) => localServer.close(r)), new Promise((r) => sessionServer.close(r))]);
  }
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const route of ["/api/tide/attention", "/api/tide/activity"]) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 401, `${route} must stay authenticated`);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
  const authed = express();
  registerTideOverviewRoutes(authed, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    dbFile: corrupt,
    posture: { localMode: false, reason: "login_configured" },
  });
  const authedServer = await listen(authed);
  const authedBase = `http://127.0.0.1:${authedServer.address().port}`;
  try {
    for (const route of ["/api/tide/attention", "/api/tide/activity"]) {
      const res = await fetch(`${authedBase}${route}`);
      assert.equal(res.status, 503, `${route} must not answer 200 on an unreadable ledger`);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.ok(String(body.error.reason).length > 0);
      assert.equal(body.counts, undefined);
    }
    const hostedAttention = await fetch(`${authedBase}/api/tide/attention`).then((r) => r.json());
    assert.equal(hostedAttention.intervention.available, false);
    assert.equal(hostedAttention.intervention.reason, "login_configured");
  } finally {
    await new Promise((r) => authedServer.close(r));
  }
});

// ── board-probe scheduled reader (add-human-tide-board 2.2 / review BLOCK 4) ─
// The human-board probe had no timed reader. tide inspect IS the timer (drive
// runs it --apply every 15s); these tests pin its throttle and its honest
// failure reporting — a broken probe must not read as clean.
const inspect = await import("../scripts/tide-inspect.mjs");

test("board-probe reader: shouldRunProbe is first-run-then-throttled", () => {
  assert.equal(inspect.shouldRunProbe({ lastAt: null, now: 1_000 }), true);
  assert.equal(inspect.shouldRunProbe({ lastAt: 1_000, now: 1_000 + 29_999, everyMs: 30_000 }), false);
  assert.equal(inspect.shouldRunProbe({ lastAt: 1_000, now: 1_000 + 30_000, everyMs: 30_000 }), true);
});

test("board-probe reader: a failing probe is recorded not-ok, throttled, then re-run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-probe-reader-"));
  const stateFile = path.join(dir, "state.json");
  const corrupt = path.join(dir, "tide.db");
  fs.writeFileSync(corrupt, "garbage".repeat(100));
  try {
    // Real probe script, real (corrupt) ledger → probe exits 1, reader records it.
    const out = inspect.runBoardProbe({ db: corrupt, now: 5_000, everyMs: 30_000, stateFile });
    assert.equal(out.lastAt, 5_000);
    assert.equal(out.ok, false, "a probe that cannot read the ledger must not read as clean");
    assert.notEqual(out.rc, 0);
    assert.ok(Array.isArray(out.failedFaces));
    // Throttle: a second call inside the window returns the persisted verdict, does not re-run.
    assert.deepEqual(inspect.runBoardProbe({ db: corrupt, now: 5_001, everyMs: 30_000, stateFile }), out);
    // After the window it re-runs (still failing → still recorded).
    const later = inspect.runBoardProbe({ db: corrupt, now: 5_000 + 30_000, everyMs: 30_000, stateFile });
    assert.equal(later.ok, false);
    assert.equal(later.lastAt, 5_000 + 30_000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("attention rows carry evidence with a fetchable URL; none = empty array", async () => {
  const { buildAttentionQueue } = await import("./tide-human-board.js");
  const evidence = { "bl-x--1.1": [{ check: "acceptance", step: 1, path: "owner@local/run/step-1.png", url: "/api/tide/evidence?path=owner@local/run/step-1.png" }] };
  const out = buildAttentionQueue({
    tasks: [
      { task_id: "bl-x--1.1", status: "failed", kind: "implement" },
      { task_id: "bl-x--2.1", status: "blocked", kind: "review" },
    ],
    claims: [],
    evidence,
    now: Date.now(),
  });
  const failed = out.groups.find((g) => g.id === "failed").items[0];
  assert.equal(failed.evidence.length, 1);
  assert.match(failed.evidence[0].url, /^\/api\/tide\/evidence\?path=/);
  const blocked = out.groups.find((g) => g.id === "blocked").items[0];
  assert.deepEqual(blocked.evidence, []);
});

test("stories: declaration coverage (scenarioCoverage) is projected and summed; absent stays available:false", () => {
  const board = boardFixture();
  board.boards[0].stories[0].scenarioCoverage = { total: 2, declared: 1, missing: ["sc-1"] };
  board.boards[0].stories[1].scenarioCoverage = { total: 1, declared: 1, missing: [] };
  const out = buildStoryPanorama({ board, now: NOW });
  assert.equal(out.acceptance.available, true);
  assert.equal(out.acceptance.stories, 2);
  assert.equal(out.acceptance.scenarios, 3);
  assert.equal(out.acceptance.declared, 2);
  assert.equal(out.acceptance.missing, 1);
  assert.equal(out.acceptance.storiesFullyDeclared, 1);
  assert.equal(out.acceptance.coverageRatio, 0.667);
  const a = out.products[0].index.find((s) => s.storyId === "us-a");
  assert.deepEqual(a.scenarioCoverage, { total: 2, declared: 1, missing: ["sc-1"] });
  const b = out.products[0].index.find((s) => s.storyId === "us-b");
  assert.equal(b.scenarioCoverage.declared, 1);

  const oldBoard = boardFixture();
  const oldOut = buildStoryPanorama({ board: oldBoard, now: NOW });
  assert.equal(oldOut.acceptance.available, false);
  assert.equal(oldOut.products[0].index[0].scenarioCoverage, null);
});
