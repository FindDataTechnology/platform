// ── facet narrative: continuous-work narrative CLI (work-narrative/1) ───────
//
//   facet narrative list [--kind <k>] [--status <s>] [--space <s>] [--q <text>]
//                        [--unread] [--limit N] [--reader <email>]
//   facet narrative show --id <narrativeId> [--reader <email>]
//   facet narrative sync [--goal <id>] [--goal-space <s>] [--change <id,id>]
//                        [--change-limit N] [--include-archived-changes] [--repo <dir>]
//                        [--work-url <pg-url>] [--work-space <s>] [--work-limit N]
//                        [--fleet-dir <dir>] [--fleet-limit N]
//                        [--no-goals] [--no-changes] [--no-work] [--no-fleet] [--no-topics]
//   facet narrative read --id <narrativeId> [--seq N] [--reader <email>]
//   facet narrative digest [--id <narrativeId>] [--kind milestone|weekly|digest]
//                          [--since 7d] [--all]
//   facet narrative export --id <narrativeId>
//   facet narrative export [--since 7d] [--kind weekly] [--out <file>]
//
// Output is one JSON object per line. PG is required (shared 5432 instance,
// database `facet`; FACET_NARRATIVE_DATABASE_URL overrides).

import fs from "node:fs";
import path from "node:path";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { createCollabStandardsStore } from "../../lib/collab-standards-store.js";
import { syncWorkNarratives } from "../../lib/work-narrative-projectors.js";
import { runProjectionTick } from "../../lib/work-narrative-projection-runner.js";
import { loadNarrativeContext } from "../../lib/work-narrative-context.js";
import { recordContextPackAccessSafe } from "../../lib/collab-context-access.js";
import {
  NARRATIVE_DIGEST_KINDS,
  WorkNarrativeError,
  buildNarrativeDigest,
  renderNarrativeMarkdown,
} from "../../lib/work-narrative.js";

export const NARRATIVE_USAGE = [
  "usage: facet narrative <list|show|sync|read|digest|export|context|projection> [options]",
  "",
  "  list [--kind goal|change|work|fleet_duty|standard] [--status ...] [--space <s>] [--q <text>] [--unread] [--limit N]",
  "  show --id <narrativeId>",
  "  sync [--goal <id>] [--change <id,id>] [--repo <dir>] [--work-url <pg-url>]",
  "       [--fleet-dir <dir>] [--no-topics] [--no-goals] [--no-changes] [--no-work] [--no-fleet]",
  "  read --id <narrativeId> [--seq N]",
  "  digest [--id <narrativeId>] [--kind milestone|weekly|digest] [--since 7d]",
  "  export --id <narrativeId> | export [--since 7d] [--kind weekly] [--out <file>]",
  "  context --id <narrativeId> [--role worker|reviewer|operator|agent] [--harness <name>]",
  "          [--token-budget N] [--profile-id <id>] [--profile-version <v>] [--tenant-id <tenant>] [--format json|md]",
  "  projection [--limit N]",
  "",
  "common options: --url <postgres-url>  覆盖叙事 PG（默认 FACET_NARRATIVE_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）",
  "                --reader <email>      读游标身份（默认 FACET_NARRATIVE_READER 或 owner@local）",
].join("\n");

const BOOLEAN_FLAGS = new Set([
  "json", "help", "unread", "all", "include-archived-changes",
  "no-goals", "no-changes", "no-work", "no-fleet", "no-topics",
]);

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

function parseIntFlag(raw, name, { min = 0, max = 500, fallback } = {}) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`--${name} 必须是 ${min}..${max} 的整数`), { code: "USAGE" });
  }
  return n;
}

function parseSinceMs(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = String(raw).trim();
  const m = s.match(/^(\d+)\s*([mhd])$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    return Date.now() - n * (unit === "d" ? 86400_000 : unit === "h" ? 3600_000 : 60_000);
  }
  const n = Number(s);
  if (Number.isFinite(n)) return n > 1e12 ? Math.trunc(n) : Date.now() - n * 1000;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function commaList(raw) {
  if (raw === undefined) return null;
  const list = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}

function formatError(err) {
  return {
    ok: false,
    error: {
      code: err?.code ?? "WORK_NARRATIVE_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function readerOf(flags) {
  return String(flags.reader || process.env.FACET_NARRATIVE_READER || "owner@local").trim();
}

function outputJson(value, log) {
  log(JSON.stringify(value));
}

export async function narrativeMain(argv = [], deps = {}) {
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
    log(NARRATIVE_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["list", "show", "sync", "read", "digest", "export", "context", "projection"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }

  let store = deps.store ?? null;
  let ownsStore = false;
  try {
    if (!store) {
      store = createWorkNarrativeStore({ url: flags.url ?? null, env: process.env });
      ownsStore = true;
    }
    const reader = readerOf(flags);
    let result;
    if (cmd === "list") {
      const narratives = await store.listNarratives({
        kind: flags.kind ?? null,
        status: flags.status ?? null,
        space: flags.space ?? null,
        q: flags.q ?? null,
        unreadOnly: Boolean(flags.unread),
        reader,
        limit: parseIntFlag(flags.limit, "limit", { min: 1, max: 500, fallback: 100 }),
      });
      const facets = await store.narrativeFacets({ reader });
      result = { count: narratives.length, facets, narratives };
    } else if (cmd === "show") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 --id <narrativeId>"), { code: "USAGE" });
      const narrative = await store.getNarrative(id, { reader });
      if (!narrative) throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${id}`, { narrativeId: id });
      const events = await store.listEvents(id, { limit: 1000 });
      const digests = await store.listDigests(id, { limit: 20 });
      result = { narrative, events, digests, readInfo: { lastSeq: narrative.lastSeq, lastReadSeq: narrative.lastReadSeq, unreadCount: narrative.unreadCount } };
    } else if (cmd === "sync") {
      const effectiveTopics = flags["no-topics"] ? false : true;
      const tick = await runProjectionTick({
        store,
        trigger: "manual",
        syncFn: syncWorkNarratives,
        env: process.env,
        now: () => Date.now(),
        syncOptions: {
          goals: !flags["no-goals"],
          changes: !flags["no-changes"],
          work: !flags["no-work"],
          fleet: !flags["no-fleet"],
          topics: effectiveTopics,
          goalId: flags.goal ?? null,
          goalSpace: flags["goal-space"] ?? null,
          changeIds: commaList(flags.change),
          changePhases: commaList(flags["change-phases"]),
          includeArchivedChanges: Boolean(flags["include-archived-changes"]),
          changeLimit: parseIntFlag(flags["change-limit"], "change-limit", { min: 0, max: 500, fallback: 50 }),
          repoRoot: path.resolve(flags.repo ?? process.cwd()),
          workUrl: flags["work-url"] ?? null,
          workSpace: flags["work-space"] ?? null,
          workLimit: parseIntFlag(flags["work-limit"], "work-limit", { min: 0, max: 500, fallback: 50 }),
          fleetDir: flags["fleet-dir"] ?? null,
          fleetLimit: parseIntFlag(flags["fleet-limit"], "fleet-limit", { min: 0, max: 500, fallback: 40 }),
        },
      });
      if (!tick.sync && tick.ok === false) {
        throw new WorkNarrativeError("WORK_NARRATIVE_PROJECTION_FAILED", tick.lastError || "projection failed");
      }
      result = {
        sync: tick.sync,
        projection: {
          runId: tick.runId ?? null,
          status: tick.status ?? null,
          ok: tick.ok ?? null,
          startedAt: tick.startedAt ?? null,
          finishedAt: tick.finishedAt ?? null,
          durationMs: tick.durationMs ?? null,
          lagMs: tick.lagMs ?? null,
          errorCount: tick.errorCount ?? 0,
          lastError: tick.lastError ?? null,
          retryCount: tick.retryCount ?? 0,
          nextRetryAt: tick.nextRetryAt ?? null,
        },
      };
    } else if (cmd === "context") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 --id <narrativeId>"), { code: "USAGE" });
      const budgetRaw = flags["token-budget"] ?? flags.tokenBudget;
      let tokenBudget;
      if (budgetRaw !== undefined) {
        const n = Number(budgetRaw);
        if (!Number.isInteger(n) || n < 1 || n > 12000) {
          throw Object.assign(new Error("--token-budget 必须是 1..12000 的整数"), { code: "USAGE" });
        }
        tokenBudget = n;
      }
      let standardsStore = null;
      try {
        standardsStore = deps.standardsStore ?? createCollabStandardsStore({ url: flags.url ?? null, env: process.env });
      } catch {
        standardsStore = null;
      }
      let upload;
      try {
        upload = await loadNarrativeContext({
          store,
          standardsStore,
          narrativeId: id,
          role: flags.role ?? null,
          harness: flags.harness ?? null,
          tokenBudget,
          profileId: flags["profile-id"] ?? null,
          profileVersion: flags["profile-version"] ?? null,
          tenantId: flags["tenant-id"] ?? null,
        });
      } finally {
        try {
          if (standardsStore && standardsStore !== deps.standardsStore) await standardsStore.close?.();
        } catch { /* best-effort close */ }
      }
      const format = String(flags.format ?? "json").toLowerCase();
      try {
        await recordContextPackAccessSafe(
          {
            pack: upload.pack,
            format: format === "md" || format === "markdown" ? "markdown" : format,
            source: "cli",
            actor: flags.actor ?? null,
            sessionId: flags["session-id"] ?? flags.sessionId ?? null,
            taskId: flags["task-id"] ?? flags.taskId ?? null,
            role: flags.role ?? null,
            harness: flags.harness ?? null,
            profileId: flags["profile-id"] ?? null,
            profileVersion: flags["profile-version"] ?? null,
            tenantId: flags["tenant-id"] ?? null,
          },
          { store: deps.contextAccessStore ?? null, env: process.env },
        );
      } catch {
        /* access log is best-effort and never blocks context output */
      }
      if (format === "md" || format === "markdown") {
        log(upload.markdown);
        return 0;
      }
      if (format !== "json") {
        throw Object.assign(new Error("--format 必须是 json|md"), { code: "USAGE" });
      }
      result = { context: upload.pack, markdown: upload.markdown };
    } else if (cmd === "projection") {
      const limit = parseIntFlag(flags.limit, "limit", { min: 1, max: 50, fallback: 10 });
      if (typeof store.getProjectionStatus !== "function") {
        result = { count: 0, status: { status: "never" }, runs: [] };
      } else {
        const payload = await store.getProjectionStatus({ limit });
        result = { status: payload.state, count: payload.runs.length, runs: payload.runs };
      }
    } else if (cmd === "read") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 --id <narrativeId>"), { code: "USAGE" });
      const seq = flags.seq === undefined ? null : Number(flags.seq);
      const readInfo = await store.markRead(reader, id, seq, Date.now());
      result = { narrativeId: id, reader, readInfo };
    } else if (cmd === "digest") {
      const kind = flags.kind === undefined ? "milestone" : String(flags.kind).trim();
      if (!NARRATIVE_DIGEST_KINDS.includes(kind)) {
        throw Object.assign(new Error(`--kind 必须是 ${NARRATIVE_DIGEST_KINDS.join("|")}`), { code: "USAGE" });
      }
      const from = parseSinceMs(flags.since ?? null);
      const to = Date.now();
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (id) {
        const digest = await store.createDigest(id, { kind, from, to, now: to, maxEvents: 40 });
        result = { count: 1, digests: [digest] };
      } else {
        const narratives = await store.listNarratives({ limit: 500 });
        const digests = [];
        for (const n of narratives) {
          const events = await store.listEvents(n.narrativeId, { limit: 2000 });
          const inWindow = events.filter((e) => (from === null || Number(e.occurredAt) >= from) && Number(e.occurredAt) <= to);
          if (!inWindow.length) continue;
          const digest = await store.createDigest(n.narrativeId, { kind, from, to, events, now: to, maxEvents: 40 });
          digests.push(digest);
        }
        result = { count: digests.length, digests };
      }
    } else if (cmd === "export") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      const to = Date.now();
      if (id) {
        const n = await store.getNarrative(id, { reader });
        if (!n) throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${id}`, { narrativeId: id });
        const events = await store.listEvents(id, { limit: 2000 });
        const digests = await store.listDigests(id, { limit: 20 });
        const markdown = renderNarrativeMarkdown({
          narrative: n,
          events,
          digests,
          readInfo: { lastSeq: n.lastSeq, lastReadSeq: n.lastReadSeq, unreadCount: n.unreadCount },
          now: to,
        });
        if (flags.out) {
          const out = path.resolve(flags.out);
          fs.writeFileSync(out, markdown);
          result = { out, length: markdown.length };
        } else {
          result = { markdown };
        }
      } else {
        const kind = flags.kind === "milestone" || flags.kind === "digest" ? flags.kind : "weekly";
        const from = parseSinceMs(flags.since ?? null);
        const lines = [
          `# 持续工作${kind === "weekly" ? "周报" : kind === "digest" ? "摘要" : "里程碑"}汇总`,
          "",
          `> 生成时间：${new Date(to).toISOString()} · 窗口：${from ? new Date(from).toISOString() : "全部"} → ${new Date(to).toISOString()}`,
          "",
        ];
        let count = 0;
        const narratives = await store.listNarratives({ limit: 500 });
        for (const n of narratives) {
          const events = await store.listEvents(n.narrativeId, { limit: 2000 });
          const digest = buildNarrativeDigest({ narrative: n, events, kind, from, to, now: to, maxEvents: 40 });
          if (!digest.eventCount) continue;
          count += 1;
          lines.push(digest.text.trim(), "", "---", "");
        }
        if (!count) lines.push("_窗口内没有可汇总的叙事事件。_", "");
        const markdown = `${lines.join("\n").trimEnd()}\n`;
        if (flags.out) {
          const out = path.resolve(flags.out);
          fs.writeFileSync(out, markdown);
          result = { out, length: markdown.length, count };
        } else {
          result = { markdown, count };
        }
      }
    }
    outputJson({ ok: true, ...result }, log);
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    if (ownsStore && store) {
      try {
        await store.close?.();
      } catch { /* best-effort close */ }
    }
  }
}