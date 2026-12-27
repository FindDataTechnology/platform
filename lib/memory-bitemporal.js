// ── Memory bitemporal validity: valid time vs recorded time ──────────────
//
// A memory entry is true for a half-open valid-time interval [validFrom, validTo)
// and was recorded by the platform at recordedAt (createdAt). Superseding or
// expiring an entry closes its valid-time interval at that moment while the row
// stays in storage as history:
//   · current recall (no asOf) only returns status='active' entries;
//   · as-of recall returns entries that were valid at that instant, annotated
//     with `stale: true` / `validity: 'superseded'|'expired'` when they are no
//     longer the current answer (old facts stay auditable, never current).
//
// Pure functions only; SQL persistence lives in lib/harness-layer-store.js.

export const MEMORY_BITEMPORAL_SCHEMA = "memory-bitemporal/1";

export class MemoryBitemporalError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryBitemporalError";
    this.code = code;
    if (details) this.details = details;
  }
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function finiteTime(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parse an as-of argument (epoch ms, numeric string, ISO date string or Date). */
export function parseMemoryAsOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const ms = finiteTime(value);
  if (ms === null || !Number.isFinite(ms) || ms <= 0) {
    throw new MemoryBitemporalError(
      "MEMORY_AS_OF_INVALID",
      `as-of 时间无法解析（需要毫秒时间戳或 ISO 时间）：${String(value)}`,
    );
  }
  return ms;
}

/** When the platform recorded this entry (createdAt). */
export function memoryRecordedAt(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  return finiteTime(e.recordedAt ?? e.recorded_at ?? e.createdAt ?? e.created_at);
}

/** Start of the valid-time interval (defaults to the recorded time). */
export function memoryValidFrom(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const explicit = finiteTime(e.validFrom ?? e.valid_from);
  if (explicit !== null) return explicit;
  return finiteTime(e.createdAt ?? e.created_at);
}

/** End of the valid-time interval (exclusive); null while still current. */
export function memoryValidTo(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const explicit = finiteTime(e.validTo ?? e.valid_to);
  if (explicit !== null) return explicit;
  const status = String(e.status ?? "active");
  if (status === "superseded") {
    return finiteTime(e.supersededAt ?? e.superseded_at) ?? finiteTime(e.updatedAt ?? e.updated_at);
  }
  if (status === "expired") {
    return finiteTime(e.expiredAt ?? e.expired_at) ?? finiteTime(e.updatedAt ?? e.updated_at);
  }
  return null;
}

export function memorySupersededAt(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const explicit = finiteTime(e.supersededAt ?? e.superseded_at);
  if (explicit !== null) return explicit;
  if (String(e.status ?? "active") === "superseded") {
    return finiteTime(e.validTo ?? e.valid_to) ?? finiteTime(e.updatedAt ?? e.updated_at);
  }
  return null;
}

/**
 * True when the entry had already been recorded by asOf and its valid-time
 * window covers asOf: recordedAt <= asOf && validFrom <= asOf < validTo.
 */
export function isMemoryValidAt(entry, asOf) {
  const at = parseMemoryAsOf(asOf);
  if (at === null) return false;
  const recordedAt = memoryRecordedAt(entry);
  if (recordedAt === null || recordedAt > at) return false;
  const validFrom = memoryValidFrom(entry);
  if (validFrom === null || validFrom > at) return false;
  const validTo = memoryValidTo(entry);
  if (validTo !== null && at >= validTo) return false;
  return true;
}

/**
 * Bitemporal projection of one entry. `stale` means "no longer the current
 * answer" even if the entry was valid at the queried as-of instant.
 */
export function memoryValidityOf(entry, allEntries = []) {
  const e = entry && typeof entry === "object" ? entry : {};
  const status = String(e.status ?? "active");
  const entryId = e.entryId ?? e.entry_id ?? null;
  let supersededBy = null;
  if (status === "superseded" && entryId) {
    const successors = asArray(allEntries)
      .filter((other) => other && other !== e && other.entryId !== entryId && asArray(other.supersedes).includes(entryId))
      .sort((a, b) => {
        const ta = memoryRecordedAt(a) ?? 0;
        const tb = memoryRecordedAt(b) ?? 0;
        if (ta !== tb) return ta - tb;
        return String(a.entryId ?? "").localeCompare(String(b.entryId ?? ""));
      });
    supersededBy = successors[0]?.entryId ?? null;
    if (!supersededBy) supersededBy = e.supersededBy ?? e.superseded_by ?? null;
  }
  return {
    recordedAt: memoryRecordedAt(e),
    validFrom: memoryValidFrom(e),
    validTo: memoryValidTo(e),
    supersededAt: memorySupersededAt(e),
    supersededBy,
    validity: status,
    current: status === "active",
    superseded: status === "superseded",
    expired: status === "expired",
    stale: status !== "active",
  };
}

/** Entry + bitemporal annotations; with asOf, echoes the queried instant. */
export function annotateMemoryTemporal(entry, { asOf = null, allEntries = [] } = {}) {
  const asOfMs = parseMemoryAsOf(asOf);
  const temporal = memoryValidityOf(entry, allEntries);
  return {
    ...entry,
    ...temporal,
    ...(asOfMs !== null ? { asOf: asOfMs } : {}),
  };
}

/** Entries valid at asOf, annotated against the full history for supersede links. */
export function filterMemoriesValidAt(entries, asOf) {
  const at = parseMemoryAsOf(asOf);
  if (at === null) return [];
  const list = asArray(entries);
  return list
    .filter((entry) => isMemoryValidAt(entry, at))
    .map((entry) => annotateMemoryTemporal(entry, { asOf: at, allEntries: list }));
}