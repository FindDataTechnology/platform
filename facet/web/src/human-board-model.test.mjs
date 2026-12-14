// Acceptance suite for tide-board-usable 1.1 (ac-biu-1..3 + card contract + D1/D4).
// Pure model, no DOM: the reality-shaped fixtures mirror /api/tide/* rows.
import test from "node:test";
import assert from "node:assert/strict";
import {
  activityFeedOf,
  activityParamsOf,
  cardActionsOf,
  cardOf,
  cardTimelineOf,
  latestVerdictAtOf,
  missingTextOf,
  needsStateOf,
  pageOf,
  shortTaskId,
  splitAttention,
  storyDetailOf,
  waitLineOf,
} from "./human-board-model.mjs";

const now = 1_800_000_000_000;

test("attention row timeline: newest first, includes latest gate verdict", () => {
  const events = [
    { id: 1, at: now - 5000, taskId: "bl-1.1", kind: "task.dispatch", verdict: null, reason: null },
    { id: 2, at: now - 2000, taskId: "bl-1.1", kind: "task.gate", verdict: "fail", reason: "ci: no run" },
    { id: 3, at: now - 1000, taskId: "bl-1.2", kind: "task.gate", verdict: "pass", reason: null },
    { id: 4, at: now - 3000, taskId: "bl-1.1", kind: "task.review", verdict: null, reason: "verdict pending" },
  ];
  const timeline = cardTimelineOf("bl-1.1", events);
  assert.deepEqual(timeline.events.map((e) => e.id), [2, 4, 1]);
  assert.equal(timeline.hasGate, true);
  assert.equal(timeline.latestGate.verdict, "fail");
  assert.equal(timeline.latestGate.reason, "ci: no run");
});

test("timeline negative: no gate event means no invented verdict", () => {
  const timeline = cardTimelineOf("bl-x", [{ id: 1, at: now, taskId: "bl-x", kind: "task.dispatch" }]);
  assert.equal(timeline.hasGate, false);
  assert.equal(timeline.latestGate, null);
  assert.equal(timeline.events[0].verdict, null);
});

test("timeline pins the latest gate verdict when it sits beyond the fetched page", () => {
  const gate = { id: 1, at: now - 999_000, taskId: "bl-g", kind: "task.gate", verdict: "fail", reason: "ci: no run" };
  const newer = Array.from({ length: 25 }, (_, i) => ({ id: 100 + i, at: now - i * 1000, taskId: "bl-g", kind: "task.transition" }));
  const timeline = cardTimelineOf("bl-g", [gate, ...newer]);
  assert.equal(timeline.hasGate, true);
  assert.equal(timeline.visible.length, 20);
  assert.equal(timeline.visible.at(-1).id, 1); // at-desc kept: the gate is the oldest shown
  assert.equal(timeline.visible.filter((e) => e.id === 1).length, 1);
});

test("timeline falls back to the attention verdict snapshot when the page lacks the gate", () => {
  // Real shape: attention verdict = gateSnapshotOf(evidence_ref) with ISO settledAt.
  const hint = {
    verdict: "fail",
    settledAt: "2026-12-13T19:09:50.790Z",
    missing: ["ci"],
    open: [{ id: "ci", status: "fail", reason: "CI: failure" }],
  };
  const page = [{ id: 9, at: Date.parse("2026-12-13T19:30:00Z"), taskId: "bl-g", kind: "task.dispatch" }];
  const timeline = cardTimelineOf("bl-g", page, hint);
  assert.equal(timeline.hasGate, true);
  assert.equal(timeline.latestGate.kind, "task.gate");
  assert.equal(timeline.latestGate.verdict, "fail");
  assert.equal(timeline.latestGate.reason, "ci: CI: failure");
  assert.equal(timeline.latestGate.at, Date.parse(hint.settledAt));
  // An event-carried gate wins over the snapshot (richer row, same verdict).
  const withEvent = cardTimelineOf("bl-g", [...page, { id: 8, at: now, taskId: "bl-g", kind: "task.gate", verdict: "fail", reason: "event" }], hint);
  assert.equal(withEvent.latestGate.reason, "event");
  assert.equal(withEvent.events.filter((e) => e.kind === "task.gate").length, 1);
  // Hint with nothing gate-shaped stays honest.
  assert.equal(cardTimelineOf("bl-g", page, { verdict: null, open: [], missing: [] }).hasGate, false);
});

test("activity: change + time window compose, total matches count, clear restores all", () => {
  const events = [
    { id: 1, at: now - 10_000, changeId: "alpha" },
    { id: 2, at: now - 5_000, changeId: "alpha" },
    { id: 3, at: now - 5_000, changeId: "beta" },
    { id: 4, at: now - 100, changeId: "alpha" },
  ];
  const params = activityParamsOf({ change: "alpha", windowMs: 4_000, now });
  assert.deepEqual(params, { change: "alpha", since: now - 4_000 });
  const filtered = activityFeedOf(events, params);
  assert.deepEqual(filtered.events.map((e) => e.id), [4]);
  assert.equal(filtered.count, 1);
  assert.deepEqual(activityFeedOf(events, activityParamsOf({ now })).events.map((e) => e.id), [1, 2, 3, 4]);
  assert.deepEqual(activityFeedOf(events, activityParamsOf({ change: "beta", windowMs: 6_000, now })).events.map((e) => e.id), [3]);
});

test("story opens to changes, verdict, evidence coverage and activity deep link", () => {
  const detail = storyDetailOf({
    storyId: "ac-biu-1",
    title: "看板可操作",
    verdict: "blocked",
    declaredStatus: "draft",
    // Real shape from buildBoard: reasons are { message } objects
    // (tide-blueprint.mjs:733 reads r.message), never bare strings.
    reasons: [{ message: "verify: no run" }, { message: "ci: no run" }],
    changes: ["tide-board-usable", null],
    scenarios: { total: 3, covered: 2, open: ["sc-3"] },
  });
  assert.deepEqual(detail.changes, ["tide-board-usable"]);
  assert.equal(detail.verdict, "blocked");
  assert.deepEqual(detail.reasons, ["verify: no run", "ci: no run"]);
  // Negative: the old fixture passed a bare string and the model passed it
  // through — the UI then rendered [object Object]. The text must be read
  // from message; a plain string still survives.
  assert.deepEqual(storyDetailOf({ reasons: ["plain"] }).reasons, ["plain"]);
  assert.equal(detail.coverage.total, 3);
  assert.equal(detail.coverage.covered, 2);
  assert.deepEqual(detail.coverage.noEvidence, ["sc-3: 无证据"]);
  assert.equal(detail.activityHref, "#/fleets?view=activity&change=tide-board-usable");
  assert.equal(storyDetailOf({ storyId: "s", changes: [] }).activityHref, null);
});

test("card face: identity, needs chain, gate reason verbatim; no gate is honest", () => {
  const item = {
    taskId: "bl-3.1",
    changeId: "tide-board-usable",
    role: "verify",
    status: "blocked",
    ageMs: 25 * 3600_000,
    verdict: { open: [{ id: "acceptance", status: "unknown", reason: "缺 verify-verdict 判词，等待快照 readers".repeat(5) }] },
  };
  const card = cardOf(item, { needsByTask: { "bl-3.1": ["bl-2.1"] } });
  assert.equal(shortTaskId(item.taskId), "3.1");
  assert.equal(card.changeId, "tide-board-usable");
  assert.equal(card.role, "verify");
  assert.equal(card.status, "blocked");
  assert.equal(card.ageMs, 25 * 3600_000);
  assert.deepEqual(card.needs, ["bl-2.1"]);
  assert.equal(card.missing, `acceptance: ${"缺 verify-verdict 判词，等待快照 readers".repeat(5).slice(0, 80)}`);
  assert.equal(missingTextOf({ taskId: "bl-x", status: "failed" }), "无判词记录");
  assert.equal(missingTextOf({ verdict: { missing: ["ci"] } }), "ci");
});

test("first screen: act/watch grouped, 133 waiting cards folded into one row with heartbeat", () => {
  const waiting = Array.from({ length: 133 }, (_, i) => ({
    taskId: `bl-w${i}`, changeId: "ci-watch", status: "blocked",
    verdict: { missing: ["ci"], open: [{ id: "ci", status: "unknown", reason: null }] },
  }));
  const acting = Array.from({ length: 16 }, (_, i) => ({
    taskId: `bl-a${i}`, changeId: i < 2 ? "change-a" : "change-b", status: "blocked",
    verdict: { missing: ["acceptance"], open: [{ id: "acceptance", status: "unknown", reason: null }] },
  }));
  const running = Array.from({ length: 8 }, (_, i) => ({ taskId: `bl-r${i}`, status: "running" }));
  const view = splitAttention([...acting, ...running, ...waiting], {
    now,
    lastVerdictAt: now - 4 * 60_000,
  });
  assert.equal(view.total, 157);
  assert.equal(view.act.items.length, 16);
  assert.deepEqual(view.act.groups, [{ changeId: "change-a", count: 2 }, { changeId: "change-b", count: 14 }]);
  assert.equal(view.watch.count, 8);
  assert.equal(view.wait.count, 133);
  assert.equal(view.wait.collapsed, true);
  assert.equal(view.wait.label, "等 CI 判词 · 133 张 · 最新判词 4 分钟前");
  // Negative: the default view is NOT 157 flat rows.
  assert.equal(view.act.items.length + view.watch.count + 1, 25);
});

test("wait row negative: unreadable heartbeat says unknown, never 0 minutes", () => {
  assert.equal(waitLineOf(133, null), "等 CI 判词 · 133 张 · 判据源状态未知");
  assert.equal(waitLineOf(133, "not-a-time"), "等 CI 判词 · 133 张 · 判据源状态未知");
  // Awaiting-verdict rows wait for the reader, not for CI — the row must not
  // claim 「等 CI 判词」 for them.
  assert.equal(splitAttention([{ taskId: "bl-w", status: "awaiting-verdict" }]).wait.label,
    "等快照判词 · 1 张 · 判据源状态未知");
});

test("heartbeat positive: the server's ISO settledAt renders as a real time", () => {
  // Review finding: settledAt arrives as "2026-12-13T19:09:50.790Z"; Number() on
  // it was NaN and the wait row stayed 「判据源状态未知」 on the real board.
  const iso = "2026-12-13T19:09:50.790Z";
  assert.equal(waitLineOf(133, iso, Date.parse(iso) + 4 * 60_000), "等 CI 判词 · 133 张 · 最新判词 4 分钟前");
  const items = [
    { verdict: { settledAt: "2026-12-13T19:05:00.000Z" } },
    { verdict: { settledAt: iso } },
    { verdict: null },
    { verdict: { settledAt: "garbage" } },
  ];
  assert.equal(latestVerdictAtOf(items), Date.parse(iso));
  assert.equal(latestVerdictAtOf([{ verdict: null }]), null);
  assert.equal(latestVerdictAtOf([]), null);
  assert.equal(
    splitAttention([{ taskId: "bl-w", status: "awaiting-verdict" }], { now: Date.parse(iso), lastVerdictAt: iso }).wait.label,
    "等快照判词 · 1 张 · 最新判词 0 分钟前",
  );
});

test("actions follow server posture: read-only boards disable the entry and show the reason", () => {
  const card = { taskId: "bl-1.1", status: "failed" };
  assert.deepEqual(cardActionsOf(card, { available: true }), {
    available: true, reason: null, actions: ["rework", "ask"], enabled: true,
  });
  // Negative: intervention.available=false keeps the entry visible but disabled
  // with the server reason — never hidden into "no such feature".
  assert.deepEqual(cardActionsOf(card, { available: false, reason: "hosted: read only" }), {
    available: false, reason: "hosted: read only", actions: ["rework", "ask"], enabled: false,
  });
  assert.deepEqual(cardActionsOf({ status: "running" }, { available: true }), {
    available: true, reason: null, actions: [], enabled: true,
  });
});

// ── the shapes /api/tide/attention actually sends (attentionRowOf) ────────────

test("real row shapes: the 133 no-gate rows fold as 等判词, not as CI backlog", () => {
  // gateSnapshotOf returns null when evidence_ref has no gate row, so awaiting
  // rows carry no verdict at all and status queued/offered/ready (AWAITING_STATES).
  const awaiting = Array.from({ length: 133 }, (_, i) => ({
    taskId: `bl-tide-reader--${i}`, changeId: "tide-reader", role: "verify", kind: "verify",
    status: "ready", awaiting: "verdict", evidence: [],
  }));
  const view = splitAttention(awaiting, { now });
  assert.equal(view.act.items.length, 0);
  assert.equal(view.wait.count, 133);
  assert.equal(view.wait.ci, 0);
  assert.equal(view.wait.snapshot, 133);
  assert.match(view.wait.label, /^等快照判词 · 133 张 · /);
  // A blocked card whose gate was never taken folds the same way (no gate = the
  // judge has not spoken, so there is no non-ci item to name).
  const blockedNoGate = { taskId: "bl-b", changeId: "c", status: "blocked", missing: [], blockers: [], verdict: null };
  assert.equal(splitAttention([blockedNoGate]).wait.snapshot, 1);
  assert.equal(splitAttention([blockedNoGate]).act.items.length, 0);
});

test("bucket negatives: a passed gate but still-blocked card is not folded away", () => {
  const contradiction = {
    taskId: "bl-p", changeId: "c", status: "blocked",
    verdict: { verdict: "pass", settledAt: now - 1000, missing: [], open: [] }, missing: [], blockers: [],
  };
  const view = splitAttention([contradiction], { now });
  assert.equal(view.act.items.length, 1);
  assert.equal(view.wait, null);
  // A failed card is always first-screen work even with no gate record.
  assert.equal(splitAttention([{ taskId: "bl-f", status: "failed", verdict: null }]).act.items.length, 1);
  // Mixed backlog names both waits instead of calling everything a CI backlog.
  const mixed = splitAttention([
    { taskId: "a", status: "blocked", verdict: { missing: ["ci"], open: [{ id: "ci" }] } },
    { taskId: "b", status: "blocked", verdict: { missing: ["acceptance"], open: [{ id: "acceptance" }] } },
    { taskId: "c", status: "ready", awaiting: "verdict" },
  ], { now });
  assert.equal(mixed.wait.count, 2);
  assert.equal(mixed.act.items.length, 1);
  assert.equal(mixed.wait.label, "等判词 · 2 张（CI 1 · 快照 1） · 判据源状态未知");
});

test("needs chain: an unprojected field is a stated gap, never an empty chain", () => {
  // The attention face omits `needs` entirely (attentionRowOf), so "no key" and
  // "key with []" are different facts.
  assert.equal(needsStateOf({ taskId: "bl-1" }), "unprojected");
  assert.equal(needsStateOf({ taskId: "bl-1", needs: [] }), "none");
  assert.equal(needsStateOf({ taskId: "bl-1", needs: ["bl-0"] }), "declared");
  assert.equal(cardOf({ taskId: "bl-1", status: "blocked" }).needsState, "unprojected");
  assert.equal(cardOf({ taskId: "bl-1", status: "blocked" }, { needsByTask: { "bl-1": ["bl-0"] } }).needsState, "declared");
  assert.deepEqual(cardOf({ taskId: "bl-1", needs: ["bl-0"] }).needs, ["bl-0"]);
});

test("activity count: displayed rows match the server total, truncation is named", () => {
  const events = Array.from({ length: 100 }, (_, i) => ({ id: i, at: now - i, changeId: "alpha" }));
  const page = activityFeedOf(events, { change: "alpha", total: 100, limit: 100 });
  assert.equal(page.count, 100);
  assert.equal(page.consistent, true);
  assert.equal(page.truncated, false);
  // 500 events matched server-side, only the 100-row page came back: the row
  // count is honest as long as the view says the feed is truncated.
  const cut = activityFeedOf(events, { change: "alpha", total: 500, limit: 100 });
  assert.equal(cut.count, 100);
  assert.equal(cut.truncated, true);
  assert.equal(cut.consistent, true);
  // Negative: the server counted a different filter than the rows it sent.
  const broken = activityFeedOf(events.slice(0, 3), { change: "alpha", total: 500, limit: 100 });
  assert.equal(broken.count, 3);
  assert.equal(broken.truncated, false);
  assert.equal(broken.consistent, false);
  // since boundary mirrors buildActivityFeed (`at > since`): the exact row is out.
  const edge = activityFeedOf([{ id: 1, at: now, changeId: "a" }], { since: now });
  assert.equal(edge.count, 0);
  assert.equal(activityFeedOf([{ id: 1, at: now, changeId: "a" }], { since: now - 1 }).count, 1);
});

test("D4 scale: 300 cards still show groups, not rows; wait pages 50 at a time", () => {
  const acting = Array.from({ length: 40 }, (_, i) => ({
    taskId: `bl-a${i}`, changeId: `change-${i % 6}`, status: "blocked",
    verdict: { missing: ["acceptance"], open: [{ id: "acceptance", reason: null }] },
  }));
  const waiting = Array.from({ length: 240 }, (_, i) => ({ taskId: `bl-w${i}`, status: "ready", awaiting: "verdict" }));
  const running = Array.from({ length: 20 }, (_, i) => ({ taskId: `bl-r${i}`, status: "running" }));
  const view = splitAttention([...acting, ...waiting, ...running], { now });
  assert.equal(view.total, 300);
  // Default first screen: 6 change groups + 20 watch rows + ONE wait row.
  assert.equal(view.act.groups.length, 6);
  assert.equal(view.wait.collapsed, true);
  const firstScreenRows = view.act.groups.length + view.watch.count + 1;
  assert.ok(firstScreenRows <= 30, `first screen flattened to ${firstScreenRows} rows`);
  // Expanded wait pages at 50 and never renders the whole backlog at once.
  const p0 = pageOf(view.wait.items, { offset: 0, size: 50 });
  assert.equal(p0.items.length, 50);
  assert.equal(p0.hasMore, true);
  const last = pageOf(view.wait.items, { offset: 200, size: 50 });
  assert.equal(last.items.length, 40);
  assert.equal(last.hasMore, false);
  // An offset past the end yields an empty page, not a crash or a full dump.
  assert.deepEqual(pageOf(view.wait.items, { offset: 900, size: 50 }).items, []);
});
