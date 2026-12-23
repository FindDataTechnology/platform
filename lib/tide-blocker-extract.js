// ── Tide 卡点抽取 (openspec: facet-agent-comm 2.1) ──────────────────────────
//
// Turns a Tide worker's closing speech (tide_session_closings.summary /
// task.settled evidenceRef.text) into zero-or-more blocker rows the scan
// feeds into the Facet agent-message store (role:tide-steward inbox).
//
// Pure: no IO, no clock. The signal table is ordered specific → general so a
// sentence like "关键坑：必须走 PG 台账" classifies as `ledger`, not `general`.

import { dedupeFingerprint } from "./agent-message.js";

export const BLOCKER_CATEGORIES = Object.freeze([
  "ledger",
  "ci",
  "verification",
  "worktree",
  "whitelist",
  "env",
  "general",
]);

export const MAX_BLOCKERS = 6;
export const MAX_BLOCKER_CHARS = 200;

// Ordered most-specific first (general is the catch-all tail).
export const SIGNAL_TABLE = Object.freeze([
  ["ledger", /旧\s*sqlite\s*影子|sqlite\s*影子|影子台账|--db\s+\S*tide\.db|PG\s*台账|TIDE_PG_|活台账在\s*PG|真台账|在\s*PG\s*(?:[，,]\s*)?不在\s*sqlite/i],
  ["ci", /从未进(?:过)?\s*main|没有\s*CI\s*run|CI\s*永远\s*unknown|CI\s*(?:是|为)?\s*unknown|ci:\s*unknown/i],
  ["verification", /恒绿|不会红|没有区分力|无区分力|零\s*diff|零改动|criterion-must-fire/i],
  ["worktree", /pre_existing_dirt|clean\s*guard/i],
  ["whitelist", /白名单外|白名单不命中|不在白名单/],
  ["env", /env-gated|环境门|needs-environment/i],
  ["general", /关键坑|真因|根因|卡点|卡在/],
]);

function splitSentences(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split(/\n+|[。；;！!？?]+/u)
    .map((s) => s.replace(/^[\s*•\-–—]+/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** First matching category for one sentence, or null. */
export function classifyBlocker(sentence) {
  for (const [category, re] of SIGNAL_TABLE) {
    if (re.test(sentence)) return category;
  }
  return null;
}

/**
 * Extract blockers from one closing text.
 * → [{ category, text, fingerprint }]  (≤ MAX_BLOCKERS, each text ≤ 200 chars,
 *   deduped by fingerprint of the normalised sentence).
 */
export function extractBlockers(text) {
  const out = [];
  const seen = new Set();
  for (const raw of splitSentences(text)) {
    const category = classifyBlocker(raw);
    if (!category) continue;
    const fingerprint = dedupeFingerprint(raw);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push({ category, text: raw.slice(0, MAX_BLOCKER_CHARS), fingerprint });
    if (out.length >= MAX_BLOCKERS) break;
  }
  return out;
}