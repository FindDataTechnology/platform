// Tests for the tide dashboard's pure logic (openspec: pack-native-dashboards
// 4.1/4.3). Run inside this directory: node --test core.test.mjs
//
// The load-bearing arm is 4.3: 45 tasks at page size 20 must produce three
// DISTINCT pages — the old first-party /tide page shipped
// `onPageChange: () => undefined`, i.e. a pager that did nothing.

import test from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_SIZE,
  buildTasksUrl,
  escapeHtml,
  filterTasks,
  formatBytes,
  formatDuration,
  formatRate,
  gateDetail,
  kpiFrom,
  packRows,
  paginate,
  resolveBase,
  statusCounts,
  waveRow,
} from "./web/core.mjs";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

function task(i, over = {}) {
  return {
    taskId: `t-${String(i).padStart(3, "0")}`,
    changeId: `change-${i % 3}`,
    status: ["queued", "offered", "running", "ready", "blocked", "done", "failed"][i % 7],
    gateVerdict: i % 4 === 0 ? "pass" : i % 4 === 1 ? "fail" : i % 4 === 2 ? "unknown" : null,
    gateMissing: i % 4 === 2 ? [`check-${i}`] : [],
    evidence: i % 5 === 0 ? [{ check: "c", path: `shots/${i}.png`, kind: "screenshot" }] : [],
    updatedAt: NOW - (i % 10) * HOUR,
    ...over,
  };
}

test("4.3 real pagination: 45 rows / page 20 → three pages, content differs", () => {
  const rows = Array.from({ length: 45 }, (_, i) => task(i));
  const p1 = paginate(rows, 1, PAGE_SIZE);
  const p2 = paginate(rows, 2, PAGE_SIZE);
  const p3 = paginate(rows, 3, PAGE_SIZE);

  assert.equal(PAGE_SIZE, 20);
  assert.equal(p1.pageCount, 3);
  assert.equal(p1.rows.length, 20);
  assert.equal(p2.rows.length, 20);
  assert.equal(p3.rows.length, 5);
  assert.equal(p1.hasNext, true);
  assert.equal(p2.hasPrev, true);
  assert.equal(p3.hasNext, false);
  // The content actually changes — the defect the old page shipped.
  assert.notEqual(p1.rows[0].taskId, p2.rows[0].taskId);
  assert.notEqual(p2.rows[0].taskId, p3.rows[0].taskId);
  assert.equal(new Set([...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.taskId)).size, 45);
});

test("4.3 the page number is clamped, never an empty page", () => {
  const rows = Array.from({ length: 45 }, (_, i) => task(i));
  assert.equal(paginate(rows, 99, 20).page, 3);
  assert.equal(paginate(rows, 99, 20).rows.length, 5);
  assert.equal(paginate(rows, 0, 20).page, 1);
  assert.equal(paginate([], 5, 20).pageCount, 1);
  assert.equal(paginate([], 5, 20).rows.length, 0);
});

test("4.1 KPI numbers follow the tide status/gate口径", () => {
  const tasks = [
    task(0, { status: "running", gateVerdict: "pass", updatedAt: NOW - HOUR }),
    task(1, { status: "blocked", gateVerdict: "fail", updatedAt: NOW - 2 * HOUR }),
    task(2, { status: "queued", gateVerdict: null, updatedAt: NOW - 3 * HOUR }),
    task(3, { status: "queued", gateVerdict: null, updatedAt: NOW - 30 * HOUR }), // outside 24h
    task(4, { status: "failed", gateVerdict: "fail", updatedAt: NOW - 4 * HOUR }),
    task(5, { status: "done", gateVerdict: "pass", updatedAt: NOW - 5 * HOUR }),
  ];
  const overview = {
    sampledAt: NOW,
    waves: [
      { waveId: "w1", status: "open" },
      { waveId: "w2", status: "open" },
      { waveId: "w0", status: "closed" },
    ],
  };
  const k = kpiFrom({ overview, tasks, now: NOW });
  assert.equal(k.openWaves, 2);
  assert.equal(k.activeTasks, 3); // running + blocked? no: blocked is not active
  assert.equal(k.blocked, 1);
  assert.equal(k.unassigned, 2); // queued incl. the 30h-old one
  assert.equal(k.failed24h, 1); // the failed row is inside the window
  // 24h window: rows 0/1/4/5 carry a verdict (row 2 has none, row 3 is 30h
  // old) → 4 gated, 2 pass.
  assert.equal(k.gatePassRate24h, 0.5);
  assert.equal(formatRate(k.gatePassRate24h), "50%");
});

test("4.1 no gate evidence in the window renders '—', never a fake 0%", () => {
  const k = kpiFrom({ overview: { waves: [] }, tasks: [task(0, { gateVerdict: null, updatedAt: null })], now: NOW });
  assert.equal(k.gatePassRate24h, null);
  assert.equal(formatRate(null), "—");
});

test("4.1 wave lanes carry distribution bars and a gate summary", () => {
  const wave = {
    waveId: "w1",
    fleetId: "tide-coding-fleet",
    status: "open",
    startedAt: NOW - 3 * HOUR,
    tasks: [
      { status: "done", gateVerdict: "pass" },
      { status: "running", gateVerdict: null },
      { status: "blocked", gateVerdict: "fail" },
    ],
  };
  const row = waveRow(wave, { now: NOW });
  assert.equal(row.open, true);
  assert.deepEqual(row.counts, { running: 1, blocked: 1, done: 1 });
  assert.equal(row.gates.pass, 1);
  assert.equal(row.gates.fail, 1);
  assert.equal(row.gates.unknown, 1);
  assert.deepEqual(row.bars.map((b) => b.count), [1, 1, 1]);
  assert.equal(formatDuration(row.ageMs), "3h 0m");
});

test("4.1 gate expansion explains unknown/block instead of one word", () => {
  const unknown = gateDetail(task(2, { status: "ready", gateVerdict: "unknown", gateMissing: ["unit-shard", "ci"] }));
  assert.deepEqual(unknown.missing, ["unit-shard", "ci"]);
  assert.match(unknown.reason, /missing: unit-shard, ci/);
  assert.equal(unknown.explainable, true);

  const none = gateDetail({ gateVerdict: null });
  assert.equal(none.verdict, "unknown");
  assert.match(none.reason, /no gate verdict recorded/);
});

test("4.1 filters mirror the URL state and sort newest first", () => {
  const rows = [
    task(0, { changeId: "alpha", status: "running", updatedAt: NOW - HOUR }),
    task(1, { changeId: "beta", status: "running", updatedAt: NOW - 2 * HOUR }),
    task(2, { changeId: "alpha", status: "done", updatedAt: NOW - 3 * HOUR }),
  ];
  assert.deepEqual(filterTasks(rows, { change: "alpha", status: "running" }).map((t) => t.taskId), ["t-000"]);
  assert.deepEqual(filterTasks(rows, { change: "", status: "done" }).map((t) => t.taskId), ["t-002"]);
  assert.deepEqual(filterTasks(rows, { change: "ALPHA", status: "all" }).map((t) => t.taskId), ["t-000", "t-002"]);
  // Newest first regardless of input order.
  assert.equal(filterTasks(rows, {}).length, 3);
  assert.equal(filterTasks(rows, {})[0].taskId, "t-000");
});

test("4.1 pack panel: installed + update badge + dashboard marker", () => {
  const installed = [
    { packId: "tide-coding-fleet", name: "潮汐开发舰队", version: 3, source: "market", manifest: { category: "fleet", dashboard: { title: "Tide Dashboard", files: { "web/a.html": "x", "web/b.js": "yy" } } } },
    { packId: "tide-guide", name: "潮汐使用指南", version: 2, source: "bundle", manifest: {} },
  ];
  const catalog = [
    { name: "tide-coding-fleet", version: "4", category: "fleet" },
    { name: "tide-guide", version: "2", category: "docs" },
    { name: "brand-new", version: "1", category: "data" },
  ];
  const rows = packRows(installed, catalog);
  const fleet = rows.find((r) => r.packId === "tide-coding-fleet");
  assert.equal(fleet.updateAvailable, true);
  assert.equal(fleet.version, 3);
  assert.equal(fleet.latest, 4);
  assert.equal(fleet.dashboard.fileCount, 2);
  assert.equal(fleet.dashboard.bytes, 3);

  const guide = rows.find((r) => r.packId === "tide-guide");
  assert.equal(guide.updateAvailable, false);
  assert.equal(guide.dashboard, null);

  const fresh = rows.find((r) => r.packId === "brand-new");
  assert.equal(fresh.installed, false);
  assert.equal(fresh.latest, 1);
});

test("4.2 base URL is runtime config, never a baked domain", () => {
  assert.equal(resolveBase("", null), "");
  assert.equal(resolveBase("?base=https://facet.example/", null), "https://facet.example");
  assert.equal(resolveBase("?change=x", { __TIDE_BASE__: "http://127.0.0.1:8787/" }), "http://127.0.0.1:8787");
  assert.equal(resolveBase("?base=javascript:alert(1)", null), "");
  assert.equal(buildTasksUrl("", { change: "c1", status: "running" }), "/api/tide/tasks?change=c1&status=running");
  assert.equal(buildTasksUrl("https://f", { change: "", status: "all" }), "https://f/api/tide/tasks");
});

test("status counts keep the canonical order and never drop unknown states", () => {
  const counts = statusCounts([
    { status: "done" },
    { status: "running" },
    { status: "done" },
    { status: "mystery" },
  ]);
  assert.deepEqual(Object.keys(counts), ["running", "done", "mystery"]);
  assert.deepEqual(counts, { running: 1, done: 2, mystery: 1 });
});

test("formatting helpers are honest about missing values", () => {
  assert.equal(formatDuration(null), "—");
  assert.equal(formatDuration(90 * 1000), "1m");
  assert.equal(formatDuration(49 * HOUR), "2d 1h");
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(29625), "28.9 KB");
  assert.equal(formatRate(undefined), "—");
});

test("escapeHtml neutralizes markup from the ledger", () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert(1)">`), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});
