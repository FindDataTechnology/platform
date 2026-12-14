// pack-memory-scope-runtime 2.1 / 2.2 — `read.scope` filters the RECALL, not the
// store.
//
// Three modes, and the difference between them is the whole feature:
//
//   shared      only the pack's shared pages — a member's own notes must not ride
//               along just because the query reached both partitions
//   own+shared  both, each page labelled `source`, and BYTE-IDENTICAL to the
//               pre-change ladder (same order, same budget cut), because that is
//               the mode every existing pack already runs in
//   off         nothing injected, nothing deleted
//
// The negatives carry the weight:
//   · `own` (and any typo) is refused rather than degraded to a neighbouring
//     scope — "declare own, read shared" is the defect that started this axis;
//   · a page whose origin cannot be established is DROPPED, not passed through;
//   · `off` returns no pages while the candidate count and the untouched input
//     array prove nothing was removed.
//
//   node --test openspec/changes/pack-memory-scope-runtime/tests/

import test from "node:test";
import assert from "node:assert/strict";

import { filterRecallPages, resolveStoreHome } from "../../../../lib/pack-memory.js";

const NAMESPACES = resolveStoreHome({
  home: "member",
  identity: { family: "member", packId: "tide", agentId: "tide-implementer" },
}).namespaces;

/** Two pages on each side, tagged the way the store returns them. */
const PAGES = [
  { id: "own-1", text: "own 第一条", source: "own" },
  { id: "shared-1", text: "shared 决议", source: "shared" },
  { id: "own-2", text: "own 第二条", source: "own" },
  { id: "shared-2", text: "shared 证据", source: "shared" },
];

const ids = (result) => result.pages.map((page) => page.id);

/**
 * The pre-change ladder, transcribed: no scope filter, one budget ceiling, first
 * page that does not fit ends the ladder. `own+shared` must still behave exactly
 * like this (task 2.2).
 */
function legacyLadder(pages, budget) {
  const kept = [];
  let used = 0;
  for (const page of pages) {
    if (used + page.text.length > budget) break;
    used += page.text.length;
    kept.push(page);
  }
  return { ids: kept.map((page) => page.id), used };
}

test("shared returns the shared pages only", () => {
  const result = filterRecallPages(PAGES, { scope: "shared", namespaces: NAMESPACES });
  assert.equal(result.injected, true);
  assert.deepEqual(ids(result), ["shared-1", "shared-2"]);
  assert.deepEqual(
    result.pages.map((page) => page.source),
    ["shared", "shared"],
  );
  assert.equal(result.dropped.own, 2, "the own pages were filtered, and counted");
  assert.equal(result.candidates, PAGES.length, "the store still holds all of them");
  assert.equal(result.error, null);
});

test("own+shared returns both sides, each carrying source", () => {
  const result = filterRecallPages(PAGES, { scope: "own+shared", namespaces: NAMESPACES });
  assert.deepEqual(ids(result), PAGES.map((page) => page.id), "order preserved");
  assert.deepEqual(
    result.pages.map((page) => page.source),
    ["own", "shared", "own", "shared"],
  );
  assert.equal(result.dropped.own + result.dropped.shared, 0, "nothing filtered");
});

test("off injects nothing and deletes nothing", () => {
  const before = structuredClone(PAGES);
  const off = filterRecallPages(PAGES, { scope: "off", namespaces: NAMESPACES });
  assert.equal(off.injected, false);
  assert.deepEqual(off.pages, []);
  assert.equal(off.candidates, PAGES.length, "the pages are still there");
  assert.deepEqual(PAGES, before, "the input array is not mutated");

  // The same query still reads them afterwards: `off` is an injection switch, not
  // an eviction.
  const later = filterRecallPages(PAGES, { scope: "own+shared", namespaces: NAMESPACES });
  assert.equal(later.pages.length, PAGES.length);
});

test("own is refused, not degraded to a neighbouring scope", () => {
  const refused = filterRecallPages(PAGES, { scope: "own", namespaces: NAMESPACES });
  assert.equal(refused.injected, false);
  assert.deepEqual(refused.pages, []);
  assert.equal(refused.error.code, "read_scope_unexecutable");
  assert.match(refused.error.message, /no consumer/);

  const typo = filterRecallPages(PAGES, { scope: "shared+own", namespaces: NAMESPACES });
  assert.equal(typo.injected, false);
  assert.equal(typo.error.code, "read_scope_invalid");
});

test("a page whose origin cannot be established is dropped, not passed through", () => {
  const untagged = [
    { id: "ns-own", text: "x", namespace: NAMESPACES.own },
    { id: "ns-shared", text: "y", namespace: NAMESPACES.shared },
    { id: "elsewhere", text: "z", namespace: "d/other-pack/shared" },
    { id: "nowhere", text: "w" },
  ];
  const shared = filterRecallPages(untagged, { scope: "shared", namespaces: NAMESPACES });
  assert.deepEqual(ids(shared), ["ns-shared"], "another pack's shared project is not this pack's");
  assert.equal(shared.dropped.unknown, 2);

  const both = filterRecallPages(untagged, { scope: "own+shared", namespaces: NAMESPACES });
  assert.deepEqual(ids(both), ["ns-own", "ns-shared"]);
  assert.equal(both.dropped.unknown, 2, "unknown stays dropped in both modes");
});

test("with no namespaces at all, only the reserved shared suffix is classifiable", () => {
  const pages = [
    { id: "s", text: "a", namespace: "d/tide/shared" },
    { id: "o", text: "b", namespace: "d/tide/tide-implementer" },
  ];
  const result = filterRecallPages(pages, { scope: "shared" });
  assert.deepEqual(ids(result), ["s"]);
  assert.equal(result.dropped.unknown, 1, "an own page with no namespaces given cannot be proven own");
});

test("the budget is applied after the scope cut, so a shared read keeps its ceiling", () => {
  const pages = [
    { id: "own-big", text: "o".repeat(500), source: "own" },
    { id: "shared-small", text: "s".repeat(100), source: "shared" },
  ];
  const shared = filterRecallPages(pages, { scope: "shared", budget: 200, namespaces: NAMESPACES });
  assert.deepEqual(ids(shared), ["shared-small"], "own pages must not eat the shared read's budget");

  // The same ceiling in own+shared mode spends on the first page (500 chars, over
  // the 200 cap) and cuts the rest: that is the pre-change hard cut, not a
  // regression of it.
  const both = filterRecallPages(pages, { scope: "own+shared", budget: 200, namespaces: NAMESPACES });
  assert.deepEqual(ids(both), [], "the first page does not fit, so nothing is injected");
  assert.equal(both.dropped.budget, 2);
});

test("own+shared is byte-identical to the pre-change ladder, including the cut point", () => {
  const budgets = [0, 64, 100, 1000];
  for (const budget of budgets) {
    const result = filterRecallPages(PAGES, { scope: "own+shared", budget, namespaces: NAMESPACES });
    const legacy = legacyLadder(PAGES, budget);
    assert.deepEqual(ids(result), legacy.ids, `budget ${budget}: same pages in the same order`);
    assert.equal(result.used, legacy.used, `budget ${budget}: same characters spent`);
  }
});

test("a hard cut never backfills a smaller page from further down", () => {
  const pages = [
    { id: "big", text: "x".repeat(100), source: "shared" },
    { id: "small", text: "y", source: "shared" },
  ];
  const result = filterRecallPages(pages, { scope: "shared", budget: 50, namespaces: NAMESPACES });
  assert.deepEqual(ids(result), [], "the first page does not fit, and skipping ahead would re-sort by size");
  assert.equal(result.dropped.budget, 2);
});

test("a non-integer budget is infinite, not silently zero", () => {
  for (const budget of [null, undefined, 12.5, -1]) {
    const result = filterRecallPages(PAGES, { scope: "shared", budget, namespaces: NAMESPACES });
    assert.equal(result.pages.length, 2, `budget ${String(budget)}: no cap`);
  }
});
