// Room conclusion → knowledge draft (openspec: room-knowledge-bridge).
// Mirrors memory-promote.js: one explicit action, idempotent by source, no
// verified event, no automatic capture of room traffic.

import * as knowledge from "./knowledge-store.js";

export class PromotionNotFound extends Error {}

function sourceOf(roomId, seq) {
  return `zhiyu:${roomId}/${seq}`;
}

export function promoteRoomConclusion({
  roomId,
  seq,
  content,
  participants = [],
  by = "agent:zhiyu-promotion/1",
  title = "房间结论",
  bySource = (resource) => knowledge.listConcepts({ includeBody: true })
    .find((c) => (c.frontmatter?.sources || []).some((s) => s?.resource === resource)),
  write = (input) => knowledge.writeConcept(input),
} = {}) {
  const resource = sourceOf(roomId, seq);
  const body = `${String(content ?? "").trim()}\n\n来源：${resource}\n参与者：${participants.join("、") || "未记录"}\n`;
  const existing = bySource(resource);
  if (existing) {
    if (existing.body === body) return { page: existing, created: false };
    const page = write({
      id: existing.id,
      frontmatter: {
        ...existing.frontmatter,
        generated: { by, at: new Date().toISOString() },
        sources: existing.frontmatter.sources,
      },
      body,
    });
    return { page, created: false, updated: true };
  }
  const baseId = `zhiyu/${roomId}/${seq}`;
  const page = write({
    id: baseId,
    frontmatter: {
      type: "Note",
      title,
      description: `晋升自智语房间 ${resource}`,
      status: "draft",
      generated: { by, at: new Date().toISOString() },
      sources: [{ id: `${roomId}-${seq}`, resource, title }],
    },
    body,
  });
  return { page, created: true };
}
