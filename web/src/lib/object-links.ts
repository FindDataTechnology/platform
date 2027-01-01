// Shared object addresses (openspec: object-lens-foundation). The kind list and
// URL shapes come from the ONE registry in lib/object-kinds.js — no second list
// here. Adapters are tiny on purpose: callers never hand-build a focus string.

import { OBJECT_KINDS, OBJECT_KIND_IDS, projectSummary } from "../../../lib/object-kinds.js";

export interface ObjectUrlContext {
  fleetId?: string | null;
}

export interface ParsedFocus {
  kind: string;
  id: string;
  addressable: boolean;
}

/** Build the stable address of one object. Unknown kind → null (honest degrade). */
export function objectUrl(kind: string, id: string, ctx: ObjectUrlContext = {}): string | null {
  const spec = OBJECT_KINDS[kind];
  if (!spec || !id) return null;
  let out = spec.url;
  if (out.includes(":fleetId")) {
    if (!ctx.fleetId) return null;
    out = out.replace(":fleetId", encodeURIComponent(ctx.fleetId));
  }
  out = out.replace(":id", encodeURIComponent(id)).replace("<id>", encodeURIComponent(id));
  return out;
}

/** Parse `?focus=<kind>:<id>`. Unknown kinds stay addressable:false, never throw. */
export function parseFocus(param: string | null | undefined): ParsedFocus | null {
  if (typeof param !== "string" || !param) return null;
  const sep = param.indexOf(":");
  if (sep < 1 || sep === param.length - 1) return null;
  const kind = param.slice(0, sep);
  const id = param.slice(sep + 1);
  return { kind, id, addressable: Object.hasOwn(OBJECT_KINDS, kind) };
}

/** The one summary text used by every entry point (same fields, same caps). */
export function decisionSummaryText(raw: Record<string, unknown>): string {
  const s = projectSummary("decision", raw);
  return `[${String(s.severity ?? "—")}] ${String(s.question ?? "")}${s.memberTitle ? ` · ${String(s.memberTitle)}` : ""}`;
}

export { OBJECT_KINDS, OBJECT_KIND_IDS, projectSummary };
