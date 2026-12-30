// ── facet profiles: enterprise/role interaction profiles CLI (collab-profile/1)
//
//   facet profiles list [--tenant <id>] [--versions]
//   facet profiles show <profileId> [--tenant <id>] [--version vN]
//   facet profiles resolve [--profile-id <id>] [--version vN] [--tenant <id>] [--role <role>] [--generation <g>]
//   facet profiles validate --file <profile.json>
//   facet profiles save --file <profile.json> [--actor <id>]
//   facet profiles diff <left> <right> [--tenant <id>]
//   facet profiles audit [--profile-id <id>] [--tenant <id>]
//   facet profiles digest [--profile-id <id>] [--version vN] [--now <ms>] [--format md|json]
//
// One JSON object per line (or Markdown for --format md). PG-only shared 5432.

import fs from "node:fs";
import { createCollabProfilesStore } from "../../lib/collab-profiles-store.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { createCollabAttentionStore } from "../../lib/collab-attention-store.js";
import {
  COLLAB_PROFILE_API_SCHEMA,
  buildProfileDigest,
  normalizeProfileActor,
  normalizeProfileDraft,
  parseProfileVersion,
  profileDescriptorMeta,
} from "../../lib/collab-profiles.js";

export const PROFILES_USAGE = [
  "usage: facet profiles <list|show|resolve|validate|save|diff|audit|digest> [options]",
  "",
  "  list [--tenant <id>] [--versions]",
  "  show <profileId> [--tenant <id>] [--version vN]",
  "  resolve [--profile-id <id>] [--version vN] [--tenant <id>] [--role <role>] [--generation <g>]",
  "  validate --file <profile.json>",
  "  save --file <profile.json> [--actor <id>]",
  "  diff <left> <right> [--tenant <id>]",
  "  audit [--profile-id <id>] [--tenant <id>]",
  "  digest [--profile-id <id>] [--version vN] [--now <ms>] [--format md|json]",
  "",
  "common options: --url <postgres-url>  --actor <id>",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "versions", "platform-admin"]);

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
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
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
    error: {
      code: err?.code ?? "COLLAB_PROFILES_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function readJsonFile(file) {
  if (!file) throw Object.assign(new Error("缺少 --file <profile.json>"), { code: "USAGE" });
  let text;
  try {
    text = fs.readFileSync(String(file), "utf8");
  } catch (err) {
    throw Object.assign(new Error(`无法读取 --file：${err.message}`), { code: "USAGE" });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`--file JSON 解析失败：${err.message}`), { code: "USAGE" });
  }
}

function actorFromFlags(flags) {
  const id = String(flags.actor ?? "owner@local").trim();
  const groups = [];
  if (flags["platform-admin"]) groups.push("platform-admin");
  return { id, email: id.includes("@") ? id : null, tenantId: flags.tenant ?? null, groups };
}

function nowFlag(flags) {
  if (flags.now === undefined) return Date.now();
  const n = Number(flags.now);
  if (!Number.isFinite(n)) throw Object.assign(new Error("--now 必须是毫秒时间戳"), { code: "USAGE" });
  return Math.trunc(n);
}

function parseRef(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { profileId: null, version: null };
  const at = s.lastIndexOf("@");
  if (at > 0) {
    const v = parseProfileVersion(s.slice(at + 1));
    if (v !== null) return { profileId: s.slice(0, at), version: v };
  }
  return { profileId: s, version: null };
}

export async function profilesMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.error ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(PROFILES_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["list", "show", "resolve", "validate", "save", "diff", "audit", "digest"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }
  const env = process.env;
  const url = flags.url ?? null;
  const tenantId = String(flags.tenant ?? env.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
  const actor = actorFromFlags(flags);
  let store = deps.store ?? null;
  let narrativeStore = null;
  let attentionStore = null;
  let ownsStore = false;
  let ownsNarrative = false;
  let ownsAttention = false;
  try {
    if (cmd === "validate") {
      const input = readJsonFile(flags.file);
      const principal = normalizeProfileActor(actor);
      const actorTenant = principal?.tenantId || "default";
      const targetTenant = String(input?.tenantId ?? input?.scope?.tenantId ?? actorTenant).trim() || "default";
      const isPlatformAdmin = principal?.groups.includes("platform-admin") || Boolean(flags["platform-admin"]);
      const normalized = normalizeProfileDraft(input, {
        actorTenantId: actorTenant,
        isPlatformAdmin,
      });
      // Cross-tenant validation reports field errors even without a store.
      const cross = targetTenant !== actorTenant && !isPlatformAdmin;
      const fieldErrors = cross
        ? [...normalized.fieldErrors.filter((e) => e.code !== "CROSS_TENANT"), { path: "scope.tenantId", code: "CROSS_TENANT", message: `actor=${actorTenant} requested=${targetTenant}` }]
        : normalized.fieldErrors;
      log(JSON.stringify({
        ok: true,
        schema: COLLAB_PROFILE_API_SCHEMA,
        command: "validate",
        valid: fieldErrors.length === 0,
        fieldErrors,
      }));
      return fieldErrors.length === 0 ? 0 : 1;
    }

    if (!store) {
      store = createCollabProfilesStore({ url, env });
      ownsStore = true;
    }

    if (cmd === "list") {
      let profiles = await store.listProfiles({ tenantId, includeVersions: Boolean(flags.versions) });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "list", tenantId, total: profiles.length, profiles }));
      return 0;
    }
    if (cmd === "show") {
      const profileId = positional[1] ?? flags["profile-id"] ?? flags.id;
      if (!profileId) throw Object.assign(new Error("缺少 profileId"), { code: "USAGE" });
      const version = flags.version ?? null;
      const profile = await store.getProfile({ tenantId, profileId, version, includeVersions: true, includeEvents: true });
      if (!profile) throw Object.assign(new Error(`交互 profile 不存在：${profileId}`), { code: "COLLAB_PROFILE_NOT_FOUND" });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "show", profile }));
      return 0;
    }
    if (cmd === "resolve") {
      const resolved = await store.resolveProfile({
        profileId: flags["profile-id"] ?? flags.profileId ?? null,
        profileVersion: flags.version ?? flags["profile-version"] ?? null,
        tenantId,
        role: flags.role ?? null,
        generation: flags.generation ?? null,
      });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "resolve", resolved, meta: profileDescriptorMeta(resolved) }));
      return 0;
    }
    if (cmd === "save") {
      const input = readJsonFile(flags.file);
      try { narrativeStore = createWorkNarrativeStore({ url, env }); ownsNarrative = true; } catch { narrativeStore = null; }
      const result = await store.saveProfile({ profile: input, actor, now: nowFlag(flags), narrativeStore });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "save", ...result }));
      return 0;
    }
    if (cmd === "diff") {
      const left = parseRef(positional[1]);
      const right = parseRef(positional[2]);
      if (!left.profileId || !right.profileId) throw Object.assign(new Error("diff 需要 <left> <right>（profileId 或 profileId@vN）"), { code: "USAGE" });
      const result = await store.compareProfiles({
        leftTenantId: tenantId,
        leftProfileId: left.profileId,
        leftVersion: left.version,
        rightTenantId: tenantId,
        rightProfileId: right.profileId,
        rightVersion: right.version,
      });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "diff", ...result }));
      return 0;
    }
    if (cmd === "audit") {
      const events = await store.listEvents({ tenantId, profileId: flags["profile-id"] ?? flags.profileId ?? null, limit: flags.limit });
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "audit", tenantId, total: events.length, events }));
      return 0;
    }
    // digest
    const ts = nowFlag(flags);
    const profile = await store.resolveProfile({
      profileId: flags["profile-id"] ?? flags.profileId ?? null,
      profileVersion: flags.version ?? flags["profile-version"] ?? null,
      tenantId,
      role: flags.role ?? null,
      generation: flags.generation ?? null,
    });
    let narratives = [];
    let attentionItems = [];
    let actions = [];
    let escalations = [];
    try { narrativeStore = createWorkNarrativeStore({ url, env }); ownsNarrative = true; narratives = await narrativeStore.listNarratives({ limit: 500 }); } catch { narratives = []; }
    try { attentionStore = createCollabAttentionStore({ url, env }); ownsAttention = true; attentionItems = await attentionStore.listAllItems(); actions = await attentionStore.listActions({ limit: 500 }); escalations = await attentionStore.listEscalations({ limit: 500 }); } catch { /* digest degrades to empty counts */ }
    const digest = buildProfileDigest({ profile, narratives, attentionItems, actions, escalations, now: ts });
    if (String(flags.format ?? "json").toLowerCase() === "md") {
      log(digest.text);
    } else {
      log(JSON.stringify({ ok: true, schema: COLLAB_PROFILE_API_SCHEMA, command: "digest", profile: profileDescriptorMeta(profile), digest }));
    }
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    if (ownsStore) { try { await store?.close?.(); } catch { /* best-effort */ } }
    if (ownsNarrative) { try { await narrativeStore?.close?.(); } catch { /* best-effort */ } }
    if (ownsAttention) { try { await attentionStore?.close?.(); } catch { /* best-effort */ } }
  }
}