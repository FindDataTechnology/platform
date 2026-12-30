// platform-cost-attribution.js — put a turn's identity on its model requests.
//
// The billing plane records one usage row per provider request, but that row
// carries no idea which agent turn spent it. Its own correlation header is
// generated server-side, so a caller cannot supply one; this plugin supplies it
// after all (sub2api now honours an inbound X-Client-Request-ID).
//
// The value is `<sessionId>-<random>`:
//   * the prefix ties the row to the session, which is what a task card owns;
//   * the random suffix is REQUIRED — usage_logs has a unique index on
//     (request_id, api_key_id), so a multi-step turn or a retry that reused one
//     id would silently lose its second row: the task would look successful and
//     the bill would be short.
//
// Value length is bounded below 57 chars because sub2api prefixes "client:"
// and rejects correlation ids longer than 64 bytes.
//
// Failure here is never allowed to break a model call: a missing session id
// simply means no header, which degrades to "cost not attributable", never to
// a failed request.
import { randomUUID } from "node:crypto";

const name = "cost-attribution";
const inject = ["llm"];
const HEADER = "X-Client-Request-ID";
const MAX_TAG = 56;
const SUFFIX = 8;

export function requestTag(sessionId) {
  const raw = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!raw) return null;
  const prefix = raw.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, MAX_TAG - SUFFIX - 1);
  if (!prefix) return null;
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, SUFFIX)}`;
}

function apply(ctx) {
  ctx.on("llm-pi-ai/request-headers", (request, headers, next) => {
    try {
      const tag = requestTag(request?.sessionId);
      if (tag && headers && typeof headers.set === "function") headers.set(HEADER, tag);
    } catch {
      // A correlation header must never be able to fail a model request.
    }
    return next();
  });
}

export { apply, inject, name };
