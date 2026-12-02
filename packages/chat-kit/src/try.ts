// Try(target, context, firstPrompt) — the one trial-entry shape
// (unify-outward-conversation-windows, conversation-trial spec).
//
// Every outward "try it" entry reduces to this value. It carries intent only:
// `firstPrompt` is prefilled, never auto-sent, and the window decides where the
// turn runs from the target. An unknown target or empty id is refused here
// rather than becoming a silent bare window.

export type TryTargetKind = "agent" | "preset" | "pack" | "deployment" | "domain" | "team";

export interface TryTarget {
  kind: TryTargetKind;
  id: string;
}

export interface TryIntent {
  target: TryTarget;
  /** Host-page context delivered with the turn ("" when none). */
  context: string;
  /** Prefilled first turn ("" when none); never auto-sent. */
  firstPrompt: string;
}

const KINDS: readonly TryTargetKind[] = ["agent", "preset", "pack", "deployment", "domain", "team"];

/** Validated builder. Throws on an unknown kind or a missing/empty id. */
export function Try(
  target: TryTarget,
  context?: string | null,
  firstPrompt?: string | null,
): TryIntent {
  if (!target || typeof target !== "object") throw new TypeError("Try: target is required");
  if (!KINDS.includes(target.kind)) {
    throw new TypeError(`Try: target.kind must be one of ${KINDS.join(" | ")}`);
  }
  const id = typeof target.id === "string" ? target.id.trim() : "";
  if (!id) throw new TypeError("Try: target.id is required");
  return {
    target: { kind: target.kind, id },
    context: String(context ?? "").trim(),
    firstPrompt: String(firstPrompt ?? "").trim(),
  };
}
