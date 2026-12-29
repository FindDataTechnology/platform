// Runtime stage-level overrides for a planned sprint packet.
//
// The mode's method snapshot stays immutable on disk; overrides live on the
// packet (`stageOverrides` keyed by stage id) plus an append-only audit log
// (`stageOverrideLog`). They affect the next stage session prompt, stage
// responsibility derivation, stage progress projection, and the effective
// per-stage document plan; they never remove or bypass gates declared by the
// mode.

import { normalizeDocuments } from "./development-modes.js";
import { validateModeDocumentTemplates } from "./development-doc-objects.js";

const STAGE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ROLE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_TEXT = 64;
const MAX_PRACTICES = 12;
const MAX_LIST_ITEM = 300;
const MAX_NOTE = 500;
const MAX_LOG = 50;
const MAX_OVERRIDE_DOCUMENTS = 16;
const OVERRIDE_KEYS = new Set(["stage", "stageId", "method", "role", "practices", "exitCriteria", "note", "addDocuments", "replaceDocuments"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function fillTemplate(template, ctx = {}) {
  return String(template ?? "").replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, key) => {
    const value = ctx[key];
    return value === undefined || value === null || value === "" ? "-" : String(value);
  });
}

function normalizeList(raw, prefix, errors) {
  if (raw === undefined) return undefined;
  let items;
  if (typeof raw === "string") items = raw.split(/[;\n]+/);
  else if (Array.isArray(raw)) items = raw;
  else {
    errors.push(`${prefix} must be an array of strings or a semicolon-separated string`);
    return undefined;
  }
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const value = text(items[i]);
    if (!value) continue;
    if (value.length > MAX_LIST_ITEM) {
      errors.push(`${prefix}[${i}] is too long (${value.length} > ${MAX_LIST_ITEM} chars)`);
      continue;
    }
    if (!out.includes(value)) out.push(value);
  }
  if (out.length > MAX_PRACTICES) errors.push(`${prefix} must contain at most ${MAX_PRACTICES} entries`);
  return out.slice(0, MAX_PRACTICES);
}

function normalizeStageDocuments(raw, stageId, field, errors) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors.push(`${field} must be an array of pinned document requirements`);
    return undefined;
  }
  if (raw.length > MAX_OVERRIDE_DOCUMENTS) {
    errors.push(`${field} must contain at most ${MAX_OVERRIDE_DOCUMENTS} entries`);
    return undefined;
  }
  const prepared = raw.map((item) => (isPlainObject(item) && item.stage === undefined ? { ...item, stage: stageId } : item));
  const local = [];
  const normalized = normalizeDocuments(prepared, local);
  for (const item of normalized) {
    if (item.stage !== stageId) {
      local.push(`documents[${normalized.indexOf(item)}].stage must be ${stageId} for this stage override (got ${item.stage})`);
    }
  }
  for (const err of local) errors.push(`${field}: ${err}`);
  return local.length ? undefined : normalized;
}

/**
 * Validate and normalize an override request against the packet's method.
 * Returns a clean override object (without actor/audit metadata).
 */
export function normalizeStageOverrideRequest(input = {}, method = null, { errors = [], prefix = "stageOverride" } = {}) {
  const initialErrorCount = errors.length;
  if (!isPlainObject(input)) {
    errors.push(`${prefix} must be an object`);
    return null;
  }
  for (const key of Object.keys(input)) {
    if (!OVERRIDE_KEYS.has(key)) errors.push(`${prefix}.${key} is not supported`);
  }
  const stageId = text(input.stage ?? input.stageId);
  if (!STAGE_ID_RE.test(stageId)) errors.push(`${prefix}.stage must match ${STAGE_ID_RE}`);
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  const stage = stageId ? stages.find((s) => s.id === stageId) : null;
  if (stageId && STAGE_ID_RE.test(stageId) && !stage) {
    errors.push(`${prefix}.stage references unknown method stage: ${stageId}`);
  }
  const out = {};
  if (input.method !== undefined) {
    const value = text(input.method);
    if (!value) errors.push(`${prefix}.method must be a non-empty string when provided`);
    else if (value.length > MAX_TEXT) errors.push(`${prefix}.method is too long (${value.length} > ${MAX_TEXT} chars)`);
    else out.method = value;
  }
  if (input.role !== undefined) {
    const value = text(input.role);
    if (!ROLE_ID_RE.test(value)) errors.push(`${prefix}.role must match ${ROLE_ID_RE}`);
    else if (method && Array.isArray(method.roles) && method.roles.length && !method.roles.some((r) => r.id === value)) {
      errors.push(`${prefix}.role references unknown role: ${value}`);
    } else out.role = value;
  }
  const practices = normalizeList(input.practices, `${prefix}.practices`, errors);
  if (practices !== undefined) out.practices = practices;
  const exitCriteria = normalizeList(input.exitCriteria, `${prefix}.exitCriteria`, errors);
  if (exitCriteria !== undefined) out.exitCriteria = exitCriteria;
  if (input.note !== undefined) {
    const value = text(input.note);
    if (value.length > MAX_NOTE) errors.push(`${prefix}.note is too long (${value.length} > ${MAX_NOTE} chars)`);
    else if (value) out.note = value;
  }
  if (STAGE_ID_RE.test(stageId) && stage) {
    const replaceDocuments = normalizeStageDocuments(input.replaceDocuments, stageId, `${prefix}.replaceDocuments`, errors);
    if (replaceDocuments !== undefined) out.replaceDocuments = replaceDocuments;
    const addDocuments = normalizeStageDocuments(input.addDocuments, stageId, `${prefix}.addDocuments`, errors);
    if (addDocuments !== undefined) out.addDocuments = addDocuments;
  }
  if (errors.length === initialErrorCount && !Object.keys(out).length) {
    errors.push(`${prefix} must change at least one of method/role/practices/exitCriteria/note/addDocuments/replaceDocuments`);
  }
  return errors.length ? null : out;
}

export function applyStageOverride(stage, override) {
  if (!stage || !override || typeof override !== "object") return stage;
  return {
    ...stage,
    ...(override.method !== undefined ? { method: override.method } : {}),
    ...(override.role !== undefined ? { role: override.role } : {}),
    ...(override.practices !== undefined ? { practices: [...override.practices] } : {}),
    ...(override.exitCriteria !== undefined ? { exitCriteria: [...override.exitCriteria] } : {}),
    ...(override.note ? { overrideNote: override.note } : {}),
  };
}

export function effectiveMethod(method = null, overrides = null) {
  if (!method || !isPlainObject(overrides) || !Object.keys(overrides).length) return method;
  if (!Array.isArray(method.stages)) return method;
  return {
    ...method,
    stages: method.stages.map((s) => applyStageOverride(s, overrides[s.id])),
  };
}

export function stageOverridesOf(packet) {
  return packet && isPlainObject(packet.stageOverrides) ? packet.stageOverrides : {};
}

/** Context used to resolve `{sprintId}` / `{packetId}` placeholders in override documents. */
export function packetDocumentContext(packet = {}, { sprint = null, mode = null } = {}) {
  return {
    sprintId: sprint?.sprintId ?? packet?.sprintId ?? null,
    packetId: packet?.id ?? null,
    changeId: packet?.changeId ?? null,
    storyId: packet?.storyId ?? null,
    blueprint: packet?.blueprint ?? null,
    domain: packet?.domain ?? null,
    mode: mode?.id ?? packet?.mode ?? null,
  };
}

function resolveOverrideDocuments(documents, stageId, ctx) {
  return (Array.isArray(documents) ? documents : []).map((doc) => ({
    id: doc.id,
    title: doc.title ?? doc.id,
    stage: stageId,
    scope: doc.scope ?? "packet",
    required: Boolean(doc.required),
    ...(doc.when ? { when: doc.when } : {}),
    format: doc.format ?? "file",
    template: doc.template ?? null,
    ...(doc.path ? { path: fillTemplate(doc.path, ctx) } : {}),
    overridden: true,
  }));
}

/**
 * Apply stage-level document overrides (replaceDocuments removes the base
 * documents for that stage first; addDocuments appends) and resolve path
 * placeholders. Returns a new array; the packet/mode snapshot is untouched.
 */
export function effectiveDocuments(documents = [], overrides = null, { ctx = {}, stage = null } = {}) {
  let out = (Array.isArray(documents) ? documents : []).map((doc) => ({
    ...doc,
    ...(doc?.template ? { template: { ...doc.template } } : {}),
  }));
  if (isPlainObject(overrides)) {
    for (const [stageId, override] of Object.entries(overrides)) {
      if (!isPlainObject(override)) continue;
      if (Array.isArray(override.replaceDocuments)) {
        out = out.filter((doc) => doc?.stage !== stageId);
        out.push(...resolveOverrideDocuments(override.replaceDocuments, stageId, ctx));
      }
      if (Array.isArray(override.addDocuments)) {
        out.push(...resolveOverrideDocuments(override.addDocuments, stageId, ctx));
      }
    }
  }
  const filtered = stage ? out.filter((doc) => doc?.stage === stage) : out;
  return filtered;
}

/**
 * Mutate a packet with an override (or clear it). Throws typed errors for
 * frozen packets / invalid requests. Returns { action, stageId, override,
 * logEntry, stageOverrides, stageOverrideLog, effectiveDocuments }.
 */
export function recordStageOverride(packet, method, input, { by = "operator", at = new Date().toISOString(), clear = false, repoRoot = null, documents = null, sprintId = null } = {}) {
  const stageId = text(input?.stage ?? input?.stageId);
  if (!STAGE_ID_RE.test(stageId)) {
    const err = new Error("stage override requires a valid --stage stageId");
    err.code = "STAGE_OVERRIDE_INVALID";
    throw err;
  }
  if (packet?.status === "integrated" || packet?.status === "landed") {
    const err = new Error(`packet ${packet.id ?? ""} is already ${packet.status}; stage overrides are frozen`);
    err.code = "PACKET_ALREADY_INTEGRATED";
    err.details = { packetId: packet.id ?? null, status: packet.status };
    throw err;
  }
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  if (!stages.some((s) => s.id === stageId)) {
    const err = new Error(`stage not found in mode: ${stageId}`);
    err.code = "STAGE_NOT_FOUND";
    err.details = { stageId, stages: stages.map((s) => s.id) };
    throw err;
  }
  const actor = text(by).slice(0, 80) || "operator";
  const baseDocs = Array.isArray(packet.documents) && packet.documents.length
    ? packet.documents
    : (Array.isArray(documents) && documents.length
      ? documents
      : (Array.isArray(method?.documents) ? method.documents : []));
  const current = isPlainObject(packet.stageOverrides) ? { ...packet.stageOverrides } : {};
  const docPacket = { ...packet, sprintId: packet.sprintId ?? sprintId ?? null };
  if (clear) {
    const previous = current[stageId] ?? null;
    delete current[stageId];
    const logEntry = { at, by: actor, action: "clear", stageId, ...(previous ? { previous } : {}) };
    packet.stageOverrides = current;
    packet.stageOverrideLog = [...(Array.isArray(packet.stageOverrideLog) ? packet.stageOverrideLog : []), logEntry].slice(-MAX_LOG);
    const effective = effectiveDocuments(baseDocs, current, { ctx: packetDocumentContext(docPacket) });
    return { action: "clear", stageId, override: null, logEntry, stageOverrides: current, stageOverrideLog: packet.stageOverrideLog, effectiveDocuments: effective };
  }
  const errors = [];
  const normalized = normalizeStageOverrideRequest({ ...input, stage: stageId }, method, { errors });
  if (!errors.length && repoRoot && (normalized.replaceDocuments || normalized.addDocuments)) {
    const docs = [...(normalized.replaceDocuments ?? []), ...(normalized.addDocuments ?? [])];
    validateModeDocumentTemplates(docs, { repoRoot, errors });
  }
  if (!errors.length && (normalized.replaceDocuments || normalized.addDocuments)) {
    const nextOverrides = { ...current, [stageId]: normalized };
    const resolved = effectiveDocuments(baseDocs, nextOverrides, { ctx: packetDocumentContext(docPacket) });
    const seen = new Set();
    for (const doc of resolved) {
      if (seen.has(doc.id)) errors.push(`stageOverride documents duplicate document id: ${doc.id}`);
      seen.add(doc.id);
    }
  }
  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.code = "STAGE_OVERRIDE_INVALID";
    err.details = { errors, stageId };
    throw err;
  }
  const audit = { ...normalized, by: actor, at };
  current[stageId] = audit;
  const logEntry = { at, by: actor, action: "override", stageId, changes: normalized, ...(normalized.note ? { note: normalized.note } : {}) };
  packet.stageOverrides = current;
  packet.stageOverrideLog = [...(Array.isArray(packet.stageOverrideLog) ? packet.stageOverrideLog : []), logEntry].slice(-MAX_LOG);
  const effective = effectiveDocuments(baseDocs, current, { ctx: packetDocumentContext(docPacket) });
  return { action: "override", stageId, override: audit, logEntry, stageOverrides: current, stageOverrideLog: packet.stageOverrideLog, effectiveDocuments: effective };
}

export default {
  normalizeStageOverrideRequest,
  applyStageOverride,
  effectiveMethod,
  stageOverridesOf,
  packetDocumentContext,
  effectiveDocuments,
  recordStageOverride,
};
