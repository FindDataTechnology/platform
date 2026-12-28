// ── FACET self solution-ops read model ───────────────────────────────────────
//
// FACET is itself a FACET domain (`facet`). Its rows live in the FACET
// PostgreSQL (`FACET_PG_URI`, schema `packs` / `main`), so the ops report is
// built here from the real pack registry instead of a derived operability
// check. Anonymous, read-only, aggregate counts only — no author emails, pack
// manifests, subscription identities, or upstream URLs leave this process.
//
// Mounted before FACET's RBAC middleware next to `/api/health`: the public
// solution-ops read model is the same anonymous contract as
// `/api/solutions/:id/ops` itself.

import pg from "pg";
import { facetPgUrl } from "../packages/facet-runtime/src/index.js";

export const FACET_OPS_PATH = "/api/solution/facet/ops";
export const FACET_OPS_SCHEMA = "solution-ops/v1";

const DAY_MS = 86_400_000;

function ageDays(ms, now) {
  if (ms == null) return null;
  const n = Number(ms);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.round(((now - n) / DAY_MS) * 10) / 10);
}

function fmtDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return null;
  return new Date(n).toISOString().slice(0, 10);
}

function entry(id, label, status, detail) {
  return { id, label, ok: status !== "fail", status, detail };
}

function rollup(items, noun) {
  const counts = { pass: 0, warn: 0, fail: 0, blocked: 0 };
  for (const x of items) counts[x.status] += 1;
  const status = counts.fail > 0 ? "fail" : counts.warn > 0 ? "warn" : "pass";
  return {
    status,
    counts,
    summary: `${items.length} 项${noun}：pass ${counts.pass}、warn ${counts.warn}、fail ${counts.fail}、blocked ${counts.blocked}`,
  };
}

export function buildFacetOps({ stats, dbMs, now = Date.now, source = "facet:packs-db" }) {
  const s = stats || {};
  // `now` may be supplied as a clock function (the route default) or a numeric
  // timestamp (tests). Normalize it before arithmetic / Date construction —
  // `new Date(Date.now)` (a function) is an invalid date and toISOString()
  // throws RangeError, taking the whole anonymous self-ops probe to 503.
  const nowMs = typeof now === "function" ? now() : now;
  const publishedAge = ageDays(s.last_published_at, nowMs);
  const publishStatus = publishedAge != null && publishedAge <= 14 ? "pass" : publishedAge != null && publishedAge <= 30 ? "warn" : "fail";
  const checks = [
    entry("service_health", "FACET 数据库探针", dbMs != null && dbMs < 5000 ? "pass" : "warn", `FACET 库可读（${dbMs ?? "?"}ms）`),
    entry("pack_registry", "Pack 注册表", s.packs > 0 && s.versions > 0 ? "pass" : "fail",
      `${s.packs ?? 0} 个 pack（公开 ${s.public_packs ?? 0}） · ${s.versions ?? 0} 个版本（近 30 天 ${s.versions_30d ?? 0}）`),
    entry("registry_publish_freshness", "最近发布活跃度", publishStatus,
      `最近发布 ${fmtDate(s.last_published_at) ?? "无"}（${publishedAge ?? "?"} 天前） · 阈值 ≤ 14 天`),
    entry("toolkits_and_skills", "工具与技能资产", s.skills > 0 && s.mcp_servers_enabled > 0 ? "pass" : "warn",
      `技能 ${s.skills ?? 0} 个 · 启用的 MCP server ${s.mcp_servers_enabled ?? 0}/${s.mcp_servers ?? 0}`),
    entry("verification", "Pack 校验记录", s.verifications > 0 ? (s.verification_passed === s.verification_total ? "pass" : "warn") : "warn",
      `${s.verifications ?? 0} 次校验 · 通过 ${s.verification_passed ?? 0}/${s.verification_total ?? 0} · 最近 ${fmtDate(s.last_verification_at) ?? "无"}`),
  ];
  const signals = [
    {
      id: "service:facet",
      label: "FACET 本体服务",
      ok: dbMs != null,
      status: dbMs != null && dbMs < 5000 ? "pass" : "fail",
      detail: `FACET 库可读 · ${dbMs ?? "?"}ms`,
    },
    {
      id: "data:publish_freshness",
      label: "Pack 发布新鲜度",
      ok: publishStatus !== "fail",
      status: publishStatus,
      detail: publishedAge == null ? "暂无发布记录" : `最近发布 ${fmtDate(s.last_published_at)}（${publishedAge} 天前） · 阈值 ≤ 14 天`,
    },
    {
      id: "data:subscriptions",
      label: "活跃订阅",
      ok: (s.subscriptions_active ?? 0) > 0,
      status: (s.subscriptions_active ?? 0) > 0 ? "pass" : "warn",
      detail: `${s.subscriptions_active ?? 0} 个活跃订阅 / 共 ${s.subscriptions ?? 0} 条`,
    },
    {
      id: "data:instances",
      label: "运行实例",
      ok: true,
      status: "pass",
      detail: `实例 ${s.instances ?? 0} 个（running ${s.instances_running ?? 0}）· 采购 ${s.purchases ?? 0} 笔`,
    },
  ];
  const ev = rollup(checks, "检查");
  const mon = rollup(signals, "信号");
  const iso = new Date(nowMs).toISOString();
  const metrics = [
    { id: "facet_packs", label: "Pack 总数", value: s.packs ?? 0, status: s.packs > 0 ? "pass" : "fail", threshold: "≥ 1", source },
    { id: "facet_pack_versions", label: "Pack 版本数", value: s.versions ?? 0, status: s.versions > 0 ? "pass" : "fail", threshold: "≥ 1", source },
    { id: "facet_versions_30d", label: "近 30 天发布版本", value: s.versions_30d ?? 0, status: (s.versions_30d ?? 0) > 0 ? "pass" : "warn", threshold: "> 0", source },
    { id: "facet_subscriptions", label: "活跃订阅", value: s.subscriptions_active ?? 0, status: (s.subscriptions_active ?? 0) > 0 ? "pass" : "warn", threshold: "> 0", source },
    { id: "facet_mcp_servers", label: "启用 MCP server", value: s.mcp_servers_enabled ?? 0, status: (s.mcp_servers_enabled ?? 0) > 0 ? "pass" : "warn", threshold: "> 0", source },
    { id: "facet_skills", label: "技能总数", value: s.skills ?? 0, status: (s.skills ?? 0) > 0 ? "pass" : "warn", threshold: "> 0", source },
  ];
  return {
    schema: FACET_OPS_SCHEMA,
    domain: "facet",
    generated_at: iso,
    available: true,
    source,
    evaluation: { available: true, status: ev.status, source, generated_at: iso, summary: ev.summary, counts: ev.counts, checks },
    monitoring: { available: true, status: mon.status, source, generated_at: iso, summary: mon.summary, counts: mon.counts, signals },
    metrics,
  };
}

const STATS_SQL = `
  SELECT
    (SELECT count(*) FROM packs.packs)::int AS packs,
    (SELECT count(*) FROM packs.packs WHERE visibility = 'public')::int AS public_packs,
    (SELECT count(*) FROM packs.pack_versions)::int AS versions,
    (SELECT count(*) FROM packs.pack_versions
       WHERE published_at >= (extract(epoch FROM now()) * 1000 - 30::bigint * 86400 * 1000))::int AS versions_30d,
    (SELECT max(published_at)::bigint FROM packs.pack_versions) AS last_published_at,
    (SELECT count(*) FROM packs.subscriptions)::int AS subscriptions,
    (SELECT count(*) FROM packs.subscriptions WHERE unsubscribed_at IS NULL)::int AS subscriptions_active,
    (SELECT count(*) FROM packs.mcp_servers)::int AS mcp_servers,
    (SELECT count(*) FROM packs.mcp_servers WHERE is_enabled::text IN ('1', 't', 'true'))::int AS mcp_servers_enabled,
    (SELECT count(*) FROM packs.skills)::int AS skills,
    (SELECT count(*) FROM packs.pack_verification_runs)::int AS verifications,
    (SELECT coalesce(sum(passed), 0)::int FROM packs.pack_verification_runs) AS verification_passed,
    (SELECT coalesce(sum(total), 0)::int FROM packs.pack_verification_runs) AS verification_total,
    (SELECT max(ran_at)::bigint FROM packs.pack_verification_runs) AS last_verification_at,
    (SELECT count(*) FROM packs.instances)::int AS instances,
    (SELECT count(*) FROM packs.instances WHERE status = 'running')::int AS instances_running,
    (SELECT count(*) FROM packs.market_purchases)::int AS purchases
`;

export function registerFacetSelfOpsRoute(app, { now = Date.now, env = process.env, source = "facet:packs-db" } = {}) {
  app.get(FACET_OPS_PATH, async (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const url = facetPgUrl(env);
    if (!url) {
      return res.status(503).json({ schema: FACET_OPS_SCHEMA, domain: "facet", available: false, error: "solution-ops unavailable" });
    }
    let client;
    try {
      const t0 = Date.now();
      client = new pg.Client({ connectionString: url });
      await client.connect();
      const { rows } = await client.query(STATS_SQL);
      const dbMs = Date.now() - t0;
      return res.json(buildFacetOps({ stats: rows[0], dbMs, now, source }));
    } catch (err) {
      console.warn(`[facet:ops] self ops failed: ${err?.name || "Error"}`);
      return res.status(503).json({ schema: FACET_OPS_SCHEMA, domain: "facet", available: false, error: "solution-ops unavailable" });
    } finally {
      if (client) await client.end().catch(() => {});
    }
  });
}
