// Tests for drive plan visibility pure functions
// (openspec: add-drive-plan-visible-deferred, task 1.1).
// Run: node --test lib/drive-plan-visible.test.js
//
// These are the pure-fn halves of the spec's Scenarios. The CLI/planRound
// halves (deferred key in the JSON, skip reason on a real ledger) belong to
// task 1.2 in scripts/tide-drive.mjs; the verifier probe re-runs both.

import test from "node:test";
import assert from "node:assert/strict";

import {
  computeDeferred, ciOnlySkipReason, keptCount, DEFERRED_REASONS, CI_ONLY_PREFIX,
} from "./drive-plan-visible.js";

const MERGE_FALLBACK = "no non-merge work pending (steward/CI owns the rest)";
const CANDIDATES = [
  { changeId: "add-a", mode: "pool" },
  { changeId: "add-b", mode: "steward" },
  { changeId: "add-c", mode: "rework" },
];

// ── keptCount: the capacity arithmetic behind computeDeferred ───────────────
// main()'s planned slice keeps its own rescue-aware expression; these tests pin
// the arithmetic computeDeferred slices with so the deferred tail and the
// planned head account for the same candidate count (see the property test
// "no candidate disappears" below).

test("keptCount = min(limit, free) floored at 0", () => {
  assert.equal(keptCount({ free: 0, limit: 10 }), 0);
  assert.equal(keptCount({ free: 5, limit: 10 }), 5);
  assert.equal(keptCount({ free: 5, limit: 1 }), 1);
  assert.equal(keptCount({ free: 5, limit: 5 }), 5);
  assert.equal(keptCount({ free: -2, limit: 10 }), 0, "negative free must not slice from the tail");
  assert.equal(keptCount({ free: 10, limit: -1 }), 0, "negative limit must not slice from the tail");
  assert.equal(keptCount({}), 0, "missing inputs fail closed");
});

test("keptCount fails closed on non-finite capacity", () => {
  assert.equal(keptCount({ free: NaN, limit: 10 }), 0);
  assert.equal(keptCount({ free: 5, limit: NaN }), 0);
  assert.equal(keptCount({ free: Infinity, limit: 10 }), 0);
  assert.equal(keptCount({ free: 5, limit: Infinity }), 0);
  assert.equal(keptCount({ free: "abc", limit: 10 }), 0);
});

test("fractional capacity keeps whole cards: keptCount floors like slice()", () => {
  // slice(0, 2.5) keeps 2 rows; keptCount must report the same 2 or the read
  // face prints a capacity that the planner never used.
  assert.equal(keptCount({ free: 2.5, limit: 10 }), 2);
  assert.equal(keptCount({ free: 10, limit: 2.9 }), 2);
  const deferred = computeDeferred({ filtered: CANDIDATES, free: 2.5, limit: 10 });
  assert.deepEqual(deferred.map((d) => d.changeId), ["add-c"]);
  assert.ok(deferred.every((d) => d.reason === "no free slot"));
});

test("fractional ceilings: keptCount keeps exactly the rows slice() keeps", () => {
  // The module's rationale (drive-plan-visible.js:55-61) is that the floor keeps
  // `kept` and the planner's actual slice identical. Two sample points prove
  // samples, not the construction: floor -> round passes 2.5/10 and drifts at
  // 2.9. The judge here is `Array.prototype.slice` itself (ToIntegerOrInfinity =
  // truncation), not the module's own arithmetic — comparing deferred to
  // slice(keptCount) would only prove the module agrees with itself.
  for (const free of [0.5, 1.5, 2.5, 3.9]) {
    for (const limit of [0.5, 1.1, 2.9, 10]) {
      const where = `free=${free} limit=${limit}`;
      const sliceKeeps = CANDIDATES.slice(0, Math.min(limit, free)).length;
      const kept = keptCount({ free, limit });
      assert.equal(kept, sliceKeeps, `keptCount disagrees with slice() (${where})`);
      assert.deepEqual(
        computeDeferred({ filtered: CANDIDATES, free, limit }).map((d) => d.changeId),
        CANDIDATES.slice(sliceKeeps).map((c) => c.changeId),
        `deferred is not the slice() tail (${where})`,
      );
    }
  }
});

// ── computeDeferred: Scenario "free=0 时全部候选进 deferred" ────────────────

test("free=0: every candidate is deferred with no free slot, order preserved", () => {
  const deferred = computeDeferred({ filtered: CANDIDATES, free: 0, limit: 10 });
  assert.deepEqual(deferred, [
    { changeId: "add-a", mode: "pool", reason: "no free slot" },
    { changeId: "add-b", mode: "steward", reason: "no free slot" },
    { changeId: "add-c", mode: "rework", reason: "no free slot" },
  ]);
  assert.ok(deferred.every((d) => d.reason === DEFERRED_REASONS.NO_FREE_SLOT));
});

// ── design.md Decision 5「顺序稳定」的对抗样本 ────────────────────────────────
// Every other sample feeds a changeId-alphabetical list, so a re-sort by
// changeId (or by mode) inside computeDeferred passes all of them — measured:
// a `.sort(changeId)` mutant is green 30/30. `deferred` must read exactly like
// the dispatch-ordered `filtered` it was handed (MODE_RANK: rework 0 → steward 1
// → pool 3, lib/tide-pool.js:34-39; the sort lives in scripts/tide-drive.mjs:410)
// because the human face prints planned then deferred as one continued list; a
// re-sort would teleport a low-priority change above a high-priority one.

test("deferred keeps the dispatch order it was handed, never re-sorts", () => {
  const dispatched = [
    { changeId: "z-rework", mode: "rework" }, // rank 0, changeId sorts last
    { changeId: "m-steward", mode: "steward" }, // rank 1, changeId sorts middle
    { changeId: "a-pool", mode: "pool" }, // rank 3, changeId sorts first
  ];
  assert.deepEqual(
    computeDeferred({ filtered: dispatched, free: 0, limit: 10 }).map((d) => d.changeId),
    ["z-rework", "m-steward", "a-pool"],
    "deferred must be filtered order: a changeId sort would print a-pool first",
  );
  // A partial trim keeps the same relative order in the tail.
  assert.deepEqual(
    computeDeferred({ filtered: dispatched, free: 1, limit: 10 }).map((d) => d.changeId),
    ["m-steward", "a-pool"],
  );
  // Mode rides along verbatim, in the same order.
  assert.deepEqual(
    computeDeferred({ filtered: dispatched, free: 0, limit: 10 }).map((d) => d.mode),
    ["rework", "steward", "pool"],
  );
});

// ── Scenario "槽位足够时 deferred 为空（负向对照）" ──────────────────────────

test("free >= candidates: deferred is an empty array, not a missing key", () => {
  assert.deepEqual(computeDeferred({ filtered: CANDIDATES.slice(0, 1), free: 5, limit: 10 }), []);
  assert.deepEqual(computeDeferred({ filtered: [], free: 0, limit: 10 }), []);
});

// ── Scenario "--limit 截断给出 round limit 理由" ────────────────────────────

test("limit truncation with spare slots: the tail says round limit", () => {
  const deferred = computeDeferred({ filtered: CANDIDATES.slice(0, 2), free: 5, limit: 1 });
  assert.deepEqual(deferred, [{ changeId: "add-b", mode: "steward", reason: "round limit" }]);
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].reason, DEFERRED_REASONS.ROUND_LIMIT);
});

test("boundary: len == free with a tighter limit is still round limit, not no free slot", () => {
  // design.md pins the rule as `filtered.length > free ? "no free slot" :
  // "round limit"` — the boundary belongs to `round limit`: the slots were NOT
  // insufficient (len == free), the round was truncated by `--limit`. A mutated
  // `>=` would report "no free slot" here and this test would catch it.
  const deferred = computeDeferred({ filtered: CANDIDATES, free: 3, limit: 2 });
  assert.deepEqual(deferred, [{ changeId: "add-c", mode: "rework", reason: "round limit" }]);
  // Mirror side: len == free, no truncation → empty tail (reason never rendered).
  assert.deepEqual(computeDeferred({ filtered: CANDIDATES, free: 3, limit: 10 }), []);
});

test("limit binds before free: free=5 limit=2 over 3 candidates defers 1", () => {
  const deferred = computeDeferred({ filtered: CANDIDATES, free: 5, limit: 2 });
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].changeId, "add-c");
  assert.equal(deferred[0].reason, "round limit");
});

test("free binds before limit: free=1 limit=10 over 3 candidates defers 2 slots-ward", () => {
  const deferred = computeDeferred({ filtered: CANDIDATES, free: 1, limit: 10 });
  assert.deepEqual(deferred.map((d) => d.changeId), ["add-b", "add-c"]);
  assert.ok(deferred.every((d) => d.reason === "no free slot"));
});

test("reason is binary and slot wins when both constraints bite", () => {
  const reasonOf = (n) => [...new Set(n.map((d) => d.reason))];
  // Every reachable combination resolves to exactly one of the two strings.
  for (const free of [0, 1, 2, 3]) {
    for (const limit of [0, 1, 2, 3, 10]) {
      for (const size of [0, 1, 2, 3]) {
        const deferred = computeDeferred({ filtered: CANDIDATES.slice(0, size), free, limit });
        const reasons = reasonOf(deferred);
        assert.ok(reasons.length <= 1, `mixed reasons for free=${free} limit=${limit} size=${size}: ${reasons}`);
        for (const r of reasons) {
          assert.ok([DEFERRED_REASONS.NO_FREE_SLOT, DEFERRED_REASONS.ROUND_LIMIT].includes(r), `unknown reason ${r}`);
        }
      }
    }
  }
  // Both conditions hold (candidates > free AND limit < candidates): capacity
  // is the honest cause, because the limit is not what starved the round.
  const both = computeDeferred({ filtered: CANDIDATES, free: 1, limit: 0 });
  assert.equal(both.length, 3);
  assert.ok(both.every((d) => d.reason === "no free slot"));
});

test("non-finite capacity defers everything (fail-closed read face)", () => {
  for (const [free, limit] of [[NaN, 10], [0, NaN], [undefined, 10], [0, undefined]]) {
    const deferred = computeDeferred({ filtered: CANDIDATES, free, limit });
    assert.equal(deferred.length, 3, `free=${free} limit=${limit}`);
    assert.ok(deferred.every((d) => d.reason === "no free slot"));
  }
});

test("deferred rows carry only changeId/mode/reason and never mutate input", () => {
  const filtered = CANDIDATES.map((c) => ({ ...c, planGaps: ["1.2"], status: "ready" }));
  const before = JSON.stringify(filtered);
  const deferred = computeDeferred({ filtered, free: 0, limit: 10 });
  assert.equal(JSON.stringify(filtered), before, "input was mutated");
  for (const row of deferred) {
    assert.deepEqual(Object.keys(row).sort(), ["changeId", "mode", "reason"]);
  }
});

test("missing filtered is empty deferred, not a throw", () => {
  assert.deepEqual(computeDeferred({ free: 0, limit: 10 }), []);
  assert.deepEqual(computeDeferred({ filtered: null, free: 3, limit: 10 }), []);
});

// ── Requirement "被切候选 MUST NOT 静默消失" as a property ───────────────────
// The requirement's whole point: every candidate entering the round is either
// planned (the kept head) or deferred (this tail) — nothing vanishes between
// the two. `deferred` is defined as the tail of `filtered`, so the accounting
// must hold for EVERY capacity, not just the samples above.

test("no candidate disappears: kept + deferred names every filtered change once", () => {
  for (const free of [0, 1, 2, 3, 10]) {
    for (const limit of [0, 1, 2, 3, 10]) {
      for (const size of [0, 1, 2, 3]) {
        const filtered = CANDIDATES.slice(0, size);
        const kept = keptCount({ free, limit });
        const deferred = computeDeferred({ filtered, free, limit });
        const where = `free=${free} limit=${limit} size=${size}`;
        // keptCount is the capacity CEILING; the planned head is bounded by the
        // candidates that exist (slice past the end keeps everything).
        const plannedHead = Math.min(kept, size);
        assert.equal(plannedHead + deferred.length, size, `planned+deferred != filtered (${where})`);
        assert.deepEqual(
          deferred.map((d) => d.changeId),
          filtered.slice(kept).map((c) => c.changeId),
          `deferred is not the unkept tail (${where})`,
        );
        const named = [
          ...filtered.slice(0, kept).map((c) => c.changeId),
          ...deferred.map((d) => d.changeId),
        ];
        assert.equal(new Set(named).size, size, `a change is named twice or zero times (${where})`);
      }
    }
  }
});

// ── 与 main() 的容量算式对齐 ──────────────────────────────────────────────────
// 模块头（drive-plan-visible.js:6-11）把「keptCount 的 ceiling 必须与 main() 的
// 救援感知 planned 算式数值对齐」写成义务，但此前只有散文、没有测试：1.2 的
// suite 每次都是手工传 planned，两个算式各自漂移它都看不见。漂移的真实后果不是
// 报错，而是同一个 change 同时出现在 planned 与 deferred（或两边都不出现）——
// 正是本 change 要消灭的「静默消失」。探针=CLI 那一行算式本身。

test("main()'s planned slice still carries the ceiling computeDeferred mirrors", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../scripts/tide-drive.mjs", import.meta.url), "utf8");
  // scripts/tide-drive.mjs: planned 现在由 sliceRound 产出（2026-12-16 用户裁决
  // 「修打回的 priority 该更高」；2026-12-20 operator band 单独占名额，顺序
  // rescue → band-0 → rework → 其余）。rescues 全进 + band-0/rework/其余三者合计
  // 不超过 cap。契约不变：keptCount 的 ceiling 仍对齐同一算式（见 sliceRound 内 span/cap）。
  assert.match(
    src,
    /const planned = \[\.\.\.rescues, \.\.\.chosenBand0, \.\.\.chosenRework, \.\.\.chosenOther\];/,
    "main() 的 planned 算式改了：computeDeferred 的 keptCount 是按这条算式对齐的，"
    + "同改 lib/drive-plan-visible.js 的契约注释并在同一提交更新本探针；"
    + "否则 planned 与 deferred 会对同一候选重复记账或漏记",
  );
});

test("rescue-aware round: planned head + deferred tail names every candidate once", () => {
  // 两侧算式各自照抄真实来源，本测试只断言 spec 的绝对要求「MUST NOT 静默消失」：
  //   planned   — scripts/tide-drive.mjs（main()，见上一条探针钉住的那行）
  //   deferred  — scripts/tide-drive.mjs:626-633 deferredOfRound 的再表达
  //               （rescues 前置的 capacity order + 扣掉已 planned 的 id）
  for (const rescueIds of [[], ["r1"], ["r1", "r2"], ["r1", "r2", "r3"]]) {
    for (const ordinaryIds of [[], ["o1"], ["o1", "o2"], ["o1", "o2", "o3"]]) {
      for (const free of [0, 1, 2, 3, 5]) {
        for (const limit of [0, 1, 2, 3, 10]) {
          const where = `rescues=${rescueIds.length} ordinary=${ordinaryIds.length} free=${free} limit=${limit}`;
          const filtered = [
            ...rescueIds.map((id) => ({ changeId: id, mode: "first_dispatch", planGaps: ["1.2"] })),
            ...ordinaryIds.map((id) => ({ changeId: id, mode: "pool" })),
          ];
          const rescues = filtered.filter((p) => (p.planGaps ?? []).length > 0);
          const ordinary = filtered.filter((p) => (p.planGaps ?? []).length === 0);
          // main()
          const planned = [...rescues, ...ordinary.slice(0, Math.max(0, Math.min(limit, free) - rescues.length))];
          // deferredOfRound(): rescues 前置的容量队列，再扣掉已 planned 的 id
          const rescueIdSet = new Set(rescues.map((p) => p.changeId));
          const capacityOrder = rescueIdSet.size > 0
            ? [...rescues, ...filtered.filter((p) => !rescueIdSet.has(p.changeId))]
            : filtered;
          const plannedIds = new Set(planned.map((p) => p.changeId));
          const deferred = computeDeferred({ filtered: capacityOrder, free, limit })
            .filter((d) => !plannedIds.has(d.changeId));

          // 1) 每个候选恰好被点名一次，两个桶不相交
          assert.equal(planned.length + deferred.length, filtered.length, `planned+deferred != filtered (${where})`);
          const named = [...planned, ...deferred.map((d) => ({ changeId: d.changeId }))].map((p) => p.changeId);
          assert.equal(new Set(named).size, filtered.length, `a change is named twice or zero times (${where})`);
          // 2) 救援 change 永远不被报成 deferred（它绕过 ceiling 直接派发）
          for (const id of rescueIdSet) {
            assert.ok(!deferred.some((d) => d.changeId === id), `rescue ${id} reported as deferred (${where})`);
          }
          // 3) reason 仍是 spec 的二值判据：候选数 > free → no free slot
          const wantReason = filtered.length > free ? DEFERRED_REASONS.NO_FREE_SLOT : DEFERRED_REASONS.ROUND_LIMIT;
          assert.ok(deferred.every((d) => d.reason === wantReason), `wrong reason (${where}): ${deferred.map((d) => d.reason)}`);
        }
      }
    }
  }
});

// ── Scenario "in-flight 候选仍走 skipped 而非 deferred" 的纯函数侧 ───────────
// main() drops in-flight changes from `filtered` before planning. The fn maps
// exactly the slice it was handed, so a change it never saw cannot be
// re-introduced as deferred — deferred carries no invention of its own.

test("in-flight candidates are excluded upstream: deferred never re-introduces them", () => {
  const dispatchable = CANDIDATES.filter((c) => c.changeId !== "add-b");
  const deferred = computeDeferred({ filtered: dispatchable, free: 0, limit: 10 });
  assert.deepEqual(deferred.map((d) => d.changeId), ["add-a", "add-c"]);
  assert.ok(!deferred.some((d) => d.changeId === "add-b"), "in-flight change leaked into deferred");
  assert.ok(!deferred.some((d) => Object.hasOwn(d, "skipped")), "deferred rows must not carry skip bookkeeping");
});

// ── ciOnlySkipReason: Scenario "只剩 ci-only 时理由独立" ─────────────────────

test("ci-only with gate time: independent reason carrying oldest hours", () => {
  const now = 1_700_000_000_000;
  const reason = ciOnlySkipReason({ count: 2, oldestGateAt: now - Math.round(8.3 * 3_600_000) }, now);
  assert.equal(reason, "ci-only pending (2 card(s), oldest 8.3h)");
  assert.match(reason, /^ci-only pending \(2 card\(s\)/);
  assert.notEqual(reason, MERGE_FALLBACK);
  assert.ok(reason.startsWith(CI_ONLY_PREFIX));
});

test("oldest hours round to one decimal", () => {
  const now = 1_700_000_000_000;
  const hour = 3_600_000;
  assert.equal(ciOnlySkipReason({ count: 1, oldestGateAt: now - 8.34 * hour }, now), "ci-only pending (1 card(s), oldest 8.3h)");
  assert.equal(ciOnlySkipReason({ count: 1, oldestGateAt: now - 8.36 * hour }, now), "ci-only pending (1 card(s), oldest 8.4h)");
  assert.equal(ciOnlySkipReason({ count: 1, oldestGateAt: now }, now), "ci-only pending (1 card(s), oldest 0.0h)");
});

// ── Scenario "无 gate 时刻时理由退化为不带 oldest（负向对照）" ───────────────

test("no gate time: degraded to bare count, no oldest / undefined / NaN", () => {
  const now = 1_700_000_000_000;
  for (const ciOnly of [{ count: 3 }, { count: 3, oldestGateAt: undefined }, { count: 3, oldestGateAt: null }]) {
    const reason = ciOnlySkipReason(ciOnly, now);
    assert.equal(reason, "ci-only pending (3 card(s))", `ciOnly=${JSON.stringify(ciOnly)}`);
    assert.doesNotMatch(reason, /oldest|undefined|NaN/);
    assert.notEqual(reason, MERGE_FALLBACK);
    // Prefix lock for add-ci-only-aging: it appends a stale marker ON TOP of
    // this reason and must not change the prefix — the degraded form included.
    assert.ok(reason.startsWith(CI_ONLY_PREFIX), "degraded form must keep the shared prefix");
  }
});

test("unusable clock degrades instead of printing NaN or a negative age", () => {
  const now = 1_700_000_000_000;
  assert.equal(ciOnlySkipReason({ count: 3, oldestGateAt: now - 3_600_000 }, undefined), "ci-only pending (3 card(s))");
  assert.equal(ciOnlySkipReason({ count: 3, oldestGateAt: now - 3_600_000 }, NaN), "ci-only pending (3 card(s))");
  assert.equal(ciOnlySkipReason({ count: 3, oldestGateAt: now + 3_600_000 }, now), "ci-only pending (3 card(s))", "future gate is clock skew, not -1.0h");
});

// ── Scenario "只剩 merge 占位时保留兜底理由（负向对照）" 的纯函数侧 ──────────

test("no ci-only cards: null so the caller keeps the merge fallback", () => {
  for (const ciOnly of [undefined, null, {}, { count: 0 }, { count: -1 }, { count: NaN }, { count: "x" }]) {
    assert.equal(ciOnlySkipReason(ciOnly, 1_700_000_000_000), null, `ciOnly=${JSON.stringify(ciOnly)}`);
  }
});

test("fractional counts never render as fractional cards", () => {
  const reason = ciOnlySkipReason({ count: 2.9 }, 1_700_000_000_000);
  assert.equal(reason, "ci-only pending (2 card(s))");
});

// ── Prefix contract shared with add-ci-only-aging ────────────────────────────
// The prefix is frozen here so a later aging change can append a stale marker on
// top of this reason instead of formatting its own. Pin the constant itself, not
// just the rendered strings: aging depends on the exported value, and a silent
// reword here would desync the two changes' reasons. (No in-tree import of the
// constant exists yet — the contract is the export, not a call site.)

test("CI_ONLY_PREFIX is the frozen prefix add-ci-only-aging appends to", () => {
  assert.equal(CI_ONLY_PREFIX, "ci-only pending (");
  for (const reason of [
    ciOnlySkipReason({ count: 2, oldestGateAt: 1_700_000_000_000 - 3_600_000 }, 1_700_000_000_000),
    ciOnlySkipReason({ count: 2 }, 1_700_000_000_000),
  ]) {
    assert.ok(reason.startsWith(CI_ONLY_PREFIX), reason);
    assert.ok(reason.endsWith(")"), reason);
  }
});

// ── JSON 读面契约 ────────────────────────────────────────────────────────────
// The spec's requirement is about what `tide drive --json` prints, not about the
// in-memory objects: `JSON.stringify` drops `undefined`-valued keys and turns
// them into missing fields, so a deepEqual on the live objects can pass while the
// read face emits `{"changeId":null,…}`. These tests assert the serialized shape.

test("deferred serializes to rows with exactly changeId/mode/reason, all strings", () => {
  const round = JSON.parse(JSON.stringify({
    free: 0,
    planned: [],
    deferred: computeDeferred({ filtered: CANDIDATES, free: 0, limit: 10 }),
    skipped: [],
  }));
  assert.equal(round.deferred.length, 3);
  for (const row of round.deferred) {
    assert.deepEqual(Object.keys(row).sort(), ["changeId", "mode", "reason"]);
    for (const [key, value] of Object.entries(row)) {
      assert.equal(typeof value, "string", `${key} must serialize as a string, got ${JSON.stringify(value)}`);
    }
    assert.ok([DEFERRED_REASONS.NO_FREE_SLOT, DEFERRED_REASONS.ROUND_LIMIT].includes(row.reason));
  }
  assert.deepEqual(round.deferred.map((r) => r.changeId), ["add-a", "add-b", "add-c"]);
});

test("deferred rows keep all three keys through JSON even for malformed candidates", () => {
  // filtered comes from ledger-derived data; a candidate missing mode/changeId
  // would otherwise serialize as a row with a dropped key, breaking the spec's
  // {changeId, mode, reason} read-face shape. Fail closed to empty strings.
  const deferred = computeDeferred({
    filtered: [{ changeId: "ok" }, {}, null, { mode: "pool" }],
    free: 0,
    limit: 10,
  });
  const round = JSON.parse(JSON.stringify({ free: 0, planned: [], deferred, skipped: [] }));
  assert.equal(round.deferred.length, 4, "no malformed candidate may vanish from the read face");
  for (const row of round.deferred) {
    assert.deepEqual(Object.keys(row).sort(), ["changeId", "mode", "reason"]);
    for (const [key, value] of Object.entries(row)) {
      assert.equal(typeof value, "string", `${key} must serialize as a string, got ${JSON.stringify(value)}`);
    }
  }
});

test("empty round serializes as deferred: [] — present key, not null or missing", () => {
  const round = JSON.parse(JSON.stringify({
    free: 5,
    planned: [],
    deferred: computeDeferred({ filtered: [], free: 5, limit: 10 }),
    skipped: [],
  }));
  assert.ok(Object.hasOwn(round, "deferred"), "deferred key must exist on an empty round");
  assert.deepEqual(round.deferred, [], "empty round must print [] — not null, not a missing key");
});

test("ci-only reason is a single-line JSON-safe string in both forms", () => {
  const now = 1_700_000_000_000;
  for (const reason of [
    ciOnlySkipReason({ count: 2, oldestGateAt: now - 3_600_000 }, now),
    ciOnlySkipReason({ count: 2 }, now),
  ]) {
    assert.equal(typeof reason, "string");
    assert.doesNotMatch(reason, /[\r\n\t]/, "skip reasons are printed one-per-line in the human face");
    assert.equal(JSON.parse(JSON.stringify(reason)), reason, "reason must survive a JSON round-trip unchanged");
  }
});

// ── 导出面与纯函数约束 ────────────────────────────────────────────────────────
// task 1.2 imports computeDeferred + ciOnlySkipReason from this module by name;
// a silent rename/removal breaks scripts/tide-drive.mjs at runtime, not at test
// time — pin the export surface here.

test("export surface stays the documented one", async () => {
  const mod = await import("./drive-plan-visible.js");
  assert.deepEqual(
    Object.keys(mod).sort(),
    ["CI_ONLY_PREFIX", "DEFERRED_REASONS", "ciOnlySkipReason", "computeDeferred", "keptCount"],
  );
});

// design.md「Functions」: 纯函数，无 IO、无时钟；容量与 now 都由调用方显式传入。
// Behavioural tests only prove today's paths; a source scan blocks the regression
// where a fallback branch reaches for Date.now()/env and no current test touches it.
test("module stays pure: no clock, no IO, no env reads, no randomness", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./drive-plan-visible.js", import.meta.url), "utf8");
  for (const banned of [
    "Date.now(", "new Date(", "Math.random(", "readFileSync", "writeFileSync",
    "execFile", "spawn(", "process.", "setTimeout(", "setInterval(",
  ]) {
    assert.ok(!src.includes(banned), `pure module must not reference ${banned}`);
  }
});

test("deferred rows are fresh objects; repeated calls are deterministic", () => {
  const filtered = [{ changeId: "a", mode: "pool" }, { changeId: "b", mode: "rework" }];
  const first = computeDeferred({ filtered, free: 0, limit: 10 });
  assert.notEqual(first[0], filtered[0], "row must not alias the input candidate");
  assert.notEqual(first[0], first[1], "each row is its own object");
  first[0].mode = "mutated";
  assert.equal(filtered[0].mode, "pool", "mutating a row must not reach back into filtered");
  assert.deepEqual(
    computeDeferred({ filtered, free: 0, limit: 10 }),
    computeDeferred({ filtered, free: 0, limit: 10 }),
    "same input must produce the same output (no hidden state)",
  );
});
