// notify tool contract: validate, publish to the event bus, route to channels,
// and fold work-result fields into a WorkReport. The tool itself is transport
// agnostic so MCP/HTTP callers can share one implementation.

import { randomUUID } from "node:crypto";
import { deliver, getChannel } from "./notification-channels/index.js";
import { resolveChannels } from "./notification-router.js";

const EVENTS = new Set([
  "task.completed", "task.failed", "agent.error", "agent.stalled",
  "memory.page_written", "memory.handoff_created", "knowledge.published",
  "knowledge.stale_detected", "custom",
]);
const REQUIRED = {
  "task.completed": ["taskId", "summary"],
  "task.failed": ["taskId", "error", "stage"],
  "agent.error": ["agentId", "error", "context"],
  "agent.stalled": ["agentId", "lastHeartbeat"],
  "memory.page_written": ["pageRel", "type", "title"],
  "memory.handoff_created": ["handoffId", "toAgent", "summary"],
  "knowledge.published": ["conceptId", "type", "title"],
  "knowledge.stale_detected": ["conceptId", "staleAfter", "daysOverdue"],
  custom: ["customType"],
};
const RESULT_FIELDS = [
  "memoryPagesCreated", "knowledgeConceptsPublished", "handoffsCreated", "notificationsSent",
];

export const notifyToolSchema = {
  name: "memory_notify",
  description: "主动发送通知或上报工作成果。事件类型决定路由与模板。",
  inputSchema: {
    type: "object",
    properties: {
      event: {type: "string", enum: [...EVENTS]},
      payload: {type: "object"},
      priority: {type: "string", enum: ["low", "normal", "high", "critical"], default: "normal"},
      dedupKey: {type: "string"},
      recipient: {type: "string"},
    },
    required: ["event", "payload"],
  },
};

/**
 * @param {{event:string,payload:Record<string,unknown>,priority?:string,dedupKey?:string,recipient?:string}} args
 * @param {{bus:any, sink:any, channels?:string[], source?:Record<string,unknown>, now?:()=>string, newId?:()=>string}} deps
 */
export async function handleNotify(args, deps) {
  const event = String(args.event ?? "");
  if (!EVENTS.has(event)) throw new Error(`unknown notify event: ${event}`);
  const payload = args.payload && typeof args.payload === "object" ? args.payload : {};
  for (const field of REQUIRED[event]) {
    if (payload[field] === undefined || payload[field] === null) throw new Error(`notify payload missing ${field}`);
  }
  const now = deps.now ?? (() => new Date().toISOString());
  const newId = deps.newId ?? (() => `dlv-${randomUUID()}`);

  const published = await deps.bus.publish({
    category: event.startsWith("task.") ? "task.execution" :
      event.startsWith("agent.") ? "agent.lifecycle" :
      event.startsWith("memory.") ? "memory.operation" :
      event.startsWith("knowledge.") ? "knowledge.lifecycle" : "task.execution",
    type: event,
    source: deps.source ?? {kind: "agent", id: "unknown"},
    payload,
  });

  const routed = deps.channels
    ? {channels: deps.channels, source: "explicit", profile: null}
    : resolveChannels({
      presetId: deps.presetId,
      roleProfile: deps.roleProfile,
      packChannels: deps.packChannels,
      packProfile: deps.packProfile,
      recipientChannels: deps.recipientChannels,
    });
  const channels = routed.channels.filter((id) => getChannel(id));
  if (channels.length === 0) throw new Error("notify routing resolved no usable channel");
  const message = {
    id: newId(),
    event,
    payload,
    priority: args.priority ?? "normal",
    dedupKey: args.dedupKey,
  };
  const delivery = await deliver(message, channels);

  let reportId;
  if (RESULT_FIELDS.some((field) => payload[field] !== undefined)) {
    const submitted = await deps.sink.submit({
      reporter: deps.source?.kind ?? "agent",
      scope: payload.taskId ? "task" : "session",
      scopeId: String(payload.taskId ?? payload.sessionId ?? published.eventId),
      startedAt: now(),
      completedAt: now(),
      status: event === "task.failed" ? "failed" : "success",
      summary: String(payload.summary ?? payload.error ?? event),
      ...Object.fromEntries(RESULT_FIELDS.filter((field) => payload[field] !== undefined).map((field) => [field, payload[field]])),
      notificationsSent: [message.id],
    });
    reportId = submitted.reportId;
  }

  return {
    deliveryId: message.id,
    eventId: published.eventId,
    accepted: true,
    queued: true,
    routed: {channels, source: routed.source, profile: routed.profile},
    ...(reportId ? {reportId} : {}),
    delivery: delivery.results,
  };
}
