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

/**
 * The structured tag of a BLOCKED/STOP verdict (e.g. `blocked:no-admit`).
 * Agent prose around the tag varies from round to round; the cause tag is the
 * stable identity the repeat guard needs, otherwise the same refusal reported
 * with slightly different wording loops forever.
 */
export function blockedVerdictCodeOf(evidenceRef) {
  const text = conclusionTextOf(evidenceRef);
  const match = /(?:^|\n)\s*(?:\*\*)?(BLOCKED|STOP)\(([^)]*)\)/.exec(text);
  if (!match) return null;
  const tag = String(match[2] ?? "").trim().toLowerCase();
  return tag ? `${match[1].toLowerCase()}:${tag}` : null;
}

export function repeatedBlockedVerdict(events, conclusion, code = undefined) {
  if (!conclusion) return false;
  const wantedCode = code === undefined ? blockedVerdictCodeOf(conclusion) : code;
  let streak = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event || typeof event.kind !== "string") continue;
    if (event.kind === BLOCKED_VERDICT_RESET) break;
    if (event.kind !== BLOCKED_VERDICT_EVENT) continue;
    const summary = event.detail?.conclusion ?? event.detail?.summary;
    if (typeof summary !== "string") break;
    const sameText = summary === conclusion;
    const eventCode = event.detail?.code ?? blockedVerdictCodeOf(summary);
    const sameCode = Boolean(wantedCode) && Boolean(eventCode) && eventCode === wantedCode;
    if (!sameText && !sameCode) break;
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
    const code = event.detail?.code ?? blockedVerdictCodeOf(conclusion);
    const sameText = out.length === 0 || out[0].conclusion === conclusion;
    const sameCode = Boolean(code) && Boolean(out[0]?.code) && out[0].code === code;
    if (out.length > 0 && !sameText && !sameCode) break;
    out.unshift({
      conclusion,
      ...(code ? { code } : {}),
      attempt: event.attempt ?? event.detail?.attempt ?? null,
      at: event.at ?? null,
    });
  }
  return out;
}
