// ── Entity dossier with judgment envelope (gov-politics us-gov-entity-dossier) ──
//
// Reads the virtual/zhengxin MCP response for "entity dossier / event genealogy":
//
//   · identity + resolution + coverage (available / not_in_snapshot /
//     not_ingested) + provenance are normalized without inventing missing values
//   · genealogy keeps every inbound/outbound relation edge; each edge must carry
//     its own source ref — an edge without `ref` stays in the genealogy flagged
//     `provenance_missing: true` and surfaces a gap instead of dropping provenance
//   · optional event records (`events`/`timeline`) are expanded with
//     expandDossierTimeline so ordering/source/conflict rules stay in one place
//   · the judgment envelope is validated fail-closed against the contract
//     fields (conclusion / evidence[] with ref / confidence in high|medium|low /
//      may_be_wrong / would_overturn / layer); anything missing is reported as a
//     gap rather than filled with defaults
//   · `would_overturn` conditions must be explicit and testable (conditional
//     trigger + observable predicate + concrete anchor); askWhatWouldOverturn
//     answers the follow-up question only from the envelope and never fabricates
//     a condition when one is missing
//   · action advice is forbidden by contract: text fields are scanned for
//     recommendation/advocacy patterns and flagged (`no_action_advice.ok=false`)

import { expandDossierTimeline } from "./entity-dossier-timeline.js";

export const DOSSIER_SCHEMA = "entity-dossier/v1";
export const CONFIDENCE_LEVELS = Object.freeze(["high", "medium", "low"]);
export const ENVELOPE_LAYERS = Object.freeze(["statistical", "means", "personal"]);
export const COVERAGE_STATUSES = Object.freeze(["available", "not_in_snapshot", "not_ingested"]);

const DOSSIER_MARKERS = Object.freeze([
  "identity",
  "entity",
  "subject",
  "relations",
  "genealogy",
  "edges",
  "events",
  "timeline",
  "judgment",
  "envelope",
  "judgment_envelope",
  "judgmentEnvelope",
  "provenance",
  "coverage",
  "resolution",
]);

const EVENT_CONTAINER_KEYS = Object.freeze(["events", "timeline", "entries", "records"]);
const EVENT_ARRAY_KEYS = Object.freeze(["events", "timeline", "entries", "records"]);

const CONDITION_TRIGGER =
  /(?:\bif\b|\bwhen\b|\bunless\b|\bshould\b|\bor\b|若|如果|倘若|一旦|假如|假设|如经|或|或者|当[^。；;\n]{0,24}(?:时|后))/i;
const CONDITION_PREDICATE =
  /(?:撤|删|更正|修订|修改|否认|承认|反证|推翻|下架|改判|不符|矛盾|缺失|出现|发布|公布|披露|显示|证明|更新|变更|变化|新增|消失|不存在|超过|低于|早于|晚于|不再|取消|终止|辞去|当选|任命|免去|撤回|补充|收录|剔除|点名|retract|correct|amend|deny|admit|publish|disclose|remove|delete|update|show|contradict|exceed|resign|appoint|drop|omit|revise|disprove|falsif)/i;
const CONDITION_ANCHOR =
  /(?:\d|ref|stable_id|provenance|snapshot|source|url|qid|item_id|data|record|archive|report|filing|公告|记录|档案|快照|文献|判决|裁定|通讯社|公告栏|数据库|台账|报道|年报|简历|官方|文件|条目|证据|史料)/i;

const ACTION_ADVICE_PATTERNS = Object.freeze([
  /(?:建议|奉劝|劝告)(?:你|您|大家|读者|用户|我们)?[^。；\n]{0,24}(?:支持|反对|投票|参与|加入|采取|行动|选择|购买|抛售|做空|做多|抵制|捐款|联署)/i,
  /(?:应该|应当|务必|必须)(?:支持|反对|投票|参与|加入|采取行动|选择|购买|抛售|做空|做多|抵制|联署)/i,
  /(?:我们应当|我们必须|必须反对|必须支持|共同抵制|号召[^\s，。；、！？]{0,12})/,
  /捍卫[^\s，。；、！？]{1,12}/,
  /\b(?:you\s+should|you\s+must|we\s+must|join\s+the\s+(?:movement|cause)|vote\s+(?:for|against)|should\s+(?:support|oppose|vote|buy|sell|boycott)\b)/i,
  /\brecommend(?:s|ed|ing)?\s+(?:that\s+)?(?:you|we|voters|readers|supporters)?\s*(?:should\s+)?(?:support|oppose|vote|buy|sell|boycott|join)\b/i,
]);

const ADVICE_FIELD_RE = /^(?:recommendations?|advice|action_advice|suggested_actions?|next_actions?|行动建议|建议)$/i;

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

function looksLikeDossier(obj) {
  return isObject(obj) && DOSSIER_MARKERS.some((key) => obj[key] !== undefined);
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
      // non-JSON text content is not the dossier payload
    }
  }
  return null;
}

/** Unwrap MCP transport wrappers ({content:[{text}], structuredContent, result/data/payload/dossier}). */
export function unwrapDossierPayload(raw) {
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
    if (!looksLikeDossier(cur)) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "dossier"]) {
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

function normalizeIdentity(payload) {
  const identity = isObject(payload.identity)
    ? payload.identity
    : isObject(payload.entity)
      ? payload.entity
      : isObject(payload.subject)
        ? payload.subject
        : {};
  const out = {
    ref: firstText(identity.ref, identity.id, identity.entity_id, identity.entityId, payload.entity_id, payload.entityId, payload.ref) || null,
    label: firstText(identity.label, identity.name, identity.title, payload.entity_name, payload.entityName) || null,
    kind: firstText(identity.kind, identity.type, payload.entity_kind, payload.entityKind) || null,
    school: firstText(identity.school, identity.thought_school, payload.school) || null,
    years: firstText(identity.years, payload.years) || null,
    era: firstText(identity.era, payload.era) || null,
  };
  for (const [key, value] of [
    ["birth", identity.birth ?? identity.birth_date ?? identity.birthDate],
    ["death", identity.death ?? identity.death_date ?? identity.deathDate],
    ["inception", identity.inception],
    ["point_in_time", identity.point_in_time ?? identity.pointInTime],
    ["class_label", identity.class_label ?? identity.classLabel],
    ["country", identity.country],
  ]) {
    if (value !== undefined && value !== null && text(value) !== "") out[key] = value;
  }
  return out;
}

function normalizeResolution(payload, gaps) {
  const raw = isObject(payload.resolution) ? payload.resolution : null;
  if (!raw) {
    gaps.push({ stage: "resolution", reason: "missing" });
    return null;
  }
  const status = text(raw.status);
  if (status !== "found") {
    const gap = { stage: "resolution", reason: status || "missing_status" };
    if (payload.reason) gap.detail = text(payload.reason);
    if (payload.hint) gap.hint = text(payload.hint);
    gaps.push(gap);
  }
  return { ...raw, status: status || null };
}

function normalizeCoverage(payload, gaps) {
  const raw = isObject(payload.coverage) ? payload.coverage : null;
  if (!raw) {
    gaps.push({ stage: "coverage", reason: "missing" });
    return { status: null, detail: null, known: false };
  }
  const status = text(raw.status);
  const detail = text(raw.detail);
  const known = COVERAGE_STATUSES.includes(status);
  if (!status) {
    gaps.push({ stage: "coverage", reason: "missing_status" });
  } else if (!known) {
    gaps.push({ stage: "coverage", reason: "unknown_status", status });
  } else if (status !== "available") {
    gaps.push({ stage: "coverage", reason: status, ...(detail ? { detail } : {}) });
    if (!detail) gaps.push({ stage: "coverage", reason: "non_available_without_detail", status });
  }
  return { status: status || null, detail: detail || null, known };
}

function normalizeProvenance(payload) {
  const raw = isObject(payload.provenance) ? payload.provenance : {};
  const source = firstText(raw.source, raw.provider);
  const stableId = firstText(raw.stable_id, raw.stableId, raw.id);
  const asOf = firstText(raw.as_of, raw.asOf, raw.date);
  const attribution = firstText(raw.attribution);
  const snapshotVersion = firstText(raw.snapshot_version, raw.snapshotVersion);
  const asOfValid = Boolean(asOf) && Number.isFinite(Date.parse(asOf));
  const missing = [];
  if (!source) missing.push("source");
  if (!stableId) missing.push("stable_id");
  if (!asOf) missing.push("as_of");
  else if (!asOfValid) missing.push("as_of_unparseable");
  if (!attribution) missing.push("attribution");
  return {
    present: isObject(payload.provenance),
    source: source || null,
    stable_id: stableId || null,
    as_of: asOf || null,
    as_of_valid: asOfValid,
    attribution: attribution || null,
    snapshot_version: snapshotVersion || null,
    missing,
  };
}

function normalizeEdge(raw, directionHint, index) {
  const obj = isObject(raw) ? raw : { other: raw };
  const direction = obj.direction === "in" || obj.direction === "out" ? obj.direction : directionHint;
  const provenance = isObject(obj.provenance) ? obj.provenance : {};
  const source = isObject(obj.source) ? obj.source : {};
  const ref = firstText(
    obj.ref,
    obj.stable_id,
    obj.stableId,
    provenance.stable_id,
    obj.source_ref,
    obj.sourceRef,
    source.stable_id,
    typeof obj.source === "string" ? obj.source : "",
  );
  const snapshotVersion = firstText(obj.snapshot_version, obj.snapshotVersion, provenance.snapshot_version);
  return {
    id: firstText(obj.id, obj.edge_id, obj.edgeId) || `${direction || "edge"}-${index + 1}`,
    direction,
    other: firstText(obj.other, obj.other_label, obj.otherLabel, obj.label, obj.name, obj.target_label, obj.source_label) || null,
    other_id: firstText(obj.other_id, obj.otherId, obj.target_id, obj.targetId, obj.source_id, obj.sourceId, obj.entity_id) || null,
    kind: firstText(obj.kind, obj.type, obj.relation, obj.predicate) || null,
    polarity: obj.polarity ?? obj.polarity_sign ?? null,
    weight: obj.weight ?? null,
    ref: ref || null,
    snapshot_version: snapshotVersion || null,
    provenance_missing: !ref,
  };
}

function normalizeGenealogy(payload, gaps) {
  const out = [];
  const inn = [];
  let seq = 0;
  const push = (item, hint) => {
    const edge = normalizeEdge(item, hint, seq);
    seq += 1;
    if (edge.provenance_missing) {
      gaps.push({
        stage: "genealogy",
        reason: "edge_missing_ref",
        edge: edge.other || edge.other_id || edge.id,
      });
    }
    if (edge.direction === "in" || hint === "in") inn.push(edge);
    else out.push(edge);
  };
  for (const key of ["relations", "genealogy", "edges"]) {
    const container = payload[key];
    if (Array.isArray(container)) {
      for (const item of container) {
        const direction = isObject(item) && (item.direction === "in" || item.direction === "inbound") ? "in" : "out";
        push(item, direction);
      }
    } else if (isObject(container)) {
      const lists = [
        ["out", container.out ?? container.outbound ?? container.outgoing ?? container.out_edges],
        ["in", container.in ?? container.inbound ?? container.incoming ?? container.in_edges],
      ];
      for (const [direction, list] of lists) {
        if (Array.isArray(list)) for (const item of list) push(item, direction);
      }
    }
  }
  const count = out.length + inn.length;
  const rawDeclared = payload.relation_count ?? payload.relationCount ?? payload.counts?.relations;
  let declaredCount = count;
  if (rawDeclared !== undefined && rawDeclared !== null && rawDeclared !== "") {
    const parsed = Number(rawDeclared);
    if (Number.isFinite(parsed) && parsed >= 0) declaredCount = Math.trunc(parsed);
  }
  const countMatches = count === declaredCount;
  if (!countMatches) gaps.push({ stage: "genealogy", reason: "count_mismatch", count, declared: declaredCount });
  return { out, in: inn, count, declared_count: declaredCount, count_matches: countMatches };
}

function hasEventContainer(payload) {
  for (const key of EVENT_CONTAINER_KEYS) {
    const value = payload[key];
    if (Array.isArray(value)) return true;
    if (isObject(value)) {
      for (const inner of EVENT_ARRAY_KEYS) if (Array.isArray(value[inner])) return true;
    }
  }
  return false;
}

function looksLikeEnvelope(obj) {
  return (
    isObject(obj) &&
    ["conclusion", "claim", "statement", "evidence", "confidence", "may_be_wrong", "mayBeWrong", "would_overturn", "wouldOverturn"].some(
      (key) => obj[key] !== undefined,
    )
  );
}

function extractEnvelopeCandidates(payload) {
  const candidates = [];
  const pushItem = (item, layerName) => {
    if (isObject(item)) candidates.push({ raw: item, layerName: layerName || null });
  };
  const consumeBlock = (block, layerName) => {
    if (Array.isArray(block)) {
      for (const item of block) pushItem(item, layerName);
      return;
    }
    if (!isObject(block)) return;
    if (Array.isArray(block.items)) {
      for (const item of block.items) pushItem(item, layerName);
      return;
    }
    if (isObject(block.layers)) {
      for (const [name, layer] of Object.entries(block.layers)) {
        if (!isObject(layer)) continue;
        if (Array.isArray(layer.items)) for (const item of layer.items) pushItem(item, name);
        else if (looksLikeEnvelope(layer)) pushItem(layer, name);
      }
      return;
    }
    if (looksLikeEnvelope(block)) pushItem(block, layerName);
  };
  for (const key of ["judgment", "envelope", "judgment_envelope", "judgmentEnvelope", "assertion", "envelopes"]) {
    if (payload[key] !== undefined) consumeBlock(payload[key], null);
  }
  const seen = new Set();
  return candidates.filter((candidate) => {
    if (seen.has(candidate.raw)) return false;
    seen.add(candidate.raw);
    return true;
  });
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

/** Is a single overturn condition explicit and testable (trigger + observable predicate + concrete anchor)? */
export function evaluateOverturnCondition(value) {
  const raw = isObject(value) ? firstText(value.condition, value.text, value.statement, value.what) : text(value);
  if (!raw) return { text: "", testable: false, reason: "empty" };
  if (!CONDITION_TRIGGER.test(raw)) return { text: raw, testable: false, reason: "no_condition_trigger" };
  if (!CONDITION_PREDICATE.test(raw)) return { text: raw, testable: false, reason: "no_observable_predicate" };
  if (!CONDITION_ANCHOR.test(raw)) return { text: raw, testable: false, reason: "no_concrete_anchor" };
  return { text: raw, testable: true, reason: null };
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
  const quote = firstText(item.quote, item.excerpt);
  if (!ref && !note && !quote) return null;
  return { ref: ref || null, note: note || null, quote: quote || null, index, provenance_missing: !ref };
}

function normalizeEnvelopeItem(candidate) {
  const raw = candidate.raw;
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

  const layer = firstText(raw.layer, candidate.layerName);
  if (layer && !ENVELOPE_LAYERS.includes(layer)) gaps.push({ field: "layer", reason: "invalid", value: layer });

  return {
    conclusion: conclusion || null,
    evidence,
    confidence: confidence || null,
    confidence_valid: confidenceValid,
    may_be_wrong: mayBeWrong || null,
    would_overturn: wouldOverturn || null,
    overturn_conditions: overturnConditions,
    overturn_testable: overturnConditions.length > 0 && overturnConditions.every((condition) => condition.testable),
    layer: layer || null,
    complete: gaps.length === 0,
    gaps,
  };
}

/** Find recommendation / advocacy wording in text fields (contract forbids action advice). */
export function findActionAdvice(...values) {
  const matches = [];
  const visit = (value) => {
    if (typeof value === "string") {
      for (const pattern of ACTION_ADVICE_PATTERNS) {
        const hit = value.match(pattern);
        if (hit) matches.push(hit[0]);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (isObject(value)) {
      for (const item of Object.values(value)) visit(item);
    }
  };
  for (const value of values) visit(value);
  return [...new Set(matches)];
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
    if (Array.isArray(item)) for (const el of item) findAdviceFields(el, seen, out);
    else if (isObject(item)) findAdviceFields(item, seen, out);
  }
  return out;
}

/**
 * Read an entity dossier payload (virtual/zhengxin MCP response shape) into a
 * normalized dossier with provenance, genealogy and judgment envelope.
 *
 * @param {unknown} rawInput raw payload or MCP transport wrapper
 */
export function readEntityDossier(rawInput) {
  const payload = unwrapDossierPayload(rawInput);
  const gaps = [];

  const entity = normalizeIdentity(payload);
  if (!entity.ref) gaps.push({ stage: "identity", reason: "missing_ref" });
  if (!entity.label) gaps.push({ stage: "identity", reason: "missing_label" });

  const resolution = normalizeResolution(payload, gaps);
  const coverage = normalizeCoverage(payload, gaps);

  const provenance = normalizeProvenance(payload);
  if (!provenance.present) gaps.push({ stage: "provenance", reason: "missing" });
  else for (const field of provenance.missing) gaps.push({ stage: "provenance", reason: `missing_${field}` });

  const genealogy = normalizeGenealogy(payload, gaps);

  const timeline = hasEventContainer(payload) ? expandDossierTimeline(payload) : null;
  if (timeline && !timeline.count_matches) {
    gaps.push({ stage: "timeline", reason: "count_mismatch", count: timeline.count, declared: timeline.declared_count });
  }

  const envelopes = extractEnvelopeCandidates(payload).map(normalizeEnvelopeItem);
  if (envelopes.length === 0) gaps.push({ stage: "envelope", reason: "missing" });
  for (const envelope of envelopes) {
    for (const gap of envelope.gaps) gaps.push({ stage: "envelope", ...gap });
  }
  const envelope = envelopes.find((item) => item.complete) ?? envelopes[0] ?? null;
  const envelopeComplete = envelopes.length > 0 && envelopes.every((item) => item.complete);
  if (envelopes.length > 0 && !envelopeComplete) gaps.push({ stage: "envelope", reason: "incomplete" });

  const adviceMatches = findActionAdvice(
    envelopes.map((item) => [item.conclusion, item.may_be_wrong, item.would_overturn]),
  );
  const adviceFields = findAdviceFields(payload);
  const allAdvice = [...new Set([...adviceMatches, ...adviceFields])];
  const noActionAdvice = { ok: allAdvice.length === 0, matches: allAdvice };
  if (!noActionAdvice.ok) gaps.push({ stage: "guard", reason: "action_advice_detected", matches: allAdvice });

  const ok = gaps.length === 0 && envelopeComplete && noActionAdvice.ok;
  return {
    schema: DOSSIER_SCHEMA,
    entity,
    resolution,
    coverage,
    provenance,
    genealogy,
    timeline,
    envelopes,
    envelope,
    envelope_complete: envelopeComplete,
    no_action_advice: noActionAdvice,
    gaps,
    ok,
  };
}

/**
 * Answer the follow-up question「什么会推翻这条判断」from the envelope only.
 * Never invents a condition: missing or non-testable conditions fail closed.
 *
 * @param {unknown} input raw dossier payload or readEntityDossier() output
 */
export function askWhatWouldOverturn(input) {
  const question = "什么会推翻这条判断";
  let envelopes;
  if (isObject(input) && input.schema === DOSSIER_SCHEMA && Array.isArray(input.envelopes)) {
    envelopes = input.envelopes;
  } else if (isObject(input) && Array.isArray(input.overturn_conditions)) {
    envelopes = [input];
  } else {
    envelopes = readEntityDossier(input).envelopes;
  }
  if (!Array.isArray(envelopes) || envelopes.length === 0) {
    return {
      ok: false,
      question,
      reason: "envelope_missing",
      conditions: [],
      gaps: [{ stage: "envelope", reason: "missing" }],
    };
  }
  const conditions = [];
  const seen = new Set();
  for (const envelope of envelopes) {
    for (const condition of envelope.overturn_conditions ?? []) {
      if (!condition?.text || seen.has(condition.text)) continue;
      seen.add(condition.text);
      conditions.push({
        text: condition.text,
        testable: Boolean(condition.testable),
        reason: condition.reason ?? null,
      });
    }
  }
  if (conditions.length === 0) {
    const gaps = envelopes.flatMap((envelope) =>
      (envelope.gaps ?? []).filter((gap) => gap.field === "would_overturn"),
    );
    return {
      ok: false,
      question,
      reason: "would_overturn_missing",
      conditions: [],
      gaps: gaps.length > 0 ? gaps : [{ stage: "envelope", field: "would_overturn", reason: "missing" }],
    };
  }
  const untestable = conditions.filter((condition) => !condition.testable);
  if (untestable.length > 0) {
    return {
      ok: false,
      question,
      reason: "overturn_not_testable",
      conditions,
      testable_conditions: conditions.filter((condition) => condition.testable),
      gaps: untestable.map((condition) => ({
        stage: "envelope",
        field: "would_overturn",
        reason: condition.reason || "not_testable",
        text: condition.text,
      })),
    };
  }
  return {
    ok: true,
    question,
    reason: null,
    condition_count: conditions.length,
    conditions,
    answer: conditions.map((condition) => condition.text).join("；"),
    source: "envelope.would_overturn",
  };
}