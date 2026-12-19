// ── Steward digital-twin brain: full-memory recall + mandate-gated action ────
// (openspec: facet-steward-team, task 1.6 / blueprint story us-steward-digital-twin-brain)
//
// Pure function leaf module: touches no database, writes no ledger. The real
// runtime wiring (server routes / MCP) is a later change — this module owns
// the judgeable contract only.
//
// Two exported behaviours:
//   1. recallProfile   — recall the owner's full memory (业务档案 profile,
//                        偏好 preferences, 历史决定 decisions, 永忆 memory
//                        pages) for a question and quote every recalled fact
//                        with a citable reference (store#location). Once a
//                        fact is captured it is recalled and cited — never
//                        asked again (不重复询问同一事实). A field that has
//                        never been captured is marked 「未采集」 — never
//                        guessed or filled from neighbour fields.
//   2. decideByMandate — resolve one domain request against the personal
//                        mandate (agent-personal-mandate, lib/personal-mandate.js):
//                          • unconfigured domain → `advise` (advice only,
//                            zero execution quota — the floor, never a grant);
//                          • `act-notify` inside the authorized range →
//                            executes and notifies the owner immediately;
//                          • out-of-authority action → refused and an audit
//                            record is emitted for the audit trail.
//
// Design notes that must survive edits:
//   - Reuse existing shapes (design D3): the business profile follows
//     server/steward-profile.js (goals / constraints / pains / assets / note);
//     mandate domains, modes and enforcement come from lib/personal-mandate.js
//     (DOMAINS / MODES / resolveMandate / normalizeMandatePolicy) — no second
//     vocabulary, no second gate.
//   - 「未采集」 is a hard marker: an uncollected field is never filled from
//     defaults, neighbour fields, or model guesswork. The answer text carries
//     the literal 未采集 and the structured `missing` entry carries
//     status: "未采集".
//   - 「记审计」 is returned, not written: a denial carries `audit: [record]`
//     (and `auditRecord`) with ledger/contract/at/domain/action/outcome/
//     reasons so the runtime wiring can append it to the audit trail. No side
//     effects in this module.
//   - 「不得重复询问」: a recalled fact carries its citation and the result
//     sets `askAgain: false` — the steward quotes memory, it does not re-ask.
//   - No model training / fine-tuning pipeline lives here (本期不做训练/微调);
//     this is a recall + mandate layer only.

import {
  DECISION,
  DOMAINS,
  MODES,
  MODE_RANK,
  isDomain,
  isMode,
  normalizeMandatePolicy,
  resolveMandate,
} from "./personal-mandate.js";

export const UNCOLLECTED = "未采集";

export const PROFILE_STORE = "business-profile";
export const PREFERENCES_STORE = "preferences";
export const DECISIONS_STORE = "decisions";
export const MEMORY_STORE = "yongyi";

export const PROFILE_FIELDS = Object.freeze(["goals", "constraints", "pains", "assets", "note"]);
export const RECALL_FIELDS = Object.freeze([
  ...PROFILE_FIELDS,
  "preferences",
  "decisions",
  "memories",
]);

export const FIELD_LABELS = Object.freeze({
  goals: "目标",
  constraints: "约束",
  pains: "痛点",
  assets: "资产",
  note: "备注",
  preferences: "偏好",
  decisions: "历史决定",
  memories: "记忆",
});

// How a natural-language question names each field. Order follows RECALL_FIELDS.
export const FIELD_KEYWORDS = Object.freeze({
  goals: Object.freeze(["目标", "goal", "goals"]),
  constraints: Object.freeze(["约束", "限制", "红线", "边界", "constraint", "constraints"]),
  pains: Object.freeze(["痛点", "难题", "困扰", "pain", "pains"]),
  assets: Object.freeze(["资产", "资源", "家底", "优势", "asset", "assets"]),
  note: Object.freeze(["备注", "现状", "近况", "note"]),
  preferences: Object.freeze(["偏好", "习惯", "口味", "preference", "preferences"]),
  decisions: Object.freeze(["决定", "决策", "decision", "decisions"]),
  memories: Object.freeze(["记忆", "永忆", "memory", "memories"]),
});

// A question that asks for the whole memory instead of one field.
export const WHOLE_PROFILE_KEYWORDS = Object.freeze([
  "全景",
  "全部记忆",
  "完整档案",
  "全部档案",
  "full profile",
  "everything",
]);

export const AUDIT_LEDGER = "mandate_audit";
export const MANDATE_CONTRACT = "agent-personal-mandate";
export const AUDIT_KIND = "mandate-audit";
export const NOTIFICATION_CHANNEL = "owner-channel";
export const NOTIFICATION_CONTRACT = "owner-channel";

// Reasons resolveMandate emits when an auto-mode request falls below execute.
export const DENIAL_REASONS = Object.freeze([
  "non_downgradable",
  "not_revocable",
  "expired",
  "quota_exhausted",
  "cost_limit_missing",
  "disclose_out_of_scope",
  "read_out_of_scope",
]);

const DENIAL_REASON_SET = new Set(DENIAL_REASONS);

const RECALL_STOPWORDS = new Set([
  "的", "了", "和", "与", "我", "你", "他", "想", "做", "要", "在", "有", "是", "吗", "呢", "吧", "啊",
  "什么", "哪些", "哪个", "怎么", "如何", "之前", "说过", "记得", "请问", "一下", "告诉我",
  "我的", "你的", "我们", "时候", "关于", "哪些", "啥", "有没有", "是不是",
  "the", "and", "for", "with", "your", "you", "what", "about", "does", "was", "were", "have", "our", "are", "that", "this",
]);

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function asOfOf(row) {
  const v = row?.as_of ?? row?.asOf ?? row?.metadata?.as_of ?? row?.metadata?.asOf ?? row?.updatedAt ?? row?.updated_at;
  return v === undefined ? undefined : v;
}

/**
 * Coarse token set used by recallProfile: ASCII words (≥2 chars) plus CJK
 * bigrams (single-char runs stay whole), stopwords dropped. Exported for
 * tests / diagnostics.
 */
export function recallTokens(text) {
  const out = new Set();
  const s = String(text ?? "").toLowerCase();
  for (const m of s.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length >= 2 && !RECALL_STOPWORDS.has(t)) out.add(t);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) {
      if (!RECALL_STOPWORDS.has(run)) out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const bi = run.slice(i, i + 2);
      if (!RECALL_STOPWORDS.has(bi)) out.add(bi);
    }
  }
  return out;
}

function pushUnique(list, seen, item) {
  if (seen.has(item.citation)) return;
  seen.add(item.citation);
  list.push(item);
}

function emptyProfileFields() {
  return { goals: [], constraints: [], pains: [], assets: [], note: [] };
}

const FIELD_KINDS = Object.freeze({
  goals: "goal",
  constraints: "constraint",
  pains: "pain",
  assets: "asset",
  note: "note",
});

function normalizeProfile(raw) {
  const fields = emptyProfileFields();
  if (raw === undefined || raw === null) return { fields };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "profile must be an object { goals, constraints, pains, assets, note }" };
  }
  for (const field of ["goals", "constraints", "pains", "assets"]) {
    const list = raw[field];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      return { error: `profile.${field} must be an array of strings` };
    }
    for (let i = 0; i < list.length; i += 1) {
      if (typeof list[i] !== "string") {
        return { error: `profile.${field}[${i}] must be a string` };
      }
      const text = list[i].trim();
      if (!text) continue;
      fields[field].push({
        kind: FIELD_KINDS[field],
        field,
        text,
        citation: `${PROFILE_STORE}#${field}[${i}]`,
        source: { store: PROFILE_STORE, field, index: i },
      });
    }
  }
  const noteRaw = raw.note;
  if (noteRaw !== undefined && noteRaw !== null && typeof noteRaw !== "string") {
    return { error: "profile.note must be a string" };
  }
  const note = typeof noteRaw === "string" ? noteRaw.trim() : "";
  if (note) {
    fields.note.push({
      kind: "note",
      field: "note",
      text: note,
      citation: `${PROFILE_STORE}#note`,
      source: { store: PROFILE_STORE, field: "note" },
    });
  }
  return { fields };
}

function normalizePreferences(raw) {
  if (raw === undefined || raw === null) return { entries: [] };
  let rows;
  if (Array.isArray(raw)) rows = raw;
  else if (typeof raw === "object") rows = Object.entries(raw).map(([topic, value]) => ({ topic, value }));
  else return { error: "preferences must be an array or an object map" };

  const entries = [];
  const seenCitations = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (typeof row === "string") {
      const text = row.trim();
      if (!text) continue;
      const citation = `${PREFERENCES_STORE}#${i}`;
      entries.push({
        kind: "preference",
        field: "preferences",
        text,
        citation,
        source: { store: PREFERENCES_STORE, index: i },
      });
      continue;
    }
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { error: `preferences[${i}] must be a string or { id?, topic?, value? }` };
    }
    const id = str(row.id);
    const topic = str(row.topic) || str(row.key) || str(row.name);
    const value = str(row.value) || str(row.text) || str(row.content);
    if (!topic && !value) {
      return { error: `preferences[${i}] is empty — needs text or topic+value` };
    }
    const text = topic && value ? `${topic}：${value}` : value || topic;
    const citation = `${PREFERENCES_STORE}#${id || i}`;
    if (seenCitations.has(citation)) {
      return { error: `duplicate preference id: ${id}` };
    }
    seenCitations.add(citation);
    const asOf = asOfOf(row);
    entries.push({
      kind: "preference",
      field: "preferences",
      text,
      ...(id ? { id } : {}),
      ...(topic && value ? { topic, value } : {}),
      ...(asOf !== undefined ? { as_of: asOf } : {}),
      citation,
      source: { store: PREFERENCES_STORE, ...(id ? { id } : { index: i }) },
    });
  }
  return { entries };
}

function normalizeDecisions(raw) {
  if (raw === undefined || raw === null) return { entries: [] };
  if (!Array.isArray(raw)) return { error: "decisions must be an array" };

  const entries = [];
  const seenIds = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i];
    if (typeof row === "string") {
      const text = row.trim();
      if (!text) continue;
      entries.push({
        kind: "decision",
        field: "decisions",
        text,
        citation: `${DECISIONS_STORE}#${i}`,
        source: { store: DECISIONS_STORE, index: i },
      });
      continue;
    }
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { error: `decisions[${i}] must be a string or an object` };
    }
    const id = str(row.id);
    if (id) {
      if (seenIds.has(id)) return { error: `duplicate decision id: ${id}` };
      seenIds.add(id);
    }
    const question = str(row.question) || str(row.title);
    const choice = str(row.choice) || str(row.answer) || str(row.outcome);
    const plain = str(row.summary) || str(row.decision) || str(row.text) || str(row.statement);
    let text = plain;
    if (!text && question && choice) text = `${question} → ${choice}`;
    if (!text) text = question || choice;
    if (!text) {
      return { error: `decisions[${i}] is empty — needs summary/text or question+choice` };
    }
    const citation = `${DECISIONS_STORE}#${id || i}`;
    const decidedAt = row.decidedAt ?? row.decided_at ?? row.at ?? row.as_of ?? row.asOf;
    entries.push({
      kind: "decision",
      field: "decisions",
      text,
      ...(id ? { id } : {}),
      ...(choice ? { choice } : {}),
      ...(decidedAt !== undefined ? { as_of: decidedAt } : {}),
      citation,
      source: { store: DECISIONS_STORE, ...(id ? { id } : { index: i }) },
    });
  }
  return { entries };
}

function normalizeMemories(raw) {
  if (raw === undefined || raw === null) return { entries: [] };
  if (!Array.isArray(raw)) return { error: "memories must be an array of 永忆 pages" };

  const entries = [];
  const seenIds = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i];
    if (typeof row === "string") {
      const text = row.trim();
      if (!text) continue;
      entries.push({
        kind: "memory",
        field: "memories",
        text,
        citation: `${MEMORY_STORE}#${i}`,
        source: { store: MEMORY_STORE, index: i },
      });
      continue;
    }
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { error: `memories[${i}] must be a string or an object` };
    }
    const id = str(row.id) || str(row.pageId) || str(row.page_id) || str(row.slug);
    if (id) {
      if (seenIds.has(id)) return { error: `duplicate memory id: ${id}` };
      seenIds.add(id);
    }
    const title = str(row.title);
    const body = str(row.text) || str(row.content) || str(row.body) || str(row.summary);
    const text = title && body ? `${title}：${body}` : body || title;
    if (!text) {
      return { error: `memories[${i}] is empty — needs text/content/title` };
    }
    const asOf = asOfOf(row);
    entries.push({
      kind: "memory",
      field: "memories",
      text,
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
      ...(asOf !== undefined ? { as_of: asOf } : {}),
      citation: `${MEMORY_STORE}#${id || i}`,
      source: { store: MEMORY_STORE, ...(id ? { id } : { index: i }) },
    });
  }
  return { entries };
}

function detectFields(query) {
  const q = query.toLowerCase();
  const hits = [];
  for (const field of RECALL_FIELDS) {
    const words = FIELD_KEYWORDS[field];
    if (words.some((w) => q.includes(w.toLowerCase()))) hits.push(field);
  }
  return hits;
}

function asksWholeProfile(query) {
  const q = query.toLowerCase();
  return WHOLE_PROFILE_KEYWORDS.some((w) => q.includes(w.toLowerCase()));
}

function entryMatchesTokens(entry, tokens) {
  if (tokens.size === 0) return false;
  const hay = entry.text.toLowerCase();
  for (const t of tokens) {
    if (hay.includes(t)) return true;
  }
  return false;
}

function formatRecallAnswer(recalled, missing, query) {
  const lines = [];
  if (recalled.length > 0) {
    lines.push(query ? "已从记忆召回并引用（无需重复询问）：" : "记忆全景（已采集）：");
    for (const item of recalled) {
      const label = FIELD_LABELS[item.field] ?? item.field;
      lines.push(`- [${label}] ${item.text}（引用：${item.citation}）`);
    }
  }
  if (missing.length > 0) {
    lines.push(`${UNCOLLECTED}项：`);
    for (const m of missing) {
      if (m.field === "query") {
        lines.push(`- 「${m.topic}」：${UNCOLLECTED}（记忆中没有记录，不臆测）`);
      } else {
        lines.push(`- [${m.label}] ${UNCOLLECTED}（记忆中没有记录，不臆测）`);
      }
    }
  }
  return lines.join("\n");
}

/**
 * Recall the owner's full memory for a question and quote it with citations.
 *
 * Input: { query?, profile?, preferences?, decisions?, memories? }
 *   query        — natural-language question / topic. Empty → whole-profile
 *                  snapshot. Field keywords (约束 / 偏好 / 决定 …) select a
 *                  field; remaining tokens match item text across all stores.
 *   profile      — business profile in the server/steward-profile.js shape:
 *                  { goals, constraints, pains, assets, note }.
 *   preferences  — preference entries: strings, { id?, topic?, value? }, or a
 *                  plain { topic: value } map.
 *   decisions    — historical decisions: strings or { id?, summary?/decision?/
 *                  text?, question?, choice?, decidedAt? }.
 *   memories     — 永忆 pages: strings or { id?, title?, text?/content?/body?,
 *                  as_of? }.
 *
 * Returns:
 *   • { ok:true, query, recalled:[{ kind, field, text, citation, source,
 *       as_of?, id?, topic?, value?, choice?, title? }], citations, missing:
 *       [{ field, label?, topic?, status:"未采集", asked? }], uncollected,
 *       complete, askAgain:false, answer }
 *   • malformed input → { ok:false, error }
 *
 * Invariants:
 *   - Every recalled fact carries a citable reference (store#location) and
 *     the answer quotes it — 召回并引用.
 *   - A field that was never captured is reported as 「未采集」 with no
 *     invented content — 不臆测填充.
 *   - askAgain is always false: recalled facts are quoted, not re-asked.
 */
export function recallProfile(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "recallProfile input must be an object carrying memory reads" };
  }
  const queryRaw = input.query;
  if (queryRaw !== undefined && queryRaw !== null && typeof queryRaw !== "string") {
    return { ok: false, error: "query must be a string" };
  }
  const query = typeof queryRaw === "string" ? queryRaw.trim() : "";

  const profileNorm = normalizeProfile(input.profile);
  if (profileNorm.error) return { ok: false, error: profileNorm.error };
  const prefNorm = normalizePreferences(input.preferences);
  if (prefNorm.error) return { ok: false, error: prefNorm.error };
  const decNorm = normalizeDecisions(input.decisions);
  if (decNorm.error) return { ok: false, error: decNorm.error };
  const memNorm = normalizeMemories(input.memories);
  if (memNorm.error) return { ok: false, error: memNorm.error };

  const byField = {
    goals: profileNorm.fields.goals,
    constraints: profileNorm.fields.constraints,
    pains: profileNorm.fields.pains,
    assets: profileNorm.fields.assets,
    note: profileNorm.fields.note,
    preferences: prefNorm.entries,
    decisions: decNorm.entries,
    memories: memNorm.entries,
  };
  const allEntries = RECALL_FIELDS.flatMap((field) => byField[field]);

  const recalled = [];
  const seen = new Set();
  const missing = [];

  const snapshot = !query || asksWholeProfile(query);
  if (snapshot) {
    for (const field of RECALL_FIELDS) {
      const entries = byField[field];
      if (entries.length === 0) {
        missing.push({ field, label: FIELD_LABELS[field], status: UNCOLLECTED });
      } else {
        for (const entry of entries) pushUnique(recalled, seen, entry);
      }
    }
  } else {
    const askedFields = detectFields(query);
    for (const field of askedFields) {
      const entries = byField[field];
      if (entries.length === 0) {
        missing.push({ field, label: FIELD_LABELS[field], status: UNCOLLECTED, asked: query });
      } else {
        for (const entry of entries) pushUnique(recalled, seen, entry);
      }
    }
    const tokens = recallTokens(query);
    for (const entry of allEntries) {
      if (entryMatchesTokens(entry, tokens)) pushUnique(recalled, seen, entry);
    }
    if (recalled.length === 0 && missing.length === 0) {
      missing.push({ field: "query", label: query, topic: query, status: UNCOLLECTED, asked: query });
    }
  }

  return {
    ok: true,
    query: query || null,
    recalled,
    citations: recalled.map((entry) => entry.citation),
    missing,
    uncollected: missing.length > 0,
    complete: recalled.length > 0 && missing.length === 0,
    askAgain: false,
    answer: formatRecallAnswer(recalled, missing, snapshot ? "" : query),
  };
}

// ── decideByMandate ──────────────────────────────────────────────────────────

function normalizeAction(raw) {
  if (typeof raw === "string") {
    const id = raw.trim();
    if (!id) return { error: "action id is required" };
    return { action: { id } };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "action must be a non-empty string or an object with id" };
  }
  const id = str(raw.id);
  if (!id) return { error: "action.id is required" };
  const action = { id };
  if (raw.risk !== undefined && raw.risk !== null) {
    if (typeof raw.risk !== "string" || !raw.risk.trim()) {
      return { error: "action.risk must be a non-empty string" };
    }
    action.risk = raw.risk.trim();
  }
  if (raw.revocable !== undefined) action.revocable = raw.revocable === true;
  if (raw.outbound !== undefined) action.outbound = raw.outbound === true;
  if (raw.contentArgs !== undefined && raw.contentArgs !== null) {
    if (!Array.isArray(raw.contentArgs) || raw.contentArgs.some((x) => typeof x !== "string")) {
      return { error: "action.contentArgs must be an array of strings" };
    }
    action.contentArgs = raw.contentArgs;
  }
  return { action };
}

function normalizeUsage(raw) {
  if (raw === undefined || raw === null) return { usage: { count: 0, amount: 0 } };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "usage must be an object { count?, amount? }" };
  }
  const count = Number.isFinite(raw.count) && raw.count > 0 ? raw.count : 0;
  const amount = Number.isFinite(raw.amount) && raw.amount > 0 ? raw.amount : 0;
  return { usage: { count, amount } };
}

function normalizePrincipal(raw) {
  if (raw === undefined || raw === null) return { principal: { kind: "agent" } };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "principal must be an object { kind }" };
  }
  return { principal: { ...raw } };
}

function declaredModeFor(block, actionId) {
  if (!block) return null;
  const rule = block.actions && typeof block.actions === "object" ? block.actions[actionId] : null;
  const mode = rule?.mode ?? block.mode ?? MODES.advise;
  return isMode(mode) ? mode : MODES.advise;
}

function effectiveLimitsFor(block, actionId) {
  if (!block) return { count: 0, amount: 0 };
  const rule = block.actions && typeof block.actions === "object" ? block.actions[actionId] : null;
  return {
    count: rule?.limits?.count ?? block.limits?.count ?? null,
    amount: rule?.limits?.amount ?? block.limits?.amount ?? null,
  };
}

function buildAuditRecord({ at, domain, actionId, requestedMode, resolvedMode, reasons, usage, limits, mandateRef, outcome }) {
  return {
    ledger: AUDIT_LEDGER,
    contract: MANDATE_CONTRACT,
    kind: AUDIT_KIND,
    at,
    domain,
    action: actionId,
    requestedMode,
    resolvedMode,
    outcome,
    reasons: [...reasons],
    usage: { count: usage.count, amount: usage.amount },
    limits: { count: limits.count, amount: limits.amount },
    mandateRef: { ...mandateRef },
  };
}

/**
 * Resolve one domain request against the personal mandate.
 *
 * Input: { mandate? | policy?, domain, action, args?, usage?, now?,
 *          principal?, declaredSources?, sensitiveTerms?, requestLevels? }
 *   mandate  — personal-mandate policy (lib/personal-mandate.js v2 shape
 *              { version, domains } or legacy flat ops shape; null/absent =
 *              nothing configured). Alias: policy.
 *   domain   — one of DOMAINS (ops / external-comms / advancement / research).
 *   action   — action id string or { id, risk?, revocable?, outbound?,
 *              contentArgs? }. The id identifies the action for per-action
 *              rules and the audit record.
 *   usage    — { count?, amount? } consumed in this domain window.
 *   now      — clock (ms), defaults to Date.now().
 *   principal— defaults to { kind: "agent" } (the steward twin holds the
 *              mandate); a non-agent principal has no mandate → advise.
 *   args / declaredSources / sensitiveTerms / requestLevels — forwarded to
 *              resolveMandate for outbound disclosure / read-scope checks.
 *
 * Returns one of the verdicts (all ok:true for well-formed input):
 *   • advise   — unconfigured domain falls back to advise (zero execution
 *                quota,只给建议); also configured mode advise / fallback.
 *   • draft    — the mandate permits draft only (no execution).
 *   • execute  — act-notify inside the authorized range: allowed + executed +
 *                notified immediately via `notification`.
 *   • denied   — out-of-authority action: refused (executed:false) and an
 *                audit record is emitted in `audit` / `auditRecord`.
 * Malformed input → { ok:false, error }.
 */
export function decideByMandate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "decideByMandate input must be an object" };
  }
  const domain = str(input.domain).toLowerCase();
  if (!domain) return { ok: false, error: "domain is required" };
  if (!isDomain(domain)) {
    return { ok: false, error: `unknown mandate domain: ${domain} (expected one of ${DOMAINS.join(", ")})` };
  }
  const act = normalizeAction(input.action);
  if (act.error) return { ok: false, error: act.error };
  const action = act.action;

  const usageNorm = normalizeUsage(input.usage);
  if (usageNorm.error) return { ok: false, error: usageNorm.error };
  const usage = usageNorm.usage;

  const principalNorm = normalizePrincipal(input.principal);
  if (principalNorm.error) return { ok: false, error: principalNorm.error };
  const principal = principalNorm.principal;

  if (input.args !== undefined && input.args !== null && (typeof input.args !== "object" || Array.isArray(input.args))) {
    return { ok: false, error: "args must be an object" };
  }
  const now = Number.isFinite(input.now) ? input.now : Date.now();

  const policyInput = input.mandate !== undefined ? input.mandate : input.policy;
  const normalized = normalizeMandatePolicy(policyInput ?? null);
  if (!normalized.ok) return { ok: false, error: normalized.error };
  const policy = normalized.policy;
  const block = policy.domains[domain] ?? null;

  const resolved = resolveMandate({
    policy,
    domain,
    action,
    args: input.args && typeof input.args === "object" ? input.args : {},
    usage,
    principal,
    now,
    declaredSources: Array.isArray(input.declaredSources) ? input.declaredSources : [],
    sensitiveTerms: Array.isArray(input.sensitiveTerms) ? input.sensitiveTerms : [],
    requestLevels: Array.isArray(input.requestLevels) ? input.requestLevels : [],
  });
  const reasons = Array.isArray(resolved.reasons) ? [...resolved.reasons] : [];
  const resolvedMode = resolved.mode ?? MODES.advise;
  const mandateRef = resolved.mandateRef ? { ...resolved.mandateRef } : { domain, actionId: action.id };

  // 1) Unconfigured domain → advise floor, zero execution quota.
  if (!block) {
    return {
      ok: true,
      verdict: "advise",
      domain,
      action: action.id,
      allowed: false,
      executed: false,
      notified: false,
      notify: false,
      adviseOnly: true,
      zeroQuota: true,
      mode: MODES.advise,
      requestedMode: null,
      resolvedMode,
      reasons,
      violations: [],
      tier: null,
      disclosure: resolved.disclose ?? null,
      mandateRef,
      audit: [],
      auditRecord: null,
      message: "该域未配置委托状，回落 advise：只给建议，无执行额度",
    };
  }

  const declaredMode = declaredModeFor(block, action.id);
  const autoDeclared = MODE_RANK[declaredMode] >= MODE_RANK[MODES["act-notify"]];
  const violations = reasons.filter((r) => DENIAL_REASON_SET.has(r));
  const readOutOfScope = violations.includes("read_out_of_scope");
  // A principal that holds no mandate (fallback) is not an out-of-authority
  // act — no mandate applies, so the floor is advise (fallback → advise).
  const isFallback = resolved.decision === DECISION.FALLBACK;
  const downgradedFromAuto = autoDeclared && resolved.decision !== DECISION.EXECUTE && !isFallback;
  const isDenied = downgradedFromAuto || readOutOfScope;

  // 2) Out-of-authority action → refuse + emit audit record.
  if (isDenied) {
    const limits = effectiveLimitsFor(block, action.id);
    const auditRecord = buildAuditRecord({
      at: now,
      domain,
      actionId: action.id,
      requestedMode: declaredMode,
      resolvedMode,
      outcome: "denied",
      reasons: violations.length > 0 ? violations : reasons,
      usage,
      limits,
      mandateRef,
    });
    return {
      ok: true,
      verdict: "denied",
      domain,
      action: action.id,
      allowed: false,
      executed: false,
      notified: false,
      notify: false,
      zeroQuota: true,
      mode: resolvedMode,
      requestedMode: declaredMode,
      resolvedMode,
      reasons,
      violations,
      tier: null,
      disclosure: resolved.disclose ?? null,
      mandateRef,
      audit: [auditRecord],
      auditRecord,
      message: `越权动作被拒并记审计：${(violations.length > 0 ? violations : reasons).join("、")}`,
    };
  }

  // 3) act-notify within the authorized range → execute + immediate notify.
  if (resolved.decision === DECISION.EXECUTE) {
    const notification = {
      contract: NOTIFICATION_CONTRACT,
      channel: NOTIFICATION_CHANNEL,
      immediate: true,
      at: now,
      domain,
      action: action.id,
      mode: resolvedMode,
      mandateRef: { ...mandateRef },
      message: `已按委托状（${domain}/${declaredMode}）执行「${action.id}」并即时通报主用户`,
    };
    return {
      ok: true,
      verdict: "execute",
      domain,
      action: action.id,
      allowed: true,
      executed: true,
      notified: true,
      notify: true,
      zeroQuota: false,
      mode: resolvedMode,
      requestedMode: declaredMode,
      resolvedMode,
      reasons,
      violations: [],
      tier: resolved.tier ?? "auto",
      disclosure: resolved.disclose ?? null,
      mandateRef,
      notification,
      audit: [],
      auditRecord: null,
      message: "act-notify 授权范围内执行并即时通报",
    };
  }

  // 4) Configured draft → draft only, no execution quota.
  if (resolved.decision === DECISION.DRAFT) {
    return {
      ok: true,
      verdict: "draft",
      domain,
      action: action.id,
      allowed: false,
      executed: false,
      notified: false,
      notify: false,
      zeroQuota: true,
      mode: MODES.draft,
      requestedMode: declaredMode,
      resolvedMode,
      reasons,
      violations: [],
      tier: resolved.tier ?? "inline",
      disclosure: resolved.disclose ?? null,
      mandateRef,
      audit: [],
      auditRecord: null,
      message: "委托状仅授权 draft：只草拟不执行",
    };
  }

  // 5) advise / fallback → advice only, zero execution quota.
  return {
    ok: true,
    verdict: "advise",
    domain,
    action: action.id,
    allowed: false,
    executed: false,
    notified: false,
    notify: false,
    adviseOnly: true,
    zeroQuota: true,
    mode: MODES.advise,
    requestedMode: declaredMode,
    resolvedMode,
    reasons,
    violations: [],
    tier: null,
    disclosure: resolved.disclose ?? null,
    mandateRef,
    audit: [],
    auditRecord: null,
    message: "委托状为 advise：只给建议，无执行额度",
  };
}