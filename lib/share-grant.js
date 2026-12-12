// ── AI-to-AI share grant (flexible-surface-composition 4.1) ─────────────────
//
// A grant is permission to CONSUME a surface, not a market subscription: it
// carries an audience and an expiry, and its read path projects through the
// capability layer's projectForAudience() so invisible items become opaque
// placeholders instead of leaking their name or contents. Expiry is lazy —
// judged on read, no background cleanup, no billing row ever written.

import { projectForAudience } from "./capability-layer.js";
import { validateSurfaceSpec } from "./surface-spec.js";

export const SHARE_AUDIENCES = Object.freeze(["public", "tenant", "ai"]);
const GRANT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function itemId(ref) {
  return typeof ref === "string" ? ref : ref?.id ?? null;
}

export function validateShareGrant(grant) {
  const errors = [];
  if (!isObj(grant)) return [{ error: "grant must be an object", entry: "grant" }];
  if (typeof grant.grantId !== "string" || !GRANT_ID_RE.test(grant.grantId)) {
    errors.push({ error: "grantId must be a non-empty stable id", entry: "grant.grantId" });
  }
  if (!SHARE_AUDIENCES.includes(grant.audience)) {
    errors.push({ error: `audience must be one of ${SHARE_AUDIENCES.join(" / ")}`, entry: "grant.audience" });
  }
  if (typeof grant.expiresAt !== "string" || Number.isNaN(Date.parse(grant.expiresAt))) {
    errors.push({ error: "expiresAt must be an ISO date string", entry: "grant.expiresAt" });
  }
  if (!Array.isArray(grant.itemRefs) || grant.itemRefs.some((r) => typeof itemId(r) !== "string" || !itemId(r).trim())) {
    errors.push({ error: "itemRefs must be an array of federated ids", entry: "grant.itemRefs" });
  }
  for (const e of validateSurfaceSpec(grant.surfaceSpec)) {
    errors.push({ ...e, entry: `grant.surfaceSpec.${e.entry}` });
  }
  return errors;
}

/**
 * Read a grant. Returns {expired:true, items:[]} for a stale grant; otherwise
 * projects ONLY the referenced items through the audience gate. Unknown refs
 * resolve to an opaque placeholder — a grant must not reveal whether an item
 * exists on the other side.
 */
export function projectGrant(grant, capabilitiesResult, { now = Date.now() } = {}) {
  const audience = grant.audience === "ai" ? "tenant" : grant.audience;
  if (!Number.isNaN(Date.parse(grant.expiresAt)) && Date.parse(grant.expiresAt) <= now) {
    return { grantId: grant.grantId, expired: true, audience, items: [] };
  }
  const byRef = new Map();
  for (const c of capabilitiesResult?.capabilities ?? []) {
    if (c.name) byRef.set(c.name, c);
    if (c.id) byRef.set(c.id, c);
  }
  const capabilities = (grant.itemRefs ?? []).map((ref) => {
    const id = itemId(ref);
    const found = byRef.get(id);
    return found ?? { kind: "unknown", name: id, visibility: "private", opaque: true };
  });
  return {
    grantId: grant.grantId,
    expired: false,
    audience,
    items: projectForAudience({ capabilities }, { audience }),
  };
}
