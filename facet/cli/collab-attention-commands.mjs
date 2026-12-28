// ── facet attention: unified approval/decision queue CLI (collab-attention/1) ─
//
//   facet attention list [--status pending|approved|rejected|cancelled|all]
//                        [--kind <kind>] [--q <text>] [--limit N] [--actor <id>]
//                        [--collaboration-owners a,b] [--url <pg-url>]
//   facet attention scan [--actor <id>] [--url <pg-url>] [--no-topic]
//   facet attention metrics [--actor <id>] [--url <pg-url>]
//   facet attention create --title <text> [--summary <text>] [--owner <id>]
//                          [--priority low|normal|high|urgent] [--item-id <id>]
//                          [--actor <id>] [--url <pg-url>] [--no-topic]
//   facet attention approve --id <itemId> --actor <id> [--reason <text>] [--url <pg-url>]
//   facet attention reject  --id <itemId> --actor <id> [--reason <text>] [--url <pg-url>]
//   facet attention assign  --id <itemId> --actor <id> --assignee <id> [--reason <text>] [--url <pg-url>]
//
// Output is one JSON object per line. PG-only shared 5432 (facet database by
// default). The CLI goes through the same store + action orchestrator as HTTP.

import { createCollabAttentionStore } from "../../lib/collab-attention-store.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { createGoalLoopStore } from "../../lib/goal-loop-store.js";
import { createCollabStandardsStore } from "../../lib/collab-standards-store.js";
import { createAgentMessageStore, openAgentMessageDb } from "../../lib/agent-message-store.js";
import { createNarrativeTopicSink } from "../../lib/work-narrative-topic.js";
import { listChanges } from "../../lib/tide-change-store.js";
import {
  ATTENTION_KINDS,
  ATTENTION_STATUSES,
  collaborationOwnersFromEnv,
  parseCollaborationOwners,
  resolveAttentionPermission,
  resolveAttentionProfile,
  sortAttentionItems,
  attentionOverdue,
} from "../../lib/collab-attention.js";
import { collectAttentionSources } from "../../lib/collab-attention-sources.js";
import { createAdmResourcePlanStore } from "../../lib/adm-resource-plan.js";
import {
  createManualAttentionItem,
  decideAttentionItem,
  scanAttentionEscalations,
} from "../../lib/collab-attention-actions.js";

export const ATTENTION_USAGE = [
  "usage: facet attention <list|scan|metrics|create|approve|reject|assign> [options]",
  "",
  "  list [--status pending|approved|rejected|cancelled|all] [--kind <kind>] [--q <text>] [--limit N]",
  "       [--actor <id>] [--collaboration-owners a,b]",
  "  scan [--no-topic]",
  "  metrics",
  "  create --title <text> [--summary <text>] [--owner <id>] [--priority low|normal|high|urgent]",
  "         [--item-id <id>] [--actor <id>] [--no-topic]",
  "  approve --id <itemId> --actor <id> [--reason <text>]",
  "  reject  --id <itemId> --actor <id> [--reason <text>]",
  "  assign  --id <itemId> --actor <id> --assignee <id> [--reason <text>]",
  "",
  "common options: --collaboration-owners <a,b>  --url <postgres-url>  --root <dir>  --no-topic",
  "kinds: " + ATTENTION_KINDS.join("/"),
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help", "no-topic", "no-narrative"]);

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

function parseIntFlag(raw, name, { min = 1, max = 1000, fallback } = {}) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`--${name} 必须是 ${min}..${max} 的整数`), { code: "USAGE" });
  }
  return n;
}

function formatError(err) {
  return {
    ok: false,
    error: {
      code: err?.code ?? "COLLAB_ATTENTION_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function actorFlags(flags, fallback = "owner@local") {
  const id = String(flags.actor ?? fallback).trim();
  return { id, email: /@/.test(id) ? id : null };
}

function ownersFlags(flags) {
  if (flags["collaboration-owners"] !== undefined) {
    return parseCollaborationOwners(flags["collaboration-owners"]);
  }
  return collaborationOwnersFromEnv(process.env);
}

function makeAgentMessageStore(env) {
  const { db } = openAgentMessageDb({ env });
  return createAgentMessageStore(db);
}

function tryMakeTopicSink(flags, now) {
  if (flags["no-topic"]) return null;
  try {
    return createNarrativeTopicSink({ env: process.env, now });
  } catch {
    return null;
  }
}

export async function attentionMain(argv = [], deps = {}) {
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
    log(ATTENTION_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["list", "scan", "sync", "metrics", "create", "approve", "reject", "assign"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }

  const url = flags.url ?? null;
  const env = process.env;
  const ts = deps.now ? Number(deps.now) : Date.now();
  const owners = ownersFlags(flags);
  let attentionStore = deps.store ?? null;
  let narrativeStore = deps.narrativeStore ?? null;
  let goalStore = null;
  let standardsStore = null;
  let agentMessageStore = null;
  let sink = null;
  let ownsAttention = false;
  let ownsNarrative = false;
  const closeOwned = async () => {
    try { await sink?.close?.(); } catch { /* best-effort */ }
    if (ownsAttention) { try { await attentionStore?.close?.(); } catch { /* best-effort */ } }
    if (ownsNarrative) { try { await narrativeStore?.close?.(); } catch { /* best-effort */ } }
    try { await goalStore?.close?.(); } catch { /* best-effort */ }
    try { await standardsStore?.close?.(); } catch { /* best-effort */ }
  };

  try {
    if (!attentionStore) {
      attentionStore = createCollabAttentionStore({ url, env });
      ownsAttention = true;
    }
    if (!narrativeStore && !flags["no-narrative"]) {
      narrativeStore = createWorkNarrativeStore({ url, env });
      ownsNarrative = true;
    }
    const profile = resolveAttentionProfile({ env });
    sink = tryMakeTopicSink(flags, ts);

    if (cmd === "list") {
      const rawStatus = flags.status === undefined || flags.status === "" || flags.status === "all" ? null : String(flags.status);
      if (rawStatus && !ATTENTION_STATUSES.includes(rawStatus)) {
        throw Object.assign(new Error(`--status 非法：${rawStatus}`), { code: "USAGE" });
      }
      const kind = flags.kind && flags.kind !== "all" ? String(flags.kind) : null;
      if (kind && !ATTENTION_KINDS.includes(kind)) {
        throw Object.assign(new Error(`--kind 非法：${kind}`), { code: "USAGE" });
      }
      const rows = await attentionStore.listItems({
        status: rawStatus ?? "pending",
        kind,
        q: flags.q ?? null,
        limit: 500,
      });
      const sorted = sortAttentionItems(rows, ts);
      const actor = actorFlags(flags);
      const limit = parseIntFlag(flags.limit, "limit", { min: 1, max: 500, fallback: 100 });
      const items = sorted.slice(0, limit).map((item) => {
        const permission = resolveAttentionPermission({ item, actor, policies: [], collaborationOwners: owners });
        const { overdue, overdueMs } = attentionOverdue(item, ts);
        return {
          ...item,
          owner: item.effectiveOwner ?? item.owner ?? null,
          sourceOwner: item.owner ?? null,
          waitedSince: item.createdAt,
          waitedMs: Math.max(0, ts - Number(item.createdAt ?? ts)),
          deadline: item.deadlineAt ?? null,
          overdue,
          overdueMs,
          permission,
          actionable: permission.actionable,
        };
      });
      log(JSON.stringify({
        ok: true,
        schema: "collab-attention-api/1",
        now: ts,
        actor: actor.id,
        status: rawStatus ?? "pending",
        kind,
        count: items.length,
        counts: {
          total: items.length,
          actionable: items.filter((it) => it.actionable).length,
          readOnly: items.filter((it) => !it.actionable).length,
          overdue: items.filter((it) => it.overdue).length,
        },
        items,
      }));
      return 0;
    }

    if (cmd === "metrics") {
      const metrics = await attentionStore.getMetrics({ now: ts, profile });
      log(JSON.stringify({
        ok: true,
        schema: "collab-attention-api/1",
        now: ts,
        profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, profileFallback: profile.profileFallback },
        metrics,
      }));
      return 0;
    }

    if (cmd === "scan" || cmd === "sync") {
      goalStore = createGoalLoopStore({ url, env });
      standardsStore = createCollabStandardsStore({ url, env });
      try { agentMessageStore = makeAgentMessageStore(env); } catch { agentMessageStore = null; }
      const collected = await collectAttentionSources({
        goalStore,
        changes: () => listChanges({ phases: ["landing"] }),
        standardsStore,
        agentMessageStore,
        admPlanStore: createAdmResourcePlanStore({ root: flags.root ? String(flags.root) : null, env, home: deps.home ?? null }),
        now: ts,
      });
      const sync = await attentionStore.syncDerivedItems({ items: collected.items, profile, now: ts });
      const escalations = await scanAttentionEscalations({ store: attentionStore, narrativeStore, topicSink: sink, profile, now: ts });
      const metrics = await attentionStore.getMetrics({ now: ts, profile });
      log(JSON.stringify({
        ok: true,
        schema: "collab-attention-api/1",
        now: ts,
        profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, profileFallback: profile.profileFallback },
        sources: collected.sources,
        sourceErrors: collected.errors,
        sync,
        escalations,
        metrics,
      }));
      return 0;
    }

    if (cmd === "create") {
      const title = String(flags.title ?? positional[1] ?? "").trim();
      if (!title) throw Object.assign(new Error("缺少 --title <text>"), { code: "USAGE" });
      const actor = actorFlags(flags);
      const created = await createManualAttentionItem({
        store: attentionStore,
        narrativeStore,
        topicSink: sink,
        actor,
        profile,
        now: ts,
        item: {
          itemId: flags["item-id"] ?? null,
          title,
          summary: flags.summary ?? "",
          owner: flags.owner ?? null,
          priority: flags.priority ?? "normal",
        },
      });
      const permission = resolveAttentionPermission({ item: created.item, actor, policies: [], collaborationOwners: owners });
      log(JSON.stringify({
        ok: true,
        schema: "collab-attention-api/1",
        now: ts,
        ...created,
        item: { ...created.item, owner: created.item.effectiveOwner ?? created.item.owner ?? null, permission, actionable: permission.actionable },
      }));
      return 0;
    }

    // approve | reject | assign
    const itemId = String(flags.id ?? positional[1] ?? "").trim();
    if (!itemId) throw Object.assign(new Error("缺少 --id <itemId>"), { code: "USAGE" });
    const actor = actorFlags(flags);
    if (!flags.actor) throw Object.assign(new Error("缺少 --actor <id>"), { code: "USAGE" });
    const assignee = cmd === "assign" ? String(flags.assignee ?? "").trim() : null;
    if (cmd === "assign" && !assignee) throw Object.assign(new Error("缺少 --assignee <id>"), { code: "USAGE" });
    const existing = await attentionStore.getItem(itemId);
    if (!existing) {
      throw Object.assign(new Error(`attention item 不存在：${itemId}`), { code: "COLLAB_ATTENTION_NOT_FOUND" });
    }
    if (cmd === "assign" || existing.kind === "standard_revision") standardsStore = createCollabStandardsStore({ url, env });
    if (existing.kind === "goal_decision") goalStore = createGoalLoopStore({ url, env });
    const admPlanStore = existing.kind === "adm.resource_plan"
      ? createAdmResourcePlanStore({ root: flags.root ? String(flags.root) : null, env, home: deps.home ?? null })
      : null;
    if (existing.kind === "fleet_escalation") {
      try { agentMessageStore = makeAgentMessageStore(env); } catch { agentMessageStore = null; }
    }
    if (cmd !== "assign") {
      try { agentMessageStore = agentMessageStore ?? makeAgentMessageStore(env); } catch { agentMessageStore = null; }
    }
    const result = await decideAttentionItem({
      store: attentionStore,
      narrativeStore,
      topicSink: sink,
      agentMessageStore,
      standardsStore,
      goalStore,
      admPlanStore,
      itemId,
      action: cmd,
      actor,
      reason: flags.reason ?? null,
      assignee,
      policies: [],
      collaborationOwners: owners,
      now: ts,
    });
    const permission = resolveAttentionPermission({ item: result.item, actor, policies: [], collaborationOwners: owners });
    log(JSON.stringify({
      ok: true,
      schema: "collab-attention-api/1",
      now: ts,
      ...result,
      item: { ...result.item, owner: result.item.effectiveOwner ?? result.item.owner ?? null, permission, actionable: permission.actionable },
    }));
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    await closeOwned();
  }
}
