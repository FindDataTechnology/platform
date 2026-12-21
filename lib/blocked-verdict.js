export const BLOCKED_VERDICT_EVENT = "task.blocked_verdict";
export const BLOCKED_VERDICT_RESET = "task.blocked_verdict_reset";
export const REPEAT_BLOCKED_VERDICT = "repeat_blocked_verdict";

const BLOCKED_PREFIXES = ["**BLOCKED(", "BLOCKED(", "STOP("];
const CONCLUSION_LIMIT = 200;

export function conclusionTextOf(evidenceRef) {
  if (typeof evidenceRef === "string") return evidenceRef;
  if (evidenceRef && typeof evidenceRef === "object") {
    return typeof evidenceRef.text === "string" ? evidenceRef.text : "";
  }
  return "";
}

export function isBlockedVerdict(evidenceRef) {
  const text = conclusionTextOf(evidenceRef).trim();
  if (!text) return false;
  if (BLOCKED_PREFIXES.some((prefix) => text.startsWith(prefix))) return true;
  return text.split(/\r?\n/).some((line) => line.trim().startsWith("STOP("));
}

export function conclusionSummaryOf(evidenceRef) {
  const text = conclusionTextOf(evidenceRef).replace(/\s+/g, " ").trim();
  return text.slice(0, CONCLUSION_LIMIT);
}

export function blockedVerdictOf(evidenceRef) {
  if (!isBlockedVerdict(evidenceRef)) return null;
  return {
    conclusion: conclusionSummaryOf(evidenceRef),
    text: conclusionTextOf(evidenceRef),
  };
}

export function repeatedBlockedVerdict(events, conclusion) {
  if (!conclusion) return false;
  let streak = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event || typeof event.kind !== "string") continue;
    if (event.kind === BLOCKED_VERDICT_RESET) break;
    if (event.kind !== BLOCKED_VERDICT_EVENT) continue;
    const summary = event.detail?.conclusion ?? event.detail?.summary;
    if (typeof summary !== "string" || summary !== conclusion) break;
    streak += 1;
    if (streak >= 2) return true;
  }
  return false;
}

export function trailingBlockedVerdictEvents(events) {
  const out = [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event || typeof event.kind !== "string") continue;
    if (event.kind === BLOCKED_VERDICT_RESET) break;
    if (event.kind !== BLOCKED_VERDICT_EVENT) continue;
    const conclusion = event.detail?.conclusion;
    if (typeof conclusion !== "string") continue;
    if (out.length > 0 && out[0].conclusion !== conclusion) break;
    out.unshift({ conclusion, attempt: event.attempt ?? event.detail?.attempt ?? null, at: event.at ?? null });
  }
  return out;
}
