// ── facet ability: local ability registry operator CLI ───────────────────────
//
// The HTTP `/api/abilities` publish path stays RBAC-gated (creators / platform
// / admin). This CLI is the explicit local operator surface for loopback /
// single-operator deployments where the caller already holds the local PG
// credential: it uses the same immutable store + manifest validation, but never
// opens an anonymous HTTP write path.
//
//   facet ability validate --file <manifest.json|-> 
//       Validate an ability manifest (ability/1) without touching the store.
//
//   facet ability publish --file <manifest.json|-> [--channel stable]
//                         [--published-by <actor>] [--url <postgres-url>]
//       Publish an immutable ability version through the local ability store.
//       Re-publishing the same content is idempotent (unchanged=true); a
//       different digest for an existing version fails closed.
//
//   facet ability list
//       List registry abilities (id / versions / channel pointers / digest).
//
//   facet ability show <abilityId> [--version <version>]
//       Show one ability (defaults to stable/latest) including manifest and
//       all published versions.
//
//   facet ability channel <abilityId> --version <v> [--channel stable]
//                         [--reason <text>] [--actor <actor>]
//       Move a named channel pointer (e.g. promote canary to stable, or roll
//       back stable) without republishing.
//
//   facet ability health <abilityId> [--window-days 30] [--now <iso>]
//       Read-only per-version mounts/executions + contract health report.
//
//   facet ability events <abilityId> [--version <v>] [--ok true|false]
//                         [--code <code>] [--limit <n>]
//       Read-only contract events with per-ability version attribution.
//
//   facet ability outcome <executionId> --outcome <success|failed|cancelled|unknown>
//                         [--duration-ms <n>] [--tokens <n>] [--cost-usd <n>]
//                         [--turns <n>] [--finished-at <iso>] [--error <text>]
//       Record observed outcome/cost metrics on a spawn execution snapshot.
//
//   facet ability diff <abilityId> --from <v> --to <v>
//       Compare two immutable manifests (contract/skills/mcp/permissions).
//
//   facet ability impact <abilityId> --version <v> [--channel stable]
//       Read-only mount impact preview for a channel pointer move.
//
//   facet ability promote <abilityId> --version <v> [--channel stable]
//                         [--min-contract-samples n] [--max-blocked-rate r]
//                         [--min-outcome-samples n] [--max-failure-rate r]
//                         [--confirm] [--reason <text>] [--actor <actor>]
//       Move a channel pointer through the promotion gate (blockers fail closed;
//       high-risk diffs require --confirm).
//
//   facet ability rollback <abilityId> [--channel stable] [--to <v>]
//                         [--reason <text>] [--actor <actor>]
//       Roll a channel back to its last known-good predecessor.
//
//   facet ability rollout <abilityId> [--channel stable] --version <v>
//                         --percentage <0..100> [--baseline <v>]
//   facet ability rollout <abilityId> [--channel stable] --clear
//   facet ability rollout <abilityId> [--channel stable]
//       Set/clear/read a deterministic percentage rollout overlay on a channel.
//
//   facet ability guard <abilityId> [--channel stable] [policy flags] [--apply]
//       Evaluate channel health thresholds; --apply auto-rolls back when degraded.
//
//   facet ability lifecycle <abilityId> --version <v>
//                         --status <deprecated|archived|retired>
//                         [--replaced-by <abilityId@version>] [--reason <text>]
//                         [--actor <actor>]
//       Append an immutable lifecycle relation for a published version.
//
//   facet ability mount refresh [--ability-id <id>] [--agent-id <id>]
//                         [--dry-run] [--limit <n>]
//       Refresh mounted snapshots after channel moves; --dry-run previews.
//   facet ability mount list [--ability-id <id>] [--agent-id <id>]
//                         [--limit <n>]
//       List mounts with stale drift annotations.
//
// Output is one JSON object per line on stdout (`{ok:true,...}`), structured
// errors on stderr (`{ok:false,error:{code,message,details?}}`), PG required
// for store commands (FACET_PG_URI / FACET_PG_* or --url).

import fs from "node:fs";
import path from "node:path";
import { openFacetDatabase } from "../../lib/facet-pg-store.js";
import { createAbilityStore } from "../../lib/ability-store.js";
import { validateAbilityManifest, ABILITY_SCHEMA } from "../../packages/facet-kernel/src/ability.js";

export const ABILITY_USAGE = [
  "usage: facet ability <validate|publish|list|show|health|events|outcome|diff|impact|promote|rollback|guard|rollout|channel|lifecycle|mount> [options]",
  "",
  "  validate --file <manifest.json|->",
  "      校验 ability/1 manifest（不读写能力库）；valid 退出 0，invalid 退出 1。",
  "  publish --file <manifest.json|-> [--channel <name>] [--published-by <actor>] [--url <postgres-url>]",
  "      通过本地 ability store 发布不可变版本；同内容幂等 unchanged=true，同版本不同内容拒绝。",
  "  list",
  "      列出本地能力库中的 ability（id / latest / stable / channels）。",
  "  show <abilityId> [--version <version>]",
  "      查看单个 ability（默认 stable/latest），含 manifest 与全部已发布版本。",
  "  health <abilityId> [--window-days <n>] [--now <iso>]",
  "      只读报告各版本挂载/执行/契约健康度与当前通道指针（默认 30 天窗口）。",
  "  events <abilityId> [--version <v>] [--ok true|false] [--code <code>] [--limit <n>]",
  "      只读列出契约事件（含 abilityEntries 版本归因），可按版本/结果/违规码过滤。",
  "  outcome <executionId> --outcome <success|failed|cancelled|unknown> [--duration-ms <n>] [--tokens <n>]",
  "            [--cost-usd <n>] [--turns <n>] [--finished-at <iso>] [--error <text>]",
  "      记录 spawn 执行观测结果与成本（缺失指标保持 null，不伪造）。",
  "  diff <abilityId> --from <v> --to <v>",
  "      对比两个不可变版本的 manifest（契约/技能/MCP/权限/元数据）并输出升级提示。",
  "  impact <abilityId> --version <v> [--channel <name>]",
  "      只读预览通道指针切换对现有挂载的影响（将刷新/无变化/会解析失败），不写库。",
  "  promote <abilityId> --version <v> [--channel stable] [--min-contract-samples n] [--max-blocked-rate r]",
  "            [--min-outcome-samples n] [--max-failure-rate r] [--confirm] [--reason <text>] [--actor <actor>]",
  "      经晋级门禁移动通道指针（阈值不达标阻断；高风险差异需 --confirm 显式确认）。",
  "  rollback <abilityId> [--channel stable] [--to <v>] [--reason <text>] [--actor <actor>]",
  "      回滚通道到上一已知良好版本（或显式 --to 目标）。",
  "  guard <abilityId> [--channel stable] [policy flags] [--apply] [--now <iso>]",
  "      评估通道当前版本健康度；--apply 时在不健康时自动回滚上一已知良好版本。",
  "  rollout <abilityId> [--channel stable] --version <v> --percentage <0..100> [--baseline <v>]",
  "  rollout <abilityId> [--channel stable] --clear | (无参数列出该 ability 的灰度配置)",
  "      设置/清除/查看通道的确定性百分比灰度分流（同一 cohortKey 稳定落桶）。",
  "  channel <abilityId> --version <v> [--channel <name>] [--reason <text>] [--actor <actor>]",
  "      移动通道指针（如 canary 晋级 stable 或 stable 回滚），不重发版本，追加审计事件。",
  "  lifecycle <abilityId> --version <v> --status <deprecated|archived|retired>",
  "            [--replaced-by <abilityId@version>] [--reason <text>] [--actor <actor>]",
  "      为已发布版本追加不可变生命周期关系，不重写 manifest/digest。",
  "  mount refresh [--ability-id <id>] [--agent-id <id>] [--dry-run] [--limit <n>]",
  "      刷新已挂载快照到通道当前位置（--dry-run 只预览不写入）。",
  "  mount list [--ability-id <id>] [--agent-id <id>] [--limit <n>]",
  "      列出挂载快照，并标出 stale 漂移能力。",
  "",
  "说明：HTTP `POST /api/abilities` 仍要求 creators/platform/admin 身份；本命令是持有本地 PG 凭据的",
  "运维/单机操作面，不改变 HTTP RBAC，也不提供任何匿名 HTTP 写入能力。",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "json", "dry-run", "confirm", "apply", "no-high-risk-confirm", "clear", "list"]);

function parseAbilityArgs(argv) {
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
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function errorPayload(err) {
  if (err?.code === "USAGE" || err?.code === "UNKNOWN_COMMAND") {
    return {
      ok: false,
      error: { code: String(err.code).toLowerCase(), message: err.message || String(err) },
    };
  }
  const details = err?.details != null && !(Array.isArray(err.details) && err.details.length === 0) && !(typeof err.details === "object" && !Array.isArray(err.details) && Object.keys(err.details).length === 0)
    ? { details: err.details }
    : {};
  return {
    ok: false,
    error: {
      code: String(err?.code || "ABILITY_ERROR").toLowerCase(),
      message: err?.message || String(err),
      ...details,
    },
  };
}

function readManifestFile(file) {
  if (!file) throw Object.assign(new Error("缺少 --file <manifest.json|->"), { code: "USAGE" });
  let text;
  try {
    text = file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(file), "utf8");
  } catch (err) {
    throw Object.assign(new Error(`读取 ${file} 失败：${err?.message || err}`), {
      code: "ABILITY_FILE_READ_FAILED",
    });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`${file} 不是合法 JSON：${err?.message || err}`), {
      code: "ABILITY_FILE_INVALID",
    });
  }
}

function openLocalStore({ flags, deps }) {
  const openDatabase = deps.openDatabase ?? openFacetDatabase;
  const createStore = deps.createStore ?? createAbilityStore;
  const env = flags.url ? { ...process.env, FACET_PG_URI: String(flags.url) } : process.env;
  const opened = openDatabase({ label: "packs", env });
  const db = opened.db;
  return { store: createStore({ db }), db };
}

export async function abilityMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseAbilityArgs(Array.isArray(argv) ? argv : []);
  } catch (err) {
    logError(JSON.stringify(errorPayload(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  const sub = positional[0] ?? (flags.help ? "help" : "");
  if (flags.help || sub === "help" || !sub) {
    log(ABILITY_USAGE);
    return flags.help ? 0 : 2;
  }
  const allowed = new Set(["validate", "publish", "list", "show", "health", "events", "outcome", "diff", "impact", "promote", "rollback", "guard", "rollout", "channel", "lifecycle", "mount"]);
  if (!allowed.has(sub)) {
    logError(JSON.stringify(errorPayload(Object.assign(new Error(`unknown ability subcommand '${sub}'`), { code: "UNKNOWN_COMMAND" }))));
    return 2;
  }
  let ownedDb = null;
  let store = deps.store ?? null;
  try {
    if (sub === "validate") {
      const manifest = readManifestFile(flags.file);
      const verdict = validateAbilityManifest(manifest);
      log(
        JSON.stringify({
          ok: verdict.ok,
          schema: ABILITY_SCHEMA,
          valid: verdict.ok,
          errors: verdict.errors,
        }),
      );
      return verdict.ok ? 0 : 1;
    }
    const pendingManifest = sub === "publish" ? readManifestFile(flags.file) : null;
    let abilityId = null;
    if (sub === "show") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
    }
    if (!store) {
      const opened = openLocalStore({ flags, deps });
      store = opened.store;
      ownedDb = opened.db;
    }
    if (sub === "publish") {
      const channel = flags.channel ? String(flags.channel) : "stable";
      const publishedBy = flags["published-by"] ? String(flags["published-by"]) : "facet-cli";
      const result = store.publish({ manifest: pendingManifest, channel, publishedBy });
      log(
        JSON.stringify({
          ok: true,
          unchanged: Boolean(result.unchanged),
          abilityId: result.abilityId,
          version: result.version,
          digest: result.digest,
          channel: result.channel || channel,
          publishedAt: result.publishedAt,
          publishedBy,
        }),
      );
      return 0;
    }
    if (sub === "list") {
      const abilities = store.listAbilities();
      log(
        JSON.stringify({
          ok: true,
          schema: "ability-catalog/2",
          count: abilities.length,
          abilities,
        }),
      );
      return 0;
    }
    if (sub === "show") {
      const version = flags.version ? String(flags.version) : null;
      const ability = store.getAbility(abilityId, { version });
      if (!ability) {
        logError(
          JSON.stringify({
            ok: false,
            error: {
              code: "ability_not_found",
              message: `ability '${abilityId}'${version ? `@${version}` : ""} not found`,
            },
          }),
        );
        return 1;
      }
      log(JSON.stringify({ ok: true, ability }));
      return 0;
    }
    if (sub === "events") {
      const id = String(positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      let ok = null;
      if (flags.ok != null) {
        const raw = String(flags.ok).trim().toLowerCase();
        if (raw === "true" || raw === "1") ok = true;
        else if (raw === "false" || raw === "0" || raw === "blocked") ok = false;
        else throw Object.assign(new Error("--ok 必须为 true 或 false"), { code: "USAGE" });
      }
      const limit = flags.limit != null ? Number(flags.limit) : 100;
      if (!Number.isFinite(limit) || limit < 1) throw Object.assign(new Error("--limit 需要正整数"), { code: "USAGE" });
      const events = store.listContractEvents({
        abilityId: id,
        version: flags.version ? String(flags.version) : null,
        ok,
        code: flags.code ? String(flags.code) : null,
        limit: Math.min(1000, Math.floor(limit)),
      });
      log(JSON.stringify({ ok: true, schema: "ability-contract-events/1", count: events.length, events }));
      return 0;
    }
    if (sub === "outcome") {
      const executionId = String(positional[1] ?? "").trim();
      if (!executionId) throw Object.assign(new Error("缺少 executionId"), { code: "USAGE" });
      const outcome = flags.outcome ? String(flags.outcome) : "";
      if (!outcome) throw Object.assign(new Error("缺少 --outcome <success|failed|cancelled|unknown>"), { code: "USAGE" });
      const numericFlag = (name) => {
        if (flags[name] == null) return null;
        const n = Number(flags[name]);
        if (!Number.isFinite(n)) throw Object.assign(new Error(`--${name} 需要数字`), { code: "USAGE" });
        return n;
      };
      const execution = store.recordSpawnOutcome(executionId, {
        outcome,
        durationMs: numericFlag("duration-ms"),
        tokens: numericFlag("tokens"),
        costUsd: numericFlag("cost-usd"),
        turnCount: numericFlag("turns"),
        finishedAt: flags["finished-at"] != null ? String(flags["finished-at"]) : null,
        error: flags.error != null ? String(flags.error) : null,
      });
      log(JSON.stringify({ ok: true, execution }));
      return 0;
    }
    if (sub === "health") {
      const id = String(positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const windowDays = flags["window-days"] != null ? Number(flags["window-days"]) : 30;
      const now = flags.now ? String(flags.now) : undefined;
      const health = store.getAbilityHealth({ abilityId: id, windowDays, ...(now ? { now } : {}) });
      log(JSON.stringify({ ok: true, health }));
      return 0;
    }
    if (sub === "diff") {
      const id = String(positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const from = flags.from ? String(flags.from) : "";
      const to = flags.to ? String(flags.to) : "";
      if (!from || !to) throw Object.assign(new Error("缺少 --from <v> / --to <v>"), { code: "USAGE" });
      const diff = store.getAbilityDiff(id, from, to);
      log(JSON.stringify({ ok: true, diff }));
      return 0;
    }
    if (sub === "impact") {
      const id = String(positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const version = flags.version ? String(flags.version) : "";
      if (!version) throw Object.assign(new Error("缺少 --version <v>"), { code: "USAGE" });
      const channel = flags.channel ? String(flags.channel) : "stable";
      const impact = store.previewChannelMove({ abilityId: id, channel, version });
      const diff = impact.fromVersion ? store.getAbilityDiff(id, impact.fromVersion, impact.toVersion) : null;
      log(JSON.stringify({ ok: true, impact, diff }));
      return 0;
    }
    if (sub === "promote" || sub === "rollback" || sub === "guard") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const channel = flags.channel ? String(flags.channel) : "stable";
      const policyFromFlags = () => {
        const policy = {};
        const num = (name, target) => {
          if (flags[name] == null) return;
          const n = Number(flags[name]);
          if (!Number.isFinite(n)) throw Object.assign(new Error(`--${name} 需要数字`), { code: "USAGE" });
          policy[target] = n;
        };
        num("window-days", "windowDays");
        num("min-contract-samples", "minContractSamples");
        num("max-blocked-rate", "maxBlockedRate");
        num("min-outcome-samples", "minOutcomeSamples");
        num("max-failure-rate", "maxFailureRate");
        if (flags["no-high-risk-confirm"] === true) policy.requireHighRiskConfirmation = false;
        return Object.keys(policy).length ? policy : null;
      };
      const now = flags.now ? String(flags.now) : null;
      if (sub === "rollback") {
        const result = store.rollbackChannel({
          abilityId,
          channel,
          toVersion: flags.to ? String(flags.to) : null,
          reason: flags.reason != null ? String(flags.reason) : null,
          actor: flags.actor != null ? String(flags.actor) : "facet-cli",
        });
        log(JSON.stringify({ ok: true, rollback: result }));
        return 0;
      }
      if (sub === "guard") {
        if (flags.apply) {
          const result = store.autoRollbackChannel({ abilityId, channel, policy: policyFromFlags(), now });
          log(JSON.stringify({ ok: true, ...result }));
          return result.rolledBack ? 0 : 0;
        }
        const guard = store.evaluateChannelGuard({ abilityId, channel, policy: policyFromFlags(), now });
        log(JSON.stringify({ ok: true, guard }));
        return guard.healthy ? 0 : 1;
      }
      const version = flags.version ? String(flags.version) : "";
      if (!version) throw Object.assign(new Error("缺少 --version <v>"), { code: "USAGE" });
      const result = store.promoteChannel({
        abilityId,
        channel,
        version,
        policy: policyFromFlags(),
        confirm: Boolean(flags.confirm),
        reason: flags.reason != null ? String(flags.reason) : null,
        actor: flags.actor != null ? String(flags.actor) : "facet-cli",
        now,
      });
      log(JSON.stringify({ ok: true, promotion: result.promotion, channel: result.channel, fromVersion: result.fromVersion, version: result.version, unchanged: Boolean(result.unchanged), event: result.event ?? null }));
      return 0;
    }
    if (sub === "rollout") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const channel = flags.channel ? String(flags.channel) : "stable";
      if (flags.clear) {
        const cleared = store.clearRollout({ abilityId, channel });
        log(JSON.stringify({ ok: true, ...cleared }));
        return 0;
      }
      if (flags.list || !flags.version) {
        const rollouts = store.listRollouts({ abilityId });
        log(JSON.stringify({ ok: true, schema: "ability-rollouts/1", count: rollouts.length, rollouts }));
        return 0;
      }
      if (flags.percentage == null) throw Object.assign(new Error("缺少 --percentage <0..100>"), { code: "USAGE" });
      const percentage = Number(flags.percentage);
      if (!Number.isInteger(percentage)) throw Object.assign(new Error("--percentage 需要 0..100 的整数"), { code: "USAGE" });
      const result = store.setRollout({
        abilityId,
        channel,
        version: String(flags.version),
        percentage,
        baselineVersion: flags.baseline != null ? String(flags.baseline) : null,
        updatedBy: flags.actor != null ? String(flags.actor) : "facet-cli",
      });
      log(JSON.stringify({ ok: true, rollout: result.rollout }));
      return 0;
    }
    if (sub === "channel") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const version = flags.version ? String(flags.version) : "";
      if (!version) throw Object.assign(new Error("缺少 --version <v>"), { code: "USAGE" });
      const result = store.setChannel({
        abilityId,
        channel: flags.channel ? String(flags.channel) : "stable",
        version,
        reason: flags.reason != null ? String(flags.reason) : null,
        actor: flags.actor != null ? String(flags.actor) : null,
      });
      log(JSON.stringify({
        ok: true,
        unchanged: Boolean(result.unchanged),
        abilityId: result.abilityId,
        channel: result.channel,
        fromVersion: result.fromVersion ?? null,
        version: result.version,
        ...(result.event ? { event: result.event } : {}),
        ability: result.ability,
      }));
      return 0;
    }
    if (sub === "lifecycle") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
      const version = flags.version ? String(flags.version) : "";
      if (!version) throw Object.assign(new Error("缺少 --version <v>"), { code: "USAGE" });
      const status = flags.status ? String(flags.status) : "";
      if (!status) throw Object.assign(new Error("缺少 --status <deprecated|archived|retired>"), { code: "USAGE" });
      const result = store.setVersionLifecycle({
        abilityId,
        version,
        status,
        replacedBy: flags["replaced-by"] != null ? String(flags["replaced-by"]) : null,
        reason: flags.reason != null ? String(flags.reason) : null,
        actor: flags.actor != null ? String(flags.actor) : null,
      });
      log(JSON.stringify({
        ok: true,
        unchanged: Boolean(result.unchanged),
        abilityId: result.abilityId,
        version: result.version,
        relation: result.relation,
        lifecycle: result.lifecycle,
        ability: result.ability,
      }));
      return 0;
    }
    if (sub === "mount") {
      const action = String(positional[1] ?? "").trim().toLowerCase();
      if (!action) throw Object.assign(new Error("缺少 mount 子命令（refresh|list）"), { code: "USAGE" });
      const abilityId = flags["ability-id"] ? String(flags["ability-id"]) : null;
      const agentId = flags["agent-id"] ? String(flags["agent-id"]) : null;
      const limit = flags.limit != null ? Number(flags.limit) : 500;
      if (!Number.isFinite(limit) || limit < 1) throw Object.assign(new Error("--limit 需要正整数"), { code: "USAGE" });
      if (action === "list") {
        const mounts = store.listMounts({ abilityId, agentId, limit: Math.min(500, Math.floor(limit)) });
        log(JSON.stringify({
          ok: true,
          schema: "ability-mounts/1",
          count: mounts.length,
          stale: mounts.filter((m) => m.stale).length,
          mounts,
        }));
        return 0;
      }
      if (action === "refresh") {
        const dryRun = Boolean(flags["dry-run"]);
        const result = store.refreshMounts({
          abilityId,
          agentId,
          dryRun,
          limit: Math.min(500, Math.floor(limit)),
        });
        log(JSON.stringify({
          ok: result.failed.length === 0,
          schema: "ability-mount-refresh/1",
          dryRun,
          total: result.total,
          changed: result.changed,
          unchanged: result.unchanged,
          retained: result.retained,
          failed: result.failed,
          results: result.results,
        }));
        return result.failed.length === 0 ? 0 : 1;
      }
      throw Object.assign(new Error(`unknown mount subcommand '${action}'`), { code: "UNKNOWN_COMMAND" });
    }
    throw Object.assign(new Error(`unknown ability subcommand '${sub}'`), { code: "UNKNOWN_COMMAND" });
  } catch (err) {
    logError(JSON.stringify(errorPayload(err)));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    const code = err?.code;
    if (code === "USAGE" || code === "UNKNOWN_COMMAND") return 2;
    return 1;
  } finally {
    if (ownedDb && typeof ownedDb.close === "function") {
      try {
        ownedDb.close();
      } catch {
        // best-effort close; the CLI process is exiting
      }
    }
  }
}