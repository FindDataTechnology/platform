#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario + local bench_obs read face/DB（无参被单元分片收集不算失败）
// bench_obs 故事场景判据（只读真实证据）：
//   · us-bench-obs-unified-fact-snapshot（acc-bench-obs-fact-1/2）
//   · us-bench-obs-ontology-metric-defs（acc-bench-obs-defs-1/2）
//
// 证据路径（只读，不写库、不改上游仓）：
//   · kernel 读面 /api/v1/obs/snapshots、/definitions、/catalog-release（经薄客户端 lib/bench-obs-client.js
//     + lib/bench-obs-snapshot-trace.js + lib/bench-obs-definition-trace.js）；
//   · bench_obs PostgreSQL 只读事务（BENCH_OBS_DATABASE_URL 或 ~/.facet/bench-obs.env）。
//
// acc-bench-obs-defs-1（MetricDefinition 评审发布 → 不可变 catalog release + digest 幂等加载 + 快照带定义身份 + alias 无双口径）：
//   · 最新 catalog release digest 为 64 位 hex 且等于 payload 重算 digest；全部定义口径字段齐全；
//   · obs_catalog_releases 存在 (catalog_release_id, digest) 主键且 0 重复；各 catalog 最新 release digest 重算一致；
//   · 活跃快照全部携带 definition_id/definition_version/catalog_digest，且对得上对应 release payload 的 (id, version)，
//     同一 definition 不存在多份 (version,digest) 口径；
//   · 旧 ID alias（gate_pass_code/done_cards/sessions_per_done）解析到唯一 canonical 定义且口径可解释；库里 alias 上 0 快照。
// acc-bench-obs-defs-2（排除项 + 空值策略 → 快照与定义同返排除项/分母构成/definition_version，裸数字不算完成）：
//   · retro.gate_pass_code 声明 infra_red 类排除项与 null_policy，分母构成说明 infra_red 排除关系；
//   · 30 天窗口全部快照经 explainSnapshotWithDefinition 可同时解释（排除项/分母构成/definition_version/digest 一致）；
//   · no_denominator 快照 value=null 且带具名 gap；
//   · 真实 kernel payload 经 FACET summarizeObservation 投影：ok/caliber_complete=true 且口径同返；去掉定义后 fail-closed。
//
// 退出码：0=pass｜1=fail（具名）｜2=用法错误或依赖不可达（fail-closed）。

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import pg from "pg";
import { createBenchObsClientFromEnv } from "../lib/bench-obs-client.js";
import {
  buildDefinitionIndex,
  explainDefinition,
  explainSnapshotWithDefinition,
  resolveDefinitionRef,
} from "../lib/bench-obs-definition-trace.js";
import { readSwitchState } from "../lib/bench-obs-read-switch.js";
import { explainSnapshot } from "../lib/bench-obs-snapshot-trace.js";
import { summarizeObservation } from "../facet/tide-overview-routes.js";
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

async function fetchKernel(label, fn) {
  try {
    return await fn();
  } catch (err) {
    throw new DependencyGap(`${label} 不可达：${String(err?.message ?? err).slice(0, 220)}`);
  }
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

  "us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-1": async () => {
    const client = createBenchObsClientFromEnv();

    // 1) 最新 catalog release：内容寻址 digest + payload 重算一致，定义口径字段齐全。
    const latestRelease = await fetchKernel("kernel catalog-release 读面", () => client.catalogRelease());
    const latestDigest = String(latestRelease?.digest ?? "");
    if (!/^[0-9a-f]{64}$/.test(latestDigest)) {
      fail(`最新 catalog release ${latestRelease?.catalog_release_id} 缺少 64 位 hex digest：${JSON.stringify(latestRelease?.digest)}`);
    }
    if (latestRelease.payload_digest !== latestRelease.digest) {
      fail(
        `catalog release ${latestRelease.catalog_release_id} digest=${latestRelease.digest} 与 payload 重算 digest=${latestRelease.payload_digest} 不一致`,
      );
    }
    const latestDefs = Array.isArray(latestRelease.definitions) ? latestRelease.definitions : [];
    if (latestDefs.length === 0) fail(`catalog release ${latestRelease.catalog_release_id} 没有任何 MetricDefinition`);
    const incomplete = latestDefs.map((d) => explainDefinition(d)).filter((e) => !e.explainable);
    if (incomplete.length > 0) {
      fail(
        `catalog release ${latestRelease.catalog_release_id} 有 ${incomplete.length}/${latestDefs.length} 条定义口径不全：${incomplete
          .slice(0, 3)
          .map((e) => `${e.definition?.id ?? "?"}:${e.gaps.map((g) => g.field ?? g.code).join("+")}`)
          .join("; ")}`,
      );
    }

    // 2) bench_obs 只读实证：release 表 (catalog_release_id,digest) 唯一约束 + 0 重复 + 活跃快照带定义身份并对得上 release。
    const db = await withReadOnlyDb(async (c) => {
      const releases = (
        await c.query("SELECT catalog_id, catalog_release_id, version, digest, payload, source, published_at FROM obs_catalog_releases")
      ).rows;
      const constraintCount = (
        await c.query(
          `SELECT count(*)::int AS n FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
           WHERE rel.relname = 'obs_catalog_releases' AND (con.contype = 'p' OR con.contype = 'u')
             AND pg_get_constraintdef(con.oid) IN ('PRIMARY KEY (catalog_release_id, digest)', 'UNIQUE (catalog_release_id, digest)')`,
        )
      ).rows[0].n;
      const dupGroups = (
        await c.query(
          "SELECT count(*)::int AS n FROM (SELECT catalog_release_id, digest FROM obs_catalog_releases GROUP BY 1,2 HAVING count(*) > 1) t",
        )
      ).rows[0].n;
      const snapshotGroups = (
        await c.query(
          "SELECT definition_id, definition_version, catalog_digest, count(*)::int AS n FROM obs_metric_snapshots WHERE invalidated_at IS NULL GROUP BY 1,2,3",
        )
      ).rows;
      return { releases, constraintCount, dupGroups, snapshotGroups };
    });
    if (db.releases.length === 0) fail("obs_catalog_releases 为空，无法核验不可变 catalog release");
    if (db.constraintCount < 1) {
      fail("obs_catalog_releases 缺少 (catalog_release_id, digest) 主键/唯一约束，无法保证按 digest 幂等加载");
    }
    if (db.dupGroups !== 0) fail(`obs_catalog_releases 存在 ${db.dupGroups} 组重复 (catalog_release_id, digest)，幂等性被破坏`);
    const badDigest = db.releases.filter((r) => !/^[0-9a-f]{64}$/.test(String(r.digest ?? ""))).length;
    if (badDigest !== 0) fail(`obs_catalog_releases 有 ${badDigest} 行 digest 不是 64 位 hex`);

    // 各 catalog 最新 release 经读面重算 payload_digest，证明 digest 内容寻址（按 digest 幂等加载的前提）。
    const latestByCatalog = new Map();
    for (const r of db.releases) {
      const cur = latestByCatalog.get(r.catalog_id);
      if (!cur || new Date(r.published_at).getTime() > new Date(cur.published_at).getTime()) {
        latestByCatalog.set(r.catalog_id, r);
      }
    }
    for (const r of latestByCatalog.values()) {
      const summary = await fetchKernel(`kernel catalog-release(${r.catalog_release_id}) 读面`, () =>
        client.catalogRelease({ release_id: r.catalog_release_id }),
      );
      if (summary.digest !== summary.payload_digest) {
        fail(`release ${r.catalog_release_id} digest=${summary.digest} 与 payload 重算 digest=${summary.payload_digest} 不一致`);
      }
    }

    const defsByDigest = new Map();
    for (const r of db.releases) {
      const map = new Map();
      for (const d of r.payload?.definitions ?? []) map.set(d.id, d.version);
      defsByDigest.set(r.digest, map);
    }
    let missingField = 0;
    let unknownDigest = 0;
    let defNotInRelease = 0;
    let versionMismatch = 0;
    const versionsByDef = new Map();
    for (const g of db.snapshotGroups) {
      if (
        !g.definition_id ||
        !Number.isInteger(g.definition_version) ||
        !/^[0-9a-f]{64}$/.test(String(g.catalog_digest ?? ""))
      ) {
        missingField++;
        continue;
      }
      const defMap = defsByDigest.get(g.catalog_digest);
      if (!defMap) {
        unknownDigest++;
        continue;
      }
      if (!defMap.has(g.definition_id)) {
        defNotInRelease++;
        continue;
      }
      if (defMap.get(g.definition_id) !== g.definition_version) versionMismatch++;
      if (!versionsByDef.has(g.definition_id)) versionsByDef.set(g.definition_id, new Set());
      versionsByDef.get(g.definition_id).add(`${g.definition_version}@${g.catalog_digest}`);
    }
    if (missingField !== 0) fail(`有 ${missingField} 组活跃快照缺少 definition_id/definition_version/catalog_digest`);
    if (unknownDigest !== 0) fail(`有 ${unknownDigest} 组活跃快照的 catalog_digest 不对应任何已发布 catalog release`);
    if (defNotInRelease !== 0) {
      fail(`有 ${defNotInRelease} 组活跃快照的 definition_id 不在其 catalog_digest 对应 release 的定义清单里`);
    }
    if (versionMismatch !== 0) fail(`有 ${versionMismatch} 组活跃快照的 definition_version 与 release 定义版本不一致`);
    const dualCaliber = [...versionsByDef.entries()].filter(([, set]) => set.size > 1);
    if (dualCaliber.length !== 0) {
      fail(
        `有 ${dualCaliber.length} 个定义同时存在多份 (version,digest) 口径：${dualCaliber
          .slice(0, 3)
          .map(([id, set]) => `${id}=${[...set].join("/")}`)
          .join("; ")}`,
      );
    }

    // 3) 旧 ID alias 解析：alias 唯一指向 canonical 定义且口径可解释；库里 alias 上 0 快照（不产生双份口径）。
    //    别名被多个定义同时声明时消费层必须 fail-closed 报 ambiguous_definition_alias（不得任选其一或产出双份口径）。
    const tideDefs = await fetchKernel("kernel definitions 读面", () => client.definitions({ domain: "tide" }));
    const index = buildDefinitionIndex(tideDefs.definitions ?? []);
    if (index.definition_count === 0) fail("tide 域 definitions 读面为空");
    const blockingConflicts = index.gaps.filter((gap) => gap.code !== "ambiguous_definition_alias");
    if (blockingConflicts.length > 0) {
      fail(`tide 域定义索引有冲突：${blockingConflicts.map((g) => `${g.code}:${g.detail}`).join(" | ")}`);
    }
    const ambiguousAliases = index.gaps
      .filter((gap) => gap.code === "ambiguous_definition_alias")
      .map((gap) => gap.detail.match(/^alias (\S+)/)?.[1])
      .filter(Boolean);
    for (const alias of ambiguousAliases) {
      const refused = resolveDefinitionRef(index, alias);
      if (refused.ok !== false || refused.resolved !== false || refused.gaps[0]?.code !== "ambiguous_definition_alias") {
        fail(`歧义 alias ${alias} 未 fail-closed 拒绝解析：${JSON.stringify(refused.gaps)}`);
      }
    }
    const legacyAliases = ["gate_pass_code", "done_cards", "sessions_per_done"];
    const resolved = [];
    for (const alias of legacyAliases) {
      const r = resolveDefinitionRef(index, alias);
      if (!r.resolved || r.matched_by !== "alias" || r.definition_id === alias) {
        fail(`旧 ID alias ${alias} 无法解析到 canonical 定义：${JSON.stringify(r.gaps)}`);
      }
      if (!r.ok) fail(`旧 ID alias ${alias} 解析到 ${r.definition_id} 但口径不全：${JSON.stringify(r.gaps)}`);
      resolved.push(r);
    }
    const aliasClaimNames = Object.keys(index.alias_claims ?? {});
    const uniqueAliasCount = Object.keys(index.aliases).length;
    const canonicalIds = resolved.map((r) => r.definition_id);
    const aliasEvidence = await withReadOnlyDb(async (c) => {
      const aliasSnapshots = (
        await c.query("SELECT count(*)::int AS n FROM obs_metric_snapshots WHERE definition_id = ANY($1::text[])", [
          aliasClaimNames,
        ])
      ).rows[0].n;
      const canonicalRows = (
        await c.query(
          "SELECT definition_id, count(*)::int AS n FROM obs_metric_snapshots WHERE invalidated_at IS NULL AND definition_id = ANY($1::text[]) GROUP BY 1",
          [canonicalIds],
        )
      ).rows;
      return { aliasSnapshots, canonicalCounts: Object.fromEntries(canonicalRows.map((r) => [r.definition_id, r.n])) };
    });
    if (aliasEvidence.aliasSnapshots !== 0) {
      fail(`bench_obs 中有 ${aliasEvidence.aliasSnapshots} 条快照写在 alias ID 上，会产生双份口径`);
    }
    for (const id of canonicalIds) {
      if (!aliasEvidence.canonicalCounts[id]) fail(`alias 解析后的 canonical 定义 ${id} 在 bench_obs 中没有活跃快照`);
    }

    const ambiguousNote =
      ambiguousAliases.length > 0
        ? `歧义 alias=${ambiguousAliases.length} 个（${ambiguousAliases.join(",")}）已 fail-closed 拒绝（上游 catalog 需去重）`
        : "歧义 alias=0";
    return `release=${latestRelease.catalog_release_id} digest=${latestDigest.slice(0, 12)}… payload 重算一致，${latestDefs.length}/${latestDefs.length} 定义口径齐全 · releases=${db.releases.length} 唯一约束=在 重复组=0 · 活跃快照组=${db.snapshotGroups.length} 缺字段=0 未知digest=0 不在release=0 版本不符=0 多口径定义=0 · 唯一解析 alias=${uniqueAliasCount}/${aliasClaimNames.length}，${ambiguousNote} · 解析 ${resolved.map((r) => `${r.ref}→${r.definition_id}@v${r.definition_version}`).join(",")} · alias 上快照=0 canonical 快照=${canonicalIds.map((id) => `${id}×${aliasEvidence.canonicalCounts[id]}`).join(",")}`;
  },

  "us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-2": async () => {
    const client = createBenchObsClientFromEnv();

    // 1) 定义口径：排除项（含 infra_red 类）+ 空值策略 + 分母构成说明。
    const tideDefs = await fetchKernel("kernel definitions 读面", () => client.definitions({ domain: "tide" }));
    const definitions = Array.isArray(tideDefs?.definitions) ? tideDefs.definitions : [];
    const index = buildDefinitionIndex(definitions);
    const blockingConflicts = index.gaps.filter((gap) => gap.code !== "ambiguous_definition_alias");
    if (blockingConflicts.length > 0) fail(`tide 域定义索引有冲突：${blockingConflicts.map((g) => g.code).join(",")}`);
    const resolved = resolveDefinitionRef(index, "retro.gate_pass_code");
    if (!resolved.ok) fail(`口径样例 retro.gate_pass_code 不可解释：${JSON.stringify(resolved.gaps)}`);
    const definition = index.by_id["retro.gate_pass_code"];
    const exclusions = resolved.caliber.exclusions;
    if (!exclusions.some((e) => /infra_red/i.test(e.code))) fail("样例定义未声明 infra_red 类排除项");
    const nullPolicy = resolved.caliber.null_policy;
    if (!nullPolicy?.when || !nullPolicy?.result) fail("样例定义未声明空值策略");
    const denominatorDesc = resolved.caliber.denominator?.description ?? "";
    if (!/infra_red/i.test(denominatorDesc)) fail("样例定义分母构成未说明 infra_red 排除关系");

    // 2) 快照 + 定义联合解释：30 天窗口逐条返回排除项 / 分母构成 / definition_version。
    const range = traceRange(30);
    const tenant = benchObsTenant();
    const snapResp = await fetchKernel("kernel snapshots 读面", () =>
      client.snapshots({ definition: "retro.gate_pass_code", from: range.from, to: range.to, tenant }),
    );
    const snaps = Array.isArray(snapResp?.snapshots) ? snapResp.snapshots : [];
    if (snaps.length === 0) fail(`读面 ${range.from}..${range.to} 没有 retro.gate_pass_code 快照`);
    const explained = snaps.map((s) => explainSnapshotWithDefinition(s, definition, { catalogDigest: tideDefs.digest }));
    const notExplainable = explained.filter((e) => !e.explainable);
    if (notExplainable.length > 0) {
      fail(`有 ${notExplainable.length}/${snaps.length} 条快照无法同时解释口径：${JSON.stringify(notExplainable[0].gaps)}`);
    }
    for (const e of explained) {
      if (e.definition_version !== definition.version) {
        fail(`快照 ${e.snapshot_id} definition_version=${e.definition_version} ≠ 定义版本 ${definition.version}`);
      }
      if (!e.exclusions.some((x) => /infra_red/i.test(x.code))) {
        fail(`快照 ${e.snapshot_id} 读面未同时返回 infra_red 排除项`);
      }
      if (!e.denominator_composition.description) fail(`快照 ${e.snapshot_id} 读面未返回分母构成说明`);
      if (!e.null_policy?.when || !e.null_policy?.result) fail(`快照 ${e.snapshot_id} 读面未返回空值策略`);
      if (e.catalog_digest !== tideDefs.digest) fail(`快照 ${e.snapshot_id} catalog_digest 与发布 digest 不一致`);
    }
    const empty = explained.filter((e) => e.quality?.status === "no_denominator");
    if (empty.length === 0) fail("样例定义 30 天窗口内没有 no_denominator 快照可核验空值策略");
    if (empty.some((e) => e.value !== null || !e.quality?.quality_gap_code)) {
      fail("no_denominator 快照存在非 null value 或缺失 gap code");
    }

    // 3) FACET 统一观测读面投影（真实 kernel payload → summarizeObservation）：
    //    口径同返才 ok=true；拿掉定义后仅凭快照数字必须 fail-closed。
    const state = readSwitchState("tide_eval_v2", process.env);
    const projected = summarizeObservation({
      snapshots: snaps,
      definitions,
      catalogDigest: tideDefs.digest,
      state,
      range,
    });
    if (!projected.ok || !projected.caliber_complete) {
      fail(`统一观测读面口径不完整：ok=${projected.ok} gaps=${JSON.stringify(projected.gaps).slice(0, 300)}`);
    }
    const projectedDef = projected.definitions.find((d) => d.id === "retro.gate_pass_code");
    if (!projectedDef) fail("统一观测读面 definitions 缺少 retro.gate_pass_code");
    if (projectedDef.definition_version !== definition.version) fail("统一观测读面 definition_version 缺失或不符");
    if (!projectedDef.exclusions.some((e) => /infra_red/i.test(e.code))) {
      fail("统一观测读面 definitions 未返回 infra_red 排除项");
    }
    if (!projectedDef.denominator?.description) fail("统一观测读面 definitions 未返回分母构成");
    const latestRow = projected.days.at(-1);
    if (latestRow?.definition_versions?.["retro.gate_pass_code"] !== definition.version) {
      fail("统一观测读面逐日行未同时返回 definition_version");
    }
    const withoutDefinition = summarizeObservation({
      snapshots: snaps,
      definitions: definitions.filter((d) => d.id !== "retro.gate_pass_code"),
      catalogDigest: tideDefs.digest,
      state,
      range,
    });
    if (withoutDefinition.ok !== false || withoutDefinition.caliber_complete !== false) {
      fail("缺少定义口径时统一观测读面仍返回 ok=true（未 fail-closed）");
    }
    if (
      !withoutDefinition.gaps.some(
        (g) => g.code === "definition_not_published" && g.definition_id === "retro.gate_pass_code",
      )
    ) {
      fail("缺少定义口径时未给出 definition_not_published 具名 gap");
    }

    const latest = explained.at(-1);
    return `definition=retro.gate_pass_code@v${definition.version} exclusions=[${exclusions.map((e) => e.code).join(",")}] denominator="${denominatorDesc.slice(0, 48)}…" null_policy=${JSON.stringify(nullPolicy.when)} · 快照 ${explained.length}/${explained.length} 条可同时解释（排除项+分母构成+definition_version=${explained[0].definition_version}+digest 一致）· no_denominator=${empty.length} 全 null + gap=${empty.at(-1).quality.quality_gap_code} · FACET 读面 caliber_complete=true（${projectedDef.exclusions.length} 项排除/分母构成/版本 ${projectedDef.definition_version} 同返，逐日 definition_versions 在）· 反证：去掉定义 → ok=false gap=definition_not_published · 最新桶 ${latest.bucket} value=${JSON.stringify(latest.value)} quality=${latest.quality.status}`;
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