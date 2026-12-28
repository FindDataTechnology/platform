// ── Policy scope interpretation with clause-level citations (gov-politics us-gov-policy-scope-citation) ──
//
// Reads the virtual/zhengxin MCP response for "policy document scope interpretation":
//
//   · every reading must anchor to a clause-level original-text position
//     (条/款/段), quote the original text, interpret it and carry a citation
//     ref; any missing piece surfaces as an explicit gap with a reason and is
//     never fabricated
//   · conflicting clauses on the same question stay side by side — both
//     original texts and both interpretations remain in conflicts[].readings
//     and in the flat readings list; the normalizer never silently picks one
//   · the judgment envelope is validated fail-closed against the contract
//     fields (conclusion / evidence[] with ref / confidence in high|medium|low /
//     may_be_wrong / would_overturn); anything missing is a gap, not a default
//   · would_overturn conditions must be explicit and testable (shares
//     evaluateOverturnCondition with entity-dossier)
//   · action advice is forbidden by contract: text fields and advice-named
//     fields are scanned and flagged (`no_action_advice.ok=false`)
//   · askPolicyScope answers questions about 作用对象 / 生效期限 from the
//     normalized readings/conflicts only; a topic with no reading returns an
//     explicit gap with reason and never invents a clause

import { CONFIDENCE_LEVELS, evaluateOverturnCondition, findActionAdvice } from "./entity-dossier.js";

export const POLICY_SCOPE_SCHEMA = "policy-scope-citation/v1";
export const POLICY_TOPICS = Object.freeze(["scope", "effective_period"]);

const SCOPE_TOPIC_RE = /(?:作用对象|适用对象|适用范围|适用主体|对象|scope|applies[_\s-]?to|applicability)/i;
const PERIOD_TOPIC_RE = /(?:生效期限|有效期|生效日期|施行日期|施行|生效|期限|effective[_\s-]?period|valid[_\s-]?until|in[_\s-]?force)/i;

const POLICY_MARKERS = Object.freeze([
  "readings",
  "clauses",
  "interpretations",
  "citations",
  "findings",
  "conflicts",
  "document",
  "policy",
  "judgment",
  "envelope",
  "judgment_envelope",
  "judgmentEnvelope",
  "question",
  "gaps",
]);

const ADVICE_FIELD_RE = /^(?:recommendations?|advice|action_advice|suggested_actions?|next_actions?|行动建议|建议)$/i;

const NUM = "0-9零〇一二三四五六七八九十百千两";

function text(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value.trim() : String(value).trim();
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstText(...values) {
  for (const value of values) {
    const out = text(value);
    if (out) return out;
  }
  return "";
}

function looksLikePolicyPayload(obj) {
  return isObject(obj) && POLICY_MARKERS.some((key) => obj[key] !== undefined);
}

function parseMcpContent(content) {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (!isObject(item)) continue;
    const rawText = item.text ?? item.data;
    if (typeof rawText !== "string") continue;
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // non-JSON text content is not the policy payload
    }
  }
  return null;
}

/** Unwrap MCP transport wrappers ({content:[{text}], structuredContent, result/data/payload}). */
export function unwrapPolicyPayload(raw) {
  let cur = raw;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return {};
    }
  }
  for (let depth = 0; depth < 5; depth += 1) {
    if (!isObject(cur)) break;
    if (isObject(cur.structuredContent)) {
      cur = cur.structuredContent;
      continue;
    }
    if (cur.content !== undefined) {
      const parsed = parseMcpContent(cur.content);
      if (parsed) {
        cur = parsed;
        continue;
      }
    }
    if (!looksLikePolicyPayload(cur)) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "policyScope", "policy_scope"]) {
        if (isObject(cur[key])) {
          cur = cur[key];
          unwrapped = true;
          break;
        }
      }
      if (unwrapped) continue;
    }
    break;
  }
  return isObject(cur) ? cur : {};
}

/** Normalize a free-form topic label to scope / effective_period (or keep the raw label). */
export function normalizePolicyTopic(value) {
  const raw = text(value);
  if (!raw) return null;
  if (/^(?:scope|applicability|applies_to)$/i.test(raw) || SCOPE_TOPIC_RE.test(raw)) return "scope";
  if (/^(?:effective_period|effective|period|valid_until|in_force)$/i.test(raw) || PERIOD_TOPIC_RE.test(raw)) {
    return "effective_period";
  }
  return raw;
}

/** Detect which story topics (作用对象 / 生效期限) a natural-language question asks about. */
export function detectQuestionTopics(question) {
  const q = text(question);
  const topics = [];
  if (SCOPE_TOPIC_RE.test(q)) topics.push("scope");
  if (PERIOD_TOPIC_RE.test(q)) topics.push("effective_period");
  return topics;
}

function parseAnchorString(value) {
  const label = text(value);
  if (!label) return { label: null, article: null, paragraph: null, segment: null, parsed: false };
  const re = new RegExp(`第\\s*[${NUM}]+\\s*([条款段])`, "g");
  let article = null;
  let paragraph = null;
  let segment = null;
  let match = re.exec(label);
  while (match) {
    const part = match[0].replace(/\s+/g, "");
    if (match[1] === "条" && !article) article = part;
    else if (match[1] === "款" && !paragraph) paragraph = part;
    else if (match[1] === "段" && !segment) segment = part;
    match = re.exec(label);
  }
  return { label, article, paragraph, segment, parsed: Boolean(article || paragraph || segment) };
}

/** Normalize a clause anchor into 条 / 款 / 段 components plus a printable label. */
export function normalizeClauseAnchor(item) {
  const obj = isObject(item) ? item : {};
  const raw =
    obj.anchor ?? obj.clause_anchor ?? obj.clauseAnchor ?? obj.citation_anchor ?? obj.citationAnchor ?? null;
  let article = "";
  let paragraph = "";
  let segment = "";
  let label = "";
  if (isObject(raw)) {
    article = firstText(raw.article, raw.art, raw.tiao, raw.条);
    paragraph = firstText(raw.paragraph, raw.para, raw.kuan, raw.款);
    segment = firstText(raw.segment, raw.duan, raw.subparagraph, raw.段);
    label = firstText(raw.label, raw.anchor, raw.citation, raw.text);
    if (!label && typeof raw.clause === "string") label = text(raw.clause);
  } else if (typeof raw === "string") {
    label = text(raw);
  }
  if (!article) article = firstText(obj.article, obj.art, obj.tiao, obj.条);
  if (!paragraph) paragraph = firstText(obj.paragraph, obj.para, obj.kuan, obj.款);
  if (!segment) segment = firstText(obj.segment, obj.duan, obj.subparagraph, obj.段);
  if (!label) {
    label = firstText(obj.clause_label, obj.clauseLabel, obj.anchor_label, obj.anchorLabel, obj.citation_label, obj.citationLabel);
  }
  if (!label && typeof obj.clause === "string") label = text(obj.clause);
  const parsed = parseAnchorString(label);
  if (!article) article = parsed.article || "";
  if (!paragraph) paragraph = parsed.paragraph || "";
  if (!segment) segment = parsed.segment || "";
  const parts = [article, paragraph, segment].filter(Boolean);
  if (!label) label = parts.join("");
  const clauseLevel = Boolean(article || paragraph || segment || parsed.parsed);
  return {
    article: article || null,
    paragraph: paragraph || null,
    segment: segment || null,
    label: label || null,
    clause_level: clauseLevel,
    complete: Boolean(label && clauseLevel),
  };
}

function normalizeProvenance(raw) {
  const doc = isObject(raw) ? raw : {};
  const source = firstText(doc.source, doc.provider);
  const stableId = firstText(doc.stable_id, doc.stableId, doc.id);
  const asOf = firstText(doc.as_of, doc.asOf, doc.date, doc.retrieved_at, doc.retrievedAt);
  const attribution = firstText(doc.attribution);
  const snapshotVersion = firstText(doc.snapshot_version, doc.snapshotVersion);
  const asOfValid = Boolean(asOf) && Number.isFinite(Date.parse(asOf));
  const missing = [];
  if (!source) missing.push("source");
  if (!stableId) missing.push("stable_id");
  if (!asOf) missing.push("as_of");
  else if (!asOfValid) missing.push("as_of_unparseable");
  if (!attribution) missing.push("attribution");
  return {
    present: isObject(raw),
    source: source || null,
    stable_id: stableId || null,
    as_of: asOf || null,
    as_of_valid: asOfValid,
    attribution: attribution || null,
    snapshot_version: snapshotVersion || null,
    missing,
  };
}

function normalizeDocument(payload) {
  const raw = isObject(payload.document) ? payload.document : isObject(payload.policy) ? payload.policy : {};
  return {
    id:
      firstText(raw.id, raw.document_id, raw.documentId, raw.doc_id, raw.docId, payload.document_id, payload.documentId, payload.doc_id) ||
      null,
    title: firstText(raw.title, raw.name, payload.title) || null,
    provenanceRaw: raw.provenance !== undefined ? raw.provenance : payload.provenance,
  };
}

function normalizeStringList(value) {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  const single = text(value);
  if (!single) return [];
  return single
    .split(/[,，;；]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeReading(raw, index, ctx) {
  const item = isObject(raw) ? raw : {};
  const id =
    firstText(item.id, item.reading_id, item.readingId, item.clause_id, item.clauseId) || `reading-${index + 1}`;
  const topicRaw = firstText(item.topic, item.dimension, item.field, item.aspect, item.question);
  const topic = normalizePolicyTopic(topicRaw);
  const anchor = normalizeClauseAnchor(item);
  const quote = firstText(
    item.quote,
    item.verbatim,
    item.excerpt,
    item.original_text,
    item.originalText,
    item.source_text,
    item.sourceText,
    item.clause_text,
    item.clauseText,
  );
  const interpretation = firstText(
    item.interpretation,
    item.reading,
    item.analysis,
    item.commentary,
    item.explanation,
    item.meaning,
    item.summary,
  );
  const explicitRef = firstText(
    item.ref,
    item.stable_id,
    item.stableId,
    item.citation_ref,
    item.citationRef,
    item.source_ref,
    item.sourceRef,
  );
  let ref = explicitRef;
  let refDerived = false;
  if (!ref && ctx.provenance.stable_id && anchor.complete && quote) {
    ref = `${ctx.provenance.stable_id}#${anchor.label}`;
    refDerived = true;
  }
  const reading = {
    id,
    topic,
    topic_raw: topicRaw || null,
    anchor,
    quote: quote || null,
    interpretation: interpretation || null,
    ref: ref || null,
    ref_derived: refDerived,
    conflict_group: firstText(item.conflict_group, item.conflictGroup) || null,
    conflict_with: normalizeStringList(
      item.conflict_with ?? item.conflictWith ?? item.conflicts_with ?? item.conflictsWith,
    ),
    conflict_ids: [],
    citation_complete: Boolean(anchor.complete && quote && ref),
    anchor_missing: !anchor.complete,
    quote_missing: !quote,
    interpretation_missing: !interpretation,
    provenance_missing: !ref,
  };
  if (!topic) ctx.gaps.push({ stage: "reading", reason: "topic_missing", item: id });
  if (!anchor.complete) {
    ctx.gaps.push({
      stage: "citation",
      reason: anchor.label ? "anchor_not_clause_level" : "anchor_missing",
      item: id,
    });
  }
  if (!quote) ctx.gaps.push({ stage: "citation", reason: "quote_missing", item: id });
  if (!interpretation) ctx.gaps.push({ stage: "reading", reason: "interpretation_missing", item: id });
  if (!ref) ctx.gaps.push({ stage: "citation", reason: "ref_missing", item: id });
  return reading;
}

function collectRawReadings(payload) {
  let primary = [];
  for (const key of ["readings", "items", "clauses", "interpretations", "citations", "findings"]) {
    if (Array.isArray(payload[key])) {
      primary = payload[key];
      break;
    }
  }
  const rawReadings = [...primary];
  const conflictBlocks = [];
  if (Array.isArray(payload.conflicts)) conflictBlocks.push(...payload.conflicts);
  else if (isObject(payload.conflicts)) conflictBlocks.push(...Object.values(payload.conflicts));
  for (const block of conflictBlocks) {
    if (!isObject(block)) continue;
    for (const key of ["readings", "sides", "clauses", "items", "quotes"]) {
      if (!Array.isArray(block[key])) continue;
      for (const side of block[key]) {
        if (!isObject(side)) continue;
        const isFullReading =
          side.quote !== undefined ||
          side.original_text !== undefined ||
          side.originalText !== undefined ||
          side.interpretation !== undefined ||
          side.anchor !== undefined;
        if (!isFullReading) continue;
        const already = rawReadings.some((raw) => {
          if (!isObject(raw)) return false;
          if (raw === side) return true;
          const sideKey = firstText(side.id, side.reading_id, side.clause_id, side.ref);
          const rawKey = firstText(raw.id, raw.reading_id, raw.clause_id, raw.ref);
          if (sideKey && rawKey && sideKey === rawKey) return true;
          const sideRef = firstText(side.ref, side.stable_id);
          const rawRef = firstText(raw.ref, raw.stable_id);
          return Boolean(sideRef && rawRef && sideRef === rawRef);
        });
        if (!already) rawReadings.push(side);
      }
    }
  }
  return rawReadings;
}

function conflictSide(reading) {
  return {
    id: reading.id,
    topic: reading.topic,
    anchor: reading.anchor,
    quote: reading.quote,
    interpretation: reading.interpretation,
    ref: reading.ref,
    citation_complete: reading.citation_complete,
    quote_missing: reading.quote_missing,
    anchor_missing: reading.anchor_missing,
    interpretation_missing: reading.interpretation_missing,
    missing: !reading.citation_complete,
  };
}

function missingConflictSide(key) {
  return {
    id: key || null,
    topic: null,
    anchor: { article: null, paragraph: null, segment: null, label: null, clause_level: false, complete: false },
    quote: null,
    interpretation: null,
    ref: null,
    citation_complete: false,
    quote_missing: true,
    anchor_missing: true,
    interpretation_missing: true,
    missing: true,
  };
}

function finalizeConflictGroup(id, topic, reason, sides, gaps) {
  if (sides.length === 0) {
    gaps.push({ stage: "conflict", reason: "conflict_no_sides", conflict: id });
  } else if (sides.length < 2) {
    gaps.push({ stage: "conflict", reason: "conflict_single_sided", conflict: id });
  }
  const incompleteSides = sides.filter((side) => !side.citation_complete || !side.quote || !side.interpretation);
  for (const side of incompleteSides) {
    gaps.push({ stage: "conflict", reason: "side_citation_missing", conflict: id, item: side.id });
  }
  const status = sides.length >= 2 && incompleteSides.length === 0 ? "conflict" : "incomplete";
  return {
    id,
    topic: topic || sides.find((side) => side.topic)?.topic || null,
    status,
    resolved: false,
    silent_choice: false,
    reason: reason || null,
    reading_count: sides.length,
    readings: sides,
  };
}

function processConflicts(payload, readings, rawToReading, gaps) {
  const byId = new Map();
  const byRef = new Map();
  for (const reading of readings) {
    byId.set(reading.id, reading);
    if (reading.ref) byRef.set(reading.ref, reading);
  }
  const implicitGroups = new Map();
  for (const reading of readings) {
    if (!reading.conflict_group) continue;
    if (!implicitGroups.has(reading.conflict_group)) implicitGroups.set(reading.conflict_group, []);
    implicitGroups.get(reading.conflict_group).push(reading);
  }

  const rawGroups = [];
  if (Array.isArray(payload.conflicts)) rawGroups.push(...payload.conflicts);
  else if (isObject(payload.conflicts)) {
    for (const [key, value] of Object.entries(payload.conflicts)) {
      if (Array.isArray(value)) rawGroups.push({ id: key, readings: value });
      else if (isObject(value)) rawGroups.push({ id: firstText(value.id, key), ...value });
    }
  }

  const conflicts = [];
  const usedGroupIds = new Set();
  const memberIdsByGroup = new Map();
  const pushSide = (sides, seen, reading, groupId) => {
    if (!reading || seen.has(reading.id)) return;
    seen.add(reading.id);
    sides.push(conflictSide(reading));
    if (!memberIdsByGroup.has(groupId)) memberIdsByGroup.set(groupId, new Set());
    memberIdsByGroup.get(groupId).add(reading.id);
    if (!reading.conflict_ids.includes(groupId)) reading.conflict_ids.push(groupId);
  };
  const resolveSide = (rawSide) => {
    if (isObject(rawSide)) {
      const direct = rawToReading.get(rawSide);
      if (direct) return direct;
      const key = firstText(
        rawSide.ref,
        rawSide.id,
        rawSide.reading_id,
        rawSide.readingId,
        rawSide.clause_id,
        rawSide.clauseId,
      );
      if (!key) return null;
      return { reading: byId.get(key) ?? byRef.get(key) ?? null, key };
    }
    const key = text(rawSide);
    if (!key) return { reading: null, key: "" };
    return { reading: byId.get(key) ?? byRef.get(key) ?? null, key };
  };

  rawGroups.forEach((rawGroup, index) => {
    const group = isObject(rawGroup) ? rawGroup : {};
    const id =
      firstText(group.id, group.conflict_id, group.conflictId, group.group) || `conflict-${index + 1}`;
    usedGroupIds.add(id);
    const topic = normalizePolicyTopic(firstText(group.topic, group.dimension, group.field, group.question));
    const reason = firstText(group.reason, group.detail, group.note) || null;
    const sides = [];
    const seen = new Set();
    const rawSides = [
      ...(Array.isArray(group.readings) ? group.readings : []),
      ...(Array.isArray(group.sides) ? group.sides : []),
      ...(Array.isArray(group.clauses) ? group.clauses : []),
      ...(Array.isArray(group.items) ? group.items : []),
      ...(Array.isArray(group.quotes) ? group.quotes : []),
      ...(Array.isArray(group.refs) ? group.refs : []),
      ...(Array.isArray(group.reading_ids) ? group.reading_ids : []),
      ...(Array.isArray(group.readingIds) ? group.readingIds : []),
      ...(Array.isArray(group.clause_ids) ? group.clause_ids : []),
      ...(Array.isArray(group.clauseIds) ? group.clauseIds : []),
      ...(Array.isArray(group.clause_refs) ? group.clause_refs : []),
      ...(Array.isArray(group.clauseRefs) ? group.clauseRefs : []),
      ...(Array.isArray(group.ids) ? group.ids : []),
    ];
    for (const rawSide of rawSides) {
      const resolved = resolveSide(rawSide);
      if (!resolved) {
        gaps.push({ stage: "conflict", reason: "side_reading_missing", conflict: id });
        continue;
      }
      if (isObject(rawSide) && rawToReading.has(rawSide)) {
        pushSide(sides, seen, rawToReading.get(rawSide), id);
        continue;
      }
      const reading = resolved.reading;
      if (reading) {
        pushSide(sides, seen, reading, id);
      } else {
        const key = resolved.key || null;
        sides.push(missingConflictSide(key));
        gaps.push({ stage: "conflict", reason: "side_reading_missing", conflict: id, ...(key ? { ref: key } : {}) });
      }
    }
    const implicit = implicitGroups.get(id) ?? [];
    for (const reading of implicit) pushSide(sides, seen, reading, id);
    conflicts.push(finalizeConflictGroup(id, topic, reason, sides, gaps));
  });

  for (const [groupId, members] of implicitGroups) {
    if (usedGroupIds.has(groupId)) continue;
    const sides = [];
    const seen = new Set();
    for (const reading of members) pushSide(sides, seen, reading, groupId);
    conflicts.push(finalizeConflictGroup(groupId, null, null, sides, gaps));
    usedGroupIds.add(groupId);
  }

  // conflict_with pairs not already covered by a shared conflict group.
  const coveredPairs = new Set();
  for (const group of conflicts) {
    const ids = group.readings.map((side) => side.id).filter(Boolean).sort();
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) coveredPairs.add(`${ids[i]}|${ids[j]}`);
    }
  }
  for (const reading of readings) {
    for (const targetKey of reading.conflict_with) {
      const other = byId.get(targetKey) ?? byRef.get(targetKey);
      if (!other) {
        gaps.push({
          stage: "conflict",
          reason: "side_reading_missing",
          conflict: `conflict:${reading.id}`,
          ref: targetKey,
        });
        continue;
      }
      const pairKey = [reading.id, other.id].sort().join("|");
      if (coveredPairs.has(pairKey)) continue;
      const id = `conflict:${pairKey}`;
      const sides = [conflictSide(reading), conflictSide(other)];
      if (!reading.conflict_ids.includes(id)) reading.conflict_ids.push(id);
      if (!other.conflict_ids.includes(id)) other.conflict_ids.push(id);
      conflicts.push(finalizeConflictGroup(id, reading.topic === other.topic ? reading.topic : null, null, sides, gaps));
      usedGroupIds.add(id);
      coveredPairs.add(pairKey);
    }
  }

  return conflicts;
}

function splitConditionValue(value) {
  if (Array.isArray(value)) return value;
  if (isObject(value)) {
    if (Array.isArray(value.conditions)) return value.conditions;
    if (Array.isArray(value.items)) return value.items;
    return [value];
  }
  const raw = text(value);
  if (!raw) return [];
  return raw
    .split(/\n+|；|;/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function normalizeEvidenceItem(item, index) {
  if (typeof item === "string") {
    const ref = text(item);
    return ref ? { ref, note: null, quote: null, index, provenance_missing: false } : null;
  }
  if (!isObject(item)) return null;
  const source = isObject(item.source) ? item.source : {};
  const ref = firstText(
    item.ref,
    item.stable_id,
    item.stableId,
    item.source_ref,
    item.sourceRef,
    item.source_id,
    item.url,
    source.ref,
    source.stable_id,
    source.url,
    source.id,
    typeof item.source === "string" ? item.source : "",
  );
  const note = firstText(item.note, item.note_text, item.summary, item.detail);
  const quote = firstText(item.quote, item.excerpt, item.original_text, item.originalText);
  if (!ref && !note && !quote) return null;
  return { ref: ref || null, note: note || null, quote: quote || null, index, provenance_missing: !ref };
}

function looksLikeEnvelope(obj) {
  return (
    isObject(obj) &&
    [
      "conclusion",
      "claim",
      "statement",
      "evidence",
      "confidence",
      "may_be_wrong",
      "mayBeWrong",
      "would_overturn",
      "wouldOverturn",
    ].some((key) => obj[key] !== undefined)
  );
}

function extractEnvelopeCandidates(payload) {
  const out = [];
  for (const key of ["judgment", "envelope", "judgment_envelope", "judgmentEnvelope", "assertion", "envelopes"]) {
    const block = payload[key];
    if (Array.isArray(block)) {
      for (const item of block) if (looksLikeEnvelope(item)) out.push(item);
    } else if (isObject(block)) {
      if (Array.isArray(block.items)) {
        for (const item of block.items) if (looksLikeEnvelope(item)) out.push(item);
      } else if (looksLikeEnvelope(block)) {
        out.push(block);
      }
    }
  }
  return [...new Set(out)];
}

function normalizeEnvelopeItem(raw) {
  const gaps = [];
  const conclusion = firstText(raw.conclusion, raw.claim, raw.statement);
  if (!conclusion) gaps.push({ field: "conclusion", reason: "missing" });

  const evidenceRaw = raw.evidence ?? raw.evidence_chain ?? raw.evidenceChain ?? raw.evidence_list;
  const evidence = [];
  let sawEvidenceGap = false;
  if (Array.isArray(evidenceRaw)) {
    evidenceRaw.forEach((item, index) => {
      const ev = normalizeEvidenceItem(item, index);
      if (!ev) {
        gaps.push({ field: `evidence[${index}]`, reason: "invalid" });
        sawEvidenceGap = true;
        return;
      }
      if (!ev.ref) {
        gaps.push({ field: `evidence[${index}].ref`, reason: "missing" });
        sawEvidenceGap = true;
      }
      evidence.push(ev);
    });
  }
  if (evidence.length === 0 && !sawEvidenceGap) gaps.push({ field: "evidence", reason: "missing" });

  const confidence = text(raw.confidence);
  const confidenceValid = CONFIDENCE_LEVELS.includes(confidence);
  if (!confidence) gaps.push({ field: "confidence", reason: "missing" });
  else if (!confidenceValid) gaps.push({ field: "confidence", reason: "invalid", value: confidence });

  const mayBeWrong = firstText(
    raw.may_be_wrong,
    raw.mayBeWrong,
    raw.where_wrong,
    raw.whereWrong,
    raw.where_i_may_be_wrong,
    raw.whereIMayBeWrong,
  );
  if (!mayBeWrong) gaps.push({ field: "may_be_wrong", reason: "missing" });

  let overturnRaw;
  for (const key of [
    "would_overturn",
    "wouldOverturn",
    "what_would_overturn",
    "whatWouldOverturn",
    "overturn_conditions",
    "overturnConditions",
  ]) {
    if (raw[key] !== undefined && raw[key] !== null) {
      overturnRaw = raw[key];
      break;
    }
  }
  const overturnConditions = splitConditionValue(overturnRaw)
    .map((item) => evaluateOverturnCondition(item))
    .filter((condition) => condition.text || condition.reason !== "empty");
  if (overturnConditions.length === 0) {
    gaps.push({ field: "would_overturn", reason: "missing" });
  } else {
    overturnConditions.forEach((condition, index) => {
      if (!condition.testable) {
        gaps.push({ field: `would_overturn[${index}]`, reason: condition.reason || "not_testable" });
      }
    });
  }
  const wouldOverturn = overturnConditions
    .map((condition) => condition.text)
    .filter(Boolean)
    .join("；");

  return {
    conclusion: conclusion || null,
    evidence,
    confidence: confidence || null,
    confidence_valid: confidenceValid,
    may_be_wrong: mayBeWrong || null,
    would_overturn: wouldOverturn || null,
    overturn_conditions: overturnConditions,
    overturn_testable: overturnConditions.length > 0 && overturnConditions.every((condition) => condition.testable),
    complete: gaps.length === 0,
    gaps,
  };
}

function findAdviceFields(value, seen = new Set(), out = []) {
  if (!isObject(value) || seen.has(value)) return out;
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (ADVICE_FIELD_RE.test(key)) {
      const hasValue = Array.isArray(item)
        ? item.length > 0
        : isObject(item)
          ? Object.keys(item).length > 0
          : text(item) !== "";
      if (hasValue) out.push(`field:${key}`);
    }
    if (Array.isArray(item)) {
      for (const el of item) findAdviceFields(el, seen, out);
    } else if (isObject(item)) {
      findAdviceFields(item, seen, out);
    }
  }
  return out;
}

function normalizeUpstreamGaps(payload) {
  const out = [];
  if (!Array.isArray(payload.gaps)) return out;
  for (const gap of payload.gaps) {
    if (isObject(gap)) {
      out.push({ ...gap, stage: firstText(gap.stage) || "upstream", reason: firstText(gap.reason) || "unspecified" });
    } else if (text(gap)) {
      out.push({ stage: "upstream", reason: text(gap) });
    }
  }
  return out;
}

/**
 * Read a policy-scope interpretation payload (virtual/zhengxin MCP response
 * shape) into clause-anchored readings, side-by-side conflicts and a judgment
 * envelope.
 *
 * @param {unknown} rawInput raw payload or MCP transport wrapper
 */
export function readPolicyScope(rawInput) {
  const payload = unwrapPolicyPayload(rawInput);
  const gaps = [];

  const document = normalizeDocument(payload);
  const provenance = normalizeProvenance(document.provenanceRaw);
  if (!document.id) gaps.push({ stage: "document", reason: "missing_id" });
  if (!document.title) gaps.push({ stage: "document", reason: "missing_title" });
  if (!provenance.present) gaps.push({ stage: "provenance", reason: "missing" });
  else for (const field of provenance.missing) gaps.push({ stage: "provenance", reason: `missing_${field}` });

  const rawReadings = collectRawReadings(payload);
  if (rawReadings.length === 0) {
    const upstreamReason = firstText(payload.reason, payload.detail, payload.message);
    gaps.push({ stage: "readings", reason: "missing", ...(upstreamReason ? { detail: upstreamReason } : {}) });
  }
  const ctx = { provenance, gaps };
  const readings = rawReadings.map((raw, index) => normalizeReading(raw, index, ctx));
  const rawToReading = new Map();
  rawReadings.forEach((raw, index) => {
    rawToReading.set(raw, readings[index]);
  });

  const conflicts = processConflicts(payload, readings, rawToReading, gaps);

  const envelopeCandidates = extractEnvelopeCandidates(payload).map(normalizeEnvelopeItem);
  if (envelopeCandidates.length === 0) gaps.push({ stage: "envelope", reason: "missing" });
  for (const envelope of envelopeCandidates) {
    for (const gap of envelope.gaps) gaps.push({ stage: "envelope", ...gap });
  }
  const envelope = envelopeCandidates.find((item) => item.complete) ?? envelopeCandidates[0] ?? null;
  const envelopeComplete = envelopeCandidates.length > 0 && envelopeCandidates.every((item) => item.complete);
  if (envelopeCandidates.length > 0 && !envelopeComplete) gaps.push({ stage: "envelope", reason: "incomplete" });

  const adviceMatches = findActionAdvice(
    document.title,
    readings.map((reading) => ({
      anchor: reading.anchor,
      quote: reading.quote,
      interpretation: reading.interpretation,
    })),
    conflicts.map((conflict) => ({ reason: conflict.reason, readings: conflict.readings })),
    envelopeCandidates.map((item) => ({
      conclusion: item.conclusion,
      may_be_wrong: item.may_be_wrong,
      would_overturn: item.would_overturn,
      evidence: item.evidence,
    })),
  );
  const adviceFields = findAdviceFields(payload);
  const allAdvice = [...new Set([...adviceMatches, ...adviceFields])];
  const noActionAdvice = { ok: allAdvice.length === 0, matches: allAdvice };
  if (!noActionAdvice.ok) gaps.push({ stage: "guard", reason: "action_advice_detected", matches: allAdvice });

  const upstreamGaps = normalizeUpstreamGaps(payload);
  if (upstreamGaps.length > 0) gaps.push(...upstreamGaps);

  const ok = gaps.length === 0 && envelopeComplete && noActionAdvice.ok;

  return {
    schema: POLICY_SCOPE_SCHEMA,
    question: firstText(payload.question, payload.query) || null,
    document: { id: document.id, title: document.title },
    provenance,
    readings,
    conflicts,
    envelopes: envelopeCandidates,
    envelope,
    envelope_complete: envelopeComplete,
    no_action_advice: noActionAdvice,
    gaps,
    ok,
  };
}

function dedupeGaps(gaps) {
  const seen = new Set();
  const out = [];
  for (const gap of gaps) {
    const key = JSON.stringify(gap);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(gap);
  }
  return out;
}

/**
 * Answer a question about 作用对象 / 生效期限 strictly from normalized readings
 * and conflicts. Never invents a clause: a topic without a reading returns an
 * explicit gap with reason `no_reading_for_topic`.
 *
 * @param {unknown} rawInput raw payload or readPolicyScope() output
 * @param {{question?: string}|string} [options] question text
 */
export function askPolicyScope(rawInput, options = {}) {
  const suppliedQuestion = text(typeof options === "string" ? options : options?.question);
  const result =
    isObject(rawInput) && rawInput.schema === POLICY_SCOPE_SCHEMA && Array.isArray(rawInput.readings)
      ? rawInput
      : readPolicyScope(rawInput);
  const question = suppliedQuestion || result.question || "";
  let topics = detectQuestionTopics(question);
  if (topics.length === 0 && question) {
    const known = new Set(result.readings.map((reading) => reading.topic).filter(Boolean));
    for (const topic of known) {
      if (question.toLowerCase().includes(String(topic).toLowerCase())) topics.push(topic);
    }
  }
  if (topics.length === 0) {
    const gap = { stage: "answer", reason: "question_topic_unrecognized", detail: question || null };
    return {
      ...result,
      question: question || null,
      topics: [],
      answers: [],
      gaps: [...result.gaps, gap],
      ok: false,
    };
  }

  const answerLevelGaps = [];
  const answers = topics.map((topic) => {
    const topicReadings = result.readings.filter((reading) => reading.topic === topic);
    const readingIds = new Set(topicReadings.map((reading) => reading.id));
    const topicConflicts = result.conflicts.filter(
      (conflict) =>
        conflict.topic === topic || (conflict.readings ?? []).some((side) => readingIds.has(side.id)),
    );
    const conflictIds = new Set(topicConflicts.map((conflict) => conflict.id));
    const topicGaps = [];
    if (topicReadings.length === 0) {
      topicGaps.push({ stage: "answer", reason: "no_reading_for_topic", topic });
    }
    for (const gap of result.gaps) {
      if (gap.item && readingIds.has(gap.item)) topicGaps.push(gap);
      else if (gap.conflict && conflictIds.has(gap.conflict)) topicGaps.push(gap);
    }
    const deduped = dedupeGaps(topicGaps);
    for (const gap of deduped) {
      if (gap.stage === "answer") answerLevelGaps.push({ ...gap, topic: gap.topic ?? topic });
    }
    const answerOk =
      topicReadings.length > 0 &&
      topicReadings.every((reading) => reading.citation_complete && !reading.interpretation_missing) &&
      topicConflicts.every((conflict) => conflict.status === "conflict") &&
      deduped.length === 0;
    return { topic, ok: answerOk, readings: topicReadings, conflicts: topicConflicts, gaps: deduped };
  });

  const gaps = [...result.gaps, ...dedupeGaps(answerLevelGaps)];
  return {
    ...result,
    question: question || null,
    topics,
    answers,
    gaps,
    ok: result.ok && answers.length > 0 && answers.every((answer) => answer.ok),
  };
}