#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario + local bench_obs read face/DB（无参被单元分片收集不算失败）
// bench_obs 故事 us-bench-obs-unified-fact-snapshot 场景判据（只读真实证据）。
//
// 证据路径（只读，不写库、不改上游仓）：
//   · kernel 读面 /api/v1/obs/snapshots（经薄客户端 lib/bench-obs-client.js + lib/bench-obs-snapshot-trace.js）；
//   · bench_obs PostgreSQL 只读事务（BENCH_OBS_DATABASE_URL 或 ~/.facet/bench-obs.env）。
//
// acc-bench-obs-fact-1（写侧幂等 + append-only revision 保留 + 源表不动）：
//   · obs_fact_events 无 (tenant_id,event_id) 重复且唯一约束在；
//   · 同一 snapshot_id 的 revision 连续（1..n）、相邻 revision 值有变化（重算写入新 revision）、旧 revision 仍可查；
//   · 上游 obs 写侧源码只写 obs_* 表、collectors/tide.py 只 SELECT（上游仓只读审计，见 change design/tasks）。
// acc-bench-obs-fact-2（分母为 0 诚实留空）：
//   · bench_obs 库内所有 no_denominator 快照 value IS NULL 且每条 gap 都带具名 code，没有任何 0/伪造值；
//   · kernel 读面 30 天窗口内同样核验 no_denominator → value=null + 具名 quality_gap_code。
//
// 退出码：0=pass｜1=fail（具名）｜2=用法错误或依赖不可达（fail-closed）。

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import pg from "pg";
import { createBenchObsClientFromEnv } from "../lib/bench-obs-client.js";
import { explainSnapshot } from "../lib/bench-obs-snapshot-trace.js";
import { traceRange } from "./bench-obs-trace-probe.mjs";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-bench-obs-stories.mjs --story <id> --scenario <id>");
  process.exit(0);
}

const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};

class DependencyGap extends Error {
  constructor(message) {
    super(message);
    this.name = "DependencyGap";
  }
}

export function benchObsDsn(env = process.env) {
  const direct = env.BENCH_OBS_DATABASE_URL || env.OBS_DATABASE_URL;
  if (direct) return direct;
  const file = env.BENCH_OBS_ENV_FILE || path.join(homedir(), ".facet", "bench-obs.env");
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?BENCH_OBS_DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  }
  return null;
}

export function benchObsTenant(env = process.env) {
  const tenant = env.BENCH_OBS_TENANT;
  return typeof tenant === "string" && tenant.trim() ? tenant.trim() : "finddata";
}

async function withReadOnlyDb(fn) {
  const dsn = benchObsDsn();
  if (!dsn) throw new DependencyGap("BENCH_OBS_DATABASE_URL 未配置（环境变量或 ~/.facet/bench-obs.env）");
  const client = new pg.Client({ connectionString: dsn });
  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION READ ONLY");
    try {
      // obs_* 表启用了 FORCE ROW LEVEL SECURITY（按 bench_obs.tenant_id 隔离），
      // 未设租户上下文时只读事务 fail-closed 看到 0 行；与 kernel store.connect() 一致先设租户。
      await client.query("SELECT set_config('bench_obs.tenant_id', $1, true)", [benchObsTenant()]);
      return await fn(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  } catch (err) {
    if (err instanceof DependencyGap) throw err;
    throw new DependencyGap(`bench_obs 库不可达：${err?.message ?? err}`);
  } finally {
    await client.end().catch(() => {});
  }
}

async function readFaceExplanations({ days = 30, tenant = process.env.BENCH_OBS_TENANT || "finddata" } = {}) {
  const { from, to } = traceRange(days);
  const client = createBenchObsClientFromEnv();
  let response;
  try {
    response = await client.snapshots({ from, to, tenant });
  } catch (err) {
    throw new DependencyGap(`kernel 读面不可达：${String(err?.message ?? err).slice(0, 220)}`);
  }
  const snapshots = Array.isArray(response?.snapshots) ? response.snapshots : [];
  return { range: { from, to }, explanations: snapshots.map((s) => explainSnapshot(s)) };
}

const CHECKS = {
  "us-bench-obs-unified-fact-snapshot.acc-bench-obs-fact-1": async () => {
    // 1) 读面 30 天窗口：所有快照可追溯，且确实存在被重算过的 revision（>1）。
    const read = await readFaceExplanations({ days: 30 });
    const untraceable = read.explanations.filter((e) => !e.traceable);
    if (untraceable.length > 0) fail(`读面存在 ${untraceable.length} 条不可追溯快照`);
    const recomputed = read.explanations.filter((e) => (e.revision ?? 0) > 1);
    if (recomputed.length === 0) fail(`读面 ${read.range.from}..${read.range.to} 没有 revision>1 的重算快照可佐证`);

    // 2) bench_obs 库只读实证：事实唯一约束 + 0 重复；多 revision 追加保留且值有变化。
    const got = await withReadOnlyDb(async (db) => {
      const facts = (await db.query("SELECT count(*)::int AS n FROM obs_fact_events")).rows[0].n;
      const dupGroups = (
        await db.query(
          "SELECT count(*)::int AS n FROM (SELECT tenant_id, event_id FROM obs_fact_events GROUP BY 1,2 HAVING count(*) > 1) t",
        )
      ).rows[0].n;
      const uniqueConstraint = (
        await db.query(
          `SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
           WHERE t.relname = 'obs_fact_events' AND c.contype = 'u'
             AND pg_get_constraintdef(c.oid) ILIKE '%tenant_id, event_id%'`,
        )
      ).rows[0].n;
      const changed = (
        await db.query(
          `SELECT a.snapshot_id, a.revision AS prev_rev, b.revision AS next_rev,
                  a.definition_id, a.bucket, a.value AS prev_value, b.value AS next_value
           FROM obs_metric_snapshots a
           JOIN obs_metric_snapshots b
             ON a.snapshot_id = b.snapshot_id AND b.revision = a.revision + 1
           WHERE a.value IS DISTINCT FROM b.value
           ORDER BY a.snapshot_id, a.revision
           LIMIT 1`,
        )
      ).rows[0] ?? null;
      if (changed) {
        changed.revs = (
          await db.query(
            "SELECT array_agg(revision ORDER BY revision) AS revs FROM obs_metric_snapshots WHERE snapshot_id = $1",
            [changed.snapshot_id],
          )
        ).rows[0].revs;
        changed.old = (
          await db.query(
            "SELECT revision, value FROM obs_metric_snapshots WHERE snapshot_id = $1 AND revision = $2",
            [changed.snapshot_id, changed.prev_rev],
          )
        ).rows[0] ?? null;
      }
      return { facts, dupGroups, uniqueConstraint, changed };
    });

    if (got.facts <= 0) fail("obs_fact_events 为空，无法佐证事实幂等");
    if (got.dupGroups !== 0) fail(`obs_fact_events 存在 ${got.dupGroups} 组 (tenant_id,event_id) 重复`);
    if (got.uniqueConstraint < 1) fail("obs_fact_events 缺 (tenant_id,event_id) 唯一约束");
    if (!got.changed) fail("没有「同一 snapshot_id 相邻 revision 值变化」的记录可佐证迟到重算追加");
    const revs = (got.changed.revs ?? []).map(Number);
    const contiguous = revs.length >= 2 && revs.every((r, i) => r === i + 1);
    if (!contiguous) fail(`snapshot ${got.changed.snapshot_id} revision 不连续：${JSON.stringify(revs)}`);
    if (!got.changed.old) fail(`snapshot ${got.changed.snapshot_id} 旧 revision ${got.changed.prev_rev} 不可查`);

    return `读面 ${read.range.from}..${read.range.to} ${read.explanations.length}/${read.explanations.length} 可追溯（revision>1=${recomputed.length}）· facts=${got.facts} 重复组=0 唯一约束=在 · 重算追加 retention: ${got.changed.snapshot_id} ${got.changed.definition_id}/${got.changed.bucket} rev=${JSON.stringify(revs)} ${JSON.stringify(got.changed.prev_value)}→${JSON.stringify(got.changed.next_value)}，旧 rev=${got.changed.old.revision} 仍可查`;
  },

  "us-bench-obs-unified-fact-snapshot.acc-bench-obs-fact-2": async () => {
    // 1) bench_obs 库只读实证：所有 no_denominator 全 null 且 gap 具名。
    const db = await withReadOnlyDb(async (c) => {
      const total = (
        await c.query("SELECT count(*)::int AS n FROM obs_metric_snapshots WHERE quality->>'status' = 'no_denominator'")
      ).rows[0].n;
      const nonNull = (
        await c.query(
          "SELECT count(*)::int AS n FROM obs_metric_snapshots WHERE quality->>'status' = 'no_denominator' AND value IS NOT NULL",
        )
      ).rows[0].n;
      const missingCode = (
        await c.query(
          `SELECT count(*)::int AS n FROM obs_metric_snapshots s
           WHERE s.quality->>'status' = 'no_denominator'
             AND (jsonb_array_length(COALESCE(s.quality->'gaps', '[]'::jsonb)) = 0
                  OR EXISTS (
                    SELECT 1 FROM jsonb_array_elements(s.quality->'gaps') g
                    WHERE COALESCE(g->>'code', '') = ''
                  ))`,
        )
      ).rows[0].n;
      const codes = (
        await c.query(
          `SELECT quality->'gaps'->0->>'code' AS code, count(*)::int AS n
           FROM obs_metric_snapshots
           WHERE quality->>'status' = 'no_denominator'
           GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5`,
        )
      ).rows;
      return { total, nonNull, missingCode, codes };
    });
    if (db.total <= 0) fail("bench_obs 库没有 no_denominator 快照可核验");
    if (db.nonNull !== 0) fail(`有 ${db.nonNull} 条 no_denominator 快照写入了非 null value（写入 0 或伪造值）`);
    if (db.missingCode !== 0) fail(`有 ${db.missingCode} 条 no_denominator 快照缺少具名 quality_gap_code`);

    // 2) 读面 30 天窗口：no_denominator 全部 value=null + 具名 gap code，可追溯。
    const read = await readFaceExplanations({ days: 30 });
    const untraceable = read.explanations.filter((e) => !e.traceable);
    if (untraceable.length > 0) fail(`读面存在 ${untraceable.length} 条不可追溯快照`);
    const empty = read.explanations.filter((e) => e.quality?.status === "no_denominator");
    if (empty.length === 0) fail(`读面 ${read.range.from}..${read.range.to} 没有 no_denominator 快照可核验`);
    for (const e of empty) {
      if (e.value !== null) fail(`读面 ${e.snapshot_id} no_denominator 但 value=${JSON.stringify(e.value)}`);
      const code = e.quality?.quality_gap_code;
      if (typeof code !== "string" || !code) fail(`读面 ${e.snapshot_id} no_denominator 但无具名 quality_gap_code`);
    }
    const codes = [...new Set(empty.map((e) => e.quality.quality_gap_code))].sort();
    return `bench_obs 库 no_denominator=${db.total} 全 value=null（非 null=0）且缺码=0 · 读面 ${read.range.from}..${read.range.to} no_denominator=${empty.length} 全 null + 具名 codes=[${codes.join(",")}] · top codes ${db.codes.map((x) => `${x.code}×${x.n}`).join(",")}`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
Promise.resolve()
  .then(() => check())
  .then((detail) => {
    console.log(`pass ${story}.${scenario}: ${detail}`);
  })
  .catch((err) => {
    if (err instanceof DependencyGap) {
      console.error(`fail ${story}.${scenario}: dependency gap — ${err.message}`);
      process.exit(2);
    }
    console.error(`fail ${story}.${scenario}: ${err?.message || err}`);
    process.exit(1);
  });