// ── findings-loop: pure functions for review/verification findings ─────────────
//
// WHY THIS EXISTS:
//   Review verdicts and failed gate checks carry graded text (`BLOCK*` / `MUST*` /
//   `SHOULD FIX*` / `NIT*`) but have no downstream reader — they die in the ledger.
//   The capture loop classifies them into findings, dedupes volatile tokens
//   (sha/timestamp/path), and computes the open (unconsumed) set that `tide drive`
//   merges into `drive.proposal_suggestions`.
//
//   Everything here is pure (node:crypto hashing only — no sqlite, network or
//   filesystem IO) so `node --test` covers it with zero side effects (D1/D2).
//
// USAGE:
//   import { classifyFinding, captureFindings, openFindings } from "./lib/findings-loop.mjs";
//   const c = classifyFinding("MUST1 验证链未到真判定环", { source: "review", changeId });
//   const findings = captureFindings({ changeId, reviews, gateFailures, escalations });
//   const open = openFindings({ inbox, consumed });

import { createHash } from "node:crypto";

export const MAX_FINDINGS = 20;
export const SEVERITIES = ["blocker", "should-fix", "nit"];
const SEVERITY_RANK = { blocker: 0, "should-fix": 1, nit: 2 };

/**
 * Normalize volatile tokens so the same gap restated across rounds shares one
 * fingerprint (D2):
 *   - 7-40 hex chars (git shas; numeric timestamps of 10-13 digits fall here too) → `<sha>`
 *   - 10-13 digit timestamps → `<ts>`
 *   - `/Users/...` and `/home/...` absolute paths → `<path>`
 *   - collapse whitespace
 * @param {string} text
 * @returns {string}
 */
export function normalizeFindingText(text) {
  let s = String(text ?? "");
  // sha/hex tokens first (design D2 order). Note a 10-13 digit timestamp is also
  // all [0-9a-f], so it normalizes to the same single token — which is exactly
  // what makes two restatements "only sha/timestamp differs" dedupe to one.
  s = s.replace(/\b[0-9a-f]{7,40}\b/gi, "<sha>");
  s = s.replace(/\b\d{10,13}\b/g, "<ts>");
  s = s.replace(/(?:\/Users|\/home)\/[^\s"'`)\]]*/g, "<path>");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Stable per-change fingerprint: sha1(`${changeId}|${normalized}`).slice(0, 12).
 * @param {{changeId?: string, text?: string}} args
 * @returns {string} 12-char lowercase hex
 */
export function fingerprintFinding({ changeId = "", text = "" } = {}) {
  const normalized = normalizeFindingText(text);
  return createHash("sha1").update(`${changeId}|${normalized}`).digest("hex").slice(0, 12);
}

/**
 * Prefix → severity mapping (case-insensitive, D1). No prefix falls back to the
 * source default: gate → blocker, review/escalation → should-fix.
 * @param {string} text
 * @param {string} source
 * @returns {"blocker"|"should-fix"|"nit"}
 */
function detectSeverity(text, source) {
  if (/^(?:BLOCKER|BLOCK|MUST|FATAL)/i.test(text)) return "blocker";
  if (/^(?:SHOULD\s*FIX|SHOULD|MAJOR)/i.test(text)) return "should-fix";
  if (/^(?:NIT|MINOR|NOTE)/i.test(text)) return "nit";
  if (source === "gate") return "blocker";
  // review / escalation / unknown → should-fix
  return "should-fix";
}

/**
 * Keyword category mapping in priority order (D1):
 *   ci → spec → gate → scope → runtime → process
 * @param {string} text
 * @returns {"ci"|"spec"|"gate"|"scope"|"runtime"|"process"}
 */
function detectCategory(text) {
  if (/\bci\b|flake|workflow|runner|gh run/i.test(text)) return "ci";
  if (/openspec|spec|scenario|strict|delta/i.test(text)) return "spec";
  if (/\bgate\b|acceptance|exit code|\brc\s*=/i.test(text)) return "gate";
  if (/whitelist|\bscope\b|\bpath\b|文件/i.test(text)) return "scope";
  if (/\b(?:session|harness|timeout|env|acp)\b/i.test(text)) return "runtime";
  return "process";
}

/**
 * Classify one finding text.
 * @param {string} text
 * @param {{source?: string, changeId?: string}} [opts]
 * @returns {{severity: "blocker"|"should-fix"|"nit", category: string, fingerprint: string}}
 */
export function classifyFinding(text, { source = "review", changeId = "" } = {}) {
  const raw = String(text ?? "").trim();
  return {
    severity: detectSeverity(raw, source),
    category: detectCategory(raw),
    fingerprint: fingerprintFinding({ changeId, text: raw }),
  };
}

function safeJsonParse(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function firstFinite(...values) {
  for (const v of values) {
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/**
 * Collect findings from three ledger evidence shapes, classify + dedupe by
 * normalized fingerprint, sort by `at` desc and keep the newest 20 (D2/D3).
 *
 * Inputs accept both row-shaped objects and bare strings:
 *   reviews:      [{ verdict?, reasons: string[] | string, at? }] — only verdict==='block'
 *                 (or missing verdict) contributes; pass verdicts never produce a finding.
 *   gateFailures: [{ name?, detail?, status?, at? }] — status==='pass' is skipped.
 *   escalations:  [{ reason?, verdict?, detail?, at? }]
 *
 * @param {Object} opts
 * @param {string} opts.changeId
 * @param {Array} [opts.reviews]
 * @param {Array} [opts.gateFailures]
 * @param {Array} [opts.escalations]
 * @param {number} [opts.now] - fallback `at` when an item carries no timestamp
 * @returns {Array<{fingerprint: string, changeId: string, source: string, text: string, severity: string, category: string, at: number}>}
 */
export function captureFindings({ changeId = "", reviews = [], gateFailures = [], escalations = [], now } = {}) {
  const fallbackAt = firstFinite(now) ?? 0;
  const items = [];

  const push = ({ text, source, at }) => {
    const raw = String(text ?? "").trim();
    if (!raw) return;
    const c = classifyFinding(raw, { source, changeId });
    items.push({
      fingerprint: c.fingerprint,
      changeId,
      source,
      text: raw,
      severity: c.severity,
      category: c.category,
      at: firstFinite(at) ?? fallbackAt,
    });
  };

  for (const review of Array.isArray(reviews) ? reviews : []) {
    if (review == null) continue;
    if (typeof review === "string") {
      push({ text: review, source: "review", at: fallbackAt });
      continue;
    }
    const verdict = review.verdict ?? review.status;
    if (verdict !== undefined && verdict !== null && String(verdict).toLowerCase() !== "block") {
      continue; // pass verdicts are not improvement items (non-goal)
    }
    const at = review.at ?? review.created_at ?? review.createdAt ?? review.ts;
    let reasons = review.reasons;
    if (typeof reasons === "string") {
      const parsed = safeJsonParse(reasons);
      reasons = Array.isArray(parsed) ? parsed : reasons.trim() ? [reasons] : [];
    }
    for (const reason of Array.isArray(reasons) ? reasons : []) {
      if (typeof reason === "string") {
        push({ text: reason, source: "review", at });
      } else if (reason && typeof reason === "object") {
        push({
          text: reason.text ?? reason.reason ?? reason.message ?? JSON.stringify(reason),
          source: "review",
          at: reason.at ?? at,
        });
      }
    }
    if (review.text) push({ text: review.text, source: review.source ?? "review", at });
  }

  for (const gf of Array.isArray(gateFailures) ? gateFailures : []) {
    if (gf == null) continue;
    if (typeof gf === "string") {
      push({ text: gf, source: "gate", at: fallbackAt });
      continue;
    }
    if (gf.status !== undefined && String(gf.status).toLowerCase() === "pass") continue;
    const name = gf.name ?? gf.check ?? gf.id ?? "";
    const detail = gf.detail ?? gf.message ?? gf.reason ?? "";
    const text = name && detail ? `${name}: ${detail}` : String(detail || name || gf.text || "");
    push({ text, source: "gate", at: gf.at ?? gf.created_at ?? gf.createdAt ?? gf.ts });
  }

  for (const esc of Array.isArray(escalations) ? escalations : []) {
    if (esc == null) continue;
    if (typeof esc === "string") {
      push({ text: esc, source: "escalation", at: fallbackAt });
      continue;
    }
    const text = esc.reason ?? esc.detail ?? esc.text ?? esc.verdict ?? "";
    push({ text, source: "escalation", at: esc.at ?? esc.created_at ?? esc.createdAt ?? esc.ts });
  }

  // Dedupe by normalized fingerprint, keeping the newest occurrence.
  const byFingerprint = new Map();
  for (const finding of items) {
    const prev = byFingerprint.get(finding.fingerprint);
    if (!prev || finding.at > prev.at) byFingerprint.set(finding.fingerprint, finding);
  }

  return [...byFingerprint.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_FINDINGS);
}

function toConsumedSet(consumed) {
  const set = new Set();
  const add = (c) => {
    if (c == null) return;
    if (typeof c === "string") {
      set.add(c);
      return;
    }
    if (typeof c === "object") {
      if (typeof c.fingerprint === "string") {
        set.add(c.fingerprint);
        return;
      }
      const detail = typeof c.detail === "string" ? safeJsonParse(c.detail) : c.detail;
      if (detail && typeof detail.fingerprint === "string") set.add(detail.fingerprint);
    }
  };
  if (consumed instanceof Set) for (const c of consumed) add(c);
  else if (Array.isArray(consumed)) for (const c of consumed) add(c);
  else add(consumed);
  return set;
}

/**
 * Filter the inbox down to unconsumed findings, sorted blocker → should-fix → nit
 * then `at` desc, capped at 20 (D5).
 *
 * `inbox` may be a flat array of finding objects, or event rows carrying
 * `detail.findings` / `findings[]`; `consumed` may be a Set/array of fingerprint
 * strings or event rows with `detail.fingerprint` / `.fingerprint`.
 *
 * @param {Object} opts
 * @param {Array} [opts.inbox]
 * @param {Array|Set} [opts.consumed]
 * @returns {Array<Object>} open findings
 */
export function openFindings({ inbox = [], consumed = [] } = {}) {
  const consumedSet = toConsumedSet(consumed);

  const flat = [];
  const collect = (entry) => {
    if (entry == null) return;
    if (typeof entry === "string") {
      flat.push({ fingerprint: entry });
      return;
    }
    const detail = typeof entry.detail === "string" ? safeJsonParse(entry.detail) : entry.detail;
    if (detail && Array.isArray(detail.findings)) {
      for (const f of detail.findings) collect(f);
      return;
    }
    if (Array.isArray(entry.findings)) {
      for (const f of entry.findings) collect(f);
      return;
    }
    flat.push(entry);
  };
  for (const entry of Array.isArray(inbox) ? inbox : []) collect(entry);

  const seen = new Set();
  const open = [];
  for (const finding of flat) {
    const fp = finding?.fingerprint;
    if (typeof fp !== "string" || fp.length === 0) continue;
    if (consumedSet.has(fp) || seen.has(fp)) continue;
    seen.add(fp);
    open.push(finding);
  }

  return open
    .sort((a, b) => {
      const ra = SEVERITY_RANK[a?.severity] ?? 9;
      const rb = SEVERITY_RANK[b?.severity] ?? 9;
      if (ra !== rb) return ra - rb;
      const ta = Number(a?.at) || 0;
      const tb = Number(b?.at) || 0;
      if (ta !== tb) return tb - ta;
      return String(a.fingerprint).localeCompare(String(b.fingerprint));
    })
    .slice(0, MAX_FINDINGS);
}

export default {
  MAX_FINDINGS,
  SEVERITIES,
  normalizeFindingText,
  fingerprintFinding,
  classifyFinding,
  captureFindings,
  openFindings,
};