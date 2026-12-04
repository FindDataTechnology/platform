// Semantic status → theme-token mapping (web-design-system, task 1.2).
// Single source consumed by StatusPill and every batch-②③ surface that needs
// a runtime state color. Colors never carry meaning alone: a status always
// ships with its label (see specs/web-design-system).

export type StatusKind = "running" | "paused" | "failed" | "waiting" | "unknown" | "neutral";

export const STATUS_TOKENS: Record<StatusKind, string> = {
  running: "--color-status-running",
  paused: "--color-status-paused",
  failed: "--color-status-failed",
  waiting: "--color-status-waiting",
  unknown: "--color-status-unknown",
  neutral: "--color-muted-foreground",
};

export const STATUS_KINDS: StatusKind[] = ["running", "paused", "failed", "waiting", "unknown", "neutral"];

// Unknown != neutral (distinguish-unknown-status-kind): an unreadable/expired
// state MUST NOT render as the ordinary "nothing special" grey. The fallback
// is `unknown`; a caller that genuinely read "normal" passes `neutral` itself.
export function statusToken(status: string | null | undefined): string {
  return status && (status as StatusKind) in STATUS_TOKENS
    ? STATUS_TOKENS[status as StatusKind]
    : STATUS_TOKENS.unknown;
}

// Normalizes arbitrary server-side state words to the six kinds; anything
// unmapped (plus null/undefined/empty and the explicit "no answer" words) is
// `unknown`, never `neutral`.
export function asStatusKind(value: string | null | undefined): StatusKind {
  const v = (value ?? "").toLowerCase();
  if (v === "running" || v === "active" || v === "streaming" || v === "live") return "running";
  if (v === "paused" || v === "idle" || v === "parked" || v === "waiting_user" || v === "stalled") return "paused";
  if (v === "failed" || v === "error" || v === "failing" || v === "down" || v === "unhealthy") return "failed";
  if (v === "waiting" || v === "pending" || v === "queued" || v === "approved_pending" || v === "needs_attention") return "waiting";
  if (v === "unknown" || v === "unavailable" || v === "stale" || v === "undetermined") return "unknown";
  return "unknown";
}

// SVG stroke/fill and canvas draw contexts cannot take a Tailwind class, so they
// need the token's computed value. Read it from the document at call time — the
// token is a light-dark() pair and the browser has already resolved the right
// half, so this follows the theme for free and never hardcodes a hex.
// SSR/absent-document falls back to `currentColor` rather than inventing a color.
export function cssVar(name: string): string {
  if (typeof document === "undefined") return "currentColor";
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || "currentColor";
}

export function statusColor(status: string | null | undefined): string {
  return cssVar(statusToken(status));
}

