#!/usr/bin/env node
// ── test-tide-capability-loop-wire: facet-capset-loop-surface 巡检接线验收 ──
//
// 覆盖：
//   (A1) capabilityLoopPatrol 读 7 天窗口 → 有修订草稿 → print-and-emit 一次，
//        emit 的 detail 只含草稿身份（无时间），可直接做去重 key；
//   (A2) 最新 drive.capability_loop_alarm 的草稿集合未变 → 静默不 emit；
//        草稿集合变化 → 再 emit 一次；
//   (A3) 无草稿 → silent；dryRun → print-only 永不 emit；
//   (A4) event SQL 原子去重（sqlite `IS NOT` / PG `IS DISTINCT FROM ...::jsonb`）；
//   (A5) main() 有 capabilityLoopPatrol 的 best-effort 调用与失败只 warn 的路径。
//
// 隔离：动态 import tide-drive 前清掉 PG/TIDE_DB 环境变量；IO 全注入，不落库。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPgLedgerEnvKey } from "../lib/test-ledger-env.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRIVE = path.join(HERE, "tide-drive.mjs");

for (const key of Object.keys(process.env)) {
  if (isPgLedgerEnvKey(key) || key === "TIDE_DB") delete process.env[key];
}

const {
  CAPABILITY_LOOP_ALARM_KIND,
  capabilityLoopAlarmDetailOf,
  capabilityLoopEventSql,
  capabilityLoopPatrol,
} = await import("./tide-drive.mjs");

const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const DAY = 24 * 3600 * 1000;

function draft(id, over = {}) {
  return {
    id,
    target: "capability-manifest",
    action: "revise-capability",
    capabilityId: "demo-pack:alpha",
    title: `草稿 ${id}`,
    status: "draft",
    requiresHumanApproval: true,
    ...over,
  };
}

function loopOf(proposals = [draft("prop:b"), draft("prop:a")]) {
  return {
    attribution: { schema: "capability-attribution/1", totals: { snapshots: 2, executions: 2, pass: 1, fail: 1 } },
    proposals: { schema: "capability-proposals/1", count: proposals.length, proposals },
  };
}

test("capabilityLoopPatrol: reads 7d window → emits once with draft-identity detail; unchanged set silent; changed set emits", () => {
  let readArgs = null;
  const emitted = [];
  const loop = loopOf();
  const read = (args) => {
    readArgs = args;
    return loop;
  };
  const emptyQuery = () => [];
  const first = capabilityLoopPatrol({
    read,
    query: emptyQuery,
    now: NOW,
    env: { TAG: "t" },
    emit: (detail, at) => emitted.push({ detail, at }),
  });
  assert.equal(readArgs.since, NOW - 7 * DAY);
  assert.equal(readArgs.until, NOW);
  assert.deepEqual(readArgs.env, { TAG: "t" });
  assert.equal(first.action, "print-and-emit");
  assert.deepEqual(first.keys, ["prop:a", "prop:b"]);
  assert.equal(first.proposalsCount, 2);
  assert.equal(first.attribution.totals.snapshots, 2);
  assert.equal(first.lines.length, 2);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].at, NOW);
  const detail = JSON.parse(emitted[0].detail);
  assert.deepEqual(detail.proposals.map((p) => p.id).sort(), ["prop:a", "prop:b"]);
  assert.equal("generatedAt" in detail.proposals[0], false, "detail has no timestamps → dedupe-safe");
  assert.equal(capabilityLoopAlarmDetailOf(first.proposals), emitted[0].detail);

  // previous alarm row has the same draft set → silent, no second row
  const second = capabilityLoopPatrol({
    read,
    query: () => [emitted[0].detail],
    now: NOW + 15_000,
    emit: (d) => emitted.push({ detail: d, at: NOW + 15_000 }),
  });
  assert.equal(second.action, "silent");
  assert.equal(emitted.length, 1);

  // a new draft appears → emits again
  const changed = loopOf([draft("prop:b"), draft("prop:a"), draft("prop:c")]);
  const third = capabilityLoopPatrol({
    read: () => changed,
    query: () => [emitted[0].detail],
    now: NOW + 30_000,
    emit: (d, at) => emitted.push({ detail: d, at }),
  });
  assert.equal(third.action, "print-and-emit");
  assert.deepEqual(third.keys, ["prop:a", "prop:b", "prop:c"]);
  assert.equal(emitted.length, 2);
});

test("capabilityLoopPatrol: clean loop is silent; dryRun prints only and never emits", () => {
  const emitted = [];
  const clean = capabilityLoopPatrol({ read: () => loopOf([]), query: () => [], now: NOW, emit: (d) => emitted.push(d) });
  assert.equal(clean.action, "silent");
  assert.deepEqual(clean.keys, []);
  assert.equal(emitted.length, 0);

  const dry = capabilityLoopPatrol({ read: () => loopOf(), query: () => [], now: NOW, dryRun: true, emit: (d) => emitted.push(d) });
  assert.equal(dry.action, "print-only");
  assert.equal(dry.lines.length, 2);
  assert.equal(emitted.length, 0);
});

test("capabilityLoopEventSql: atomic dedupe INSERT for sqlite and PG jsonb", () => {
  const detail = capabilityLoopAlarmDetailOf([{ id: "prop:a", target: "resource", action: "rewrite-triggers", capabilityId: "demo-pack:idle" }]);
  const lite = capabilityLoopEventSql({ detail, at: 123, pg: false });
  assert.match(lite, new RegExp(`INSERT INTO wave_events \\(wave_id, kind, detail, at\\) SELECT 'drive','${CAPABILITY_LOOP_ALARM_KIND}'`));
  assert.match(lite, /WHERE \(SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive\.capability_loop_alarm' ORDER BY id DESC LIMIT 1\) IS NOT '/);
  assert.match(lite, /,123 WHERE \(SELECT detail FROM wave_events/);
  const pg = capabilityLoopEventSql({ detail, at: 456, pg: true });
  assert.match(pg, /IS DISTINCT FROM '.*'::jsonb;/);
  // single quotes in detail are SQL-escaped
  const quoted = capabilityLoopEventSql({ detail: JSON.stringify({ x: "it's" }), at: 1, pg: false });
  assert.match(quoted, /it''s/);
});

test("main() wires capability-loop patrol best-effort (failure only warns, never aborts the round)", () => {
  const src = readFileSync(DRIVE, "utf8");
  assert.match(src, /const cl = capabilityLoopPatrol\(\{\s*dryRun,/);
  assert.match(src, /sqlExec\(capabilityLoopEventSql\(\{ detail, at, pg: isPgBackend\(\) \}\)\)/);
  assert.match(src, /tide drive: capability-loop 修订草稿 → \$\{cl\.lines\.join\("; "\)\}/);
  assert.match(src, /tide drive: capability-loop patrol failed \(best-effort\): \$\{e\.message\}/);
});
test("main() wires capability-loop self-iteration tick best-effort with policy gated auto-apply", () => {
  const src = readFileSync(DRIVE, "utf8");
  assert.match(src, /import \{ runCapabilityLoopTick \} from "\.\.\/lib\/capability-loop-tick\.js"/);
  assert.match(src, /const ct = runCapabilityLoopTick\(\{ dryRun, env: process\.env, now: Date\.now\(\) \}\)/);
  assert.match(src, /tide drive: capability-loop 自迭代 → applied=\$\{ct\.autoApply\.applied\.length\}/);
  assert.match(src, /tide drive: capability-loop tick failed \(best-effort\): \$\{e\.message\}/);
});
