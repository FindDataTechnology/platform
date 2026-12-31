// ── facet collab-metrics: long-term collaboration metrics CLI ───────────────
//
//   facet collab-metrics snapshot [--window 14d] [--start ms] [--end ms]
//                                 [--tenant default] [--generation g1]
//                                 [--profile-id id] [--profile-version vN]
//                                 [--harness all] [--role all]
//                                 [--blueprint-version N] [--git-sha sha]
//   facet collab-metrics cohorts [--tenant default] [--limit N] [--window-size-ms N]
//   facet collab-metrics trend [--window 24h|7d|14d|30d] [--buckets 3]
//                              [--tenant default] [--generation g1] [--profile-id id] [--profile-version vN]
//                              [--harness all] [--role all] [--blueprint-version N] [--git-sha sha]
//                              [--min-samples N] [--freshness-slo N]
//   facet collab-metrics compare --mode generation|profile --left <coh|token> --right <coh|token>
//                                [--tenant default] [--generation g1]
//                                [--profile-id id] [--profile-version vN]
//                                [--left-window-start ms --left-window-end ms]
//                                [--right-window-start ms --right-window-end ms]
//                                [--allow-schema-mismatch] [--min-samples N]
//   facet collab-metrics catalog
//   facet collab-metrics show --cohort <cohortKey>
//
// One JSON object per line on stdout. PG-only shared 5432 instance.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { createCollabMetricsStore } from "../../lib/collab-metrics-store.js";
import { runTenantIsolationAudit } from "../../lib/collab-tenant-audit.js";
import { runMetricTrend } from "../../lib/collab-metrics-trend.js";
import {
  COLLAB_METRIC_API_SCHEMA,
  DEFAULT_FRESHNESS_SLO_SECONDS,
  buildMetricDimensions,
  buildMetricSnapshot,
  compareMetricSnapshots,
  definitionVersionFor,
  loadMetricsCatalog,
  parseTimeValue,
  resolveWindowSpec,
} from "../../lib/collab-metrics.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");

export const COLLAB_METRICS_USAGE = [
  "usage: facet collab-metrics <snapshot|cohorts|trend|compare|catalog|show|token-record|token-list|tenant-audit> [options]",
  "",
  "  snapshot [--window 24h|7d|14d|30d] [--start <ms|iso>] [--end <ms|iso>]",
  "           [--tenant default] [--generation g1] [--blueprint-version N] [--git-sha sha]",
  "           [--profile-id id] [--profile-version vN] [--harness all] [--role all]",
  "  cohorts [--tenant default] [--limit N] [--window-size-ms N]",
  "  trend [--window 24h|7d|14d|30d] [--buckets 2..12] [--tenant default] [--generation g1]",
  "        [--profile-id id] [--profile-version vN] [--harness all] [--role all]",
  "        [--blueprint-version N] [--git-sha sha] [--min-samples N] [--freshness-slo N]",
  "  compare --mode generation|profile --left <cohortKey|generationOrProfileToken> --right <...>",
  "          [--tenant default] [--generation g1] [--profile-id id] [--profile-version vN]",
  "          [--left-window-start ms --left-window-end ms --right-window-start ms --right-window-end ms]",
  "          [--allow-schema-mismatch] [--min-samples N]",
  "  catalog",
  "  show --cohort <cohortKey>",
  "  token-record --change-id <id> --tokens <n> [--input-tokens n] [--output-tokens n]",
  "               [--model m] [--harness h] [--source s] [--evidence-ref ref] [--recorded-at ms|iso]",
  "               [--tenant default] [--actor a]",
  "  token-list [--tenant default] [--change-id id] [--start ms|iso] [--end ms|iso] [--limit N]",
  "  tenant-audit [--tenant default] [--actor a]",
  "",
  "common options: --url <postgres-url> --tide-url <postgres-url> --work-url <postgres-url> --tenant <id>",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "allow-schema-mismatch"]);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "COLLAB_METRICS_INVALID" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function formatError(err) {
  return {
    ok: false,
    schema: COLLAB_METRIC_API_SCHEMA,
    error: {
      code: err?.code ?? "COLLAB_METRICS_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function nonEmpty(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function parsePositiveInt(raw, name) {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw Object.assign(new Error(`${name} 必须是正整数`), { code: "COLLAB_METRICS_INVALID" });
  return Math.trunc(n);
}

function parseNonNegativeInt(raw, name, { required = false } = {}) {
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw Object.assign(new Error(`${name} 必填`), { code: "COLLAB_METRICS_INVALID" });
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw Object.assign(new Error(`${name} 必须是非负整数`), { code: "COLLAB_METRICS_INVALID" });
  }
  return n;
}

function parseOptionalTime(raw, name) {
  if (raw === undefined || raw === null || raw === "") return null;
  try {
    return parseTimeValue(raw, name);
  } catch {
    throw Object.assign(new Error(`${name} 非法时间：${raw}`), { code: "COLLAB_METRICS_INVALID" });
  }
}

function defaultBlueprintVersion(env) {
  const fromEnv = nonEmpty(env?.FACET_COLLAB_BLUEPRINT_VERSION);
  if (fromEnv) return fromEnv;
  try {
    const doc = yaml.load(fs.readFileSync(path.join(REPO_ROOT, "product-blueprints", "long-term-collaboration.yaml"), "utf8"));
    if (doc?.version !== undefined && doc?.version !== null) return String(doc.version);
  } catch {
    // fall through
  }
  return "unknown";
}

function defaultGitSha(env) {
  const fromEnv = nonEmpty(env?.FACET_COLLAB_METRICS_GIT_SHA) || nonEmpty(env?.TIDE_GIT_SHA) || nonEmpty(env?.GIT_SHA);
  if (fromEnv) return fromEnv;
  try {
    const sha = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (sha) return sha;
  } catch {
    // fall through
  }
  return "unknown";
}

async function resolveProfileForSnapshot(store, { tenantId, profileId, profileVersion }) {
  const requestedId = nonEmpty(profileId);
  const requestedVersion = nonEmpty(profileVersion);
  if (!requestedId || requestedId === "system-default") {
    return { profileId: "system-default", profileVersion: requestedVersion || "v1", fallback: true, config: null };
  }
  const ctx = await store.resolveProfileContext({ tenantId, profileId: requestedId, profileVersion: requestedVersion || null });
  if (ctx.fallback || ctx.profileId !== requestedId) {
    throw Object.assign(new Error(`租户 ${tenantId} 未找到交互 profile：${requestedId}${requestedVersion ? `@${requestedVersion}` : ""}`), {
      code: "COLLAB_METRICS_PROFILE_NOT_FOUND",
    });
  }
  return ctx;
}

async function resolveToken(store, token, { mode, side, flags, tenantId, catalog }) {
  const raw = nonEmpty(token);
  if (!raw) throw Object.assign(new Error("compare 需要 --left 与 --right"), { code: "COLLAB_METRICS_INVALID" });
  if (raw.startsWith("coh:")) {
    const snap = await store.loadSnapshotByCohort(raw);
    if (!snap) throw Object.assign(new Error(`未找到 cohort 快照：${raw}`), { code: "COLLAB_METRICS_COHORT_NOT_FOUND" });
    return snap;
  }
  const start = parsePositiveInt(flags[`${side}-window-start`] ?? flags["window-start"], `${side}-window-start`);
  const end = parsePositiveInt(flags[`${side}-window-end`] ?? flags["window-end"], `${side}-window-end`);
  if (mode === "generation") {
    const generation = raw.replace(/^generation:/, "");
    const found = await store.findCohort({
      tenantId,
      generation,
      profileId: flags["profile-id"] ?? "system-default",
      profileVersion: flags["profile-version"] ?? null,
      harness: flags.harness ?? null,
      role: flags.role ?? null,
      windowStart: start,
      windowEnd: end,
      metricSchemaVersion: catalog.metricSchemaVersion,
    });
    if (!found) throw Object.assign(new Error(`未找到 generation 快照：${generation}`), { code: "COLLAB_METRICS_COHORT_NOT_FOUND" });
    return store.loadSnapshotByCohort(found.cohort_key);
  }
  if (mode === "profile") {
    const spec = raw.replace(/^profile:/, "");
    let profileId = spec;
    let profileVersion = null;
    const at = spec.lastIndexOf("@");
    if (at > 0) {
      profileId = spec.slice(0, at);
      profileVersion = spec.slice(at + 1);
    }
    const found = await store.findCohort({
      tenantId,
      generation: flags.generation ?? null,
      profileId: nonEmpty(profileId),
      profileVersion: nonEmpty(profileVersion) || null,
      harness: flags.harness ?? null,
      role: flags.role ?? null,
      windowStart: start,
      windowEnd: end,
      metricSchemaVersion: catalog.metricSchemaVersion,
    });
    if (!found) throw Object.assign(new Error(`未找到 profile 快照：${spec}`), { code: "COLLAB_METRICS_COHORT_NOT_FOUND" });
    return store.loadSnapshotByCohort(found.cohort_key);
  }
  throw Object.assign(new Error(`不支持的对比模式：${mode}`), { code: "COLLAB_METRICS_INVALID" });
}

export async function collabMetricsMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.error ?? ((line) => console.error(line));
  const env = deps.env ?? process.env;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(COLLAB_METRICS_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  let store = null;
  try {
    const catalog = loadMetricsCatalog({ env });
    if (cmd === "catalog") {
      log(
        JSON.stringify({
          ok: true,
          schema: COLLAB_METRIC_API_SCHEMA,
          metricCount: catalog.metrics.length,
          catalog: {
            schema: catalog.schema,
            version: catalog.version,
            metricSchemaVersion: catalog.metricSchemaVersion,
            updated: catalog.updated,
            blueprint: catalog.blueprint,
            northStar: catalog.northStar,
            requiredDimensions: catalog.requiredDimensions,
            defaultWindows: catalog.defaultWindows,
            regressionRules: catalog.regressionRules,
            metrics: catalog.metrics,
          },
        }),
      );
      return 0;
    }
    store = deps.store ?? createCollabMetricsStore({ url: flags.url ?? null, tideUrl: flags["tide-url"] ?? null, workUrl: flags["work-url"] ?? null, env });
    if (cmd === "snapshot") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const windowSpec = resolveWindowSpec({
        window: flags.window ?? null,
        start: flags.start ?? flags["window-start"] ?? null,
        end: flags.end ?? flags["window-end"] ?? null,
        now: deps.now ? deps.now() : Date.now(),
        defaultWindow: catalog.defaultWindows?.health_window ?? "14d",
      });
      const profile = await resolveProfileForSnapshot(store, {
        tenantId,
        profileId: flags["profile-id"],
        profileVersion: flags["profile-version"],
      });
      const freshnessSloSeconds = Number(flags["freshness-slo"]) || Number(profile?.config?.freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS;
      const dims = buildMetricDimensions(
        {
          tenantId,
          generation: flags.generation,
          blueprintVersion: flags["blueprint-version"] ?? defaultBlueprintVersion(env),
          gitSha: flags["git-sha"] ?? defaultGitSha(env),
          profileId: profile.profileId,
          profileVersion: profile.profileVersion,
          harness: flags.harness,
          role: flags.role,
          windowStart: windowSpec.start,
          windowEnd: windowSpec.end,
        },
        catalog,
      );
      const loaded = await store.loadMetricData({ tenantId, windowStart: windowSpec.start, windowEnd: windowSpec.end });
      const snapshot = buildMetricSnapshot({
        catalog,
        dims,
        data: loaded.data,
        freshnessSloSeconds,
        now: deps.now ? deps.now() : Date.now(),
        windowLabel: windowSpec.label,
      });
      const saved = await store.saveSnapshot(snapshot);
      snapshot.computedAt = saved.computedAt ?? snapshot.computedAt;
      log(
        JSON.stringify({
          ok: true,
          schema: COLLAB_METRIC_API_SCHEMA,
          metricSchemaVersion: snapshot.metricSchemaVersion,
          catalogVersion: snapshot.catalogVersion,
          definitionVersion: snapshot.definitionVersion,
          cohortKey: snapshot.cohortKey,
          cohort: {
            cohortKey: snapshot.cohortKey,
            dimensions: snapshot.dimensions,
            profileFallback: Boolean(profile?.fallback),
            freshnessSloSeconds,
          },
          dimensions: snapshot.dimensions,
          window: snapshot.window,
          metrics: snapshot.metrics,
          summary: snapshot.summary,
          complete: snapshot.complete,
          sourceCounts: loaded.sourceCounts,
          sourceErrors: loaded.sourceErrors,
          computedAt: snapshot.computedAt,
          persisted: { saved: true, count: saved.count, persistedCount: saved.persistedCount },
        }),
      );
      return 0;
    }
    if (cmd === "cohorts") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const list = await store.listCohorts({
        tenantId,
        windowSizeMs: parsePositiveInt(flags["window-size-ms"], "--window-size-ms"),
        limit: parsePositiveInt(flags.limit, "--limit") ?? 50,
      });
      log(JSON.stringify({ ok: true, schema: COLLAB_METRIC_API_SCHEMA, tenantId, cohorts: list, count: list.length }));
      return 0;
    }
    if (cmd === "trend") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const profile = await resolveProfileForSnapshot(store, {
        tenantId,
        profileId: flags["profile-id"],
        profileVersion: flags["profile-version"],
      });
      const freshnessSloSeconds = Number(flags["freshness-slo"]) || Number(profile?.config?.freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS;
      const nowMs = deps.now ? deps.now() : Date.now();
      const buckets = parsePositiveInt(flags.buckets, "--buckets") ?? 3;
      const minSamples = parsePositiveInt(flags["min-samples"], "--min-samples") ?? 30;
      const trend = await runMetricTrend({
        store,
        catalog,
        tenantId,
        window: flags.window ?? "24h",
        buckets,
        dimensions: {
          generation: flags.generation,
          blueprintVersion: flags["blueprint-version"] ?? defaultBlueprintVersion(env),
          gitSha: flags["git-sha"] ?? defaultGitSha(env),
          profileId: profile.profileId,
          profileVersion: profile.profileVersion,
          harness: flags.harness,
          role: flags.role,
        },
        freshnessSloSeconds,
        minSamples,
        now: nowMs,
        allowSchemaMismatch: Boolean(flags["allow-schema-mismatch"]),
      });
      log(
        JSON.stringify({
          ...trend,
          profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, fallback: Boolean(profile.fallback), freshnessSloSeconds },
        }),
      );
      return 0;
    }
    if (cmd === "show") {
      const key = nonEmpty(flags.cohort ?? positional[1]);
      if (!key) throw Object.assign(new Error("show 需要 --cohort <cohortKey>"), { code: "COLLAB_METRICS_INVALID" });
      const snapshot = await store.loadSnapshotByCohort(key);
      if (!snapshot) throw Object.assign(new Error(`未找到 cohort 快照：${key}`), { code: "COLLAB_METRICS_COHORT_NOT_FOUND" });
      log(JSON.stringify({ ok: true, schema: COLLAB_METRIC_API_SCHEMA, ...snapshot, definitionVersion: snapshot.definitionVersion ?? definitionVersionFor(catalog) }));
      return 0;
    }
    if (cmd === "token-record") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const changeId = nonEmpty(flags["change-id"]);
      if (!changeId) throw Object.assign(new Error("token-record 需要 --change-id <id>"), { code: "COLLAB_METRICS_INVALID" });
      const tokens = parseNonNegativeInt(flags.tokens, "--tokens", { required: true });
      const entry = await store.recordTokenLedger({
        tenantId,
        changeId,
        tokens,
        inputTokens: parseNonNegativeInt(flags["input-tokens"], "--input-tokens"),
        outputTokens: parseNonNegativeInt(flags["output-tokens"], "--output-tokens"),
        model: flags.model,
        harness: flags.harness,
        source: flags.source ?? "cli",
        evidenceRef: flags["evidence-ref"],
        actor: flags.actor,
        recordedAt: parseOptionalTime(flags["recorded-at"], "--recorded-at"),
      });
      log(
        JSON.stringify({
          ok: true,
          schema: COLLAB_METRIC_API_SCHEMA,
          tenantId,
          entry,
          persisted: { saved: true, created: Boolean(entry.created), idempotent: Boolean(entry.idempotent), entryId: entry.entryId },
        }),
      );
      return 0;
    }
    if (cmd === "token-list") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const entries = await store.listTokenLedger({
        tenantId,
        changeId: flags["change-id"] ?? null,
        start: parseOptionalTime(flags.start, "--start"),
        end: parseOptionalTime(flags.end, "--end"),
        limit: parsePositiveInt(flags.limit, "--limit") ?? 100,
      });
      log(JSON.stringify({ ok: true, schema: COLLAB_METRIC_API_SCHEMA, tenantId, entries, count: entries.length }));
      return 0;
    }
    if (cmd === "tenant-audit") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      if (typeof store.ensureSchema === "function") await store.ensureSchema();
      const audit = await runTenantIsolationAudit({
        url: flags.url ?? null,
        env,
        tenantId,
        actor: nonEmpty(flags.actor) || null,
        now: deps.now ?? (() => Date.now()),
      });
      const recorded = await store.recordTenantIsolationAudit(audit);
      log(
        JSON.stringify({
          ok: true,
          schema: COLLAB_METRIC_API_SCHEMA,
          tenantId,
          audit: { ...audit, persisted: { saved: true, created: Boolean(recorded.created), idempotent: Boolean(recorded.idempotent), auditId: recorded.auditId } },
        }),
      );
      return 0;
    }
    if (cmd === "compare") {
      const tenantId = nonEmpty(flags.tenant) || "default";
      const mode = nonEmpty(flags.mode || "generation");
      if (mode !== "generation" && mode !== "profile") {
        throw Object.assign(new Error(`不支持的对比模式：${mode}（支持 generation|profile）`), { code: "COLLAB_METRICS_INVALID" });
      }
      const left = await resolveToken(store, flags.left, { mode, side: "left", flags, tenantId, catalog });
      const right = await resolveToken(store, flags.right, { mode, side: "right", flags, tenantId, catalog });
      if (!left || !right) {
        throw Object.assign(new Error("compare 需要有效的 --left 与 --right 快照"), { code: "COLLAB_METRICS_COHORT_NOT_FOUND" });
      }
      const leftTenant = left?.dimensions?.tenantId;
      const rightTenant = right?.dimensions?.tenantId;
      if (leftTenant !== tenantId || rightTenant !== tenantId) {
        throw Object.assign(new Error(`不可比较其他租户的 cohort：tenant=${tenantId} left=${leftTenant} right=${rightTenant}`), {
          code: "COLLAB_METRICS_CROSS_TENANT",
        });
      }
      const comparison = compareMetricSnapshots({
        left,
        right,
        catalog,
        mode,
        minSamples: Number(flags["min-samples"]) || Number(catalog.defaultWindows?.min_samples_for_regression) || 30,
        freshnessSloSeconds: Number(flags["freshness-slo"]) || DEFAULT_FRESHNESS_SLO_SECONDS,
        allowSchemaMismatch: Boolean(flags["allow-schema-mismatch"]),
      });
      comparison.left.tenantId = leftTenant;
      comparison.right.tenantId = rightTenant;
      const saved = await store.saveComparison(comparison, { actor: nonEmpty(flags.actor) || null });
      comparison.comparisonId = saved.comparisonId;
      comparison.createdAt = saved.createdAt;
      comparison.updatedAt = saved.updatedAt;
      const { schema: comparisonSchema, ...rest } = comparison;
      log(JSON.stringify({ ok: true, schema: COLLAB_METRIC_API_SCHEMA, comparisonSchema, ...rest, persisted: { saved: true, idempotent: Boolean(saved.idempotent), comparisonId: saved.comparisonId } }));
      return 0;
    }
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "COLLAB_METRICS_INVALID" }))));
    return 2;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 1;
  } finally {
    if (!deps.store) {
      try {
        await store?.close?.();
      } catch {
        // best-effort
      }
    }
  }
}