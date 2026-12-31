// ── Work Narrative → Zhiyu long-lived topic sink ────────────────────────────
//
// One continuous work object = one narrative = one long-lived Zhiyu topic
// (room_kind='topic'). This module never creates a second message ledger: it
// writes through the existing gateway/zhiyu/store.js message records and uses
// `clientMsgId = eventId` so re-syncs are idempotent. Obligations/decisions
// still belong to agent_messages; the topic only references evidence/refs.

import { pgUrl } from "./tide-pg-url.js";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";
import { WorkNarrativeError } from "./work-narrative.js";

const NARRATIVE_AGENT_REF = "agent:facet-narrative";
const NARRATIVE_AGENT_DISPLAY = "Facet 叙事";
const MAX_CONTENT = 3600;

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function truncate(text, max) {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function resolveNarrativeTopicPgConfig({ env = process.env } = {}) {
  const explicit = env?.FACET_NARRATIVE_ZHIYU_PG_URL || env?.ZHIYU_DATABASE_URL || env?.ZHIYU_PG_URI || env?.ZHIYU_PG_URL || null;
  const schema = String(env?.FACET_NARRATIVE_ZHIYU_SCHEMA || env?.ZHIYU_PG_SCHEMA || "zhiyu").trim();
  if (nonEmptyString(explicit)) return { pgUrl: explicit.trim(), schema };
  let base = null;
  try {
    base = pgUrl(env);
  } catch {
    base = null;
  }
  if (!base) return null;
  try {
    const u = new URL(base);
    u.pathname = "/zhiyu";
    return { pgUrl: u.toString(), schema };
  } catch {
    return null;
  }
}

function topicRefsFor(narrative) {
  const metaRefs = Array.isArray(narrative?.metadata?.refs) ? narrative.metadata.refs : [];
  const out = [];
  const push = (r) => {
    const s = String(r ?? "").trim();
    if (s && !out.includes(s)) out.push(s);
  };
  push(`narrative:${narrative.narrativeId}`);
  push(`kind:${narrative.kind}`);
  push(`subject:${narrative.subjectId}`);
  for (const r of metaRefs) push(r);
  return out.slice(0, 20);
}

function topicTagsFor(narrative) {
  const metaTags = Array.isArray(narrative?.metadata?.tags) ? narrative.metadata.tags : [];
  const out = [];
  const push = (t) => {
    const s = String(t ?? "").trim();
    if (s && !out.includes(s)) out.push(s);
  };
  push("work-narrative");
  push(narrative.kind);
  push(narrative.status);
  for (const t of metaTags) push(t);
  return out.map((t) => t.slice(0, 32)).slice(0, 12);
}

function topicStatusFor(narrative) {
  if (narrative.status === "completed" || narrative.status === "archived") return "resolved";
  return "open";
}

function formatEventContent(event) {
  const lines = [`【${event.title}】`];
  if (event.body) lines.push("", event.body);
  const evidence = Array.isArray(event.evidence) ? event.evidence.slice(0, 6) : [];
  if (evidence.length) {
    lines.push("", "证据：");
    for (const e of evidence) {
      const label = e?.label || e?.kind || "证据";
      const value = e?.value ?? e?.command ?? "";
      lines.push(`- ${label}：${value}${e?.outputTail ? `（${e.outputTail}）` : ""}`);
    }
  }
  const refs = Array.isArray(event.refs) ? event.refs : [];
  if (refs.length) lines.push("", `引用：${refs.slice(0, 10).join(" ")}`);
  if (event.source) lines.push("", `来源：${event.source}${event.sourceRef ? ` · ${event.sourceRef}` : ""} · 事件 ${event.eventId}`);
  if (event.meta?.sourceVersion || event.meta?.fingerprint) {
    lines.push("", `来源版本：${event.meta.sourceVersion || "—"} · 指纹：${event.meta.fingerprint || "—"}`);
  }
  return truncate(lines.join("\n"), MAX_CONTENT);
}

export function createNarrativeTopicSink({ env = process.env, zhiyuStore = null, ownerEmail = null, now = () => Date.now() } = {}) {
  const ownStore = !zhiyuStore;
  let store = zhiyuStore;
  if (!store) {
    if (env?.NODE_TEST_CONTEXT && !env?.ZHIYU_DATABASE_URL && !env?.ZHIYU_PG_URI && !env?.ZHIYU_PG_URL) {
      // Test runtime: stay in a throwaway schema on zhiyu_test, never live.
      store = createZhiyuStore({ file: env?.FACET_NARRATIVE_TOPIC_FILE || "work-narrative-topic", env });
    } else {
      const cfg = resolveNarrativeTopicPgConfig({ env });
      if (!cfg?.pgUrl) {
        throw new WorkNarrativeError(
          "WORK_NARRATIVE_TOPIC_PG_REQUIRED",
          "智语话题需要 PostgreSQL：请设置 ZHIYU_DATABASE_URL，或配置 TIDE_PG_* 以便派生 zhiyu 库",
        );
      }
      store = createZhiyuStore({ pgUrl: cfg.pgUrl, schema: cfg.schema, env });
    }
  }
  const owner = String(ownerEmail || env?.FACET_NARRATIVE_OWNER_EMAIL || "owner@local").trim().toLowerCase();
  const memberCache = new Map();

  function ensureMembers(roomId) {
    if (memberCache.has(roomId)) return memberCache.get(roomId);
    const ownerMember = store.memberEnsure({
      roomId,
      kind: "user",
      ref: owner,
      display: owner,
      invitedBy: owner,
    });
    const agentMember = store.memberEnsure({
      roomId,
      kind: "agent",
      ref: NARRATIVE_AGENT_REF,
      display: NARRATIVE_AGENT_DISPLAY,
      invitedBy: owner,
    });
    const pair = { ownerMember, agentMember };
    memberCache.set(roomId, pair);
    return pair;
  }

  function findTopicByNarrative(narrative) {
    if (nonEmptyString(narrative.topicRoomId)) {
      const byId = store.roomGet(narrative.topicRoomId);
      if (byId && byId.kind === "topic") return byId;
    }
    const ref = `narrative:${narrative.narrativeId}`;
    let rooms = [];
    try {
      rooms = store.roomListFor(owner) ?? [];
    } catch {
      rooms = [];
    }
    return rooms.find((r) => r.kind === "topic" && Array.isArray(r.refs) && r.refs.includes(ref)) ?? null;
  }

  function ensureTopic(narrative) {
    const refs = topicRefsFor(narrative);
    const tags = topicTagsFor(narrative);
    const status = topicStatusFor(narrative);
    let room = findTopicByNarrative(narrative);
    let created = false;
    if (!room) {
      room = store.roomCreate({
        title: narrative.title,
        ownerEmail: owner,
        idleMinutes: 0, // long-lived: never auto-close on idle
        kind: "topic",
        topicStatus: status,
        tags,
        refs,
      });
      const ownerMember = store.memberEnsure({
        roomId: room.id,
        kind: "user",
        ref: owner,
        display: owner,
        invitedBy: owner,
      });
      const agentMember = store.memberEnsure({
        roomId: room.id,
        kind: "agent",
        ref: NARRATIVE_AGENT_REF,
        display: NARRATIVE_AGENT_DISPLAY,
        invitedBy: owner,
      });
      memberCache.set(room.id, { ownerMember, agentMember });
      store.messageAppend({
        roomId: room.id,
        kind: "system",
        content: "",
        meta: {
          event: "topic_created",
          by: owner,
          status,
          tags,
          refs,
          narrativeId: narrative.narrativeId,
          source: "work-narrative",
        },
      });
      created = true;
    } else {
      ensureMembers(room.id);
      room = store.topicPatch(room.id, {
        title: narrative.title,
        status,
        tags,
        refs,
      }) ?? room;
    }
    return { room, created };
  }

  function appendEvent(narrative, event) {
    const { room } = ensureTopic(narrative);
    const { agentMember } = ensureMembers(room.id);
    const res = store.messageAppend({
      roomId: room.id,
      kind: "agent",
      senderMemberId: agentMember.id,
      fromAgent: 1,
      content: formatEventContent(event),
      clientMsgId: event.eventId,
      createdAt: Number(event.occurredAt) || now(),
      meta: {
        narrativeId: narrative.narrativeId,
        eventId: event.eventId,
        eventKind: event.kind,
        severity: event.severity,
        title: event.title,
        source: event.source ?? null,
        sourceRef: event.sourceRef ?? null,
        refs: Array.isArray(event.refs) ? event.refs : [],
        evidence: Array.isArray(event.evidence) ? event.evidence : [],
        occurredAt: event.occurredAt,
        sourceVersion: event.meta?.sourceVersion ?? null,
        fingerprint: event.meta?.fingerprint ?? null,
      },
    });
    return { roomId: room.id, topicSeq: Number(res?.seq ?? 0), duplicate: Boolean(res?.duplicate) };
  }

  async function close() {
    if (ownStore) {
      try {
        store.close?.();
      } catch { /* best-effort */ }
    }
  }

  return { ensureTopic, appendEvent, close, ownerEmail: owner };
}

/**
 * Sync one narrative to its Zhiyu topic. Never throws for sink failures: the
 * caller gets `{ok:false,error}` and the narrative row records the error state
 * so the next sync can retry unsynced events.
 */
export async function syncNarrativeTopic({ narrativeStore, sink, narrativeId, now = Date.now, pageSize = 200 } = {}) {
  if (!narrativeStore) throw new Error("syncNarrativeTopic requires narrativeStore");
  if (!sink) throw new Error("syncNarrativeTopic requires sink");
  const id = String(narrativeId ?? "").trim();
  const ms = () => (typeof now === "function" ? now() : now);
  try {
    const narrative = await narrativeStore.getNarrative(id);
    if (!narrative) {
      return { ok: false, narrativeId: id, roomId: null, synced: 0, error: `narrative 不存在：${id}` };
    }
    const { room, created } = sink.ensureTopic(narrative);
    await narrativeStore.updateNarrativeTopic(id, {
      topicRoomId: room.id,
      topicSyncState: "linked",
      topicSyncError: null,
    });
    let synced = 0;
    let total = 0;
    for (;;) {
      const events = await narrativeStore.listUnsyncedEvents(id, { limit: pageSize });
      if (!events.length) break;
      for (const event of events) {
        const res = sink.appendEvent({ ...narrative, topicRoomId: room.id }, event);
        await narrativeStore.markEventTopicSynced(event.eventId, res.topicSeq, ms());
        synced += 1;
      }
      total += events.length;
      if (events.length < pageSize) break;
    }
    const refreshed = await narrativeStore.getNarrative(id);
    await narrativeStore.updateNarrativeTopic(id, {
      topicRoomId: room.id,
      topicSyncState: total > 0 || created ? "synced" : "linked",
      topicSyncError: null,
    });
    return {
      ok: true,
      narrativeId: id,
      roomId: room.id,
      created,
      synced,
      lastSeq: refreshed?.lastSeq ?? total,
    };
  } catch (err) {
    const message = String(err?.message ?? err);
    try {
      await narrativeStore.updateNarrativeTopic(id, { topicSyncState: "error", topicSyncError: message.slice(0, 1000) });
    } catch { /* best-effort */ }
    return { ok: false, narrativeId: id, roomId: null, synced: 0, error: message };
  }
}