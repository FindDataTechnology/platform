import test from "node:test";
import assert from "node:assert/strict";

import {
  buildRuntimeSnapshot,
  compactRuntimeResponse,
  createRuntimeCache,
  freshRuntimeResponse,
  latestErrorLines,
  parseCountLines,
  parseDfLine,
  parseFailureEvents,
  parseFlowChangeRows,
  parseDirectionChangeRows,
  parseLaunchctlList,
  RUNTIME_SCHEMA,
  summarizePullPlan,
} from "./tide-runtime.js";
import { storyIdsOfChange } from "../lib/direction-evolution.js";

const NOW = 1_800_000_000_000;

test("summarizePullPlan: 模式分布 / 顺序 steward>first_dispatch>rework>pool / stale", () => {
  const plan = {
    updatedAt: NOW - 5_000,
    entries: [
      { changeId: "a", mode: "steward", flowId: "tide-standard" },
      { changeId: "b", mode: "first_dispatch", flowId: "tide-fast-fix" },
      { changeId: "c", mode: "rework", flowId: "tide-fast-fix" },
      { changeId: "c", mode: "rework" },
      { changeId: "d", mode: "pool", flowId: "tide-standard" },
    ],
  };
  const good = summarizePullPlan(plan, { now: NOW });
  assert.equal(good.stale, false);
  assert.equal(good.entries, 5);
  assert.equal(good.distinctChanges, 4);
  assert.deepEqual(good.modeCounts, { steward: 1, first_dispatch: 1, rework: 2, pool: 1, other: 0 });
  assert.deepEqual(good.flows, { counts: { "tide-standard": 2, "tide-fast-fix": 2 }, missing: 1 });
  assert.equal(good.orderOk, true);
  assert.equal(good.disorderCount, 0);

  const bad = summarizePullPlan({ updatedAt: NOW - 200_000, entries: [{ changeId: "x", mode: "pool" }, { changeId: "y", mode: "steward" }] }, { now: NOW });
  assert.equal(bad.orderOk, false);
  assert.equal(bad.disorderCount, 1);
  assert.equal(bad.stale, true);
  assert.equal(bad.entries, 2);
});

test("parseLaunchctlList: 读取 pid/status/label，缺行即未加载", () => {
  const map = parseLaunchctlList([
    "58868\t0\tcloud.finddata.tide-dispatch",
    "-\t1\tcloud.finddata.facet-broker",
  ].join("\n"));
  assert.equal(map.get("cloud.finddata.tide-dispatch").loaded, true);
  assert.equal(map.get("cloud.finddata.tide-dispatch").pid, 58868);
  assert.equal(map.get("cloud.finddata.facet-broker").pid, null);
  assert.equal(map.get("cloud.finddata.tide-retro"), undefined);
});

test("parseCountLines / parseFailureEvents / latestErrorLines / parseDfLine", () => {
  assert.deepEqual(parseCountLines("done\t12\nready\t3\ndone\t2\n"), { done: 14, ready: 3 });
  const failures = parseFailureEvents("bl-x--1.1\ttask.transition\t1800000000000\t{\"reason\":\"interrupted\"}\n");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].taskId, "bl-x--1.1");
  assert.equal(failures[0].kind, "task.transition");

  const logs = latestErrorLines([
    "normal line",
    "环境级回合失败 facet: pack 未找到：k-abc",
    "another ok",
    "task blocked preview_snapshot_failed",
  ].join("\n"), { limit: 2 });
  assert.equal(logs.errorCount, 2);
  assert.equal(logs.packNotFound, 1);
  assert.equal(logs.errors.length, 2);
  assert.match(logs.errors[1], /preview_snapshot_failed/);

  const df = parseDfLine("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 1000000 900000 100000 90% /");
  assert.equal(df.availableGB, 0.1);
  assert.equal(df.usedPercent, 90);
});

test("buildRuntimeSnapshot: 不把 preparing 算 working，issues 直接说明原因与聚合摘要", () => {
  const slots = {
    ok: true, now: NOW, target: 18, ttlMs: 600000, workers: 18,
    working: 0, preparing: 18, stale: 0, dead: 0, idle: 0, occupied: 18,
    supervisors: 1, claims: 18, claimFiles: 18, queue: 40, claimable: 22,
    liveSessions: { total: 0, byHarness: {}, slotsLive: 0 },
    runningTasks: [],
    budgetRefusals: { windowMinutes: 15, total: 0, byReason: {} },
    blueprints: [{ name: "tide", done: 10, total: 20 }],
    blueprintActive: { totalActiveSlots: 0, unassignedActiveSlots: 0 },
    planPreview: [],
  };
  const services = {
    ok: false,
    items: [
      { label: "cloud.finddata.tide-dispatch", loaded: true, pid: 1, lastExitStatus: 0 },
      { label: "cloud.finddata.facet-broker", loaded: false, pid: null, lastExitStatus: 1 },
    ],
  };
  const snap = buildRuntimeSnapshot({
    now: NOW,
    slots,
    plan: summarizePullPlan({ updatedAt: NOW - 500_000, entries: [{ changeId: "a", mode: "pool" }, { changeId: "b", mode: "rework" }] }, { now: NOW }),
    services,
    tasks: { counts: { running: 0, blocked: 2 }, recentFailures: [{ taskId: "bl-x", kind: "task.transition" }] },
    changes: {
      phaseCounts: { planned: 5, archived: 10 },
      flows: { total: 5, counts: { "tide-standard": 3, "tide-fast-fix": 2 }, byPhase: {}, explicit: 0, unknown: 1, unknownChanges: [{ changeId: "bad", phase: "planned", reason: "explicit-unknown", requested: "tide-nope" }] },
    },
    resources: { load1: 12.3, load5: 9.1, load15: 7.2, cpuCount: 8, memFreePercent: 10, disk: { availableGB: 15, usedPercent: 93 }, processCount: 123 },
    ci: { lastProcessed: { sha: "abc", at: 123, conclusion: "success" }, progress: { sha: "def", judgedCount: 2 }, ageMs: 1000 },
    errors: { recent: [], summary: { sourcesWithErrors: 1, totalErrorLines: 2, packNotFound: 1 } },
  });
  assert.equal(snap.ok, true);
  assert.equal(snap.schema, RUNTIME_SCHEMA);
  assert.equal(snap.degraded, true);
  assert.equal(snap.summary.working, 0);
  assert.equal(snap.summary.preparing, 18);
  assert.equal(snap.summary.liveSessions, 0);
  assert.equal(snap.summary.tasks.running, 0);
  assert.equal(snap.summary.blueprints.activeSlots, 0);
  assert.deepEqual(snap.summary.services.down, ["cloud.finddata.facet-broker"]);
  assert.ok(snap.summary.issues.includes("no_real_working_while_18_preparing"));
  assert.ok(snap.summary.issues.includes("service_not_loaded:cloud.finddata.facet-broker"));
  assert.ok(snap.summary.issues.some((x) => x.startsWith("pull_plan_stale:")));
  assert.ok(snap.summary.issues.includes("pull_plan_mode_order_violation:1"));
  assert.ok(snap.summary.issues.includes("recent_task_failures:1"));
  assert.ok(snap.summary.issues.includes("pack_not_found:1"));
  assert.ok(snap.summary.issues.includes("flow_template_unknown:1"));
  assert.deepEqual(snap.summary.flows.counts, { "tide-standard": 3, "tide-fast-fix": 2 });
  assert.equal(snap.changes.flows.unknown, 1);
  const compact = compactRuntimeResponse({ snapshot: snap, ageMs: 2500, stale: false, refreshing: true });
  assert.equal(compact.schema, RUNTIME_SCHEMA);
  assert.equal(compact.summary.working, 0);
  assert.equal(compact.ageMs, 2500);
  assert.equal(compact.refreshing, true);
  const fresh = freshRuntimeResponse({ snapshot: snap, ageMs: 2500, stale: false, refreshing: false });
  assert.equal(fresh.slots.working, 0);
  assert.equal(fresh.ageMs, 2500);
});

test("createRuntimeCache: 并发 miss 合并、TTL 内命中缓存、过期返回旧快照并后台刷新", async () => {
  let clock = 1_000;
  let release;
  let calls = 0;
  const gate = () => new Promise((resolve) => { release = resolve; });
  let waitGate = false;
  const collect = async () => {
    calls += 1;
    if (waitGate) await gate();
    return { ok: true, schema: RUNTIME_SCHEMA, observedAt: clock, summary: { working: calls } };
  };
  const cache = createRuntimeCache({ collect, ttlMs: 100, staleMs: 500, now: () => clock, autoStart: false });

  // 第一次两个并发请求共用同一次采集
  waitGate = true;
  const p1 = cache.get({ waitMs: 1000 });
  const p2 = cache.get({ waitMs: 1000 });
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.snapshot.observedAt, 1_000);
  assert.equal(r2.snapshot.observedAt, 1_000);
  assert.equal(r1.ageMs, 0);

  // TTL 内不再采集
  clock = 1_050;
  await cache.get();
  assert.equal(calls, 1);
  assert.equal(cache.getCached().ageMs, 50);

  // 超过 TTL：立即拿旧快照，同时触发后台刷新
  clock = 1_250;
  waitGate = false;
  const stale = await cache.get();
  assert.equal(stale.stale, true);
  assert.equal(stale.ageMs, 250);
  assert.equal(stale.snapshot.observedAt, 1_000);
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(cache.getCached().snapshot.observedAt, 1_250);
  assert.equal(cache.getCached().ageMs, 0);
  cache.stop();
});
test("parseFlowChangeRows decodes base64 acceptance JSON and tolerates bad lines", () => {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
  const text = [
    `c-standard\tplanned\t${b64({ meta: {}, tasks: [{ id: "1.1", cls: "code" }] })}`,
    `c-simple\tplanned\t${b64({ meta: { flow_template: "tide-simple" }, tasks: [] })}`,
    `c-landed\tlanded\t${b64({})}`,
    `c-bad\tplanned\tnot-base64`,
    "",
  ].join("\n");
  const rows = parseFlowChangeRows(text);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].change_id, "c-standard");
  assert.deepEqual(rows[1].acceptance.meta, { flow_template: "tide-simple" });
  assert.deepEqual(rows[3].acceptance, {});

  // Real psql output: PG encode(...,'base64') wraps at 76 chars with newlines.
  const longPayload = b64({ meta: { review_verify: "combined" }, tasks: [{ id: "1.1", command: "x".repeat(180) }] });
  const wrapped = longPayload.match(/.{1,76}/g).join("\n");
  const wrappedRows = parseFlowChangeRows(`c-wrapped\tplanned\t${wrapped}\nc-after\tplanned\t${b64({ meta: { flow_template: "tide-simple" } })}`);
  assert.equal(wrappedRows.length, 2);
  assert.equal(wrappedRows[0].change_id, "c-wrapped");
  assert.equal(wrappedRows[0].acceptance.meta.review_verify, "combined");
  assert.equal(wrappedRows[1].change_id, "c-after");
});

test("parseDirectionChangeRows: base64 intent frontmatter survives wrapped lines", () => {
  const intent = "---\nstories: [\"us-demo\"]\n---\n\n# Proposal\n";
  const b64 = Buffer.from(intent, "utf8").toString("base64");
  const text = `chg-a\tplanned\tus-demo\tquarantine\t\t\t${b64.slice(0, 8)}\n${b64.slice(8)}\n`;
  const rows = parseDirectionChangeRows(text);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].change_id, "chg-a");
  assert.equal(rows[0].disposition, "quarantine");
  assert.equal(rows[0].intent, intent);
  assert.deepEqual(storyIdsOfChange(rows[0]), ["us-demo"]);
});

test("buildRuntimeSnapshot: direction stale becomes issue and summary.direction", () => {
  const snap = buildRuntimeSnapshot({
    now: NOW,
    direction: {
      ok: true,
      available: true,
      dispositionCounts: { none: 2, quarantine: 1 },
      align: { ok: false, strictOk: false, counts: { checked: 3, ok: 1, stale: 2, quarantined: 1, errors: 2, warnings: 0 }, warnings: [], staleRows: [] },
    },
  });
  assert.ok(snap.summary.issues.includes("direction_stale:2"));
  assert.equal(snap.summary.direction.available, true);
  assert.equal(snap.summary.direction.alignment.counts.stale, 2);
  assert.deepEqual(snap.summary.direction.dispositions, { none: 2, quarantine: 1 });
});
