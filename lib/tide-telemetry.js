// Append-only Tide event ledger (tide-event/1).
//
// The ledger is a cross-process JSONL file under the dispatch directory so the
// supervisor, CLI and HTTP server can all append and read the same evidence
// stream. Records (sprint/workstream JSON) remain the durable source of truth;
// the ledger records transitions over time for monitoring and evaluation.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const TIDE_EVENT_SCHEMA = "tide-event/1";
const TYPE_RE = /^tide\.[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
const MAX_PAYLOAD_CHARS = 32_000;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function resolveTideTelemetryFile({ env = process.env, dispatchDir = null } = {}) {
  const explicit = text(env?.TIDE_TELEMETRY_FILE);
  if (explicit) return path.resolve(explicit);
  const base = dispatchDir
    ? path.resolve(String(dispatchDir))
    : (text(env?.TIDE_DISPATCH_DIR) ? path.resolve(text(env.TIDE_DISPATCH_DIR)) : path.join(os.homedir(), ".facet", "dispatch"));
  return path.join(base, "telemetry", "tide-events.jsonl");
}

function sanitizePayload(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 8000 ? value.slice(0, 8000) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 5) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizePayload(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 80)) {
      if (/token|secret|password|apikey|api_key|authorization/i.test(key)) continue;
      out[key] = sanitizePayload(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function normalizeTideEvent(input = {}, { now = Date.now(), id = null } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("tide event must be an object");
  const type = text(input.type);
  if (!TYPE_RE.test(type)) throw new Error(`invalid tide event type: ${type || "(empty)"}`);
  const payload = input.payload && typeof input.payload === "object" && !Array.isArray(input.payload) ? input.payload : {};
  const cleanPayload = sanitizePayload(payload);
  let payloadText = JSON.stringify(cleanPayload);
  if (payloadText.length > MAX_PAYLOAD_CHARS) {
    cleanPayload._truncated = true;
    cleanPayload._originalChars = payloadText.length;
    payloadText = JSON.stringify(cleanPayload);
    if (payloadText.length > MAX_PAYLOAD_CHARS) {
      return normalizeTideEvent({ ...input, payload: { _truncated: true, _originalChars: payloadText.length } }, { now, id });
    }
  }
  const at = Number.isFinite(Number(input.at)) ? Number(input.at) : now;
  return {
    schema: TIDE_EVENT_SCHEMA,
    eventId: text(input.eventId) || id || `evt-${randomUUID()}`,
    at,
    atIso: new Date(at).toISOString(),
    type,
    source: text(input.source) || "tide",
    payload: JSON.parse(payloadText),
  };
}

export function writeTideEvent(input, { env = process.env, dispatchDir = null, file = null, now = Date.now(), id = null } = {}) {
  const event = normalizeTideEvent(input, { now, id });
  const target = file ? path.resolve(String(file)) : resolveTideTelemetryFile({ env, dispatchDir });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.appendFileSync(target, JSON.stringify(event) + "\n", "utf8");
  return { event, file: target };
}

// Instrumentation must never break the product path. Callers that need a hard
// assertion use writeTideEvent; production emitters use this best-effort form.
export function emitTideEvent(input, options = {}) {
  try {
    const env = options.env ?? process.env;
    const isolated = Boolean(options.file || options.dispatchDir || env.TIDE_TELEMETRY_FILE || env.TIDE_DISPATCH_DIR);
    // Test fixtures that call saveSprintRecord without an explicit telemetry env must
    // never append synthetic runs to the operator's real ledger.
    if (env.NODE_TEST_CONTEXT && !isolated) return null;
    return writeTideEvent(input, options).event;
  } catch {
    return null;
  }
}

export function readTideEvents({
  env = process.env,
  dispatchDir = null,
  file = null,
  since = null,
  until = null,
  type = null,
  types = null,
  workstreamId = null,
  runId = null,
  packetId = null,
  limit = null,
} = {}) {
  const target = file ? path.resolve(String(file)) : resolveTideTelemetryFile({ env, dispatchDir });
  let raw = "";
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch {
    return [];
  }
  const typeSet = Array.isArray(types) && types.length ? new Set(types.map(String)) : null;
  const sinceMs = since === null || since === undefined ? null : (Number.isFinite(Number(since)) ? Number(since) : Date.parse(String(since)));
  const untilMs = until === null || until === undefined ? null : (Number.isFinite(Number(until)) ? Number(until) : Date.parse(String(until)));
  const events = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!event || event.schema !== TIDE_EVENT_SCHEMA) continue;
    if (type && event.type !== type) continue;
    if (typeSet && !typeSet.has(event.type)) continue;
    if (Number.isFinite(sinceMs) && Number(event.at) < sinceMs) continue;
    if (Number.isFinite(untilMs) && Number(event.at) > untilMs) continue;
    const p = event.payload ?? {};
    if (workstreamId && p.workstreamId !== workstreamId) continue;
    if (runId && p.runId !== runId && p.sprintId !== runId) continue;
    if (packetId && p.packetId !== packetId) continue;
    events.push(event);
  }
  const max = limit !== null && limit !== undefined && Number.isFinite(Number(limit)) ? Math.max(0, Math.trunc(Number(limit))) : null;
  return max !== null && events.length > max ? events.slice(events.length - max) : events;
}

export function summarizeTideEvents(events = []) {
  const counts = {};
  let firstAt = null;
  let lastAt = null;
  for (const event of Array.isArray(events) ? events : []) {
    counts[event.type] = (counts[event.type] ?? 0) + 1;
    const at = Number(event.at);
    if (Number.isFinite(at)) {
      if (firstAt === null || at < firstAt) firstAt = at;
      if (lastAt === null || at > lastAt) lastAt = at;
    }
  }
  return { total: Array.isArray(events) ? events.length : 0, counts, firstAt, lastAt };
}