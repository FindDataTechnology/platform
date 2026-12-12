// 待办 tab 徽标 (openspec: wire-mobile-gaps-found-in-audit).
//
// Pure derivation, kept out of the layout so `node --test` can pin it without
// React: the tab shell only renders whatever this returns. The number is the
// server's own `counts.waiting` from /api/inbox (route=owner open items,
// expired excluded) — the SAME envelope the inbox screen renders, so the badge
// and the 等你 segment cannot disagree by construction.
//
// Absence is not zero. `null` (an instance older than the aggregation endpoint,
// or a payload without a usable count) yields no badge at all; showing "0"
// there would claim "nothing waiting" on a server that cannot answer.

export const INBOX_BADGE_MAX = 99;

/**
 * Badge text for a waiting count, or undefined when the badge must not render.
 *
 * undefined for null (unknown / absent endpoint) and 0 (nothing waiting — a "0"
 * bubble is noise, not information); `String(n)` otherwise, capped at `99+` so
 * a five-hundred-item queue cannot widen the tab label.
 */
export function inboxBadgeLabel(waiting: number | null | undefined, max = INBOX_BADGE_MAX): string | undefined {
  if (typeof waiting !== "number" || !Number.isFinite(waiting)) return undefined;
  const n = Math.floor(waiting);
  if (n <= 0) return undefined;
  return n > max ? `${max}+` : String(n);
}

/**
 * Extract `counts.waiting` from an inbox envelope. null when the body does not
 * carry a usable count (older servers, malformed responses) — the caller must
 * render no badge rather than fabricate one.
 */
export function inboxWaitingFrom(payload: unknown): number | null {
  const waiting = (payload as { counts?: { waiting?: unknown } } | null | undefined)?.counts?.waiting;
  return typeof waiting === "number" && Number.isFinite(waiting) && waiting >= 0 ? waiting : null;
}

/** True when an inbox read failed because the endpoint does not exist (404). */
export function isInboxAbsent(err: unknown): boolean {
  return /\b404\b/.test(String((err as Error)?.message ?? err));
}
