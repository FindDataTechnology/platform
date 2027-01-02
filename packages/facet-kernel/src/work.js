// ── Work routing (facet-work-route) ─────────────────────────────────────
//
// The fifth substrate route: host-agnostic task and cadence contract. A task
// envelope is a Run Card (`task-contract`); its state comes from the closed
// `agent-run-ledger` set; cadence is declarable without a host; the clock is
// injected through `tick(now)` and the engine NEVER starts a timer.
//
// Contract highlights (see openspec/changes/facet-work-route):
//   · pure state machine — no setInterval/setTimeout, no Date.now fallback
//     inside tick; the driver (`bin/facet-kernel.mjs`) or the embedding host
//     supplies the instant.
//   · one tick source per space — a CAS tick lease; a second driver gets a
//     structured BUSY naming the current holder.
//   · fleet mode (`node` + `capabilities`): the same ledger, many machines.
//     Each node ticks under its own tick lease, heartbeats into the shared
//     `nodes` registry, claims due tasks with `holder = node` (lease
//     generation fences late writes: an owner whose lease was taken over gets
//     `stale_owner` instead of settling), and only claims tasks whose
//     `requires` its capabilities satisfy (reuses `dispatch()`). No branch
//     here names a pack: work cards, duty work and timers all take this path.
//   · cadence is narrow and fail-closed: 5-field cron + explicit IANA tz,
//     one absolute instant, or every N (1–200) minute/hour/day/week with an
//     anchor. 6-field, seconds, macros and relative delays are rejected with
//     the legal shape in the error.
//   · dispatch is a pure function over a listing snapshot: verified `present`
//     only (`unknown` is not present), score desc then id asc, no randomness.
//   · completion is evaluated from the evidence bundle only; `unknown` never
//     becomes `pass`; an absent judge makes `llm-judged` unknown.
//   · no executor → `not_executed` + `no_executor`, visible, and the queue
//     head moves on.
//   · cost lands in ONE ledger: the injected host ledger when present, else
//     the local store's `ledger` records.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyCapabilitySetSnapshot } from "./capability-assembly.js";
import { normalizeAbilityRefs } from "./ability.js";

// ── Closed vocabularies ─────────────────────────────────────────────────────

export const WORK_STATES = Object.freeze([
  "pending",
  "leased",
  "working",
  "produced",
  "committed",
  "predicate_failed",
  "abandoned",
  "not_executed",
]);

export const NOT_EXECUTED_REASONS = Object.freeze([
  "guard_false",
  "guard_unsettled",
  "upstream_not_executed",
  "no_executor",
  "expired",
]);

export const EXECUTOR_KINDS = Object.freeze(["tool", "harness"]);

export const CADENCE_KINDS = Object.freeze(["cron", "at", "every"]);

export const EVIDENCE_KINDS = Object.freeze([
  "artifact-exists",
  "command-succeeds",
  "output-contains",
  "file-contains",
  "exit-code",
  "llm-judged",
]);

const INTERVAL_UNITS = Object.freeze({ minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 });

/**
 * Fields the kernel READS off a Run Card. Everything in this list survives a
 * round trip: a host exports a card, the kernel stores it, a second host (or the
 * same one later) imports it, and flow/site/verdict/history are unchanged
 * (`task-contract` delta: 「与既有卡片往返」). Fields the kernel does not
 * interpret are carried verbatim rather than dropped — a dropped `flow`/`site`
 * is exactly the "second task model" the contract forbids.
 */
export const CARD_FIELDS = Object.freeze([
  "id",
  "title",
  "input",
  "requires",
  "acceptance",
  "budget",
  "deadline",
  "allowed_harnesses",
  "cadence",
  "workbench",
  "space",
  // Dependency edges (interpreted): ids of cards in the same space that must
  // reach `committed` before this card is allowed to run. Absent/empty means
  // "no dependency" — a card with no `needs` keeps its previous behaviour, so
  // existing cards are untouched.
  "needs",
  // Carried, not interpreted: the flow/site a card belongs to, the import tag,
  // the upstream/guard wiring, and the ledger identity overrides.
  "flow",
  "site",
  "sourceTag",
  "upstream",
  "guard",
  "principal",
  "actor",
  "tenant",
  "audience",
  // Capability assembly (capability-set/1): the snapshot of which capability
  // set this task was assembled with. Carried verbatim; an invalid snapshot
  // (bad shape or tampered digest) is rejected by validateRunCard. Settlement
  // copies its digest + selected ids into the evidence and ledger rows so
  // "which set ran → what came out" becomes joinable data.
  "capabilitySet",
  // Verification-system calibrations (human-approved acceptanceGuide records
  // from capability-revisions/1) applied when this card was declared. Carried
  // verbatim + validated minimally; settlement copies ids/guides into evidence
  // and ledger so a run can be traced to the calibration it was judged under.
  "verificationCalibrations",
  // Ability layer bindings (ability/1): the work-session spawn runtime reads
  // these refs to mount abilities and record the spawn execution snapshot.
  // Carried verbatim (resolved at spawn time; absent means no ability mount).
  "abilityRefs",
]);

/**
 * Fields the kernel NORMALIZES itself (the rest of `CARD_FIELDS` is copied).
 * Kept as a set so a new carried field cannot silently become normalized.
 */
const NORMALIZED_CARD_FIELDS = Object.freeze(new Set([
  "id",
  "title",
  "input",
  "requires",
  "acceptance",
  "budget",
  "deadline",
  "allowed_harnesses",
  "cadence",
  "workbench",
  "space",
  "needs",
]));

/** A card may depend on at most this many upstream cards. */
export const MAX_CARD_NEEDS = 64;

/** Upper bound on a node's in-tick concurrency (`tick(now,{slots})`). */
export const MAX_TICK_SLOTS = 64;

/**
 * Fields that would smuggle a host handle into the envelope (`task-contract`:
 * 「MUST NOT 内嵌任一执行者的地址、会话或平台内部句柄」).
 */
export const CARD_FORBIDDEN_FIELDS = Object.freeze([
  "sessionId",
  "session",
  "cell",
  "cellId",
  "home",
  "homeDir",
  "executor",
  "executorId",
  "pid",
  "hostHandle",
]);

const FORBIDDEN_CARD_KEYS = CARD_FORBIDDEN_FIELDS;

// Legal transitions. `not_executed` and `committed` are terminal for one run;
// an active recurring task is reset to `pending` by the engine's own cycle
// (`cycleReset`), never by an external caller.
const TRANSITIONS = Object.freeze({
  pending: ["leased", "working", "not_executed", "abandoned"],
  leased: ["working", "pending", "abandoned", "not_executed"],
  working: ["produced", "predicate_failed", "abandoned", "not_executed"],
  produced: ["committed", "predicate_failed", "abandoned"],
  committed: [],
  predicate_failed: ["pending", "abandoned"],
  abandoned: ["pending"],
  not_executed: [],
});

export function workError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

function fail(code, message, details) {
  throw workError(code, message, details);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toMs(value, label = "now") {
  if (value === null || value === undefined) fail("INVALID_TIME", `${label} is required`);
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number(value);
  if (!Number.isFinite(ms)) fail("INVALID_TIME", `${label} must be a finite instant (Date, epoch ms or ISO string)`, { [label]: value });
  return ms;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

// ── Timezone / wall-clock helpers ───────────────────────────────────────────

const partsFormatter = new Map();

function partsFormatterFor(tz) {
  let fmt = partsFormatter.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatter.set(tz, fmt);
  }
  return fmt;
}

function zonedParts(ms, tz) {
  const parts = partsFormatterFor(tz).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  const hour = get("hour");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: hour === 24 ? 0 : hour,
    minute: get("minute"),
    second: get("second"),
  };
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

// Convert a wall-clock reading in `tz` to the UTC instant. DST gaps return
// null (the reading does not exist); the caller moves on to the next reading.
function wallToInstant(y, month, day, hour, minute, tz) {
  const wall = Date.UTC(y, month - 1, day, hour, minute, 0);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const next = wall - offsetMs(guess, tz);
    if (Math.abs(next - guess) < 1000) break;
    guess = next;
  }
  const p = zonedParts(guess, tz);
  if (p.year !== y || p.month !== month || p.day !== day || p.hour !== hour || p.minute !== minute) return null;
  return guess;
}

function wallDateAdd(y, month, day, add) {
  const d = new Date(Date.UTC(y, month - 1, day + add));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function weekdayOf(y, month, day) {
  return new Date(Date.UTC(y, month - 1, day)).getUTCDay();
}

function _daysInMonth(y, month) {
  return new Date(Date.UTC(y, month, 0)).getUTCDate();
}

// ── Cron expression parser (5 fields, no seconds, no macros) ───────────────

const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function parseField(raw, { min, max, names = null, label }) {
  if (typeof raw !== "string" || raw.trim() === "") fail("INVALID_CADENCE", `cron ${label} field is empty`);
  const text = raw.trim().toLowerCase();
  if (text === "*") return null; // wildcard
  if (text.includes("?")) fail("INVALID_CADENCE", `cron ${label} field '?' is not supported (5-field cron only)`);
  if (text.includes("#")) fail("INVALID_CADENCE", `cron ${label} field '#' is not supported`);

  const resolveAtom = (atom) => {
    if (names) {
      const lower = atom.toLowerCase();
      if (names[lower] !== undefined) return names[lower];
    }
    if (!/^\d+$/.test(atom)) fail("INVALID_CADENCE", `cron ${label} field '${raw}' has an unreadable value '${atom}' — that token is not supported in a 5-field cron`);
    return Number(atom);
  };

  const set = new Set();
  for (const part of text.split(",")) {
    const [rangeRaw, stepRaw] = part.split("/");
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1) fail("INVALID_CADENCE", `cron ${label} field '${raw}' has an invalid step '${stepRaw}'`);
    let lo;
    let hi;
    if (rangeRaw === "*") {
      lo = min;
      hi = max;
    } else if (rangeRaw.includes("-")) {
      const [a, b] = rangeRaw.split("-");
      lo = resolveAtom(a);
      hi = resolveAtom(b);
    } else {
      lo = resolveAtom(rangeRaw);
      hi = stepRaw === undefined ? lo : max;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      fail("INVALID_CADENCE", `cron ${label} field '${raw}' is out of range ${min}–${max}`);
    }
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

export function parseCronExpression(expr, tz, { requiredTz = true } = {}) {
  if (typeof expr !== "string" || !expr.trim()) fail("INVALID_CADENCE", "cron expression is required");
  const trimmed = expr.trim();
  if (trimmed.startsWith("@")) {
    fail("INVALID_CADENCE", `cron macro '${trimmed}' is not portable — declare the 5 fields explicitly`, { legal: "minute hour day-of-month month day-of-week", rejected: trimmed });
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length === 6) {
    fail("INVALID_CADENCE", "6-field (seconds) cron is not portable — use the 5-field form", { legal: "minute hour day-of-month month day-of-week", rejected: trimmed });
  }
  if (fields.length !== 5) {
    fail("INVALID_CADENCE", `cron expression '${trimmed}' has ${fields.length} fields; 5 are required`, { legal: "minute hour day-of-month month day-of-week", rejected: trimmed });
  }
  if (requiredTz) {
    if (typeof tz !== "string" || !tz.trim()) fail("INVALID_CADENCE", "cron cadence requires an explicit IANA tz (e.g. Asia/Shanghai)", { legal: "tz: '<Area/City>'" });
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      fail("INVALID_CADENCE", `invalid timezone '${tz}' — needs an IANA zone name (e.g. Asia/Shanghai)`, { legal: "tz: '<Area/City>' (IANA)" });
    }
  }
  const minute = parseField(fields[0], { min: 0, max: 59, label: "minute" });
  const hour = parseField(fields[1], { min: 0, max: 23, label: "hour" });
  const dom = parseField(fields[2], { min: 1, max: 31, label: "day-of-month" });
  const month = parseField(fields[3], { min: 1, max: 12, names: MONTH_NAMES, label: "month" });
  let dow = parseField(fields[4], { min: 0, max: 7, names: DOW_NAMES, label: "day-of-week" });
  if (dow) {
    // Standard cron accepts 7 as Sunday; normalize it to 0.
    if (dow.has(7)) {
      const copy = new Set([...dow].filter((v) => v !== 7));
      copy.add(0);
      dow = copy;
    }
  }
  return { expr: trimmed, tz: requiredTz ? tz : null, minute, hour, dom, month, dow };
}

function cronDayMatches(parsed, y, month, day) {
  if (parsed.month && !parsed.month.has(month)) return false;
  const domOk = parsed.dom ? parsed.dom.has(day) : true;
  const dowOk = parsed.dow ? parsed.dow.has(weekdayOf(y, month, day)) : true;
  // Vixie semantics: when both day fields are restricted, either may match.
  if (parsed.dom && parsed.dow) return domOk || dowOk;
  return domOk && dowOk;
}

export function nextCronOccurrence(parsed, afterMs) {
  const startMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const start = zonedParts(startMs, parsed.tz);
  const hours = parsed.hour ? [...parsed.hour].sort((a, b) => a - b) : Array.from({ length: 24 }, (_, i) => i);
  const minutes = parsed.minute ? [...parsed.minute].sort((a, b) => a - b) : Array.from({ length: 60 }, (_, i) => i);
  let date = { year: start.year, month: start.month, day: start.day };
  for (let i = 0; i < 3660; i++) {
    if (cronDayMatches(parsed, date.year, date.month, date.day)) {
      for (const hour of hours) {
        for (const minute of minutes) {
          if (i === 0 && (hour < start.hour || (hour === start.hour && minute < start.minute))) continue;
          const instant = wallToInstant(date.year, date.month, date.day, hour, minute, parsed.tz);
          if (instant !== null && instant >= startMs) return instant;
        }
      }
    }
    date = wallDateAdd(date.year, date.month, date.day, 1);
  }
  return null;
}

// ── Cadence declaration (D6) ─────────────────────────────────────────────────

const CADENCE_KEYS = new Set(["kind", "cron", "expr", "tz", "at", "when", "every", "number", "unit", "anchor", "maxRuns", "missPolicy", "toleranceMs", "paused"]);

export function parseCadence(input) {
  if (!isObject(input)) fail("INVALID_CADENCE", "cadence must be an object", { legal: "{cron, tz} | {at} | {every:{number,unit}, anchor}" });
  for (const key of Object.keys(input)) {
    if (!CADENCE_KEYS.has(key)) fail("INVALID_CADENCE", `cadence has unknown field '${key}'`, { legal: [...CADENCE_KEYS].join(", ") });
  }

  const kindHint = input.kind;
  let kind = null;
  let normalized = null;
  const hasCron = input.cron !== undefined || input.expr !== undefined;
  const hasAt = input.at !== undefined || input.when !== undefined;
  const hasEvery = input.every !== undefined || (input.number !== undefined && input.unit !== undefined);

  if ([hasCron, hasAt, hasEvery].filter(Boolean).length > 1) {
    fail("INVALID_CADENCE", "cadence must declare exactly one form (cron | at | every)", { legal: "one of cron, at, every" });
  }
  if (kindHint && !CADENCE_KINDS.includes(kindHint)) fail("INVALID_CADENCE", `unknown cadence kind '${kindHint}'`);

  if (hasCron || kindHint === "cron") {
    const expr = input.cron ?? input.expr;
    const parsed = parseCronExpression(expr, input.tz, { requiredTz: true });
    kind = "cron";
    normalized = { kind, expr: parsed.expr, tz: parsed.tz, parsed };
  } else if (hasAt || kindHint === "at") {
    const raw = input.at ?? input.when;
    if (typeof raw === "number") {
      fail("INVALID_CADENCE", "relative/epoch one-shot is not accepted as an absolute instant — pass an ISO timestamp", { legal: "at: '2026-12-09T09:00:00+08:00'" });
    }
    const atMs = toMs(raw, "at");
    kind = "at";
    normalized = { kind, at: iso(atMs) };
  } else if (hasEvery || kindHint === "every") {
    const every = isObject(input.every) ? input.every : input;
    const number = every.number;
    const unit = every.unit;
    if (!Number.isInteger(number) || number < 1 || number > 200) {
      fail("INVALID_CADENCE", "every.number must be an integer 1–200", { legal: "{every:{number:1..200, unit:'minute'|'hour'|'day'|'week'}, anchor:'<ISO>'}" });
    }
    if (!Object.keys(INTERVAL_UNITS).includes(unit)) {
      fail("INVALID_CADENCE", "every.unit must be one of minute|hour|day|week", { legal: "minute, hour, day, week" });
    }
    if (input.anchor === undefined || input.anchor === null) {
      fail("INVALID_CADENCE", "every cadence requires an anchor instant");
    }
    const anchorMs = toMs(input.anchor, "anchor");
    kind = "every";
    normalized = { kind, every: { number, unit }, anchor: iso(anchorMs), stepMs: number * INTERVAL_UNITS[unit] };
  } else {
    fail("INVALID_CADENCE", "cadence must declare one of cron | at | every", { legal: "{cron, tz} | {at} | {every:{number,unit}, anchor}" });
  }

  // Shared optional fields. Fail closed on shapes that would silently change
  // semantics in the host.
  let maxRuns = null;
  if (input.maxRuns !== undefined && input.maxRuns !== null) {
    if (!Number.isInteger(input.maxRuns) || input.maxRuns < 1) fail("INVALID_CADENCE", "maxRuns must be a positive integer");
    if (kind === "at") fail("INVALID_CADENCE", "maxRuns only applies to a recurring form (cron or every)");
    maxRuns = input.maxRuns;
  }
  let missPolicy = "skip";
  let toleranceMs = null;
  if (input.missPolicy !== undefined) {
    if (!["skip", "catchUpOnce"].includes(input.missPolicy)) {
      fail("INVALID_CADENCE", "missPolicy must be 'skip' or 'catchUpOnce'", { legal: "skip | catchUpOnce" });
    }
    missPolicy = input.missPolicy;
  }
  if (input.toleranceMs !== undefined && input.toleranceMs !== null) {
    if (missPolicy !== "catchUpOnce") fail("INVALID_CADENCE", "toleranceMs requires missPolicy 'catchUpOnce'");
    if (!Number.isFinite(input.toleranceMs) || input.toleranceMs < 0) fail("INVALID_CADENCE", "toleranceMs must be a non-negative number");
    toleranceMs = Number(input.toleranceMs);
  }
  if (missPolicy === "catchUpOnce" && toleranceMs === null) {
    fail("INVALID_CADENCE", "missPolicy 'catchUpOnce' requires an explicit toleranceMs", { legal: "toleranceMs: <ms>" });
  }
  if (kind === "at" && missPolicy === "catchUpOnce") fail("INVALID_CADENCE", "a one-shot cannot catch up — it expires");

  let paused = false;
  if (input.paused !== undefined) {
    if (typeof input.paused !== "boolean") fail("INVALID_CADENCE", "paused must be boolean");
    paused = input.paused;
  }
  return Object.freeze({ ...normalized, maxRuns, missPolicy, toleranceMs, paused });
}

export function nextOccurrence(cadence, afterMs) {
  const after = toMs(afterMs);
  if (!cadence) return null;
  if (cadence.kind === "at") {
    const at = Date.parse(cadence.at);
    return at > after ? at : null;
  }
  if (cadence.kind === "every") {
    const anchor = Date.parse(cadence.anchor);
    const step = cadence.stepMs ?? cadence.every.number * INTERVAL_UNITS[cadence.every.unit];
    if (after < anchor) return anchor;
    const k = Math.floor((after - anchor) / step) + 1;
    return anchor + k * step;
  }
  if (cadence.kind === "cron") {
    // `parsed` holds Sets (minute/hour/dom/month/dow). A cadence persisted in
    // the work store goes through JSON, where Sets become `{}` — not iterable —
    // so derive the parse from the expression whenever it is present and only
    // fall back to an in-memory `parsed` for hand-built objects without `expr`.
    const parsed = cadence.expr
      ? parseCronExpression(cadence.expr, cadence.tz, { requiredTz: true })
      : cadence.parsed;
    return nextCronOccurrence(parsed, after);
  }
  return null;
}

export function cadencePeriodMs(cadence, atMs = Date.now()) {
  if (!cadence) return null;
  if (cadence.kind === "every") return cadence.stepMs ?? cadence.every.number * INTERVAL_UNITS[cadence.every.unit];
  if (cadence.kind === "at") return null;
  const first = nextOccurrence(cadence, atMs);
  if (first === null) return null;
  const second = nextOccurrence(cadence, first);
  return second === null ? null : second - first;
}

// Count grid points in (afterMs, untilMs]. Bounded so a pathological cron can
// never spin the tick; the bound is reported, never silently truncated.
export function occurrencesBetween(cadence, afterMs, untilMs, cap = 1000) {
  const after = toMs(afterMs);
  const until = toMs(untilMs);
  if (until <= after) return { count: 0, capped: false };
  if (cadence.kind === "at") {
    const at = Date.parse(cadence.at);
    return { count: at > after && at <= until ? 1 : 0, capped: false };
  }
  if (cadence.kind === "every") {
    const anchor = Date.parse(cadence.anchor);
    const step = cadence.stepMs ?? cadence.every.number * INTERVAL_UNITS[cadence.every.unit];
    const firstK = Math.max(1, Math.floor((after - anchor) / step) + 1);
    const lastK = Math.floor((until - anchor) / step);
    return { count: Math.max(0, lastK - firstK + 1), capped: false };
  }
  let count = 0;
  let cursor = after;
  while (count <= cap) {
    const next = nextOccurrence(cadence, cursor);
    if (next === null || next > until) return { count, capped: false };
    count += 1;
    cursor = next;
  }
  return { count, capped: true };
}

// ── Dispatch (D7) ──────────────────────────────────────────────────────────

// ── Node profile & resource placement (us-wxr-node-placement) ───────────────
//
// A fleet node reports a hardware/os profile in its heartbeat:
//   { cpu: <cores>, mem: <GiB>, disk: <GiB>, gpu: <count>, os: <platform> }
// plus the derived `labels` string map ({"cpu":"8", ..., "os":"linux"}) that
// rides the same node record (`work_nodes.json`). A card declares its resource
// request on `requires.resources` with the same five keys: numeric fields are
// minimums (node value >= request), `os` is an exact case-insensitive match.
// A field the node did not report can never satisfy a request — unknown never
// matches. Cards without `requires.resources` keep the pre-profile behaviour.

export const NODE_PROFILE_FIELDS = Object.freeze(["cpu", "mem", "disk", "gpu", "os"]);
const NODE_PROFILE_NUMERIC_FIELDS = Object.freeze(["cpu", "mem", "disk", "gpu"]);
const GIB = 1024 ** 3;

function normalizeNodeProfile(raw) {
  if (raw === undefined || raw === null) fail("INVALID_PROFILE", "node profile must be an object with cpu/mem/disk/gpu/os fields");
  if (!isObject(raw)) fail("INVALID_PROFILE", "node profile must be an object with cpu/mem/disk/gpu/os fields");
  const keys = Object.keys(raw);
  if (keys.length === 0) fail("INVALID_PROFILE", "node profile must declare at least one field (cpu, mem, disk, gpu, os)");
  for (const key of keys) {
    if (!NODE_PROFILE_FIELDS.includes(key)) fail("INVALID_PROFILE", `node profile has unknown field '${key}' (known: ${NODE_PROFILE_FIELDS.join(", ")})`);
  }
  const out = { cpu: null, mem: null, disk: null, gpu: null, os: null };
  for (const field of NODE_PROFILE_NUMERIC_FIELDS) {
    if (raw[field] === undefined || raw[field] === null) continue;
    const value = raw[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      fail("INVALID_PROFILE", `node profile.${field} must be a non-negative number`);
    }
    out[field] = value;
  }
  if (raw.os !== undefined && raw.os !== null) {
    if (typeof raw.os !== "string" || !raw.os.trim()) fail("INVALID_PROFILE", "node profile.os must be a non-empty string");
    out.os = raw.os.trim().toLowerCase();
  }
  return out;
}

/** Derive the node's `labels` string map from a normalized profile. */
export function nodeProfileLabels(profile) {
  const labels = {};
  if (!profile || typeof profile !== "object") return labels;
  for (const field of NODE_PROFILE_FIELDS) {
    const value = profile[field];
    if (value === null || value === undefined) continue;
    labels[field] = String(value);
  }
  return labels;
}

/** Best-effort host profile for a node that did not declare one explicitly. */
function detectHostNodeProfile() {
  const cpus = typeof os.cpus === "function" ? os.cpus() : [];
  const cpu = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : null;
  const totalMem = typeof os.totalmem === "function" ? Number(os.totalmem()) : NaN;
  const mem = Number.isFinite(totalMem) && totalMem > 0 ? Math.floor(totalMem / GIB) : null;
  let disk = null;
  try {
    const stats = typeof fs.statfsSync === "function" ? fs.statfsSync(process.cwd() || os.homedir()) : null;
    const total = stats ? Number(stats.blocks) * Number(stats.bsize) : NaN;
    if (Number.isFinite(total) && total > 0) disk = Math.floor(total / GIB);
  } catch {
    // Unknown stays null — never fabricate capacity.
  }
  // GPU count has no portable probe: default 0 (under-reporting is safe; an
  // operator declares the real count with --profile / FACET_WORK_PROFILE).
  return { cpu, mem, disk, gpu: 0, os: process.platform };
}

function normalizeResourceRequest(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) fail("INVALID_CARD", "requires.resources must be an object with cpu/mem/disk/gpu/os fields");
  const keys = Object.keys(raw);
  if (keys.length === 0) fail("INVALID_CARD", "requires.resources must declare at least one resource (cpu, mem, disk, gpu, os)");
  const out = {};
  for (const key of keys) {
    if (!NODE_PROFILE_FIELDS.includes(key)) fail("INVALID_CARD", `requires.resources has unknown field '${key}' (known: ${NODE_PROFILE_FIELDS.join(", ")})`);
    if (key === "os") {
      if (typeof raw.os !== "string" || !raw.os.trim()) fail("INVALID_CARD", "requires.resources.os must be a non-empty string");
      out.os = raw.os.trim().toLowerCase();
      continue;
    }
    const value = raw[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      fail("INVALID_CARD", `requires.resources.${key} must be a non-negative number`);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Pure placement check: does a node profile satisfy a resource request?
 * Returns `{ok:true, unmatched:[]}` or `{ok:false, unmatched:[{resource,required,actual}]}`.
 * Missing profile fields are `actual: null` and never match a requirement.
 */
export function matchNodeResources(profile, resources) {
  const req = isObject(resources) ? resources : {};
  const unmatched = [];
  for (const [key, required] of Object.entries(req)) {
    if (key === "os") {
      const actual = typeof profile?.os === "string" && profile.os ? profile.os : null;
      if (!actual || actual.toLowerCase() !== String(required).toLowerCase()) {
        unmatched.push({ resource: "os", required, actual });
      }
      continue;
    }
    const raw = profile?.[key];
    const actual = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    if (actual === null || actual < Number(required)) {
      unmatched.push({ resource: key, required: Number(required), actual });
    }
  }
  return { ok: unmatched.length === 0, unmatched };
}

/**
 * Ledger-record placement gate (us-wxr-node-placement-gate).
 *
 * `nodeRecord` is THIS node's row in the shared work ledger (`work_nodes`), as
 * written by its heartbeat. A node still running an old bundle heartbeats
 * without a `profile` — and that old dispatch never looked at
 * `requires.resources`, so it would take a resource card off the queue. The gate
 * fails closed for such a record: `node_profile_missing`, the card stays
 * pending. A record that carries a profile is judged by the same
 * `matchNodeResources` rules as before (`no_matching_node` when short).
 *
 * Returns `{ok:true}` or `{ok:false, reason:"node_profile_missing"|"no_matching_node", detail}`.
 */
export function placementGateForNodeRecord(task, nodeRecord) {
  const req = task?.card?.requires ?? task?.requires ?? {};
  if (!req.resources) return { ok: true };
  const record = isObject(nodeRecord) ? nodeRecord : null;
  const profile = record && isObject(record.profile) ? record.profile : null;
  const node = record?.nodeId ?? null;
  if (!profile) {
    const unmatched = matchNodeResources(null, req.resources).unmatched;
    return {
      ok: false,
      reason: "node_profile_missing",
      detail: {
        node,
        reason: "node_profile_missing",
        message: "节点不支持/无画像：共享账本里该节点没有上报节点画像（profile），不能领取声明 requires.resources 的 work",
        labels: {},
        unmatched,
      },
    };
  }
  const placed = matchNodeResources(profile, req.resources);
  if (!placed.ok) {
    return {
      ok: false,
      reason: "no_matching_node",
      detail: { node, labels: nodeProfileLabels(profile), unmatched: placed.unmatched },
    };
  }
  return { ok: true };
}

function normalizeRequires(requires) {
  if (requires === undefined || requires === null) return { capabilities: [], kinds: [] };
  if (typeof requires === "string") return { capabilities: [requires], kinds: [] };
  if (Array.isArray(requires)) return { capabilities: requires.map(String), kinds: [] };
  if (!isObject(requires)) fail("INVALID_CARD", "requires must be an array or {capabilities,kinds,project,node,domain,resources}");
  const capabilities = Array.isArray(requires.capabilities) ? requires.capabilities.map(String) : [];
  const kinds = Array.isArray(requires.kinds) ? requires.kinds.map(String) : [];
  for (const kind of kinds) {
    if (!EXECUTOR_KINDS.includes(kind)) fail("INVALID_CARD", `requires.kinds '${kind}' is not a known executor kind (tool|harness)`);
  }
  // `project` / `node` / `domain` / `resources` are optional routing
  // constraints: a project id the claiming node must host (its heartbeat
  // advertises `projects`), an explicit node pin, a virtual domain seat whose
  // current owner/members are resolved from the shared domain registry at
  // claim time, and a resource request matched against the node's heartbeat
  // profile/labels. Absent keys stay absent so existing card shapes and
  // deep-equal assertions are unchanged.
  const out = { capabilities, kinds };
  if (requires.project !== undefined && requires.project !== null) {
    const project = typeof requires.project === "string" ? requires.project.trim() : "";
    if (!project) fail("INVALID_CARD", "requires.project must be a non-empty string");
    out.project = project;
  }
  if (requires.node !== undefined && requires.node !== null) {
    const node = typeof requires.node === "string" ? requires.node.trim() : "";
    if (!node) fail("INVALID_CARD", "requires.node must be a non-empty string");
    out.node = node;
  }
  if (requires.domain !== undefined && requires.domain !== null) {
    const domain = typeof requires.domain === "string" ? requires.domain.trim() : "";
    if (!domain) fail("INVALID_CARD", "requires.domain must be a non-empty string");
    out.domain = domain;
  }
  const resources = normalizeResourceRequest(requires.resources);
  if (resources !== undefined) out.resources = resources;
  return out;
}

// ── Virtual domain ownership (work-domain/1) ─────────────────────────────────
//
// A domain is a virtual seat (id + module path globs + a scheduling policy).
// The machine that owns the seat is a mutable assignment stored in the shared
// work ledger, not a node capability or startup flag: changing the assignment
// takes effect on the next claim, without touching any node's configuration or
// already-declared cards. Cards carry only `requires.domain` (the virtual
// identity); `requires.node` remains an explicit hard pin that wins over the
// domain policy.

export const WORK_DOMAIN_SCHEMA = "work-domain/1";
export const DOMAIN_MODES = Object.freeze(["owner", "pool", "overflow"]);
export const DEFAULT_DOMAIN_OVERFLOW_MS = 300_000;
const DOMAIN_HISTORY_MAX = 50;
const DOMAIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DOMAIN_PATH_MAX = 128;

function normalizeDomainId(raw) {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id) fail("INVALID_DOMAIN", "domain id must be a non-empty string");
  if (!DOMAIN_ID_RE.test(id)) fail("INVALID_DOMAIN", `domain id '${id}' must match ${DOMAIN_ID_RE}`);
  return id;
}

function normalizeDomainNodeId(raw, field) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") fail("INVALID_DOMAIN", `domain.${field} must be a string or null`);
  const value = raw.trim();
  if (!value || value === "none") return null;
  return value;
}

function normalizeDomainPaths(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("INVALID_DOMAIN", "domain.paths must be an array of path globs");
  const out = [];
  for (const value of raw) {
    if (typeof value !== "string" || !value.trim()) fail("INVALID_DOMAIN", "domain.paths entries must be non-empty strings");
    const pattern = value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!out.includes(pattern)) out.push(pattern);
  }
  if (out.length > DOMAIN_PATH_MAX) fail("INVALID_DOMAIN", `domain.paths declares more than ${DOMAIN_PATH_MAX} patterns`);
  return out;
}

function normalizeDomainMode(raw) {
  const mode = raw === undefined || raw === null || raw === "" ? "owner" : String(raw).trim();
  if (!DOMAIN_MODES.includes(mode)) {
    fail("INVALID_DOMAIN", `domain.mode '${mode}' is not a known scheduling mode (${DOMAIN_MODES.join("|")})`);
  }
  return mode;
}

function normalizeDomainOverflowMs(raw) {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_DOMAIN_OVERFLOW_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) fail("INVALID_DOMAIN", "domain.overflowAfterMs must be a non-negative number");
  return Math.floor(n);
}

/** Validate the definition fields of a domain record. Pure. */
export function normalizeDomainInput(input) {
  if (!isObject(input)) fail("INVALID_DOMAIN", "domain must be an object");
  const id = normalizeDomainId(input.id);
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : id;
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const paths = normalizeDomainPaths(input.paths);
  const mode = normalizeDomainMode(input.mode);
  const ownerNode = normalizeDomainNodeId(input.ownerNode, "ownerNode");
  const memberInput = input.memberNodes === undefined || input.memberNodes === null ? [] : input.memberNodes;
  if (!Array.isArray(memberInput)) fail("INVALID_DOMAIN", "domain.memberNodes must be an array of node ids");
  const memberNodes = [];
  for (const raw of memberInput) {
    const node = normalizeDomainNodeId(raw, "memberNodes");
    if (node && node !== ownerNode && !memberNodes.includes(node)) memberNodes.push(node);
  }
  const overflowAfterMs = normalizeDomainOverflowMs(input.overflowAfterMs);
  return { id, title, description, paths, mode, ownerNode, memberNodes, overflowAfterMs };
}

function domainAssignmentSummary(record) {
  return {
    ownerNode: record?.ownerNode ?? null,
    memberNodes: Array.isArray(record?.memberNodes) ? [...record.memberNodes] : [],
    mode: record?.mode ?? null,
    overflowAfterMs: record?.overflowAfterMs ?? null,
  };
}

/**
 * Build the persisted record. `previous` keeps history/revision monotonic;
 * every create/update/assign is auditable (who changed what and why).
 */
export function buildDomainRecord(input, { previous = null, now = Date.now(), by = null, reason = null, action = null } = {}) {
  const next = normalizeDomainInput(input);
  const nowMs = toMs(now);
  const prev = isObject(previous) ? previous : null;
  const before = prev ? domainAssignmentSummary(prev) : null;
  const after = domainAssignmentSummary(next);
  const history = Array.isArray(prev?.history) ? prev.history.slice(-DOMAIN_HISTORY_MAX) : [];
  const entry = {
    at: iso(nowMs),
    action: action ?? (prev ? "update" : "create"),
    by: typeof by === "string" && by.trim() ? by.trim() : null,
    reason: typeof reason === "string" && reason.trim() ? reason.trim() : null,
    ...(before ? { from: before } : {}),
    to: after,
  };
  history.push(entry);
  return {
    schema: WORK_DOMAIN_SCHEMA,
    ...next,
    updatedAt: iso(nowMs),
    updatedBy: entry.by,
    reason: entry.reason,
    revision: prev ? Number(prev.revision ?? 0) + 1 : 1,
    history: history.slice(-DOMAIN_HISTORY_MAX),
  };
}

function domainNodeOnline(node, nowMs) {
  if (!isObject(node)) return false;
  if (typeof node.status === "string") return node.status === "online";
  const last = Number(node.heartbeatAt ?? 0);
  const ttl = Number.isFinite(Number(node.staleAfterMs)) ? Number(node.staleAfterMs) : 180_000;
  return Number.isFinite(last) && last + ttl >= nowMs;
}

/**
 * Pure routing verdict for a domain-scoped card on one node, given the domain
 * record as it exists at claim time and the current node registry image.
 *
 *   owner    — only ownerNode + memberNodes may claim; empty assignment blocks
 *              everyone (domain_unassigned) instead of silently widening.
 *   pool     — current shared-pool behaviour; any capable node may claim.
 *   overflow — assigned nodes first; another capable node may claim only when
 *              no assigned node is online, or the card has waited past
 *              overflowAfterMs (assigned nodes are busy/starved).
 */
export function domainPlacementVerdict({ domain = null, nodeId = null, task = null, nowMs = Date.now(), nodes = [] } = {}) {
  if (!isObject(domain)) {
    return {
      ok: false,
      reason: "domain_unknown",
      detail: { domain: task?.card?.requires?.domain ?? null, message: "domain is not declared in the shared registry" },
    };
  }
  const domainId = String(domain.id ?? "");
  const mode = DOMAIN_MODES.includes(domain.mode) ? domain.mode : "owner";
  if (mode === "pool") return { ok: true };
  const ownerNode = typeof domain.ownerNode === "string" && domain.ownerNode.trim() ? domain.ownerNode.trim() : null;
  const memberNodes = Array.isArray(domain.memberNodes) ? domain.memberNodes.map(String).filter(Boolean) : [];
  const assigned = [...new Set([ownerNode, ...memberNodes].filter(Boolean))];
  if (assigned.length === 0) {
    return {
      ok: false,
      reason: "domain_unassigned",
      detail: { domain: domainId, mode, message: "domain has no ownerNode or memberNodes assigned" },
    };
  }
  if (nodeId && assigned.includes(nodeId)) return { ok: true };
  const detail = { domain: domainId, mode, node: nodeId, ownerNode, memberNodes };
  if (mode === "owner") return { ok: false, reason: "domain_not_owner", detail };
  // overflow
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const anyAssignedOnline = assigned.some((id) => domainNodeOnline(nodeList.find((n) => n?.nodeId === id), nowMs));
  if (!anyAssignedOnline) return { ok: true, via: "overflow_owner_offline", detail };
  const dueAt = Date.parse(task?.nextAt ?? "");
  const overdueMs = Number.isFinite(dueAt) ? nowMs - dueAt : 0;
  const threshold = Number.isFinite(Number(domain.overflowAfterMs)) ? Number(domain.overflowAfterMs) : DEFAULT_DOMAIN_OVERFLOW_MS;
  if (overdueMs >= threshold) return { ok: true, via: "overflow_wait", detail: { ...detail, overdueMs, overflowAfterMs: threshold } };
  return {
    ok: false,
    reason: "domain_owner_active",
    detail: { ...detail, overdueMs: Math.max(0, overdueMs), overflowAfterMs: threshold },
  };
}

function globToRegExp(pattern) {
  const source = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i += 1;
        if (pattern[i + 1] === "/") {
          i += 1;
          source.push("(?:.*/)?");
        } else {
          source.push(".*");
        }
      } else {
        source.push("[^/]*");
      }
    } else if (ch === "?") {
      source.push("[^/]");
    } else {
      source.push(ch.replace(/[.+^${}()|[\]\\]/g, "\\$&"));
    }
  }
  return new RegExp(`^${source.join("")}$`);
}

/** Does one repo-relative path match a domain path glob? Pure. */
export function matchDomainPath(pattern, filePath) {
  if (typeof pattern !== "string" || !pattern.trim()) return false;
  const rel = String(filePath ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
  const pat = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!rel) return false;
  return globToRegExp(pat).test(rel);
}

/** Resolve which declared domains own a changed file path. Pure. */
export function domainsForPath(domains, filePath) {
  const list = Array.isArray(domains) ? domains : [];
  return list.filter((domain) => Array.isArray(domain?.paths) && domain.paths.some((pattern) => matchDomainPath(pattern, filePath)));
}

/**
 * Code-scope gate for a domain delivery: every changed file must sit under at
 * least one path glob declared by the domain. Domains with no paths declare no
 * module scope and leave the delivery unchecked (the ownership record still
 * routes the card to the right seat).
 */
export function domainScopeVerdict(domain, files = []) {
  if (!isObject(domain)) return { ok: false, code: "DOMAIN_UNKNOWN", outside: Array.isArray(files) ? [...files] : [] };
  const paths = normalizeDomainPaths(domain.paths);
  if (paths.length === 0) return { ok: true, domainId: domain.id ?? null, paths, files: [...(files ?? [])], outside: [] };
  const changed = Array.isArray(files) ? files.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()) : [];
  const outside = changed.filter((file) => !paths.some((pattern) => matchDomainPath(pattern, file)));
  return { ok: outside.length === 0, domainId: domain.id ?? null, paths, files: changed, outside };
}

/**
 * `needs`: the card-level dependency edges. Normalized here (dedup, order kept)
 * so every consumer sees the same list; existence and cycles are checked by
 * `declare` because only the space knows its other cards.
 */
function normalizeNeeds(raw, { selfId = null } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("INVALID_CARD", "card.needs must be an array of card ids", { legal: "needs: [cardId, ...]" });
  const out = [];
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== "string" || !entry.trim()) fail("INVALID_CARD", `card.needs[${i}] must be a non-empty card id string`);
    const id = entry.trim();
    if (selfId && id === selfId) fail("INVALID_CARD", `card.needs[${i}] points at the card itself ('${id}')`);
    if (out.includes(id)) continue;
    out.push(id);
  }
  if (out.length > MAX_CARD_NEEDS) fail("INVALID_CARD", `card.needs declares more than ${MAX_CARD_NEEDS} upstream cards`);
  return out;
}

function normalizeListings(listings) {
  if (listings === undefined || listings === null) return [];
  if (Array.isArray(listings)) return listings.filter(isObject);
  if (isObject(listings)) return Object.entries(listings).map(([id, value]) => ({ id, ...value }));
  fail("INVALID_LISTING", "listings must be an array or an id→listing map");
}

/**
 * Pure candidate selection. Returns a fresh array, ordered by verified score
 * desc then id asc. Third parties can replay this with the same inputs.
 */
export function dispatch(requires, listingsSnapshot, allowedHarnesses = null) {
  const req = normalizeRequires(requires);
  const allowed = Array.isArray(allowedHarnesses) ? allowedHarnesses : allowedHarnesses ? [allowedHarnesses] : [];
  const candidates = [];
  for (const listing of normalizeListings(listingsSnapshot)) {
    if (typeof listing.id !== "string" || !listing.id) continue;
    // `unknown` and every other non-present value are NOT present.
    if (listing.verified !== "present") continue;
    const caps = Array.isArray(listing.capabilities) ? listing.capabilities : [];
    if (!req.capabilities.every((cap) => caps.includes(cap))) continue;
    if (req.project) {
      const projects = Array.isArray(listing.projects) ? listing.projects : [];
      if (!projects.includes(req.project)) continue;
    }
    if (req.node && listing.id !== req.node) continue;
    if (allowed.length > 0) {
      const harness = listing.harness ?? listing.harnessName ?? null;
      if (!harness || !allowed.includes(harness)) continue;
    }
    if (listing.type !== undefined && !["persona", "cluster", "a2a", "tool"].includes(listing.type)) continue;
    candidates.push({
      id: listing.id,
      type: listing.type ?? "tool",
      harness: listing.harness ?? listing.harnessName ?? null,
      score: Number.isFinite(listing.score) ? listing.score : 0,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return candidates;
}

// ── Evidence evaluation (D8 / task-contract kinds) ─────────────────────────

function readInside(root, rel) {
  if (typeof rel !== "string" || !rel) return null;
  const base = path.resolve(root);
  const absolute = path.resolve(base, rel);
  if (absolute !== base && !absolute.startsWith(base + path.sep)) return null;
  try {
    return fs.readFileSync(absolute, "utf8");
  } catch {
    return null;
  }
}

function statInside(root, rel) {
  if (typeof rel !== "string" || !rel) return null;
  const base = path.resolve(root);
  const absolute = path.resolve(base, rel);
  if (absolute !== base && !absolute.startsWith(base + path.sep)) return null;
  try {
    return fs.statSync(absolute);
  } catch {
    return null;
  }
}

function checkMachine(assertion, evidence) {
  const ev = evidence ?? {};
  const facts = ev.facts ?? {};
  switch (assertion?.kind) {
    case "artifact-exists": {
      const artifacts = Array.isArray(ev.artifacts) ? ev.artifacts : [];
      if (artifacts.some((a) => a?.path === assertion.target && (a?.bytes ?? 0) > 0)) return true;
      // Harness (LLM) sessions never emit a JSON-RPC artifact list; their
      // deliverable is a file in the session workspace. When the executor
      // reports `facts.workspace`, fall back to the real file: it must sit
      // inside that root and be non-empty. No workspace and no artifact entry
      // is `unknown` (fail closed) rather than a pass.
      const root = typeof facts.workspace === "string" && facts.workspace ? facts.workspace : null;
      if (!root) return false;
      const info = statInside(root, assertion.target);
      return Boolean(info && info.isFile() && info.size > 0);
    }
    case "command-succeeds":
      return ev.success === true;
    case "output-contains":
      return typeof assertion.expect === "string" && typeof ev.output === "string" ? ev.output.includes(assertion.expect) : null;
    case "file-contains": {
      const root = typeof facts.workspace === "string" && facts.workspace ? facts.workspace : null;
      if (!root) return null;
      const text = readInside(root, assertion.target);
      if (text === null) return null;
      return typeof assertion.expect === "string" ? text.includes(assertion.expect) : null;
    }
    case "exit-code":
      return Number.isFinite(Number(facts.exitCode)) ? Number(facts.exitCode) === Number(assertion.expect) : null;
    default:
      return null;
  }
}

/**
 * Three-state evaluation. `unknown` never collapses into `pass`; an absent
 * judge makes `llm-judged` unknown; an unknown kind is unknown (fail closed).
 */
export function evaluateEvidence(acceptance, evidence, { judge = null } = {}) {
  const declared = Array.isArray(acceptance) ? acceptance : [];
  const items = [];
  const failed = [];
  const unknown = [];
  for (const assertion of declared) {
    const id = assertion?.id ?? "(unnamed)";
    const kind = assertion?.kind ?? "unknown";
    if (!EVIDENCE_KINDS.includes(kind)) {
      const item = { id, kind, outcome: "unknown", reason: `unsupported assertion kind '${kind}'` };
      items.push(item);
      unknown.push(item);
      continue;
    }
    if (kind === "llm-judged") {
      if (typeof judge !== "function") {
        const item = { id, kind, outcome: "unknown", reason: "no judge supplied" };
        items.push(item);
        unknown.push(item);
        continue;
      }
      let passed;
      try {
        passed = judge(assertion.rubric, evidence) === true;
      } catch (err) {
        const item = { id, kind, outcome: "unknown", reason: `judge threw: ${err?.message || err}` };
        items.push(item);
        unknown.push(item);
        continue;
      }
      const item = { id, kind, outcome: passed ? "pass" : "fail" };
      items.push(item);
      if (!passed) failed.push(item);
      continue;
    }
    const verdict = checkMachine(assertion, evidence);
    const outcome = verdict === null ? "unknown" : verdict ? "pass" : "fail";
    const item = { id, kind, outcome, ...(verdict === null ? { reason: "check could not be evaluated" } : {}) };
    items.push(item);
    if (outcome === "fail") failed.push(item);
    if (outcome === "unknown") unknown.push(item);
  }
  const outcome = failed.length > 0 ? "fail" : unknown.length > 0 || declared.length === 0 ? "unknown" : "pass";
  return { outcome, items, failed, unknown };
}

/**
 * Settlement verdict = acceptance evaluation + the executor's own report.
 *
 * `evaluateEvidence` only knows the card's assertions; it never looks at what the
 * executor said about itself. That let a real failure settle green: a session
 * that hit "额度已用完" returned `success:false / failureClass:quota_exhausted`,
 * yet an assertion that happened to match its output (or one judged leniently)
 * produced `outcome:"pass"` → `committed`. A lie must never be cheaper than an
 * honest failure, so the executor's report is a one-way floor: reported failure
 * forces `fail`, and can never lift an acceptance failure back to pass.
 *
 * `outcome:"unknown"` stays `unknown` — a failed executor is a definite failure,
 * not missing evidence, and downstream `needs` gating distinguishes the two.
 */
export function settleVerdict(acceptance, evidence, { judge = null } = {}) {
  const verdict = evaluateEvidence(acceptance, evidence, { judge });
  const reported = evidence?.success === false;
  const reportedClass = typeof evidence?.failureClass === "string" && evidence.failureClass
    ? evidence.failureClass
    : typeof evidence?.facts?.failureClass === "string" && evidence.facts.failureClass
      ? evidence.facts.failureClass
      : typeof evidence?.evidence?.failureClass === "string" && evidence.evidence.failureClass
        ? evidence.evidence.failureClass
        : null;
  if (!reported || verdict.outcome === "fail") return verdict;
  const item = {
    id: "executor-report",
    kind: "executor-self-report",
    outcome: "fail",
    reason: typeof evidence?.error === "string" && evidence.error
      ? evidence.error.slice(0, 300)
      : `executor reported failure${reportedClass ? ` (${reportedClass})` : ""}`,
    ...(reportedClass ? { failureClass: reportedClass } : {}),
  };
  return {
    ...verdict,
    outcome: "fail",
    failed: [...(verdict.failed ?? []), item],
    floor: { reason: item.reason, ...(reportedClass ? { failureClass: reportedClass } : {}) },
  };
}

// ── Executors (D8) ─────────────────────────────────────────────────────────

export function assertExecutor(executor, { name = executor?.name ?? "unknown" } = {}) {
  if (!executor || typeof executor !== "object") fail("INVALID_EXECUTOR", `executor '${name}' must be an object`);
  if (typeof executor.name !== "string" || !executor.name) fail("INVALID_EXECUTOR", "executor needs a non-empty name");
  if (!EXECUTOR_KINDS.includes(executor.kind)) fail("INVALID_EXECUTOR", `executor '${name}' kind must be tool|harness (got '${executor.kind}')`, { known: [...EXECUTOR_KINDS] });
  if (!Array.isArray(executor.capabilities)) fail("INVALID_EXECUTOR", `executor '${name}' capabilities must be an array`);
  if (typeof executor.execute !== "function") fail("INVALID_EXECUTOR", `executor '${name}' is missing required method 'execute'`);
  return executor;
}

export function createExecutorRegistry({ executors = [] } = {}) {
  const map = new Map();
  const register = (executor) => {
    const checked = assertExecutor(executor);
    if (map.has(checked.name)) fail("DUPLICATE_EXECUTOR", `executor '${checked.name}' is already registered`);
    map.set(checked.name, checked);
    return checked;
  };
  for (const executor of executors) register(executor);
  return {
    register,
    names() {
      return [...map.keys()].sort();
    },
    list() {
      return [...map.values()];
    },
    get(name) {
      return map.get(name) ?? null;
    },
    /** Match by executor kind and required capabilities; deterministic order. */
    match({ kinds = [], capabilities = [] } = {}) {
      return [...map.values()]
        .filter((executor) => (kinds.length ? kinds.includes(executor.kind) : EXECUTOR_KINDS.includes(executor.kind)))
        .filter((executor) => capabilities.every((cap) => executor.capabilities.includes(cap)))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}

/**
 * Built-in tool executor: JSON-RPC `tools/call` over HTTP using global fetch
 * (Node >= 18). No dependency. Evidence is a draft: the engine still evaluates
 * acceptance — an executor never self-certifies.
 */
export function createToolExecutor({ name = "tool", capabilities = [], endpoint, toolName, fetchImpl = globalThis.fetch, timeoutMs = 30_000, headers = {} } = {}) {
  if (!endpoint) fail("INVALID_EXECUTOR", `tool executor '${name}' needs an endpoint`);
  if (!toolName) fail("INVALID_EXECUTOR", `tool executor '${name}' needs a toolName`);
  const executor = assertExecutor({
    name,
    kind: "tool",
    capabilities,
    async execute(task) {
      if (typeof fetchImpl !== "function") fail("NO_FETCH", "tool executor requires fetch");
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      if (timer && typeof timer.unref === "function") timer.unref();
      const callStartedMs = Date.now();
      const timing = () => {
        const endedMs = Date.now();
        return {
          startedAt: new Date(callStartedMs).toISOString(),
          endedAt: new Date(endedMs).toISOString(),
          durationMs: endedMs - callStartedMs,
        };
      };
      try {
        const args = task.card?.input?.arguments ?? task.card?.input?.input ?? {};
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: `work-${task.id}`, method: "tools/call", params: { name: toolName, arguments: args } }),
          signal: controller?.signal,
        });
        if (!res.ok) {
          return { success: false, output: "", facts: timing(), error: `http ${res.status}`, evidence: { httpStatus: res.status } };
        }
        const body = await res.json();
        if (body?.error) return { success: false, output: "", facts: timing(), error: body.error.message ?? String(body.error) };
        const content = Array.isArray(body?.result?.content) ? body.result.content : [];
        const output = content.filter((part) => part?.type === "text").map((part) => part.text).join("\n");
        return {
          success: body?.result?.isError !== true,
          output,
          facts: timing(),
          artifacts: Array.isArray(body?.result?.artifacts) ? body.result.artifacts : [],
          evidence: { jsonrpc: body },
        };
      } catch (err) {
        return { success: false, output: "", facts: timing(), error: err?.message || String(err) };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  });
  return executor;
}

/**
 * Harness executor: reuses the harness route's adapter registry. The host
 * injects `harnessRegistry` and the harness name; the executor owns the
 * start/turn/stop lifecycle and hands back an evidence draft.
 */
export function createHarnessExecutor({ name = "harness", capabilities = [], harnessRegistry, harnessName = "claude-code", options = {} } = {}) {
  if (!harnessRegistry || typeof harnessRegistry.create !== "function") fail("INVALID_EXECUTOR", "harness executor needs a harness registry");
  return assertExecutor({
    name,
    kind: "harness",
    capabilities,
    async execute(task) {
      const adapter = harnessRegistry.create(harnessName, options);
      let started = false;
      try {
        await adapter.start();
        started = true;
        const prompt = typeof task.card?.input?.prompt === "string" ? task.card.input.prompt : "";
        const output = await adapter.turn(prompt);
        return { success: true, output: typeof output === "string" ? output : String(output ?? ""), facts: { harness: harnessName } };
      } catch (err) {
        return { success: false, output: "", facts: { harness: harnessName }, error: err?.message || String(err) };
      } finally {
        if (started) {
          try { await adapter.stop(); } catch { /* stop failures do not rewrite the verdict */ }
        }
      }
    },
  });
}

/**
 * Session-backed harness executor: the host injects `openSession(task)` which
 * returns a `createSession`-style session handle (or `{ session, harness }`)
 * exposing `turn(text, options)` and `stop()`. The executor owns the lifecycle
 * (always `session.stop()` in `finally`) and normalizes the turn result into an
 * evidence draft. `cancelled`/`error`/unknown terminal states are failures —
 * `unknown` never becomes a pass. A session whose `stop()` throws never
 * rewrites the verdict.
 */
export function createSessionHarnessExecutor({ openSession, name = "harness", capabilities = [], retry = null, sleep = null, quotaNudgeMax = QUOTA_CONTINUE_NUDGE_MAX, quotaNudgePrompt = QUOTA_CONTINUE_PROMPT } = {}) {
  if (typeof openSession !== "function") {
    fail("INVALID_EXECUTOR", `session harness executor '${name}' needs an openSession(task) function`);
  }
  const nudgeMax = Number.isFinite(quotaNudgeMax) && quotaNudgeMax > 0 ? Math.floor(quotaNudgeMax) : 0;
  const nudgePrompt = typeof quotaNudgePrompt === "string" && quotaNudgePrompt.trim() ? quotaNudgePrompt.trim() : QUOTA_CONTINUE_PROMPT;
  const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const doSleep = typeof sleep === "function" ? sleep : defaultSleep;
  return assertExecutor({
    name,
    kind: "harness",
    capabilities,
    async execute(task) {
      const prompt = typeof task?.card?.input?.prompt === "string" ? task.card.input.prompt : "";
      const cardRetry = task?.card?.input?.harnessRetry;
      // Precedence: the card's own policy, then the host's, then the bounded
      // default that keeps a transient harness startup failure from settling
      // the card.
      const retryPolicy = normalizeRetryPolicy(cardRetry ?? retry ?? DEFAULT_HARNESS_RETRY);
      const maxAttempts = retryPolicy ? retryPolicy.maxAttempts : 1;
      const history = [];
      let lastFailure = null;

      const runAttempt = async (attempt) => {
        let session = null;
        let harnessName = name;
        let promptPrefix = "";
        let capabilityContext = null;
        let narrativeContext = null;
        let abilityContext = null;
        let runtimeAssembly = null;
        let runtimeAudit = null;
        let sessionWorkspace = null;
        try {
          const opened = await openSession(task, { attempt });
          if (isObject(opened) && opened.session) {
            session = opened.session;
            if (typeof opened.harness === "string" && opened.harness) harnessName = opened.harness;
            if (typeof opened.workspace === "string" && opened.workspace.trim()) sessionWorkspace = opened.workspace.trim();
            if (typeof opened.promptPrefix === "string" && opened.promptPrefix.trim()) promptPrefix = opened.promptPrefix;
            if (isObject(opened.capabilityContext)) capabilityContext = opened.capabilityContext;
            if (isObject(opened.narrativeContext)) narrativeContext = opened.narrativeContext;
            if (isObject(opened.abilityContext)) abilityContext = opened.abilityContext;
            if (isObject(opened.runtimeAssembly)) runtimeAssembly = opened.runtimeAssembly;
            if (isObject(opened.runtimeAudit)) runtimeAudit = opened.runtimeAudit;
          } else {
            session = opened;
          }
          if (!session || typeof session.turn !== "function" || typeof session.stop !== "function") {
            return { success: false, output: "", facts: { harness: harnessName }, error: "openSession returned no session with turn/stop", retryable: false };
          }
          const effectivePrompt = promptPrefix ? `${promptPrefix}\n\n---\n\n${prompt}` : prompt;
          // The harness owns the only honest wall clock for a turn: the kernel
          // is a pure state machine driven by injected `now`, so without these
          // two stamps every settled card would report the tick instant as both
          // start and end. Measured here, carried on the draft, and copied into
          // the evidence + ledger rows by settlement.
          let turnStartedMs = Date.now();
          let turnEndedMs = turnStartedMs;
          let raw = null;
          let quotaNudges = 0;
          let turns = 0;
          let nudgeError = null;
          let quotaNotice = null;
          let declaration = null;
          let stopReason = null;
          let text = "";
          let hasError = false;
          let normalEnd = true;
          let cancelled = false;
          let errorTextOnNormalEnd = null;
          let declaredNotDone = false;
          for (;;) {
            const promptForTurn = turns === 0 ? effectivePrompt : nudgePrompt;
            turns += 1;
            const thisTurnStarted = Date.now();
            if (turns === 1) turnStartedMs = thisTurnStarted;
            try {
              // 首回合沿用旧形状 {taskId}（下游适配器与既有测试都按它约定）；
              // 续跑回合多带 continuation，让适配器知道这是在同一个会话里接着干。
              raw = await session.turn(promptForTurn, turns > 1 ? { taskId: task?.id ?? null, continuation: true } : { taskId: task?.id ?? null });
            } catch (err) {
              // 续跑回合自己挂掉，不该把上一回合的额度结论升级成基础设施失败：
              // 保留上一回合的结果（raw 未被覆盖），照额度路径去冷却重排。
              if (turns === 1) throw err;
              nudgeError = err instanceof Error ? err.message : String(err);
              break;
            } finally {
              turnEndedMs = Date.now();
            }
            const result = isObject(raw) ? raw : { text: raw };
            stopReason = result.stopReason ?? null;
            text = typeof result.text === "string" ? result.text : result.text == null ? "" : String(result.text);
            hasError = result.error !== undefined && result.error !== null && result.error !== false;
            normalEnd = stopReason === null || stopReason === undefined || stopReason === "end_turn";
            declaration = parseTurnDeclaration(text);
            cancelled = result.cancelled === true || stopReason === "cancelled";
            errorTextOnNormalEnd = hasError
              ? (typeof result.error === "string" ? result.error : result.error?.message || String(result.error))
              : null;
            declaredNotDone = Boolean(normalEnd && !hasError && declaration && declaration.status !== "done");
            quotaNotice = normalEnd && !hasError && !declaredNotDone ? detectQuotaNotice(text) : null;
            // The provider's quota notice on an `end_turn` is often a soft,
            // transient throttle rather than a dead account: the session still
            // answers if you simply continue (observed live with doubao ACP —
            // "本月额度已用完" after a few dozen turns, then a plain "继续" and it
            // keeps working). So continue inside the same run before paying for
            // a whole new run + re-arm: the session already holds the context,
            // and a re-open would restart the work from scratch.
            if (quotaNotice && quotaNudges < nudgeMax) {
              quotaNudges += 1;
              continue;
            }
            break;
          }
          const resumeFields = isObject(raw) ? raw : {};
          const resumed = typeof resumeFields.resumed === "string" && resumeFields.resumed ? resumeFields.resumed : null;
          const resumeDegraded = resumeFields.resumeDegraded === true;
          const resumeError = resumeDegraded ? (typeof resumeFields.resumeError === "string" && resumeFields.resumeError ? resumeFields.resumeError : "resume_failed") : null;
          const turnTiming = {
            turnStartedAt: new Date(turnStartedMs).toISOString(),
            turnEndedAt: new Date(turnEndedMs).toISOString(),
            turnMs: turnEndedMs - turnStartedMs,
            ...(turns > 1 ? { turns, quotaNudges } : {}),
            ...(nudgeError ? { quotaNudgeError: nudgeError.slice(0, 300) } : {}),
          };
          const result = isObject(raw) ? raw : { text: raw };
          // Protocol normal end is necessary but not sufficient:
          //  · an explicit `RESULT: incomplete|failed|blocked` self-report fails closed;
          //  · quota/usage-limit notices that the provider wraps in `end_turn` text
          //    are classified as quota_exhausted instead of a green turn.
          const success = normalEnd && !hasError && !declaredNotDone && !quotaNotice;
          const extraFacts = isObject(result.facts) ? result.facts : {};
          const extraEvidence = isObject(result.evidence) ? result.evidence : {};
          const draft = {
            success,
            output: text,
            facts: {
              ...extraFacts,
              harness: harnessName,
              ...(sessionWorkspace && !(typeof extraFacts.workspace === "string" && extraFacts.workspace) ? { workspace: sessionWorkspace } : {}),
              ...turnTiming,
              ...(stopReason === null ? {} : { stopReason }),
              ...(declaration ? { turnDeclaration: declaration } : {}),
              ...(resumed ? { resumed } : {}),
              ...(resumeDegraded ? { resumeDegraded: true, resumeError } : {}),
              ...(runtimeAudit ? { runtimeAudit } : {}),
              ...(capabilityContext ? { capabilityContext } : {}),
              ...(narrativeContext ? { narrativeContext } : {}),
              ...(abilityContext ? { abilityContext } : {}),
              ...(runtimeAssembly ? { runtimeAssembly } : {}),
            },
            evidence: {
              ...extraEvidence,
              ...turnTiming,
              stopReason,
              ...(declaration ? { turnDeclaration: declaration } : {}),
              ...(resumed ? { resumed } : {}),
              ...(resumeDegraded ? { resumeDegraded: true, resumeError } : {}),
              ...(runtimeAudit ? { runtimeAudit } : {}),
              ...(capabilityContext ? { capabilityContext } : {}),
              ...(narrativeContext ? { narrativeContext } : {}),
              ...(abilityContext ? { abilityContext } : {}),
              ...(runtimeAssembly ? { runtimeAssembly } : {}),
            },
          };
          if (isObject(result.usage)) draft.usage = result.usage;
          if (!success) {
            let errorText;
            let failureClass;
            let retryable;
            if (declaredNotDone) {
              failureClass = declaration.status === "blocked" ? "agent_blocked" : "agent_incomplete";
              retryable = false;
              errorText = declaration.reason
                ? `agent declared ${declaration.status}: ${declaration.reason}`
                : `agent declared ${declaration.status}`;
            } else if (quotaNotice) {
              failureClass = "quota_exhausted";
              // Quota exhaustion is not jitter: retrying inside the same tick
              // only burns more of an already-empty account and delays the
              // operator signal. It settles as its own class, not retryable.
              retryable = false;
              errorText = quotaNotice;
            } else {
              errorText = errorTextOnNormalEnd ?? (hasError
                ? String(result.error)
                : `stopReason '${stopReason}' is not a successful end`);
              const classified = classifyHarnessFailure({
                message: errorText,
                stopReason,
                cancelled,
              });
              failureClass = classified.failureClass;
              retryable = classified.retryable;
            }
            draft.error = errorText;
            draft.failureClass = failureClass;
            draft.retryable = retryable;
            draft.facts = { ...(draft.facts ?? {}), failureClass };
            draft.evidence = { ...(draft.evidence ?? {}), failureClass, retryable };
          }
          return draft;
        } catch (err) {
          const message = err?.message || String(err);
          const classified = classifyHarnessFailure({ message, code: err?.code ?? null });
          return {
            success: false,
            output: "",
            facts: {
              harness: harnessName,
              failureClass: classified.failureClass,
              ...(runtimeAudit ? { runtimeAudit } : {}),
              ...(capabilityContext ? { capabilityContext } : {}),
              ...(narrativeContext ? { narrativeContext } : {}),
              ...(abilityContext ? { abilityContext } : {}),
              ...(runtimeAssembly ? { runtimeAssembly } : {}),
            },
            evidence: {
              failureClass: classified.failureClass,
              retryable: classified.retryable,
              ...(runtimeAudit ? { runtimeAudit } : {}),
              ...(capabilityContext ? { capabilityContext } : {}),
              ...(narrativeContext ? { narrativeContext } : {}),
              ...(abilityContext ? { abilityContext } : {}),
              ...(runtimeAssembly ? { runtimeAssembly } : {}),
            },
            error: message,
            failureClass: classified.failureClass,
            retryable: classified.retryable,
          };
        } finally {
          if (session && typeof session.stop === "function") {
            try { await session.stop(); } catch { /* stop failures do not rewrite the verdict */ }
          }
        }
      };

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const draft = await runAttempt(attempt);
        if (draft.success) {
          if (attempt > 1) {
            const attemptHistory = [...history, { attempt, error: null, retryable: false, recovered: true }];
            draft.facts = { ...(draft.facts ?? {}), attempts: attempt, recoveredAttempts: true, attemptHistory };
            draft.evidence = { ...(draft.evidence ?? {}), attempts: attempt, attemptHistory };
          }
          return draft;
        }
        const entry = {
          attempt,
          error: draft.error ?? null,
          retryable: Boolean(draft.retryable),
          ...(draft.failureClass ? { failureClass: draft.failureClass } : {}),
        };
        history.push(entry);
        lastFailure = draft;
        const canRetry = draft.retryable === true && attempt < maxAttempts;
        if (!canRetry) break;
        const delayMs = Math.min(retryPolicy.maxDelayMs, retryPolicy.baseDelayMs * 2 ** (attempt - 1));
        entry.nextDelayMs = delayMs;
        await doSleep(delayMs);
      }
      if (history.length > 1) {
        lastFailure = {
          ...lastFailure,
          facts: { ...(lastFailure.facts ?? {}), attempts: history.length, recoveredAttempts: false, attemptHistory: history },
          evidence: { ...(lastFailure.evidence ?? {}), attempts: history.length, attemptHistory: history },
        };
      }
      return lastFailure;
    },
  });
}

function normalizeRetryPolicy(raw) {
  if (!isObject(raw)) return null;
  const maxAttempts = Math.min(20, Math.max(1, Math.floor(Number(raw.maxAttempts) || 1)));
  const baseDelayMs = Math.min(60_000, Math.max(0, Math.floor(Number(raw.baseDelayMs) || 1000)));
  const maxDelayMs = Math.min(300_000, Math.max(baseDelayMs, Math.floor(Number(raw.maxDelayMs) || 30_000)));
  if (maxAttempts <= 1) return null;
  return { maxAttempts, baseDelayMs, maxDelayMs };
}

// A harness that never comes up (ACP initialize failing because the agent
// process died, a rate-limit, a dropped transport) is an ENVIRONMENT failure,
// not a verdict on the card: the turn never happened. Settling a one-shot card
// on the first such blip burns real work — measured 2026-12-30 on the content
// lane, where five cards settled `predicate_failed` on `ACP initialize failed:
// ACP agent exited (code 3)` and the same cards passed on a later attempt.
// So the default gives a retryable failure a couple of in-run retries unless
// the card pins its own `input.harnessRetry`.
const DEFAULT_HARNESS_RETRY = Object.freeze({ maxAttempts: 3, baseDelayMs: 3000, maxDelayMs: 20000 });

// Environment failures (quota/rate-limit/429/transport/ACP process exit) must
// not burn the goal's logical local attempt: the conversation survives, the
// executor restarts the ACP process and reattaches to the same session.
export const HARNESS_FAILURE_CLASSES = Object.freeze([
  "agent_failed",
  "agent_incomplete",
  "agent_blocked",
  "infra_failed",
  "quota_exhausted",
  "cancelled",
]);

// Of those classes, these three are NOT a verdict on the card: the turn never
// got to be judged (harness never came up, account hit a quota wall, the run
// was cancelled, the worker died mid-flight). The state stays `predicate_failed`
// — one state vocabulary, no new transition for every reader to learn — but
// `stateReason` records the environment class instead of repeating
// `predicate_failed`, so the ledger and every read face can say "环境失败，
// 这轮没出验收结论" instead of "验收未通过" (measured 2026-12-30: content-Lane
// cards that never started an ACP session read exactly like content that was
// produced and rejected).
export const ENVIRONMENT_FAILURE_CLASSES = Object.freeze(["infra_failed", "quota_exhausted", "cancelled"]);
export function isEnvironmentFailureClass(value) {
  return typeof value === "string" && ENVIRONMENT_FAILURE_CLASSES.includes(value);
}

const RETRYABLE_HARNESS_PATTERNS = [
  /rate[ _-]?limit/i,
  /quota/i,
  /too many requests/i,
  /\b429\b/,
  /\b(500|502|503|504)\b/,
  /710022004/,
  /overloaded/i,
  /resource[ _-]?exhausted/i,
  /usage limit/i,
  /额度|限流|配额|稍后重试|服务繁忙/,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN/i,
  /socket hang up/i,
  /connection (closed|reset|lost)/i,
  /transport (closed|error)/i,
  /process exited|acp (process )?(exited|closed|died)|agent (exited|closed)/i,
  /timeout|timed out/i,
  /stream (closed|ended)/i,
];
const NON_RETRYABLE_HARNESS_PATTERNS = [
  /\b401\b|\b403\b/,
  /unauthorized|invalid[_ ]api[_ ]key|authentication|login required/i,
  /MCP server startup failed/i,
  /method not found|-32601/i,
  /invalid params|-32602/i,
];
const QUOTA_FAILURE_PATTERNS = [
  /rate[ _-]?limit/i,
  /\bquota\b/i,
  /\b429\b/,
  /710022004/,
  /too many requests/i,
  /usage limit/i,
  /resource[ _-]?exhausted/i,
  /out of (?:credits?|quota)/i,
  /额度|配额|限流|余额不足|服务繁忙|稍后重试|用量.{0,8}(?:上限|用完|耗尽)|额度.{0,12}(?:用完|耗尽|不足|超限|上限)/,
];
// Tighter patterns for quota notices emitted as ordinary assistant text under
// `end_turn`: avoid misclassifying a long technical answer that merely mentions
// quota/rate-limit semantics.
const QUOTA_NOTICE_TEXT_PATTERNS = [
  /(?:今日|本月|当前|您的|免费)?(?:额度|配额|用量|余额)(?:已经?|已)?(?:用完|耗尽|不足|超限|达到上限)/,
  /(?:额度|配额).{0,12}(?:用完|耗尽|不足|超限)/,
  /(?:quota|usage limit|credit(?:s)?)[^\n]{0,32}(?:exceeded|exhausted|reached|used up)/i,
  /out of (?:credits?|quota)/i,
  /\b429 too many requests\b/i,
  /rate[ _-]?limit[^\n]{0,24}(?:exceeded|reached)/i,
  /resource[ _-]?exhausted/i,
  /\b710022004\b/,
  /(?:total_quota_limit|answer_quota_limit)/i,
];
// Doubao quota pages arrive as a single long query URL, sometimes URL-encoded
// (`trigger_scene%22%3A%22total_quota_limit`); decode before matching and allow
// an error-URL-shaped result past the short-text guard.
function decodeQuotaText(raw) {
  let text = raw;
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(text); i += 1) {
    try {
      const next = decodeURIComponent(text);
      if (next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  return text;
}
function isQuotaErrorUrl(raw) {
  if (raw.length > 12000) return false;
  return /^https?:\/\//i.test(raw) || raw.includes("trigger_scene=") || raw.includes("enter_method=");
}
// stopReason vocabulary (ACP protocol plus provider-specific extras).
const QUOTA_STOP_REASONS = new Set(["quota_exhausted", "quota_exceeded", "rate_limited", "usage_limit", "resource_exhausted", "429"]);
const INFRA_RETRYABLE_STOP_REASONS = new Set(["error", "max_tokens", "max_turn_requests", "overloaded", "unavailable", "timeout", "internal_error"]);
const AGENT_STOP_REASONS = new Set(["refusal", "safety", "content_filter", "unknown"]);

export function detectQuotaNotice(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  // Provider quota notices are usually short; only scan modest texts to avoid
  // flagging a long answer that happens to talk about quota handling. The
  // exception is a provider quota error URL, which is a single long string.
  const errorUrl = isQuotaErrorUrl(raw);
  if (!errorUrl && raw.length > 1200) return null;
  const scan = decodeQuotaText(errorUrl ? raw : raw.slice(0, 1200));
  for (const re of QUOTA_NOTICE_TEXT_PATTERNS) {
    const match = scan.match(re);
    if (match) return `quota notice in turn text: ${match[0].slice(0, 160)}`;
  }
  return null;
}

/**
 * 额度提示没有明确恢复时刻时（例如豆包 ACP 的“本月额度已用完”），
 * 不把它当长期冷却直接判死：等一个短冷却后自动重发同一张卡。
 * 这是「再发一条消息就会继续」的 ACP 行为在 work 台账里的落点。
 */
export const QUOTA_REARM_NO_ETA_MS = 30_000;

/**
 * 同一轮内的「继续」次数。
 *
 * 为什么先续跑再重排：豆包 ACP 的额度提示在实践中是软信号——报一次
 * “本月额度已用完”，但会话还活着，再发一句「继续」它就接着干（现场观察到
 * 跑几十轮之后才出现，且手动继续即可恢复）。此时最省的做法是在同一个会话里
 * 续跑：上下文还在，产出接着往下写；重排整轮要重新开会话、重读一遍提示词，
 * 前面几十轮的上下文全丢，等于把工作从头再做一遍。
 *
 * 只有续跑也拿不到有效回合时，才交给内核按冷却重排同一张卡。
 */
export const QUOTA_CONTINUE_NUDGE_MAX = 2;

export const QUOTA_CONTINUE_PROMPT = [
  "继续。",
  "上一回合被提供方的额度提示打断，但这只是临时限流，会话仍然可用。",
  "不要重做已完成的部分：接着这张卡原来的目标往下做，把还没落盘的产物补齐，",
  "做完再按约定汇报结果。",
].join("\n");

/**
 * 从额度提示里读出"什么时候恢复"。
 *
 * 为什么必须做：`quota_exhausted` 现在和一次真失败在台账里几乎一样（都是
 * `predicate_failed`，只差 failureClass 一个字符串），而额度冷却动辄几天。
 * 运营看到卡死了得能分清"等到 1 月 5 日 04:53 自己会好"和"这里真坏了"。
 *
 * 只认两种明确写法，读不出就返回 null —— 不猜：
 *   · 绝对时间：`2026-01-05T04:53` / `2026-01-05 04:53`
 *   · 月日时钟：`预计1月5日 04:53 恢复`
 * 结果必须落在 (now, now + maxAheadMs] 内；不带年份的写法按"还没到的那个时刻"理解。
 */
export function parseQuotaResetAt(text, { nowMs = Date.now(), maxAheadMs = 7 * 86_400_000 } = {}) {
  const raw = decodeQuotaText(String(text ?? ""));
  if (!raw) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const candidates = [];
  const abs = raw.match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (abs) candidates.push(new Date(`${abs[1]}-${abs[2]}-${abs[3]}T${abs[4]}:${abs[5]}:00`).getTime());
  const md = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{1,2})/);
  if (md) {
    const base = new Date(now);
    for (const year of [base.getFullYear(), base.getFullYear() + 1]) {
      candidates.push(new Date(year, Number(md[1]) - 1, Number(md[2]), Number(md[3]), Number(md[4]), 0, 0).getTime());
    }
  }
  const ahead = candidates.filter((t) => Number.isFinite(t) && t > now && t - now <= maxAheadMs);
  if (ahead.length === 0) return null;
  return new Date(Math.min(...ahead)).toISOString();
}

/**
 * Parse the optional structured closing declaration requested by the prompt:
 *   RESULT: done|blocked|incomplete|failed
 *   REASON: <one-line reason>
 * It is advisory: the controller still judges completion via work evidence +
 * independent verification/CI/artifact gates. Returns the LAST declaration.
 */
export function parseTurnDeclaration(text) {
  const raw = String(text ?? "");
  if (!raw.trim()) return null;
  const resultRe = /^\s*RESULT\s*[:：]\s*(done|blocked|incomplete|failed)\s*[。.!！]?\s*$/i;
  const reasonRe = /^\s*REASON\s*[:：]\s*(.+?)\s*$/i;
  let current = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(resultRe);
    if (m) {
      current = { status: m[1].toLowerCase(), reason: null };
      continue;
    }
    if (current && current.reason == null) {
      const r = line.match(reasonRe);
      if (r) current.reason = r[1].trim().slice(0, 500);
    }
  }
  return current;
}

export function classifyHarnessFailure({ message = "", code = null, stopReason = null, cancelled = false } = {}) {
  const reason = stopReason == null ? null : String(stopReason);
  const text = String(message ?? "");
  if (cancelled || reason === "cancelled") return { failureClass: "cancelled", retryable: false };
  if (reason && QUOTA_STOP_REASONS.has(reason.toLowerCase())) return { failureClass: "quota_exhausted", retryable: false };
  if (/^agent declared blocked\b/i.test(text)) return { failureClass: "agent_blocked", retryable: false };
  if (/^agent declared (?:incomplete|failed)\b/i.test(text)) return { failureClass: "agent_incomplete", retryable: false };
  if (code && /^(AUTH|INVALID|PERMISSION|MCP_)/i.test(String(code))) return { failureClass: "infra_failed", retryable: false };
  if (NON_RETRYABLE_HARNESS_PATTERNS.some((re) => re.test(text))) return { failureClass: "infra_failed", retryable: false };
  if (QUOTA_FAILURE_PATTERNS.some((re) => re.test(text))) return { failureClass: "quota_exhausted", retryable: false };
  if (reason && INFRA_RETRYABLE_STOP_REASONS.has(reason.toLowerCase())) return { failureClass: "infra_failed", retryable: true };
  if (reason && AGENT_STOP_REASONS.has(reason.toLowerCase())) return { failureClass: "agent_failed", retryable: false };
  if (reason && reason !== "end_turn") return { failureClass: "agent_failed", retryable: false };
  if (RETRYABLE_HARNESS_PATTERNS.some((re) => re.test(text))) return { failureClass: "infra_failed", retryable: true };
  if (reason === "error" && !text.trim()) return { failureClass: "infra_failed", retryable: true };
  return { failureClass: "agent_failed", retryable: false };
}

export function isRetryableHarnessFailure(input = {}) {
  return classifyHarnessFailure(input).retryable;
}

// ── Ledger (D9) ─────────────────────────────────────────────────────────────

export function createLocalLedger(store) {
  return {
    local: true,
    append(row) {
      store.append("ledger", row);
      return row;
    },
    list({ taskId = null } = {}) {
      return store.listRecords("ledger", { taskId });
    },
  };
}

/**
 * The row fields `unified-call-ledger` requires of every row, plus the two the
 * work route adds to make a row attributable to a task window (`task`,
 * `windowStart`) and to the executor that ran it. One execution writes one row
 * carrying all of these; a host-injected ledger gets the same shape.
 */
export const WORK_LEDGER_FIELDS = Object.freeze([
  "run",
  "principal",
  "actor",
  "tenant",
  "audience",
  "tool",
  "outcome",
  "rows",
  "tokens",
  "latency",
  "ts",
  "grant_jti",
  "task",
  "windowStart",
  "executor",
]);

/**
 * Attribute usage rows to task windows (`unified-call-ledger` / facet-work-route
 * 「成本只记统一账本」). A row inside exactly one window belongs to it. A row
 * inside TWO OR MORE belongs to NONE — overlapping windows must not double-count
 * — and is reported with `reason: "window_overlap"` naming both task ids. A row
 * outside every window is reported as `"no_window"`. Nothing is silently dropped.
 */
export function attributeUsage(rows = [], windows = []) {
  const byTask = new Map(windows.map((window) => [window.taskId, []]));
  const excluded = [];
  for (const row of rows) {
    const ts = Number(row.ts ?? row.at ?? 0);
    const hits = windows.filter((window) => ts >= Number(window.start) && ts <= Number(window.end));
    if (hits.length === 1) {
      byTask.get(hits[0].taskId).push(row);
    } else if (hits.length > 1) {
      excluded.push({ row, reason: "window_overlap", taskIds: hits.map((window) => window.taskId) });
    } else {
      excluded.push({ row, reason: "no_window", taskIds: [] });
    }
  }
  return { byTask: Object.fromEntries(byTask), excluded };
}

// ── Card validation ────────────────────────────────────────────────────────

// 每种断言真正要读的字段。声明时缺了它，结算阶段只会得到一句
// `check could not be evaluated`（unknown）——2026-12-31 实测就踩过：
// 卡上写的是 `path` 而不是 `target`，declare 一声不吭地收下，跑完 13 分钟
// 才结算成 unknown，产物其实已经写好了。所以这里按 kind 强制校验必填字段，
// 并把"你传了哪些键"一并报出来，让作者一眼看出写错的是哪个键名。
const ACCEPTANCE_REQUIRED_FIELDS = Object.freeze({
  "artifact-exists": ["target"],
  "file-contains": ["target", "expect"],
  "output-contains": ["expect"],
  "exit-code": ["expect"],
  "llm-judged": ["rubric"],
});
const ACCEPTANCE_ALLOWED_FIELDS = Object.freeze(["id", "kind", "target", "expect", "rubric"]);

function normalizeAcceptance(acceptance) {
  if (!Array.isArray(acceptance) || acceptance.length === 0) {
    fail("INVALID_CARD", "acceptance is required and must be a non-empty array", { legal: EVIDENCE_KINDS });
  }
  return acceptance.map((item, i) => {
    if (!isObject(item)) fail("INVALID_CARD", `acceptance[${i}] must be an object`);
    if (typeof item.id !== "string" || !item.id) fail("INVALID_CARD", `acceptance[${i}] needs a string id`);
    if (!EVIDENCE_KINDS.includes(item.kind)) {
      fail("INVALID_CARD", `acceptance[${i}] declares unsupported kind '${item.kind}' (supported: ${EVIDENCE_KINDS.join(", ")})`);
    }
    const unknownKeys = Object.keys(item).filter((key) => !ACCEPTANCE_ALLOWED_FIELDS.includes(key));
    if (unknownKeys.length > 0) {
      fail("INVALID_CARD", `acceptance[${i}] ('${item.kind}') carries unknown field(s): ${unknownKeys.join(", ")} — allowed: ${ACCEPTANCE_ALLOWED_FIELDS.join(", ")}`, {
        acceptance: { index: i, kind: item.kind, unknownKeys, allowed: ACCEPTANCE_ALLOWED_FIELDS },
      });
    }
    for (const field of ACCEPTANCE_REQUIRED_FIELDS[item.kind] ?? []) {
      const value = item[field];
      const ok = field === "expect" && item.kind === "exit-code"
        ? value !== undefined && value !== null && value !== "" && Number.isFinite(Number(value))
        : typeof value === "string" && value.trim() !== "";
      if (!ok) {
        fail("INVALID_CARD", `acceptance[${i}] ('${item.kind}') needs a non-empty '${field}'${field === "target" ? " (the file path the check reads)" : field === "expect" ? " (what the check looks for)" : ""}`, {
          acceptance: { index: i, kind: item.kind, missing: field, fields: Object.keys(item) },
        });
      }
    }
    return {
      id: item.id,
      kind: item.kind,
      ...(item.target !== undefined ? { target: item.target } : {}),
      ...(item.expect !== undefined ? { expect: item.expect } : {}),
      ...(item.rubric !== undefined ? { rubric: item.rubric } : {}),
    };
  });
}

/**
 * Objective (machine-checkable, artifact-shaped) acceptance kinds. `llm-judged`
 * is deliberately NOT here: a judge is the one gate a session can talk its way
 * through. Content/video cards have real deliverables (a file, a frame set, a
 * manifest, a command exit) and must assert on them.
 */
export const OBJECTIVE_ACCEPTANCE_KINDS = Object.freeze(["artifact-exists", "output-contains", "file-contains", "exit-code", "command-succeeds"]);

/**
 * Strict acceptance gate: a card that runs on a harness (an LLM session) must
 * carry at least one objective assertion. Off by default and turnable on per
 * space, so the 500-odd historical fleet cards keep validating while content
 * spaces opt in.
 */
export function assertObjectiveAcceptance(card) {
  const kinds = Array.isArray(card?.requires?.kinds) ? card.requires.kinds : [];
  if (!kinds.includes("harness")) return;
  const acceptance = Array.isArray(card?.acceptance) ? card.acceptance : [];
  const objective = acceptance.filter((a) => OBJECTIVE_ACCEPTANCE_KINDS.includes(a?.kind));
  if (objective.length === 0) {
    fail("CARD_WEAK_ACCEPTANCE", `card '${card?.id ?? "(unknown)"}' runs on a harness but accepts only on non-artifact assertions; add at least one of ${OBJECTIVE_ACCEPTANCE_KINDS.join(", ")}`, {
      acceptance: acceptance.map((a) => a?.kind ?? null),
    });
  }
}

/**
 * Artifact-level acceptance kinds: assertions a machine checks against a real
 * file in the session workspace (or an artifact list an executor reported).
 * `output-contains`, `command-succeeds` and `exit-code` are NOT here: the first
 * is the session's own prose, the other two are its own self-report. A content
 * lane card — a rendered video, a poster, a manifest — passes only when the
 * deliverable exists on disk.
 */
export const ARTIFACT_ACCEPTANCE_KINDS = Object.freeze(["artifact-exists", "file-contains"]);

export function assertArtifactAcceptance(card) {
  const kinds = Array.isArray(card?.requires?.kinds) ? card.requires.kinds : [];
  if (!kinds.includes("harness")) return;
  const acceptance = Array.isArray(card?.acceptance) ? card.acceptance : [];
  const artifact = acceptance.filter((a) => ARTIFACT_ACCEPTANCE_KINDS.includes(a?.kind));
  if (artifact.length === 0) {
    fail("CARD_NON_ARTIFACT_ACCEPTANCE", `card '${card?.id ?? "(unknown)"}' is in a space that requires artifact-level acceptance (${ARTIFACT_ACCEPTANCE_KINDS.join(", ")}); it declares only: ${acceptance.map((a) => a?.kind ?? null).join(", ") || "(none)"}`, {
      acceptance: acceptance.map((a) => a?.kind ?? null),
    });
  }
}

export function validateRunCard(card, { strictAcceptance = false, strictAcceptanceExemptSpaces = [], strictAcceptanceArtifactSpaces = [], space = null } = {}) {
  if (!isObject(card)) fail("INVALID_CARD", "card must be an object");
  if (card.schema !== undefined && card.schema !== "run-card/1") fail("INVALID_CARD", `unsupported card schema '${card.schema}' (expected run-card/1)`);
  for (const key of FORBIDDEN_CARD_KEYS) {
    if (card[key] !== undefined) fail("INVALID_CARD", `card must not embed the executor/host handle '${key}' (task-contract §Run Card)`);
  }
  if (card.capabilitySet !== undefined) {
    const check = verifyCapabilitySetSnapshot(card.capabilitySet);
    if (!check.ok) {
      fail("INVALID_CARD", `card.capabilitySet is not a valid capability-set/1 snapshot: ${check.errors.join("; ")}`, { errors: check.errors });
    }
  }
  if (card.verificationCalibrations !== undefined) {
    if (!Array.isArray(card.verificationCalibrations) || card.verificationCalibrations.length === 0) {
      fail("INVALID_CARD", "card.verificationCalibrations must be a non-empty array when present");
    }
    for (const [i, cal] of card.verificationCalibrations.entries()) {
      if (!isObject(cal) || typeof cal.acceptanceGuide !== "string" || !cal.acceptanceGuide.trim()) {
        fail("INVALID_CARD", `card.verificationCalibrations[${i}] must be an object with a non-empty acceptanceGuide string`);
      }
      if (cal.revisionId !== undefined && (typeof cal.revisionId !== "string" || !cal.revisionId.trim())) {
        fail("INVALID_CARD", `card.verificationCalibrations[${i}].revisionId must be a non-empty string when present`);
      }
    }
  }
  if (card.abilityRefs !== undefined && card.abilityRefs !== null) {
    const checked = normalizeAbilityRefs(card.abilityRefs);
    if (!checked.ok) {
      fail("INVALID_CARD", `card.abilityRefs is invalid: ${checked.errors.map((e) => e.error).join("; ")}`, { errors: checked.errors });
    }
    if (checked.refs.length > 32) {
      fail("INVALID_CARD", "card.abilityRefs declares more than 32 abilities");
    }
  }
  if (!isObject(card.input) || typeof card.input.prompt !== "string") {
    fail("INVALID_CARD", "card.input.prompt is required", { legal: "input: { prompt: string }" });
  }
  const acceptance = normalizeAcceptance(card.acceptance);
  // Opt-in strictness: global switch, or a space whitelist (content spaces).
  const spaceOfCard = typeof card.space === "string" ? card.space : (typeof space === "string" && space ? space : null);
  const exempt = Array.isArray(strictAcceptanceExemptSpaces) ? strictAcceptanceExemptSpaces : [];
  const artifactSpaces = Array.isArray(strictAcceptanceArtifactSpaces) ? strictAcceptanceArtifactSpaces : [];
  if (strictAcceptance === true && !(spaceOfCard && exempt.includes(spaceOfCard))) {
    assertObjectiveAcceptance({ ...card, acceptance });
    if (spaceOfCard && artifactSpaces.includes(spaceOfCard)) assertArtifactAcceptance({ ...card, acceptance });
  }
  const deadlineSeconds = Number(card.deadline?.seconds_max);
  if (card.deadline === undefined) fail("INVALID_CARD", "card.deadline is required (no default is fabricated)", { legal: "deadline: { seconds_max: number }" });
  if (!Number.isFinite(deadlineSeconds) || deadlineSeconds <= 0) fail("INVALID_CARD", "card.deadline.seconds_max must be a positive number");
  const requires = normalizeRequires(card.requires);
  const needs = normalizeNeeds(card.needs, { selfId: typeof card.id === "string" ? card.id : null });
  const allowedHarnesses = Array.isArray(card.allowed_harnesses) ? card.allowed_harnesses.map(String) : [];
  // Carry the fields the kernel does not interpret instead of dropping them, so
  // a card survives export → import with its flow/site/identity intact.
  const carried = {};
  for (const key of CARD_FIELDS) {
    if (NORMALIZED_CARD_FIELDS.has(key)) continue;
    if (card[key] !== undefined) carried[key] = card[key];
  }
  return {
    schema: "run-card/1",
    id: typeof card.id === "string" && card.id ? card.id : null,
    title: typeof card.title === "string" ? card.title : null,
    input: { ...card.input },
    requires,
    acceptance,
    budget: isObject(card.budget) ? card.budget : {},
    deadline: { seconds_max: deadlineSeconds },
    allowed_harnesses: allowedHarnesses,
    space: typeof card.space === "string" && card.space ? card.space : null,
    workbench: typeof card.workbench === "string" && card.workbench ? card.workbench : null,
    cadence: card.cadence ? parseCadence(card.cadence) : null,
    needs,
    ...carried,
  };
}

function normalizeProjects(projects) {
  if (projects === undefined || projects === null) return {};
  if (!isObject(projects)) fail("INVALID_PROJECTS", "projects must be an object of project id → workspace path");
  const out = {};
  for (const [rawId, rawPath] of Object.entries(projects)) {
    const id = String(rawId ?? "").trim();
    if (!id) fail("INVALID_PROJECTS", "project id must be a non-empty string");
    if (typeof rawPath !== "string" || !rawPath.trim()) fail("INVALID_PROJECTS", `project '${id}' needs a workspace path string`);
    out[id] = rawPath.trim();
  }
  return out;
}

// ── Engine (D2) ────────────────────────────────────────────────────────────

function _resetForCycle(task, nowMs) {
  task.state = "pending";
  // A card with no cadence is a one-shot "run it now" card: its window opens
  // immediately. Leaving nextAt null here made the card permanently invisible
  // to tick (`task.nextAt && ...`), i.e. declared-but-never-run (2026-12-30).
  task.nextAt = task.cadence ? iso(nextOccurrence(task.cadence, nowMs) ?? nowMs) : iso(nowMs);
  task.updatedAt = nowMs;
}

/**
 * Create the work engine. Pure state machine: the only clock is the `now`
 * passed to tick/declare/runNow. No timers, no background loop.
 *
 * Fleet mode: pass `node` (the node id) and optionally `capabilities` to make
 * this engine one executor in a shared work ledger. `holder` defaults to the
 * node id, the tick lease becomes per-node (every node gets one tick per
 * interval instead of one driver per space), `tick()` heartbeats the node,
 * and only tasks whose `requires` match this node's capabilities are claimed.
 *
 * Projects: a node may declare `projects` (project id → workspace directory on
 * THIS machine). The heartbeat advertises the project ids; a card with
 * `requires.project` is only claimable by a node that declared that project,
 * and `requires.node` pins a task to one node id. `capabilities`, `projects`
 * and `node` are all additive constraints on the same `dispatch()` filter —
 * none of them is pack-specific.
 *
 * Profile placement: a node reports `profile` (cpu cores, mem/disk GiB, gpu
 * count, os) in its heartbeat, plus the derived `labels` map. When no profile
 * is passed the host's cpu/mem/disk/os are detected best-effort (gpu defaults
 * to 0). A card declaring `requires.resources` is only claimed by a node
 * whose profile satisfies every requested field; unmatched tasks stay pending
 * and the tick reports `no_matching_node` with the unmatched fields. Claimed
 * runs record `node` and `labels` on the run event.
 */
export function createWorkEngine({
  store,
  space = "default",
  // Extra lanes this engine serves besides `space`. A fleet node is expected to
  // cover a whole product line (several spaces), not one space per process:
  // `tick()` walks all of them and `heartbeat` advertises them, so the control
  // plane can tell a served lane from an orphan one.
  spaces = null,
  node = null,
  capabilities = [],
  projects = null,
  profile = null,
  harness = null,
  holder = node ?? `kernel-${typeof process !== "undefined" ? process.pid : "x"}`,
  executors = [],
  ledger = null,
  judge = null,
  tickTtlMs = 60_000,
  taskTtlMs = 300_000,
  nodeStaleMs = null,
  slots = 1,
  // Acceptance strictness (see assertObjectiveAcceptance): DEFAULT ON. A card
  // that runs on a harness must carry at least one assertion a machine can
  // check against a real artifact — this lives in the engine, not in one CLI,
  // because cards are also declared over HTTP, by the goal-loop adapter and by
  // work cells; a rule only the CLI enforces is a rule nobody else obeys.
  // Opt out per space (legacy lanes) or globally with strictAcceptance: false.
  strictAcceptance = true,
  strictAcceptanceExemptSpaces = [],
  strictAcceptanceArtifactSpaces = ["content"],
} = {}) {
  if (!store || typeof store.putTask !== "function") fail("INVALID_STORE", "work engine needs a work store");
  // This node's steady-state concurrency: how many due cards one tick runs at
  // once. 1 (default) = the historical strictly-serial tick. Cards on other
  // nodes are unaffected; `card.workbench` still serializes cards that share a
  // workspace, because they contend for the same task lease.
  const defaultSlots = Math.max(1, Math.min(MAX_TICK_SLOTS, Math.floor(Number(slots) || 1)));
  const registry = executors && typeof executors.match === "function" ? executors : createExecutorRegistry({ executors });
  const localLedger = createLocalLedger(store);
  const ledgerSink = ledger && typeof ledger.append === "function" ? ledger : localLedger;

  const nodeId = typeof node === "string" && node.trim() ? node.trim() : null;
  const nodeCaps = Object.freeze([...new Set((Array.isArray(capabilities) ? capabilities : []).map(String))].sort());
  // project id → workspace path ON THIS NODE. Only the ids travel in the
  // heartbeat/registry; the paths stay local and are consumed by the caller
  // (the CLI uses them as the harness session cwd for that project).
  const nodeProjects = Object.freeze(normalizeProjects(projects));
  const nodeProjectIds = Object.freeze(Object.keys(nodeProjects).sort());
  // Node hardware/os profile + derived labels (fleet nodes only). An explicit
  // profile is validated fail-closed; absent one, the host is detected.
  const nodeProfile = nodeId
    ? Object.freeze(profile === undefined || profile === null
      ? normalizeNodeProfile(detectHostNodeProfile())
      : normalizeNodeProfile(profile))
    : null;
  const nodeLabels = nodeProfile ? Object.freeze(nodeProfileLabels(nodeProfile)) : null;
  // Harness name this node runs (e.g. "doubao-cdp"); rides the heartbeat so the
  // control plane can fill a card's input.harness without knowing node envs.
  const nodeHarness = nodeId && typeof harness === "string" && harness.trim() ? harness.trim() : null;
  // A node that has not heartbeated for 3 tick periods is stale: it may be
  // alive with a hung event loop, but nothing should count it as a worker.
  const staleAfterMs = Number.isFinite(nodeStaleMs) && nodeStaleMs > 0 ? Math.floor(nodeStaleMs) : 3 * tickTtlMs;
  // Lanes this engine serves: `space` first, then any extra `spaces`. Order is
  // preserved and duplicates dropped, so `--space a,b` ticks a then b.
  const servedSpaces = Object.freeze([...new Set([space, ...(Array.isArray(spaces) ? spaces : [])].map((s) => String(s ?? "").trim()).filter(Boolean))]);
  // Fleet mode keys the tick lease per node; local mode keeps one driver per
  // space (unchanged: a second local driver gets BUSY naming the holder).
  const tickLeaseKeyFor = (lane) => (nodeId ? `node:${nodeId}:${lane}` : lane);

  /** Heartbeat this node into the shared registry (no-op in local mode). */
  function heartbeat(now = Date.now()) {
    if (!nodeId) return null;
    const nowMs = toMs(now);
    const previous = typeof store.getNode === "function" ? store.getNode(nodeId) : null;
    const record = {
      nodeId,
      hostname: os.hostname(),
      os: process.platform,
      arch: process.arch,
      pid: typeof process !== "undefined" ? process.pid : null,
      runtime: typeof process !== "undefined" ? process.version : null,
      capabilities: [...nodeCaps],
      projects: [...nodeProjectIds],
      spaces: [...servedSpaces],
      harness: nodeHarness,
      ...(nodeProfile ? { profile: { ...nodeProfile }, labels: { ...nodeLabels } } : {}),
      heartbeatAt: nowMs,
      firstSeenAt: previous?.firstSeenAt ?? nowMs,
      staleAfterMs,
    };
    if (typeof store.putNode === "function") store.putNode(record);
    return record;
  }

  /** The node registry with each node's status derived against `now`. */
  function nodes({ now = Date.now() } = {}) {
    const nowMs = toMs(now);
    const list = typeof store.listNodes === "function" ? store.listNodes() : [];
    return list.map((entry) => {
      const ttl = Number.isFinite(entry.staleAfterMs) ? Number(entry.staleAfterMs) : staleAfterMs;
      const last = Number(entry.heartbeatAt ?? 0);
      return {
        ...entry,
        capabilities: Array.isArray(entry.capabilities) ? entry.capabilities : [],
        projects: Array.isArray(entry.projects) ? entry.projects : [],
        spaces: Array.isArray(entry.spaces) ? entry.spaces : [],
        harness: typeof entry.harness === "string" && entry.harness ? entry.harness : null,
        profile: entry.profile && typeof entry.profile === "object" ? entry.profile : null,
        labels: entry.labels && typeof entry.labels === "object" ? entry.labels : {},
        status: last + ttl >= nowMs ? "online" : "stale",
      };
    });
  }

  /**
   * Retire registry rows: one named node, or every stale one.
   *
   * The registry is bookkeeping about *who is in the fleet*, and it only ever
   * grows: a node id that was renamed or a machine that was rebuilt leaves a
   * row behind that `nodes()` keeps reporting as stale forever. Retiring is the
   * inverse of the heartbeat, so it lives beside it - and it refuses to remove a
   * node that still holds a live lease, because deleting that row would strand
   * the task it holds (the lease-placement gate reads the row).
   *
   * `dryRun` reports the same answer without deleting, so an operator can see
   * the blast radius first.
   */
  function retireNodes({ now = Date.now(), nodeId = null, dryRun = false } = {}) {
    const nowMs = toMs(now);
    const all = nodes({ now: nowMs });
    const targets = nodeId
      ? all.filter((entry) => entry.nodeId === nodeId)
      : all.filter((entry) => entry.status === "stale");
    const retired = [];
    const skipped = [];
    for (const entry of targets) {
      const held = [];
      if (typeof store.listLeases === "function") {
        for (const kind of ["task", "tick"]) {
          let rows = [];
          try { rows = store.listLeases(kind) ?? []; } catch { rows = []; }
          for (const lease of rows) {
            if (lease.holder === entry.nodeId && Number(lease.expiresAt ?? 0) > nowMs) held.push(`${lease.kind}:${lease.key}`);
          }
        }
      }
      if (held.length > 0) {
        skipped.push({ nodeId: entry.nodeId, reason: "holds_lease", leases: held });
        continue;
      }
      if (!dryRun) {
        if (typeof store.deleteNode !== "function") {
          skipped.push({ nodeId: entry.nodeId, reason: "store_cannot_retire" });
          continue;
        }
        store.deleteNode(entry.nodeId);
      }
      retired.push({ nodeId: entry.nodeId, status: entry.status, lastHeartbeatAt: entry.heartbeatAt ?? null });
    }
    return { retired, skipped, dryRun: Boolean(dryRun), target: nodeId ?? "stale", nodes: dryRun ? all : nodes({ now: nowMs }) };
  }

  /**
   * Can this node claim the task? Reuses the same pure `dispatch()` that
   * picks executors for a listing snapshot, so capability semantics are one
   * function, then checks the declared resource request against this node's
   * profile. Local engines (no node) have no fleet restriction.
   * Returns `{ok:true}` or `{ok:false, reason, detail?}`: capability / project /
   * node mismatches keep `capability_mismatch`; a resource-profile mismatch is
   * `no_matching_node` with the unmatched fields.
   */
  function nodePlacementVerdict(task, nowMs = Date.now()) {
    if (!nodeId) return { ok: true };
    const req = task?.card?.requires ?? {};
    const snapshot = [{ id: nodeId, verified: "present", capabilities: [...nodeCaps], projects: [...nodeProjectIds], score: 1 }];
    let capable = false;
    try {
      capable = dispatch(req, snapshot).length > 0;
    } catch {
      capable = false; // a malformed requirement never widens eligibility
    }
    if (!capable) return { ok: false, reason: "capability_mismatch" };
    // Domain routing is evaluated from the shared registry on every claim --
    // never cached in the node or baked into the card as a node pin. An
    // explicit `requires.node` is a deliberate hard pin and stays authoritative.
    if (req.domain && !req.node) {
      const domain = typeof store.getDomain === "function" ? store.getDomain(req.domain) : null;
      const nodeList = nodes({ now: nowMs });
      const verdict = domainPlacementVerdict({ domain, nodeId, task, nowMs, nodes: nodeList });
      if (!verdict.ok) return verdict;
    }
    if (req.resources) {
      // The shared-ledger row is the authority for a fleet node: a row with no
      // `profile` (an old bundle's heartbeat) fails closed with
      // `node_profile_missing`; a row with a profile is matched exactly as
      // before. No row yet (e.g. run-now before the first heartbeat) keeps the
      // in-memory profile so local one-shot runs stay unchanged.
      const ledgerRecord = typeof store.getNode === "function" ? store.getNode(nodeId) : null;
      if (ledgerRecord) {
        const gate = placementGateForNodeRecord(task, ledgerRecord);
        if (!gate.ok) return gate;
      } else {
        const placed = matchNodeResources(nodeProfile, req.resources);
        if (!placed.ok) {
          return {
            ok: false,
            reason: "no_matching_node",
            detail: { node: nodeId, labels: { ...nodeLabels }, unmatched: placed.unmatched },
          };
        }
      }
    }
    return { ok: true };
  }

  /**
   * Dependency readiness (`card.needs`). A card runs only when every upstream
   * card has committed. Three outcomes per upstream:
   *   · satisfied   — state `committed`, or a recurring card whose LAST run
   *                   committed (it re-armed to `pending` afterwards, but the
   *                   work the consumer needs is done);
   *   · blocked     — still pending/working/leased: wait, do not settle;
   *   · dead        — `not_executed`/`abandoned` or the row is gone: the edge
   *                   can never satisfy, so this card settles `upstream_not_executed`
   *                   instead of hanging forever.
   */
  function needsReadiness(task) {
    const needs = Array.isArray(task?.card?.needs) ? task.card.needs : [];
    if (needs.length === 0) return { ready: true, waitingOn: [], dead: [] };
    const waitingOn = [];
    const dead = [];
    for (const id of needs) {
      const upstream = store.getTask(id);
      if (!upstream) { dead.push(id); continue; }
      const committed = upstream.state === "committed" || upstream.lastRunState === "committed";
      if (committed) continue;
      if (upstream.state === "not_executed" || upstream.state === "abandoned") dead.push(id);
      else waitingOn.push(id);
    }
    return { ready: waitingOn.length === 0 && dead.length === 0, waitingOn, dead };
  }

  /**
   * Declare-time graph guard: every `needs` id must be a card in this space,
   * and adding the edge must not close a cycle. Both are cheap, both prevent a
   * permanent silent wait that no tick could ever resolve.
   */
  function assertNeedsResolvable(normalized, taskId, taskSpace) {
    const needs = Array.isArray(normalized.needs) ? normalized.needs : [];
    if (needs.length === 0) return;
    for (const id of needs) {
      const upstream = store.getTask(id);
      if (!upstream) {
        fail("NEEDS_UNKNOWN_CARD", `card.needs references '${id}' which is not declared`, { needs });
      }
      if ((upstream.space ?? space) !== taskSpace) {
        fail("NEEDS_CROSS_SPACE", `card.needs references '${id}' in space '${upstream.space ?? space}', this card is in '${taskSpace}'`, { needs });
      }
    }
    // Walk upstream from each direct need; reaching taskId means the new edge
    // would close a cycle.
    const seen = new Set();
    const stack = [...needs];
    while (stack.length) {
      const id = stack.pop();
      if (id === taskId) {
        fail("NEEDS_CYCLE", `card.needs would close a dependency cycle through '${taskId}'`, { needs });
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const upstream = store.getTask(id);
      const upNeeds = Array.isArray(upstream?.card?.needs) ? upstream.card.needs : [];
      for (const next of upNeeds) stack.push(next);
    }
  }

  /**
   * Lease fencing: is the task lease this execution holds still the live one
   * (same holder, same generation, not expired)? A resumed node whose lease
   * was recovered/stolen by another node must not settle the row.
   */
  function ownsTaskLease(fence, nowMs) {
    const lease = store.getLease("task", fence.key);
    if (!lease || lease.holder !== holder || Number(lease.generation) !== Number(fence.generation)) return false;
    return !(Number.isFinite(lease.expiresAt) && lease.expiresAt <= nowMs);
  }

  function patch(task, state, extra = {}) {
    if (!WORK_STATES.includes(state)) {
      fail("INVALID_STATE", `state '${state}' is outside the closed set`, { legal: WORK_STATES });
    }
    task.state = state;
    Object.assign(task, extra);
    task.updatedAt = extra.updatedAt ?? task.updatedAt;
    store.putTask(task);
    return task;
  }

  function settleNotExecuted(task, reason, nowMs, extra = {}) {
    if (!NOT_EXECUTED_REASONS.includes(reason)) {
      fail("INVALID_NOT_EXECUTED_REASON", `not_executed reason '${reason}' is outside the closed set`, { legal: NOT_EXECUTED_REASONS });
    }
    // The persisted row is the source of truth: between the tick's due
    // snapshot and this miss settlement another caller may have cancelled
    // (`abandoned`), paused, or otherwise transitioned the task. Re-check
    // first so an honest miss cannot resurrect a cancelled task or flip a
    // paused one back into the queue.
    const persisted = store.getTask(task.id);
    if (!persisted) {
      return { taskId: task.id, state: task.state ?? null, skipped: true, reason: "task is gone" };
    }
    task = persisted;
    // `abandoned` is ambiguous by design: a cancel sets nextAt=null and must
    // never run again, while a host restart ("interrupted") keeps the future
    // window armed and the rhythm continues. Gate on the window, not the word.
    if (task.state === "abandoned" && task.nextAt == null) {
      return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
    }
    if (task.state === "not_executed") {
      return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
    }
    if (task.paused === true) {
      return { taskId: task.id, state: task.state, paused: true, skipped: true, reason: "task is paused" };
    }
    task.lastRunAt = iso(nowMs);
    task.lastRunState = "not_executed";
    task.stateReason = reason;
    task.runs = (task.runs ?? 0) + 1;
    // `forceTerminal`: a structural failure (a dead dependency edge) is not a
    // missed window, so a recurring card must NOT be re-armed into the same
    // dead edge next period — it ends here and waits for a human to fix the
    // plan. Time-based misses keep the recurring re-arm below.
    const terminal = extra.forceTerminal === true || !task.cadence || task.cadence.kind === "at" || (task.cadence.maxRuns != null && task.runs >= task.cadence.maxRuns);
    if (terminal) {
      const { forceTerminal, ...rest } = extra;
      patch(task, "not_executed", { reason, lastRunState: "not_executed", nextAt: null, ...rest });
    } else {
      // Recurring: the honest miss is recorded and the next future window is
      // armed — old windows are NOT replayed.
      patch(task, "pending", {
        reason,
        lastRunState: "not_executed",
        nextAt: iso(nextOccurrence(task.cadence, nowMs) ?? nowMs),
        ...extra,
      });
    }
    store.append("settlement", { taskId: task.id, at: nowMs, state: "not_executed", reason });
    return { taskId: task.id, state: "not_executed", reason };
  }

  /**
   * Merge a skipped-window count into the CURRENT persisted row. A due
   * snapshot is stale by the time a later task is reached; re-reading here
   * keeps a cancel/pause issued mid-tick from being overwritten by the count.
   * Returns the fresh row (or null when the row is gone/terminal/paused).
   */
  function recordMissed(taskId, lostWindows, nowMs, { catchUp = false, windowStart = null, capped = false } = {}) {
    const fresh = store.getTask(taskId);
    if (!fresh) return null;
    if ((fresh.state === "abandoned" && fresh.nextAt == null) || fresh.state === "not_executed" || fresh.paused === true) return null;
    fresh.missedTotal = (fresh.missedTotal ?? 0) + lostWindows;
    store.putTask(fresh);
    if (!catchUp) {
      // The gap is owed whether or not a make-up stands in for it: one round
      // replaces N periods, so N-1 beats are still lost. The `missed` record
      // stays for skipped windows only; a catch-up's own run row carries
      // `missed`, but the counter must not stay at 0 — the read face derives
      // downtime from it.
      store.append("missed", {
        taskId,
        at: nowMs,
        missed: lostWindows,
        capped,
        windowStart,
        policy: "skip",
      });
    }
    return fresh;
  }

  function settleWithEvidence(task, evidence, { nowMs, executor, catchUp = false, missed = 0, manual = false, startedAt = nowMs, windowStart = null, fence = null } = {}) {
    // Fence first: if the task lease this execution held was taken over (or
    // expired and released) while the executor was still running, the late
    // draft is rejected as stale — the row belongs to whoever holds the
    // current generation now. Never overwrite a newer owner's settlement.
    if (fence && !ownsTaskLease(fence, nowMs)) {
      const current = store.getTask(task.id);
      return { taskId: task.id, state: current?.state ?? null, skipped: true, reason: "stale_owner" };
    }
    // The persisted row is the source of truth: while an executor awaited its
    // turn, another caller may have cancelled the task (`abandoned`). An
    // in-flight cancellation wins — settlement MUST NOT flip an abandoned row
    // back to `produced`/`committed`; it only drops the stale lease metadata
    // and reports the skipped settlement.
    //
    // Capture THIS execution's run counter before re-reading: after a stale
    // worker_lost recovery (or a new window that already started), the row's
    // runs have advanced past it, and a late draft must not settle the window
    // twice (measured 2026-12-23: fail + pass ledger rows for one window).
    const ownedRuns = task.runs ?? 0;
    const persisted = store.getTask(task.id);
    if (!persisted) {
      return { taskId: task.id, state: task.state ?? null, skipped: true, reason: "task is gone" };
    }
    task = persisted;
    if (task.state === "abandoned") {
      task.leaseHolder = null;
      task.leaseExpiresAt = null;
      delete task.deferred;
      delete task.pendingWindow;
      task.updatedAt = nowMs;
      store.putTask(task);
      return { taskId: task.id, state: "abandoned", skipped: true, reason: "task is abandoned" };
    }
    // A settled/advanced row belongs to another round: the in-flight worker
    // was declared lost (worker_lost) or a newer window already started. The
    // late draft is a skipped no-op, never a second settlement.
    if (task.state !== "working" || (task.runs ?? 0) !== ownedRuns) {
      return { taskId: task.id, state: task.state, skipped: true, reason: `round already ended (state=${task.state})` };
    }
    // Settlement ends the task lease: clear the persisted holder/expiry here so
    // the read face never shows a settled row still owned by a worker. The
    // deferred path clears them when it persists the handoff (the lease is
    // released in `finally`), so `complete()` has nothing stale to inherit.
    task.leaseHolder = null;
    task.leaseExpiresAt = null;
    const verdict = settleVerdict(task.acceptance, evidence, { judge });
    // Failure class of THIS run, read once so the ledger rows and the task row
    // all agree. An environment failure (harness never came up / quota / cancel)
    // is settled as `predicate_failed` for the state machine, but is named as
    // such in `stateReason` and carried on the run/settlement rows.
    const runFailureClass = verdict.outcome === "pass"
      ? null
      : (typeof evidence.failureClass === "string" && evidence.failureClass ? evidence.failureClass : "agent_failed");
    const environmentFailure = isEnvironmentFailureClass(runFailureClass);
    const failureClassField = runFailureClass ? { failureClass: runFailureClass } : {};
    // Capability assembly (capability-set/1): when the card carries an assembly
    // snapshot, copy its digest + selected ids into the evidence and ledger rows
    // so "which set ran → what came out" is joinable. Cards without one keep
    // byte-identical records (conditional spread, no new null columns).
    const capabilitySet = isObject(task.card?.capabilitySet) ? task.card.capabilitySet : null;
    const capabilityRef = capabilitySet
      ? {
          digest: capabilitySet.digest,
          goal: capabilitySet.goal,
          role: capabilitySet.role ?? null,
          selected: (Array.isArray(capabilitySet.selected) ? capabilitySet.selected : []).map((s) => s.id),
        }
      : null;
    const verificationCalibrations = Array.isArray(task.card?.verificationCalibrations)
      ? task.card.verificationCalibrations.map((c) => ({
          revisionId: c.revisionId ?? null,
          acceptanceGuide: c.acceptanceGuide,
        }))
      : null;
    const calibrationRef = verificationCalibrations && verificationCalibrations.length ? { calibrations: verificationCalibrations } : null;
    // Ability training attribution: when the harness session recorded an
    // ability spawn execution, carry its executionId onto the evidence, ledger
    // and run rows so bench_obs can attribute outcome/cost to that exact
    // attempt instead of the task's latest verdict. Absent stays absent.
    const abilityContext = isObject(evidence?.facts?.abilityContext)
      ? evidence.facts.abilityContext
      : isObject(evidence?.evidence?.abilityContext)
        ? evidence.evidence.abilityContext
        : null;
    const abilityExecutionId = typeof abilityContext?.executionId === "string" && abilityContext.executionId
      ? abilityContext.executionId
      : null;
    // Real execution window. A harness executor measured its own turn, so its
    // stamps win; executors that report nothing fall back to the kernel clock
    // (the injected tick instant), which is what every pre-existing row means.
    const turnFacts = isObject(evidence?.facts) ? evidence.facts : {};
    const startStamp = turnFacts.turnStartedAt ?? turnFacts.startedAt ?? null;
    const endStamp = turnFacts.turnEndedAt ?? turnFacts.endedAt ?? null;
    const turnStartMs = Number.isFinite(Date.parse(startStamp)) ? Date.parse(startStamp) : startedAt;
    const turnEndMs = Number.isFinite(Date.parse(endStamp)) ? Date.parse(endStamp) : nowMs;
    store.append("evidence", {
      taskId: task.id,
      at: nowMs,
      // Real execution window, not just the settlement instant: a reader can
      // tell how long the turn actually ran (the ledger row carries the same
      // pair; the evidence row used to stamp only `at`).
      startedAt: iso(turnStartMs),
      endedAt: iso(turnEndMs),
      durationMs: Math.max(0, turnEndMs - turnStartMs),
      executor: executor.name,
      kind: executor.kind,
      evidence,
      verdict,
      catchUp,
      missed,
      ...(abilityExecutionId ? { executionId: abilityExecutionId } : {}),
      ...(capabilityRef ? { capabilitySet: capabilityRef } : {}),
      ...(calibrationRef ? { verificationCalibrations: calibrationRef } : {}),
    });
    patch(task, "produced", { updatedAt: nowMs, verdict });
    const finalState = verdict.outcome === "pass" ? "committed" : "predicate_failed";
    const usage = isObject(evidence.usage) ? evidence.usage : {};
    const tokens = usage.tokensIn == null && usage.tokensOut == null
      ? null
      : { in: usage.tokensIn ?? 0, out: usage.tokensOut ?? 0 };
    // ONE ledger row per execution, in `unified-call-ledger`'s field shape so it
    // can be read by run / tenant / principal / tool without a second book. The
    // ledger identity comes from the card's delegation fields (never from a
    // caller's free-form input), falling back to the scheduling space.
    // A host-injected ledger replaces the local one entirely — no second book.
    ledgerSink.append({
      // unified-call-ledger fields
      run: `${task.id}:${task.runs + 1}`,
      principal: task.card?.principal ?? task.space,
      actor: task.card?.actor ?? null,
      tenant: task.card?.tenant ?? task.space,
      audience: task.card?.audience ?? null,
      tool: executor.name,
      outcome: verdict.outcome,
      rows: usage.rows ?? null,
      tokens,
      latency: turnEndMs - turnStartMs,
      ts: iso(nowMs),
      grant_jti: usage.grantJti ?? usage.grant_jti ?? null,
      // work-route attribution: which task window this row belongs to
      task: task.id,
      windowStart,
      ...(abilityExecutionId ? { executionId: abilityExecutionId } : {}),
      executor: executor.name,
      // output text for the read face (the full evidence bundle stays in `evidence` records)
      output: typeof evidence.output === "string" ? evidence.output : null,
      // legacy/read-surface fields kept for existing readers
      id: `${task.id}:${task.runs + 1}`,
      taskId: task.id,
      kind: executor.kind,
      provider: usage.provider ?? null,
      model: usage.model ?? null,
      tokensIn: usage.tokensIn ?? null,
      tokensOut: usage.tokensOut ?? null,
      costUsd: usage.costUsd ?? null,
      startedAt: iso(turnStartMs),
      endedAt: iso(turnEndMs),
      windowEnd: iso(nowMs),
      source: catchUp ? "catch-up" : manual ? "manual" : "cadence",
      ...(capabilityRef ? { capabilitySet: capabilityRef } : {}),
      ...(calibrationRef ? { verificationCalibrations: calibrationRef } : {}),
    });
    store.append("run", {
      taskId: task.id,
      at: nowMs,
      state: finalState,
      executor: executor.name,
      executorKind: executor.kind,
      verdict: verdict.outcome,
      ...failureClassField,
      catchUp,
      missed,
      manual,
      windowStart,
      ...(nodeId ? { node: nodeId, labels: { ...nodeLabels } } : {}),
      ...(abilityExecutionId ? { executionId: abilityExecutionId } : {}),
    });
    delete task.deferred;
    delete task.pendingWindow;
    task.runs = (task.runs ?? 0) + 1;
    task.lastRunAt = iso(nowMs);
    task.lastRunState = finalState;
    task.stateReason = verdict.outcome === "pass"
      ? null
      : environmentFailure
        ? runFailureClass
        : verdict.outcome === "unknown" ? "evidence_unknown" : "predicate_failed";
    task.failureClass = runFailureClass;
    task.failureRetryable = verdict.outcome === "pass" ? false : evidence.retryable === true;
    task.failureReason = verdict.outcome === "pass"
      ? null
      : (typeof evidence.error === "string" && evidence.error ? evidence.error.slice(0, 500) : null);
    // 额度用尽不是"这次做错了"，是"账号暂时开不了工"。把恢复时间记在卡面上，
    // 否则一次几天的额度冷却和一次真失败在台账里长得一模一样。
    task.failureRetryAt = null;
    if (task.failureClass === "quota_exhausted") {
      const quotaText = `${typeof evidence.error === "string" ? evidence.error : ""}\n${typeof evidence.output === "string" ? evidence.output : ""}`;
      task.failureRetryAt = parseQuotaResetAt(quotaText, { nowMs });
    }
    task.evidence = { verdict, at: iso(nowMs), executor: executor.name };
    const capped = task.cadence?.maxRuns != null && task.runs >= task.cadence.maxRuns;
    const terminalOneShot = !task.cadence || task.cadence.kind === "at";
    const retryAtMs = task.failureRetryAt ? Date.parse(task.failureRetryAt) : null;
    const retryAtValid = Number.isFinite(retryAtMs);
    if (capped || terminalOneShot) {
      // 一次性卡撞上额度不足时不再永久判死：能解析恢复时刻就按恢复时刻重排；
      // ACP 的“本月额度已用完”这类没有时间戳的提示往往是临时的，再发一轮就能继续，
      // 按短冷却（QUOTA_REARM_NO_ETA_MS）重排同一张卡，最多两次，仍读不出/用尽才保持终态。
      if (!capped && task.failureClass === "quota_exhausted" && (task.quotaRearms ?? 0) < 2) {
        task.quotaRearms = (task.quotaRearms ?? 0) + 1;
        const nextMs = retryAtValid ? retryAtMs : nowMs + QUOTA_REARM_NO_ETA_MS;
        patch(task, "pending", { nextAt: iso(nextMs), lastRunState: finalState });
        store.append("settlement", { taskId: task.id, at: nowMs, state: finalState, ...failureClassField, nextAt: task.nextAt, reason: retryAtValid ? "quota_rearm" : "quota_rearm_no_eta" });
      } else {
        patch(task, finalState, { nextAt: null, lastRunState: finalState });
        store.append("settlement", { taskId: task.id, at: nowMs, state: finalState, ...failureClassField, reason: capped ? "max_runs" : "one_shot" });
      }
    } else {
      const due = nextOccurrence(task.cadence, nowMs) ?? nowMs;
      // 冷却期内的循环重试只是白烧账本行，下一次按恢复时间推。
      const effectiveNext = retryAtValid ? Math.max(due, retryAtMs) : due;
      patch(task, "pending", {
        nextAt: iso(effectiveNext),
        lastRunState: finalState,
      });
      store.append("settlement", {
        taskId: task.id,
        at: nowMs,
        state: finalState,
        ...failureClassField,
        nextAt: task.nextAt,
        reason: finalState === "committed" ? "recurring" : retryAtValid ? "quota_backoff" : "recurring_failed",
      });
    }
    return { taskId: task.id, state: finalState, verdict: verdict.outcome, executor: executor.name, skipped: false };
  }

  async function executeDue(task, { nowMs, catchUp = false, missed = 0, manual = false } = {}) {
    // The tick iterates a due snapshot taken before earlier executors ran; by
    // the time it reaches this task, another process may have cancelled or
    // paused it. Re-read the persisted row before any mutation so the stale
    // snapshot cannot commit a cancelled sibling or flip `paused` back to
    // false (review 2026-12-23, must-fix #1).
    const persisted = store.getTask(task.id);
    if (!persisted) {
      return { taskId: task.id, state: task?.state ?? null, skipped: true, reason: "task is gone" };
    }
    task = persisted;
    // Same distinction as settleNotExecuted: a cancelled row has no window;
    // an interrupted recurring row keeps its future window and continues.
    if (task.state === "abandoned" && task.nextAt == null) {
      return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
    }
    if (task.state === "not_executed") {
      return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
    }
    // run-now bypasses cadence, never an active lease: a row already
    // working/leased in another process must not be executed twice.
    if (task.state === "working" || task.state === "leased") {
      return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
    }
    // Paused rows never enter a lease/working state (2026-12-12): the host
    // enqueue below refuses paused tasks, but that refusal came AFTER the row
    // was patched to `working` — so a fire-on-paused left the row working
    // forever, and the later restaff resume hit "working" and never re-armed.
    // Gate here, before any state mutation, for every dispatch path.
    if (task.paused === true) {
      return { taskId: task.id, state: task.state, paused: true, skipped: true, reason: "task is paused" };
    }
    // Fleet gate: a node must not claim (nor settle `no_executor` for) a task
    // whose `requires` it cannot satisfy — that task belongs to another node.
    // Local engines (no `node`) keep the old single-host behaviour.
    const placement = nodePlacementVerdict(task, nowMs);
    if (!placement.ok) {
      return {
        taskId: task.id,
        state: task.state,
        skipped: true,
        reason: placement.reason,
        ...(placement.detail ? { detail: placement.detail } : {}),
      };
    }
    const startedAt = nowMs;
    const capabilityNeeds = task.card.requires.capabilities ?? [];
    const kindNeeds = task.card.requires.kinds ?? [];
    const matches = registry.match({ kinds: kindNeeds, capabilities: capabilityNeeds });
    if (matches.length === 0) {
      const settlement = settleNotExecuted(task, "no_executor", nowMs);
      return { ...settlement, skipped: true };
    }
    const executor = matches[0];
    const leaseKey = task.card.workbench ?? task.id;
    const lease = store.acquireLease({ kind: "task", key: leaseKey, holder, ttlMs: taskTtlMs, now: nowMs });
    if (!lease.ok) {
      // The ledger's task-lease placement gate (us-wxr-node-placement-gate):
      // a resource-gated task refuses a holder whose shared-ledger node record
      // has no profile or does not satisfy the request. Surface it as a
      // placement skip (kept pending), not as contention (`busy`).
      if (lease.code === "NODE_PROFILE_MISSING" || lease.code === "NO_MATCHING_NODE"
        || lease.code === "DOMAIN_UNKNOWN" || lease.code === "DOMAIN_UNASSIGNED"
        || lease.code === "DOMAIN_NOT_OWNER" || lease.code === "DOMAIN_OWNER_ACTIVE") {
        const reason = lease.code === "NODE_PROFILE_MISSING"
          ? "node_profile_missing"
          : lease.code === "NO_MATCHING_NODE"
            ? "no_matching_node"
            : lease.code.toLowerCase();
        return {
          taskId: task.id,
          state: task.state,
          skipped: true,
          reason,
          ...(lease.detail ? { detail: lease.detail } : {}),
        };
      }
      return { taskId: task.id, state: task.state, busy: true, holder: lease.lease?.holder ?? null };
    }
    // Last re-read before the row leaves `pending`: a cancel/pause that landed
    // while the lease was being taken wins. The lease is released here, not in
    // the finally below, because the row must not be touched at all.
    const afterLease = store.getTask(task.id);
    if (!afterLease || (afterLease.state === "abandoned" && afterLease.nextAt == null)
      || afterLease.state === "not_executed" || afterLease.paused === true) {
      store.releaseLease({ kind: "task", key: leaseKey, holder });
      const state = afterLease?.state ?? null;
      return { taskId: task.id, state, paused: afterLease?.paused === true, skipped: true, reason: state ? `task is ${state}` : "task is gone" };
    }
    task = afterLease;
    // The generation this execution holds the lease with: every settlement
    // below is fenced on it, so a node that lost the lease to a takeover (or
    // whose lease expired while it was paused) cannot write a late verdict.
    const fence = { key: leaseKey, generation: lease.lease.generation };
    try {
      task.leaseHolder = holder;
      // The settling pass clears `leaseHolder`; keep who last ran the card so
      // the read face (e.g. the phone's task detail) can still say which
      // machine executed it after it reaches a terminal state.
      task.lastHolder = holder;
      task.leaseExpiresAt = lease.lease.expiresAt;
      patch(task, "leased", { updatedAt: nowMs });
      patch(task, "working", { updatedAt: nowMs });
      // 长任务续租（2027-01-02 多机并行演练的实证）：`taskTtlMs` 默认 5 分钟，而
      // 一次 harness 会话常见 10–20 分钟。执行期间不续租的话，租约一到点，**别的
      // 节点**下一次 tick 的 recoverStaleWorking 就会把这张还在跑的卡判成
      // `worker_lost: lease expired` 收掉——机器越多越必现（单机因为 tick 被同一
      // 进程串行挡住才看不出来）。所以执行期间按 ttl/3 续租，并把续出来的过期时间
      // 写回任务行（recover 扫的是行上的 leaseExpiresAt，不是租约表）。
      let leaseKeeper = null;
      const taskTtlForRenew = Number.isFinite(taskTtlMs) && taskTtlMs > 0 ? taskTtlMs : 300_000;
      if (typeof setInterval === "function") {
        const renewEveryMs = Math.max(300, Math.floor(taskTtlForRenew / 3));
        leaseKeeper = setInterval(() => {
          try {
            const at = Date.now();
            const renewed = store.renewLease({ kind: "task", key: leaseKey, holder, ttlMs: taskTtlForRenew, now: at });
            if (!renewed || renewed.ok !== true) return;
            const fresh = store.getTask(task.id);
            if (!fresh || fresh.leaseHolder !== holder || fresh.state !== "working") return;
            fresh.leaseExpiresAt = iso(at + taskTtlForRenew);
            fresh.updatedAt = at;
            store.putTask(fresh);
            task = fresh;
          } catch {
            /* 续租失败不打断执行：到点仍由 recover 收，语义不变 */
          }
        }, renewEveryMs);
        if (typeof leaseKeeper.unref === "function") leaseKeeper.unref();
      }
      let draft;
      try {
        draft = await executor.execute(task, lease.lease);
      } catch (err) {
        draft = { success: false, output: "", facts: {}, error: err?.message || String(err) };
      } finally {
        if (leaseKeeper) clearInterval(leaseKeeper);
      }
      const draftObj = isObject(draft) ? draft : { success: false, output: "" };
      // A host executor may hand the work to its own turn runner and settle
      // LATER (task task 4.2: execute hands back an evidence draft; it does not
      // own the verdict). `deferred` keeps the task in `working`, advances the
      // recurring window so the driver does not re-fire it, releases the lease,
      // and waits for `complete(id,{evidence})` — no premature commit.
      if (draftObj.deferred === true) {
        if (!ownsTaskLease(fence, nowMs)) {
          return { taskId: task.id, state: task.state, skipped: true, reason: "stale_owner" };
        }
        // The persisted row is the source of truth: while an executor awaited
        // its draft, another caller may have cancelled the task (`abandoned`)
        // or otherwise transitioned it. An in-flight cancellation wins — the
        // deferred patch MUST NOT resurrect an abandoned row back into
        // `working` (lease-less `deferred` rows would stick forever waiting
        // for a `complete()` that no host will ever send).
        const current = store.getTask(task.id);
        if (current) task = current;
        if (task.state !== "working") {
          if (task.leaseHolder != null || task.leaseExpiresAt != null) {
            task.leaseHolder = null;
            task.leaseExpiresAt = null;
            task.updatedAt = nowMs;
            store.putTask(task);
          }
          return { taskId: task.id, state: task.state, skipped: true, reason: `task is ${task.state}` };
        }
        const windowStart = task.pendingWindow ?? task.nextAt ?? null;
        task.pendingWindow = windowStart;
        const nextAt = task.cadence && task.cadence.kind !== "at" ? iso(nextOccurrence(task.cadence, nowMs) ?? nowMs) : null;
        store.append("run", {
          taskId: task.id,
          at: nowMs,
          state: "working",
          executor: executor.name,
          executorKind: executor.kind,
          deferred: true,
          catchUp,
          missed,
          manual,
          windowStart,
          ...(nodeId ? { node: nodeId, labels: { ...nodeLabels } } : {}),
        });
        // The real worker lease is released by the `finally` below, but the
        // persisted row still needs a recovery deadline: a host that crashes,
        // OOMs or loses its runner must not leave the task `working` forever
        // (review round 4 must-fix #1). Persist a REAL future expiry — the
        // later of the task lease and the card's own deadline — so a tick
        // before it leaves the deferred turn alone while a tick past it can
        // recover the row as worker_lost. The host's complete() before that
        // expiry still settles normally and clears the field.
        const deadlineSeconds = Number(task.card?.deadline?.seconds_max);
        const deadlineMs = Number.isFinite(deadlineSeconds) && deadlineSeconds > 0
          ? nowMs + deadlineSeconds * 1000
          : nowMs + taskTtlMs;
        const recoveryExpiresAt = Math.max(lease.lease.expiresAt, deadlineMs);
        patch(task, "working", {
          updatedAt: nowMs,
          nextAt,
          lastRunAt: iso(nowMs),
          leaseHolder: null,
          leaseExpiresAt: recoveryExpiresAt,
          deferred: { executor: executor.name, executorKind: executor.kind, startedAt: iso(nowMs), catchUp, missed, manual, windowStart },
        });
        return { taskId: task.id, state: "working", deferred: true, executor: executor.name };
      }
      return settleWithEvidence(task, draftObj, {
        nowMs, executor, catchUp, missed, manual, startedAt, windowStart: task.nextAt ?? null, fence,
      });
    } finally {
      store.releaseLease({ kind: "task", key: leaseKey, holder });
      delete task.leaseHolder;
      delete task.leaseExpiresAt;
    }
  }

  /**
   * Recover rows stuck in `working` whose persisted lease has expired (the
   * worker process died). Settled through the unified evidence path with a
   * failure draft — never silently re-committed: recurring tasks re-arm the
   * next future window, one-shots land `predicate_failed`. Rows without a
   * `leaseExpiresAt` (legacy) are left alone so a starting executor is not
   * mistaken for a dead one.
   */
  // `lane` scopes the scan to one served space. Without it the scan only ever
  // looked at the engine's primary `space`, so on a multi-lane worker a card
  // left `working` by a dead holder in a SECONDARY lane was never reclaimed —
  // it sat there forever and looked exactly like a card still being worked on.
  function recoverStaleWorking(nowMs, lane = null) {
    const recovered = [];
    const laneSpace = typeof lane === "string" && lane.trim() ? lane.trim() : space;
    const stale = store
      .listTasks(laneSpace)
      .filter((task) => task.state === "working" && task.leaseExpiresAt !== undefined && task.leaseExpiresAt !== null)
      .map((task) => ({
        task,
        expiresAt: typeof task.leaseExpiresAt === "number" ? task.leaseExpiresAt : Date.parse(task.leaseExpiresAt),
      }))
      .filter(({ expiresAt }) => Number.isFinite(expiresAt) && expiresAt <= nowMs)
      .sort((a, b) => a.expiresAt - b.expiresAt || a.task.id.localeCompare(b.task.id))
      .map(({ task }) => task);
    for (const task of stale) {
      const deferred = isObject(task.deferred) ? task.deferred : {};
      const executor = {
        name: deferred.executor ?? "harness",
        kind: deferred.executorKind ?? "harness",
      };
      const evidence = {
        success: false,
        output: "",
        facts: { workerLost: true },
        error: "worker_lost: lease expired",
        failureClass: "infra_failed",
        retryable: true,
      };
      const windowStart = deferred.windowStart ?? task.nextAt ?? null;
      const startedAt = Date.parse(deferred.startedAt) || nowMs;
      // The dead holder's task lease is deliberately NOT deleted here. It is
      // expired, so the next claimer takes it over with generation + 1 — that
      // bump is the fence: whatever the old holder writes after coming back
      // (ownsTaskLease sees a different generation, or an expired lease) is
      // rejected as stale_owner instead of settling a round it no longer owns.
      task.leaseHolder = null;
      task.leaseExpiresAt = null;
      const result = settleWithEvidence(task, evidence, {
        nowMs,
        executor,
        catchUp: deferred.catchUp === true,
        missed: deferred.missed ?? 0,
        manual: deferred.manual === true,
        startedAt,
        windowStart,
      });
      // A row another path already settled mid-scan is NOT a recovery; only
      // report the rows this pass actually settled as worker_lost.
      if (!result.skipped) recovered.push({ ...result, reason: "worker_lost" });
    }
    return recovered;
  }

  const tickLane = async (nowMs, lane, { slots = null } = {}) => {
      // Fleet mode: every tick refreshes this node's heartbeat so the registry
      // can tell live nodes from stale ones. Local engines have no node row.
      if (nodeId) heartbeat(nowMs);
      const tickLease = store.acquireLease({ kind: "tick", key: tickLeaseKeyFor(lane), holder, ttlMs: tickTtlMs, now: nowMs });
      if (!tickLease.ok) {
        return { ok: false, code: "BUSY", space: lane, holder: tickLease.lease?.holder ?? null, expiresAt: tickLease.lease?.expiresAt ?? null, recovered: [], triggers: [], settled: [], skipped: [] };
      }
      const triggers = [];
      const settled = [];
      const skipped = [];
      // A tick holds one tick lease and fans out into at most `width` worker
      // lanes; the lease is the node's claim on the space, not a per-card lock.
      const width = Math.max(1, Math.min(MAX_TICK_SLOTS, Math.floor(Number(slots ?? defaultSlots) || 1)));
      try {
        const recovered = recoverStaleWorking(nowMs, lane);
        const due = store
          .listTasks(lane)
          .filter((task) => !task.paused && task.nextAt && Date.parse(task.nextAt) <= nowMs
            && task.state !== "working" && task.state !== "leased")
          .sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt) || a.id.localeCompare(b.id));
        const tickOne = async (task) => {
          // Lanes run concurrently; re-read before computing this task's window
          // so a cancel/pause/claim issued meanwhile is honoured.
          const current = store.getTask(task.id);
          if (!current || current.paused === true || (current.state === "abandoned" && current.nextAt == null)
            || current.state === "not_executed" || current.state === "working" || current.state === "leased") {
            if (current && (current.paused === true || (current.state === "abandoned" && current.nextAt == null) || current.state === "not_executed")) {
              skipped.push({ taskId: task.id, reason: current.paused === true ? "paused" : current.state });
            } else if (current) {
              skipped.push({ taskId: task.id, reason: "busy" });
            }
            return;
          }
          const placement = nodePlacementVerdict(current, nowMs);
          if (!placement.ok) {
            // Another node's task: skip it whole — no missed-window count, no
            // trigger, and above all no `no_executor` settlement on this node.
            // Resource-profile mismatches carry the unmatched fields so the
            // operator sees WHY no node took it.
            skipped.push({
              taskId: current.id,
              reason: placement.reason,
              ...(placement.detail ? { detail: placement.detail } : {}),
            });
            return;
          }
          if (current.nextAt == null || Date.parse(current.nextAt) > nowMs) {
            // Another caller already advanced this row (resume, update or a
            // settlement); the stale snapshot's window is no longer due.
            return;
          }
          // Dependency gate (`card.needs`): a card runs only when every
          // upstream card has committed. Blocked edges keep the due window
          // untouched — the card is re-evaluated on the next tick, and the
          // moment the upstream commits it runs. A dead edge (upstream
          // cancelled/missed or the row is gone) settles honestly instead of
          // hanging: `upstream_not_executed` is the reason the closed set
          // already reserved for exactly this.
          const readiness = needsReadiness(current);
          if (!readiness.ready) {
            if (readiness.waitingOn.length === 0 && readiness.dead.length) {
              const settlement = settleNotExecuted(current, "upstream_not_executed", nowMs, { waitingOn: readiness.dead, forceTerminal: true });
              skipped.push({ taskId: current.id, reason: "upstream_not_executed", waitingOn: readiness.dead, state: settlement?.state ?? null });
            } else {
              skipped.push({ taskId: current.id, reason: "upstream_pending", waitingOn: readiness.waitingOn });
            }
            return;
          }
          if (current.cadence?.maxRuns != null && (current.runs ?? 0) >= current.cadence.maxRuns) {
            patch(current, current.lastRunState === "committed" ? "committed" : current.state, { nextAt: null, updatedAt: nowMs });
            return;
          }
          const dueAt = Date.parse(current.nextAt);
          // A one-shot card (no cadence) owns exactly one window: there is no
          // grid to walk, so nothing can be missed.
          const missed = current.cadence
            ? occurrencesBetween(current.cadence, dueAt, nowMs)
            : { count: 1, capped: false };
          const catchUp = current.cadence?.missPolicy === "catchUpOnce"
            && current.cadence.toleranceMs != null
            && nowMs - dueAt <= current.cadence.toleranceMs;
          if (missed.count > 1) {
            const fresh = recordMissed(current.id, missed.count - 1, nowMs, { catchUp, windowStart: current.nextAt, capped: missed.capped });
            if (!fresh) {
              skipped.push({ taskId: current.id, reason: "cancelled_or_paused" });
              return;
            }
          }
          triggers.push({ taskId: current.id, at: current.nextAt, catchUp, missed: missed.count });
          const result = await executeDue(current, { nowMs, catchUp, missed: missed.count });
          if (result.busy) skipped.push({ taskId: current.id, reason: "busy", holder: result.holder });
          else settled.push(result);
        };
        if (width === 1) {
          for (const task of due) await tickOne(task);
        } else {
          let cursor = 0;
          const worker = async () => {
            while (true) {
              const index = cursor++;
              if (index >= due.length) return;
              await tickOne(due[index]);
            }
          };
          await Promise.all(Array.from({ length: Math.min(width, due.length) }, worker));
        }
        return { ok: true, space: lane, holder, node: nodeId, now: iso(nowMs), slots: width, recovered, triggers, settled, skipped };
      } finally {
        store.releaseLease({ kind: "tick", key: tickLeaseKeyFor(lane), holder });
      }
  };

  const engine = {
    space,
    holder,
    // Reclaim rows left `working` by dead holders — in EVERY served lane, not
    // just the primary one, for the same reason the tick recovers per lane.
    recoverStale(now = Date.now()) {
      const nowMs = toMs(now);
      return servedSpaces.flatMap((lane) => recoverStaleWorking(nowMs, lane));
    },
    node: nodeId,
    capabilities: nodeId ? [...nodeCaps] : null,
    projects: nodeId ? [...nodeProjectIds] : null,
    profile: nodeProfile ? { ...nodeProfile } : null,
    labels: nodeLabels ? { ...nodeLabels } : null,
    harness: nodeHarness,
    /** Absolute workspace path this node declared for `project`, or null. */
    projectPath(project) {
      const key = typeof project === "string" ? project.trim() : "";
      return key && Object.hasOwn(nodeProjects, key) ? nodeProjects[key] : null;
    },
    store,
    executors: registry,
    ledger: ledgerSink,
    /** Register/refresh this node's heartbeat (no-op for a local engine). */
    heartbeat(now = Date.now()) {
      return heartbeat(now);
    },
    /** Node registry with derived online/stale status at `now`. */
    nodes(options = {}) {
      return nodes(options);
    },
    retireNodes(options = {}) {
      return retireNodes(options);
    },
    /**
     * Declare a task envelope. Idempotent by card id.
     *
     * `due` decides what a card WITHOUT a cadence means:
     *   "now"  (default) — a one-shot the caller wants done now: due at once;
     *   "none"           — deliberately unscheduled (a host parks a row it must
     *                      still show, e.g. a cron job whose arm failed): keeps
     *                      `nextAt: null`, which no tick ever picks up.
     * Hosts that own a "not scheduled" concept must say so; the default is the
     * intent most callers have, because a null window used to mean both.
     */
    declare(card, { now = Date.now(), id = null, due = "now" } = {}) {
      const nowMs = toMs(now);
      const normalized = validateRunCard(card, { strictAcceptance, strictAcceptanceExemptSpaces, strictAcceptanceArtifactSpaces, space: card?.space ?? space });
      const taskId = normalized.id ?? id ?? `work_${nowMs}_${Math.random().toString(36).slice(2, 8)}`;
      const existing = store.getTask(taskId);
      if (existing) return engine.get(taskId, { now: nowMs });
      const taskSpace = normalized.space ?? space;
      // Dependency edges are checked against the space's own cards: an id that
      // does not exist (or a cycle) would leave the card waiting forever with
      // no tick able to resolve it. Fail at declare, not at 3am.
      assertNeedsResolvable(normalized, taskId, taskSpace);
      const cadence = normalized.cadence;
      const task = {
        id: taskId,
        space: taskSpace,
        card: normalized,
        acceptance: normalized.acceptance,
        state: "pending",
        cadence,
        // One-shot, no cadence: due at acceptance unless the caller parks it.
        nextAt: cadence ? iso(nextOccurrence(cadence, nowMs) ?? nowMs) : due === "none" ? null : iso(nowMs),
        createdAt: iso(nowMs),
        updatedAt: nowMs,
        runs: 0,
        lastRunAt: null,
        lastRunState: null,
        stateReason: null,
        paused: cadence?.paused ?? false,
        missedTotal: 0,
      };
      if (cadence?.kind === "at" && Date.parse(cadence.at) <= nowMs) {
        // A one-shot whose instant already passed at acceptance is expired, not
        // silently run — the declaration is honest about it.
        task.state = "not_executed";
        task.stateReason = "expired";
        task.lastRunState = "not_executed";
        task.lastRunAt = iso(nowMs);
        task.runs = 1;
      }
      store.putTask(task);
      return engine.get(taskId, { now: nowMs });
    },
    // ── virtual domain seats (work-domain/1) ────────────────────────────────
    // Domain definitions and their current machine assignments live in the
    // shared work ledger. `setDomain` upserts the definition/assignment,
    // `assignDomain` mutates only the binding, and both append an auditable
    // history entry. A running task keeps its lease; the next claim reads the
    // new assignment immediately (no node restart, no card rewrite).
    listDomains() {
      const rows = typeof store.listDomains === "function" ? store.listDomains() : [];
      return rows.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    },
    getDomain(id) {
      const key = typeof id === "string" ? id.trim() : "";
      if (!key || typeof store.getDomain !== "function") return null;
      return store.getDomain(key);
    },
    setDomain(input = {}, { now = Date.now(), by = null, reason = null } = {}) {
      if (typeof store.putDomain !== "function") fail("DOMAIN_STORE_UNSUPPORTED", "this work store cannot persist domains");
      const raw = isObject(input) ? input : {};
      const id = normalizeDomainId(raw.id);
      const previous = store.getDomain(id) ?? null;
      const merged = previous
        ? {
            ...previous,
            ...raw,
            id,
            ...(raw.paths === undefined ? { paths: previous.paths } : {}),
            ...(raw.memberNodes === undefined ? { memberNodes: previous.memberNodes } : {}),
            ...(raw.ownerNode === undefined ? { ownerNode: previous.ownerNode } : {}),
            ...(raw.mode === undefined ? { mode: previous.mode } : {}),
            ...(raw.overflowAfterMs === undefined ? { overflowAfterMs: previous.overflowAfterMs } : {}),
          }
        : { ...raw, id };
      const record = buildDomainRecord(merged, {
        previous,
        now,
        by,
        reason: reason ?? raw.reason ?? null,
        action: previous ? "update" : "create",
      });
      store.putDomain(record);
      return record;
    },
    assignDomain(id, changes = {}, { now = Date.now(), by = null, reason = null } = {}) {
      if (typeof store.putDomain !== "function") fail("DOMAIN_STORE_UNSUPPORTED", "this work store cannot persist domains");
      const key = normalizeDomainId(id);
      const previous = store.getDomain(key);
      if (!previous) fail("NO_DOMAIN", `no work domain '${key}'`);
      const patch = isObject(changes) ? changes : {};
      const allowed = ["ownerNode", "memberNodes", "mode", "overflowAfterMs", "title", "description", "paths"];
      const merged = { ...previous, id: key };
      for (const field of allowed) {
        if (patch[field] !== undefined) merged[field] = patch[field];
      }
      const record = buildDomainRecord(merged, {
        previous,
        now,
        by,
        reason: reason ?? patch.reason ?? null,
        action: "assign",
      });
      store.putDomain(record);
      return record;
    },
    removeDomain(id) {
      if (typeof store.deleteDomain !== "function") fail("DOMAIN_STORE_UNSUPPORTED", "this work store cannot persist domains");
      const key = normalizeDomainId(id);
      if (!store.deleteDomain(key)) fail("NO_DOMAIN", `no work domain '${key}'`);
      return { ok: true, id: key };
    },
    domainsForPath(filePath) {
      return domainsForPath(engine.listDomains(), filePath);
    },
    /**
     * Update the envelope of an existing task (host `cron_update`): the id,
     * execution history, run counter and paused state survive; only the card,
     * acceptance and cadence are replaced. A terminal task is not revived.
     */
    update(id, card, { now = Date.now() } = {}) {
      const nowMs = toMs(now);
      const task = store.getTask(id);
      if (!task) return null;
      const normalized = validateRunCard({ ...card, id }, { strictAcceptance, strictAcceptanceExemptSpaces, strictAcceptanceArtifactSpaces, space: card?.space ?? task.space ?? space });
      assertNeedsResolvable(normalized, id, task.space ?? space);
      // A terminal row is not revived by an edit: a cancelled `abandoned` row
      // (nextAt already null — an interrupted one keeps its future window and
      // continues), `not_executed`, or a one-shot that already settled with no
      // next window. The host's normal edit face (`updateRecord` / cron PATCH)
      // always rewrites the cadence, so re-computing nextAt here used to
      // restart a cancelled task silently (measured 2026-12-23, review round 4
      // must-fix #2). Replace the card and acceptance, but keep nextAt.
      const terminal = (task.state === "abandoned" && task.nextAt == null)
        || task.state === "not_executed"
        || (task.nextAt == null && (task.state === "committed" || task.state === "predicate_failed"));
      task.card = normalized;
      task.acceptance = normalized.acceptance;
      task.cadence = normalized.cadence;
      if (!terminal) {
        task.nextAt = normalized.cadence ? iso(nextOccurrence(normalized.cadence, nowMs) ?? nowMs) : iso(nowMs);
      }
      task.paused = task.paused || normalized.cadence?.paused === true;
      task.updatedAt = nowMs;
      store.putTask(task);
      return engine.get(id, { now: nowMs });
    },
    get(id, { now } = {}) {
      const task = store.getTask(id);
      if (!task) return null;
      const out = JSON.parse(JSON.stringify(task));
      if (now !== undefined) out.nextRun = task.nextAt;
      return out;
    },
    list({ space: querySpace = space } = {}) {
      return store.listTasks(querySpace).map((task) => ({ ...task, nextRun: task.nextAt }));
    },
    /** Closed-set transition for the host bridge (no cadence advance). */
    transition(id, state, { now = Date.now(), reason = null, evidence = null } = {}) {
      const nowMs = toMs(now);
      const task = store.getTask(id);
      if (!task) fail("NO_TASK", `no work task '${id}'`);
      if (!WORK_STATES.includes(state)) fail("INVALID_STATE", `state '${state}' is outside the closed set`, { legal: WORK_STATES });
      if (state === "not_executed") {
        if (!NOT_EXECUTED_REASONS.includes(reason)) {
          fail("INVALID_NOT_EXECUTED_REASON", `not_executed needs one reason from ${NOT_EXECUTED_REASONS.join(", ")}`, { legal: NOT_EXECUTED_REASONS });
        }
        if (task.state === "not_executed") fail("TERMINAL_STATE", `task '${id}' is already not_executed and cannot transition`);
        // `abandoned` cannot move to `not_executed` (TRANSITIONS); the miss
        // path's own guard would otherwise swallow the illegal move silently.
        if (task.state === "abandoned") {
          fail("ILLEGAL_TRANSITION", `task '${id}' cannot move abandoned → not_executed`, { from: task.state, allowed: TRANSITIONS.abandoned });
        }
        return settleNotExecuted(task, reason, nowMs, evidence ? { evidence } : {});
      }
      if (task.state === "not_executed") {
        fail("TERMINAL_STATE", `task '${id}' is not_executed (terminal); no later transition is allowed`, { state: "not_executed" });
      }
      const allowed = TRANSITIONS[task.state] ?? [];
      if (!allowed.includes(state)) {
        fail("ILLEGAL_TRANSITION", `task '${id}' cannot move ${task.state} → ${state}`, { from: task.state, allowed });
      }
      return patch(task, state, { updatedAt: nowMs, ...(evidence ? { evidence } : {}) });
    },
    pause(id) {
      const task = store.getTask(id);
      if (!task) return null;
      task.paused = true;
      task.pausedAt = iso(Date.now());
      store.putTask(task);
      return engine.get(id);
    },
    resume(id, { now = Date.now() } = {}) {
      const nowMs = toMs(now);
      const task = store.getTask(id);
      if (!task) return null;
      // Terminal rows are not revived by resume: a cancelled (`abandoned`) or
      // already-not-executed task stays exactly where it is.
      if (task.state === "abandoned" || task.state === "not_executed") {
        fail("TERMINAL_STATE", `task '${id}' is ${task.state}; resume does not revive a terminal task`, { state: task.state });
      }
      task.paused = false;
      task.pausedAt = null;
      // Resume continues from the next FUTURE window; paused windows are not
      // replayed (spec §节奏声明). A one-shot card (no cadence) that was paused
      // is due again on resume — null would strand it forever.
      task.nextAt = task.cadence ? iso(nextOccurrence(task.cadence, nowMs) ?? nowMs) : iso(nowMs);
      task.updatedAt = nowMs;
      store.putTask(task);
      return engine.get(id);
    },
    cancel(id, { now = Date.now() } = {}) {
      const task = store.getTask(id);
      if (!task) return null;
      if (task.state === "not_executed") fail("TERMINAL_STATE", `task '${id}' is already not_executed`);
      delete task.deferred;
      delete task.pendingWindow;
      return patch(task, "abandoned", {
        updatedAt: toMs(now),
        nextAt: null,
        leaseHolder: null,
        leaseExpiresAt: null,
      });
    },
    delete(id) {
      return store.deleteTask(id);
    },
    /** Manual trigger: bypasses cadence, same lease/evidence/settlement path. */
    async runNow(id, { now = Date.now(), catchUp = false } = {}) {
      const nowMs = toMs(now);
      const task = store.getTask(id);
      if (!task) fail("NO_TASK", `no work task '${id}'`);
      if (task.state === "not_executed") fail("TERMINAL_STATE", `task '${id}' is already not_executed`);
      if (task.state === "abandoned") fail("TERMINAL_STATE", `task '${id}' is abandoned (cancelled) and cannot run again`, { state: "abandoned" });
      // A paused row does not run — manual fire included. Before this guard a
      // fire on a paused task entered `working`, the host refused the turn
      // ("task is paused") and the row stayed working forever; the later
      // restaff resume then hit a working row and never re-armed (measured
      // 2026-12-12: fleet-decision-lane vacancy→restaff fired zero prompts).
      if (task.paused === true) {
        return { taskId: id, state: task.state, paused: true, skipped: true, reason: "task is paused" };
      }
      if (task.state === "working" || task.state === "leased") {
        return { taskId: id, state: task.state, busy: true, holder: task.leaseHolder ?? null };
      }
      return executeDue(task, { nowMs, catchUp, manual: true });
    },
    /**
     * Settle a DEFERRED execution the host completed. The verdict still comes
     * from the evidence bundle; a task not in `working` is a structured no-op
     * so a duplicated host callback cannot double-settle.
     */
    async complete(id, { evidence = null, now = Date.now() } = {}) {
      const nowMs = toMs(now);
      const task = store.getTask(id);
      if (!task) fail("NO_TASK", `no work task '${id}'`);
      if (task.state !== "working") {
        return { taskId: id, state: task.state, settled: false, reason: "not_working" };
      }
      const deferred = task.deferred ?? { executor: "harness", executorKind: "harness", startedAt: iso(nowMs), catchUp: false, missed: 0, manual: false, windowStart: task.nextAt ?? null };
      const draft = isObject(evidence) ? evidence : { success: false, output: "", facts: {}, error: "host supplied no evidence" };
      return settleWithEvidence(task, draft, {
        nowMs,
        executor: { name: deferred.executor ?? "harness", kind: deferred.executorKind ?? "harness" },
        catchUp: deferred.catchUp === true,
        missed: deferred.missed ?? 0,
        manual: deferred.manual === true,
        startedAt: Date.parse(deferred.startedAt) || nowMs,
        windowStart: deferred.windowStart ?? null,
      });
    },
    /**
     * Advance the state machine to `now`. Returns deterministically for the
     * same (store image, now): the second call has no due task left.
     */
    /**
     * Run every due card, up to `slots` at a time ON THIS NODE.
     *
     * Slots are the node's own concurrency budget, not a second scheduler: the
     * ledger stays the single source of truth, each card still takes its own
     * task lease, and `slots: 1` reproduces the old strictly-serial behaviour
     * exactly (default). Pass `{ slots }` per call (the CLI's `--slots`) or set
     * the engine option to raise the node's steady-state width.
     *
     * Lanes: `{ space }` overrides the lane for THIS call; with no override the
     * call walks every space the engine serves (`space` + `spaces`), one lane
     * lease at a time, and returns `{ multi:true, lanes:[…] }`.
     */
    async tick(now = Date.now(), { slots = null, space: lane = null } = {}) {
      const nowMs = toMs(now);
      // Fleet mode: every tick refreshes this node's heartbeat so the registry
      // can tell live nodes from stale ones. Local engines have no node row.
      if (nodeId) heartbeat(nowMs);
      const lanes = typeof lane === "string" && lane.trim() ? [lane.trim()] : servedSpaces;
      if (lanes.length === 1) return tickLane(nowMs, lanes[0], { slots });
      const out = [];
      for (const one of lanes) out.push(await tickLane(nowMs, one, { slots }));
      return {
        ok: out.every((r) => r.ok !== false),
        multi: true,
        spaces: lanes,
        node: nodeId,
        holder,
        now: iso(nowMs),
        lanes: out,
        triggers: out.flatMap((r) => r.triggers ?? []),
        settled: out.flatMap((r) => r.settled ?? []),
        skipped: out.flatMap((r) => r.skipped ?? []),
        recovered: out.flatMap((r) => r.recovered ?? []),
      };
    },
    /**
     * Lane health for the whole ledger (or just these spaces): which lanes hold
     * work, which of them a live worker actually serves, and which cards can
     * never run. This is the "did I schedule it, and will it actually run?"
     * question answered from state — hundreds of cards across many lanes are
     * unreadable by eye, and a card in an unserved space looks identical to a
     * card that is simply early.
     *
     * Reported problems:
     *   pending_without_window — pending, unpaused, `nextAt` null: no tick can
     *                            ever pick it up (dead card).
     *   unserved_space         — due cards, but no live node serves the lane.
     */
    audit({ now = Date.now(), spaces: only = null } = {}) {
      const nowMs = toMs(now);
      const lanes = Array.isArray(only) && only.length
        ? [...new Set(only.map((s) => String(s).trim()).filter(Boolean))]
        : typeof store.listSpaces === "function" ? store.listSpaces() : servedSpaces;
      // Who serves what: live nodes advertise their lanes; a node-less local
      // driver advertises nothing, so its live lane lease is the evidence.
      const servedBy = new Map();
      const addServer = (lane, who) => {
        if (!lane) return;
        servedBy.set(lane, [...new Set([...(servedBy.get(lane) ?? []), who])]);
      };
      for (const node of nodes({ now: nowMs })) {
        if (node.status !== "online") continue;
        for (const lane of node.spaces ?? []) addServer(lane, node.nodeId);
      }
      if (typeof store.listLeases === "function") {
        for (const lease of store.listLeases("tick")) {
          if (Number(lease.expiresAt ?? 0) <= nowMs) continue;
          const key = String(lease.key ?? "");
          addServer(key.startsWith("node:") ? key.split(":").slice(2).join(":") : key, lease.holder ?? "local");
        }
      }
      const report = lanes.map((lane) => {
        const tasks = store.listTasks(lane);
        const pending = tasks.filter((task) => task.state === "pending");
        const dead = pending.filter((task) => !task.paused && !task.nextAt);
        const due = pending.filter((task) => !task.paused && task.nextAt && Date.parse(task.nextAt) <= nowMs);
        const servers = servedBy.get(lane) ?? [];
        // A row still `working` with a dead lease is a zombie: the holder is
        // gone, so the row is neither running nor re-claimable by the window.
        // It looks identical to real work in progress on the board, which is
        // why it has to be reported instead of trusted.
        const staleWorking = tasks.filter((task) => task.state === "working"
          && (task.leaseExpiresAt == null || (Number.isFinite(toMs(task.leaseExpiresAt)) && toMs(task.leaseExpiresAt) <= nowMs)));
        const problems = [];
        if (dead.length) problems.push("pending_without_window");
        if (staleWorking.length) problems.push("stale_working");
        if (due.length && servers.length === 0) problems.push("unserved_space");
        return {
          space: lane,
          served: servers.length > 0,
          servedBy: servers,
          pending: pending.length,
          due: due.length,
          dead: dead.length,
          working: tasks.filter((task) => task.state === "working" || task.state === "leased").length,
          failed: tasks.filter((task) => task.state === "failed" || task.state === "predicate_failed").length,
          // Of the failed rows, these never produced a verdict: the harness
          // never came up / quota wall / cancelled. Counted apart so a lane can
          // tell "4 cards rejected by acceptance" from "4 cards the environment
          // ate" without opening each row.
          infraFailed: tasks.filter((task) => task.state === "predicate_failed" && isEnvironmentFailureClass(task.failureClass)).length,
          abandoned: tasks.filter((task) => task.state === "abandoned" || task.state === "not_executed").length,
          nextAt: pending.map((task) => task.nextAt).filter(Boolean).sort()[0] ?? null,
          deadIds: dead.map((task) => task.id).slice(0, 20),
          staleWorkingIds: staleWorking.map((task) => task.id).slice(0, 20),
          problems,
        };
      }).sort((a, b) => b.due - a.due || b.pending - a.pending || a.space.localeCompare(b.space));
      const problems = report.filter((lane) => lane.problems.length);
      return {
        ok: problems.length === 0,
        now: iso(nowMs),
        node: nodeId,
        space,
        servedSpaces: [...servedSpaces],
        spaces: report,
        problems,
      };
    },
    summary() {
      const tasks = store.listTasks(space);
      return {
        space,        holder,
        node: nodeId,
        capabilities: nodeId ? [...nodeCaps] : null,
        backend: store.backend ?? null,
        tasks: tasks.length,
        states: Object.fromEntries(WORK_STATES.map((state) => [state, tasks.filter((task) => task.state === state).length])),
        paused: tasks.filter((task) => task.paused).length,
        next: tasks.map((task) => task.nextAt).filter(Boolean).sort()[0] ?? null,
      };
    },
    close() {
      store.close();
    },
  };
  return engine;
}

export { createWorkStore, workStoreError, chooseBackend, WORK_BOOK_FILES } from "./work-store.js";
