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
//   facet ability diff <abilityId> --from <v> --to <v>
//       Compare two immutable manifests (contract/skills/mcp/permissions).
//
//   facet ability impact <abilityId> --version <v> [--channel stable]
//       Read-only mount impact preview for a channel pointer move.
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
  "usage: facet ability <validate|publish|list|show|health|events|diff|impact|channel|lifecycle|mount> [options]",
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
  "  diff <abilityId> --from <v> --to <v>",
  "      对比两个不可变版本的 manifest（契约/技能/MCP/权限/元数据）并输出升级提示。",
  "  impact <abilityId> --version <v> [--channel <name>]",
  "      只读预览通道指针切换对现有挂载的影响（将刷新/无变化/会解析失败），不写库。",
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

const BOOLEAN_FLAGS = new Set(["help", "json", "dry-run"]);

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
  const details = Array.isArray(err?.details) && err.details.length ? { details: err.details } : {};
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
  const allowed = new Set(["validate", "publish", "list", "show", "health", "events", "diff", "impact", "channel", "lifecycle", "mount"]);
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