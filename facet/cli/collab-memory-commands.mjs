// ── facet collab-memory: long-term memory/knowledge writeback & search CLI ──
//
//   facet collab-memory writeback --digest-file <digest.json> [--tenant t] [--targets memory,knowledge]
//   facet collab-memory writeback --narrative-id <id> [--kind digest] [--from ms] [--to ms]
//   facet collab-memory retry <digestId> [--targets memory,knowledge] [--tenant t]
//   facet collab-memory search [q] [--q <text>] [--narrative-id <id>] [--target memory|knowledge]
//                          [--limit N] [--include-superseded]
//   facet collab-memory list [--narrative-id <id>] [--digest-id <id>] [--status failed|succeeded|pending]
//   facet collab-memory retrievals [--narrative-id <id>] [--limit N]
//   facet collab-memory stats
//
// One JSON object per line. PG-only shared 5432 instance.

import fs from "node:fs";
import { createCollabMemoryStore } from "../../lib/collab-memory-store.js";
import { createCollabMemoryAdapters } from "../../lib/collab-memory-adapters.js";
import { retryWritebackFromStore, retrieveMemoryKnowledge, writebackDigest } from "../../lib/collab-memory-service.js";
import { normalizeTargets } from "../../lib/collab-memory.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { buildNarrativeDigest } from "../../lib/work-narrative.js";
import { extractStandards } from "../../lib/work-narrative-context.js";

export const COLLAB_MEMORY_USAGE = [
  "usage: facet collab-memory <writeback|retry|search|list|retrievals|stats> [options]",
  "",
  "  writeback --digest-file <digest.json> [--tenant <id>] [--targets memory,knowledge] [--actor <id>]",
  "  writeback --narrative-id <id> [--kind digest] [--from <ms>] [--to <ms>] [--tenant <id>] [--targets memory,knowledge]",
  "  retry <digestId> [--targets memory,knowledge] [--tenant <id>]",
  "  search [q] [--q <text>] [--narrative-id <id>] [--target memory|knowledge] [--limit N] [--include-superseded] [--tenant <id>]",
  "  list [--narrative-id <id>] [--digest-id <id>] [--status pending|succeeded|failed] [--target memory|knowledge] [--tenant <id>]",
  "  retrievals [--narrative-id <id>] [--limit N] [--tenant <id>]",
  "  stats [--tenant <id>]",
  "",
  "common options: --url <postgres-url>  --actor <id>  --tenant <id>",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "include-superseded"]);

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
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "COLLAB_MEMORY_INVALID" });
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
      code: err?.code ?? "COLLAB_MEMORY_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function readJsonFile(file) {
  if (!file) throw Object.assign(new Error("缺少 --digest-file <digest.json>"), { code: "COLLAB_MEMORY_INVALID" });
  let text;
  try {
    text = fs.readFileSync(String(file), "utf8");
  } catch (err) {
    throw Object.assign(new Error(`无法读取 --digest-file：${err.message}`), { code: "COLLAB_MEMORY_INVALID" });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`--digest-file JSON 解析失败：${err.message}`), { code: "COLLAB_MEMORY_INVALID" });
  }
}

function parseTargetsFlag(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const list = Array.isArray(raw) ? raw : String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  return normalizeTargets(list);
}

function parseLimit(raw, def = 20, max = 200) {
  if (raw === undefined || raw === null || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw Object.assign(new Error("--limit 必须是正整数"), { code: "COLLAB_MEMORY_INVALID" });
  return Math.min(max, Math.trunc(n));
}

function parseTimeFlag(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return Math.trunc(n);
  const parsed = Date.parse(String(raw));
  if (Number.isFinite(parsed)) return parsed;
  throw Object.assign(new Error(`时间参数非法：${raw}`), { code: "COLLAB_MEMORY_INVALID" });
}

function actorFromFlags(flags) {
  const id = String(flags.actor ?? "owner@local").trim();
  return { id, email: id.includes("@") ? id : null, tenantId: String(flags.tenant ?? "").trim() || null, groups: [] };
}

export async function collabMemoryMain(argv = [], deps = {}) {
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
    log(COLLAB_MEMORY_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["writeback", "retry", "search", "list", "retrievals", "stats"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "COLLAB_MEMORY_INVALID" }))));
    return 2;
  }
  const env = process.env;
  const url = flags.url ?? null;
  const tenantId = String(flags.tenant ?? env.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
  const actor = actorFromFlags(flags);
  let store = deps.store ?? null;
  let narrativeStore = deps.narrativeStore ?? null;
  let ownsStore = false;
  let ownsNarrative = false;
  try {
    if (!store) {
      store = createCollabMemoryStore({ url, env });
      ownsStore = true;
    }
    const adapters = deps.adapters ?? createCollabMemoryAdapters({ env });

    if (cmd === "writeback") {
      let digest;
      const narrativeId = String(flags["narrative-id"] ?? flags.narrativeId ?? "").trim();
      if (flags["digest-file"] ?? flags.file) {
        digest = readJsonFile(flags["digest-file"] ?? flags.file);
        if (!digest.narrativeId && narrativeId) digest = { ...digest, narrativeId };
        digest = { ...digest, tenantId: digest.tenantId ?? tenantId };
        if (narrativeId && !Array.isArray(digest.standardVersions) && !Array.isArray(digest.standards)) {
          try {
            if (!narrativeStore) { narrativeStore = createWorkNarrativeStore({ url, env }); ownsNarrative = true; }
            const narrative = await narrativeStore.getNarrative(narrativeId);
            if (narrative) {
              const events = await narrativeStore.listEvents(narrativeId, { limit: 5000 });
              digest.standardVersions = extractStandards({ narrative, events }).map((s) => `${s.id}@${s.effectiveVersion}`);
            }
          } catch { /* optional enrichment */ }
        }
      } else if (narrativeId) {
        if (!narrativeStore) {
          narrativeStore = createWorkNarrativeStore({ url, env });
          ownsNarrative = true;
        }
        const narrative = await narrativeStore.getNarrative(narrativeId);
        if (!narrative) throw Object.assign(new Error(`叙事不存在：${narrativeId}`), { code: "COLLAB_MEMORY_NOT_FOUND" });
        const events = await narrativeStore.listEvents(narrativeId, { limit: 5000 });
        const standards = extractStandards({ narrative, events }).map((s) => `${s.id}@${s.effectiveVersion}`);
        const to = parseTimeFlag(flags.to) ?? Date.now();
        const from = parseTimeFlag(flags.from);
        const base = buildNarrativeDigest({
          narrative,
          events,
          kind: String(flags.kind ?? "digest").trim() || "digest",
          from,
          to,
          now: to,
          maxEvents: parseLimit(flags["max-events"] ?? flags.maxEvents, 40, 200),
        });
        digest = {
          ...base,
          narrativeId: base.narrativeId ?? narrativeId,
          tenantId,
          ...(standards.length ? { standardVersions: standards } : {}),
        };
      } else {
        throw Object.assign(new Error("需要 --digest-file <digest.json> 或 --narrative-id <id>"), { code: "COLLAB_MEMORY_INVALID" });
      }
      const targets = parseTargetsFlag(flags.targets) ?? undefined;
      const result = await writebackDigest({ store, digest, tenantId, actor: actor.id, targets, adapters, now: Date.now() });
      log(JSON.stringify({ ok: true, command: "writeback", writebackOk: result.ok, ...result }));
      return 0;
    }

    if (cmd === "retry") {
      const digestId = String(positional[1] ?? flags["digest-id"] ?? flags.digestId ?? "").trim();
      if (!digestId) throw Object.assign(new Error("缺少 digestId"), { code: "COLLAB_MEMORY_INVALID" });
      const targets = parseTargetsFlag(flags.targets);
      const result = await retryWritebackFromStore({ store, tenantId, digestId, targets, actor: actor.id, adapters, now: Date.now() });
      log(JSON.stringify({ ok: true, command: "retry", writebackOk: result.ok, ...result }));
      return 0;
    }

    if (cmd === "search") {
      const q = String(flags.q ?? flags.query ?? positional.slice(1).join(" ") ?? "").trim() || null;
      const narrativeId = String(flags["narrative-id"] ?? flags.narrativeId ?? "").trim() || null;
      const targets = parseTargetsFlag(flags.target);
      const limit = parseLimit(flags.limit, 5, 20);
      const retrieval = await retrieveMemoryKnowledge({
        store,
        tenantId,
        narrativeId,
        actor: actor.id,
        profileId: flags["profile-id"] ?? flags.profileId ?? null,
        profileVersion: flags["profile-version"] ?? flags.profileVersion ?? null,
        query: q,
        targets,
        includeSuperseded: Boolean(flags["include-superseded"]),
        limit,
        adapters,
        log: true,
      });
      log(JSON.stringify({ ok: true, command: "search", tenantId, narrativeId, ...retrieval }));
      return 0;
    }

    if (cmd === "list") {
      const jobs = await store.listJobs({
        tenantId,
        digestId: flags["digest-id"] ?? flags.digestId ?? null,
        narrativeId: flags["narrative-id"] ?? flags.narrativeId ?? null,
        target: flags.target ?? null,
        status: flags.status ?? null,
        limit: parseLimit(flags.limit, 100, 500),
      });
      log(JSON.stringify({ ok: true, command: "list", tenantId, total: jobs.length, jobs }));
      return 0;
    }

    if (cmd === "retrievals") {
      const items = await store.listRetrievals({
        tenantId,
        narrativeId: flags["narrative-id"] ?? flags.narrativeId ?? null,
        limit: parseLimit(flags.limit, 100, 500),
      });
      log(JSON.stringify({ ok: true, command: "retrievals", tenantId, total: items.length, retrievals: items }));
      return 0;
    }

    if (cmd === "stats") {
      const stats = await store.memoryStats({ tenantId });
      log(JSON.stringify({ ok: true, command: "stats", ...stats }));
      return 0;
    }
    return 2;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "COLLAB_MEMORY_NOT_FOUND" ? 1 : err?.code === "COLLAB_MEMORY_INVALID" ? 2 : 1;
  } finally {
    if (ownsStore) { try { await store?.close?.(); } catch { /* best-effort */ } }
    if (ownsNarrative) { try { await narrativeStore?.close?.(); } catch { /* best-effort */ } }
  }
}