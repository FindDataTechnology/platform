// ── Work route (facet-work-route): tasks, cadence, dispatch, leases, settle ──
//
// The fifth host-agnostic route. A task envelope is a Run Card (task-contract)
// — this module does NOT define a second task vocabulary: the eight states come
// from agent-run-ledger, the workbench key from work-claim-lease, the lease
// shape from worker-leasing, the candidate kinds from host-capability-placement,
// the evidence kinds from task-contract, and the ledger row from
// unified-call-ledger.
//
// SCHEDULING LIVES HERE. The engine is a pure state machine: `tick(now)` takes
// the clock from its caller and never starts a timer. A driver (bin/
// facet-kernel.mjs, or a host's own loop) calls tick; the host supplies
// EXECUTORS (a tool executor is enough to run with no AI harness at all). A
// host must not run a second clock for the same scheduling space — the tick
// lease makes that a structured refusal instead of a double fire.
//
// Import has no side effects: no timer, no file, no socket. Nothing is written
// until a task is declared or a tick runs.

import {
  createWorkStore,
  WORK_STORE_BACKENDS,
  resolveWorkStoreBackend,
  resolveWorkRoot,
} from "./work-store.js";

// ── Closed sets ──────────────────────────────────────────────────────────────

/** The only task states (agent-run-ledger). Nothing else may be written. */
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

/** Terminal states: no transition may leave them. */
export const TERMINAL_STATES = Object.freeze(["committed", "predicate_failed", "abandoned", "not_executed"]);

/** Legal moves. A same-state write is a no-op, everything else is refused. */
export const TRANSITIONS = Object.freeze({
  pending: Object.freeze(["leased", "abandoned", "not_executed"]),
  leased: Object.freeze(["working", "pending", "abandoned", "not_executed"]),
  working: Object.freeze(["produced", "pending", "abandoned", "not_executed"]),
  produced: Object.freeze(["committed", "predicate_failed", "abandoned"]),
  committed: Object.freeze([]),
  predicate_failed: Object.freeze([]),
  abandoned: Object.freeze([]),
  not_executed: Object.freeze([]),
});

/**
 * Host vocabulary → kernel state. The host keeps its words as a READ surface
 * (paas task-engine: queued/running/done/failed/interrupted); the authority is
 * this table, so one task never carries two states.
 */
export const HOST_STATE_MAP = Object.freeze({
  queued: "pending",
  running: "working",
  done: "committed",
  failed: "predicate_failed",
  interrupted: "abandoned",
});

/**
 * The one reason a task carries when it did not execute. The first three are
 * agent-run-ledger's; `no_executor` and `expired` are this route's additions
 * (facet-work-route: "无执行器 / 已过期") and need the ledger spec to grow the
 * same two words — tracked as a follow-up, not silently merged here.
 */
export const NOT_EXECUTED_REASONS = Object.freeze([
  "when_false",
  "when_unknown",
  "upstream_not_executed",
  "no_executor",
  "expired",
]);

/** Candidate kinds (host-capability-placement): no fifth kind. */
export const CANDIDATE_KINDS = Object.freeze(["persona", "cluster", "a2a", "tool"]);

/** Evidence verdicts (task-contract): three-state, never folded. */
export const VERDICTS = Object.freeze(["pass", "fail", "unknown"]);

/** Deterministic evidence kinds reuse task-contract's names. */
export const EVIDENCE_KINDS = Object.freeze([
  "exit-code",
  "output-contains",
  "artifact-exists",
  "file-contains",
  "llm-judged",
]);

/** Executor kinds: tool runs without an AI harness, harness goes through it. */
export const EXECUTOR_KINDS = Object.freeze(["tool", "harness"]);

/** Card fields the kernel reads. Everything else is carried verbatim. */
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
  "upstream",
  "guard",
  "sourceTag",
  "flow",
  "site",
  // Ledger identity overrides (work-route spec §ledger): who the work is for,
  // who ran it, which tenant pays and who may read the row. Absent → the space.
  "principal",
  "actor",
  "tenant",
  "audience",
]);

/**
 * Fields that would smuggle a host handle into the envelope (task-contract:
 * "MUST NOT 内嵌任一执行者的地址、会话或平台内部句柄").
 */
export const CARD_FORBIDDEN_FIELDS = Object.freeze([
  "sessionId",
  "session",
  "executor",
  "executorId",
  "processId",
  "pid",
  "cell",
  "home",
  "jobHandle",
]);

// ── Cadence ──────────────────────────────────────────────────────────────────

export const CADENCE_FORMS = Object.freeze(["cron", "at", "every"]);
export const EVERY_UNITS = Object.freeze(["minute", "hour", "day", "week"]);
export const EVERY_MIN = 1;
export const EVERY_MAX = 200;
const UNIT_MS = Object.freeze({
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
});

/** Legal shapes, echoed by every rejection so a caller can fix the declaration. */
export const CADENCE_LEGAL = Object.freeze({
  forms: [
    "{ cron: \"m h dom mon dow\", tz: \"Asia/Shanghai\" }  (5 fields, explicit IANA tz)",
    "{ at: \"2026-12-10T09:00:00+08:00\" }                 (absolute instant with offset)",
    "{ every: { n: 40, unit: \"day\" }, anchor: \"2026-12-01T00:00:00Z\" }  (1-200 × minute|hour|day|week)",
  ],
  options: ["maxRuns (positive integer; not with `at`)", "catchUpOnce: true + toleranceMs (positive integer)"],
  refused: ["6-field / seconds cron", "macros (@daily)", "epoch numbers as `at`", "every outside 1..200", "every without an anchor"],
});

function cadenceError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, message, legal: CADENCE_LEGAL, ...extra });
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** An ISO instant with an explicit offset, or null. Rejects bare local strings. */
export function parseInstant(value) {
  if (typeof value === "number") {
    throw cadenceError("CADENCE_INVALID", "epoch numbers are ambiguous (ms vs s): pass an ISO timestamp with an explicit offset", {
      field: "at",
    });
  }
  if (typeof value !== "string" || !ISO_INSTANT_RE.test(value.trim())) {
    throw cadenceError("CADENCE_INVALID", `not an ISO instant with an explicit offset: ${JSON.stringify(value)}`, { field: "at" });
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) throw cadenceError("CADENCE_INVALID", `unparsable instant: ${JSON.stringify(value)}`, { field: "at" });
  return ms;
}

function assertTimezone(tz) {
  if (typeof tz !== "string" || !tz.trim()) {
    throw cadenceError("CADENCE_INVALID", "cron needs an explicit IANA `tz` (no host default is assumed)", { field: "tz" });
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw cadenceError("CADENCE_INVALID", `unknown IANA timezone: ${JSON.stringify(tz)}`, { field: "tz" });
  }
  return tz;
}

const CRON_FIELDS = Object.freeze([
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "dom", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "dow", min: 0, max: 7 },
]);

function parseCronField(raw, spec, index) {
  const out = new Set();
  for (const part of String(raw).split(",")) {
    const piece = part.trim();
    if (!piece) throw cadenceError("CADENCE_INVALID", `cron field ${index + 1} (${spec.name}) is empty`);
    const [rangePart, stepPart] = piece.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      throw cadenceError("CADENCE_INVALID", `cron field ${index + 1} (${spec.name}): bad step ${JSON.stringify(stepPart)}`);
    }
    let lo;
    let hi;
    if (rangePart === "*") {
      lo = spec.min;
      hi = spec.max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-");
      lo = Number(a);
      hi = Number(b);
    } else {
      lo = Number(rangePart);
      hi = stepPart === undefined ? lo : spec.max;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < spec.min || hi > spec.max || lo > hi) {
      throw cadenceError(
        "CADENCE_INVALID",
        `cron field ${index + 1} (${spec.name}) out of range ${spec.min}-${spec.max}: ${JSON.stringify(raw)}`,
      );
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Wall-clock parts of an instant in an IANA zone (Intl carries DST). */
export function zonedParts(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const hour = get("hour") === 24 ? 0 : get("hour");
  return { year: get("year"), month: get("month"), day: get("day"), hour, minute: get("minute"), second: get("second") };
}

/** Offset (local - UTC) of a zone at an instant, in ms. */
function tzOffsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Local wall clock → instant. Returns null when that wall time does not exist
 * (spring-forward gap) so a "09:00 daily" job is skipped, not shifted.
 */
function localToInstant(tz, { year, month, day, hour, minute }) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let ms = guess - tzOffsetAt(guess, tz);
  ms = guess - tzOffsetAt(ms, tz);
  const back = zonedParts(ms, tz);
  if (back.year !== year || back.month !== month || back.day !== day || back.hour !== hour || back.minute !== minute) {
    return null;
  }
  return ms;
}

function dayMatches(cron, { date, day }) {
  const domOk = cron.dom.has(date);
  const dowOk = cron.dow.has(day) || (day === 0 && cron.dow.has(7));
  // POSIX: two restricted day fields OR together, a single one stands alone.
  return cron.domRestricted && cron.dowRestricted ? domOk || dowOk : domOk && dowOk;
}

function nextCronAfter(cron, tz, fromMs) {
  const from = zonedParts(fromMs, tz);
  const start = Date.UTC(from.year, from.month - 1, from.day);
  const hours = [...cron.hour].sort((a, b) => a - b);
  const minutes = [...cron.minute].sort((a, b) => a - b);
  // 400 days covers every yearly pattern (including Feb 29) and terminates on
  // an impossible spec such as "0 0 31 2 *" instead of looping forever.
  for (let dayOffset = 0; dayOffset <= 400; dayOffset += 1) {
    const d = new Date(start + dayOffset * UNIT_MS.day);
    const y = d.getUTCFullYear();
    const mo = d.getUTCMonth() + 1;
    const date = d.getUTCDate();
    if (!cron.month.has(mo)) continue;
    if (!dayMatches(cron, { date, day: d.getUTCDay() })) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const ms = localToInstant(tz, { year: y, month: mo, day: date, hour, minute });
        if (ms !== null && ms > fromMs) return ms;
      }
    }
  }
  return null;
}

/**
 * Parse a cadence declaration (D6). Three portable forms only; everything else
 * fails closed with the legal shapes attached — never approximated into cron.
 */
export function parseCadence(decl) {
  if (decl === null || typeof decl !== "object" || Array.isArray(decl)) {
    throw cadenceError("CADENCE_INVALID", "cadence must be an object with one of: cron, at, every");
  }
  const present = CADENCE_FORMS.filter((f) => Object.hasOwn(decl, f));
  if (present.length !== 1) {
    throw cadenceError(
      "CADENCE_INVALID",
      `cadence needs exactly one of cron / at / every (got ${present.length ? present.join(", ") : "none"})`,
    );
  }
  const form = present[0];
  const maxRuns = decl.maxRuns === undefined ? null : decl.maxRuns;
  if (maxRuns !== null && (!Number.isInteger(maxRuns) || maxRuns < 1)) {
    throw cadenceError("CADENCE_INVALID", `maxRuns must be a positive integer, got ${JSON.stringify(decl.maxRuns)}`, {
      field: "maxRuns",
    });
  }
  const catchUpOnce = decl.catchUpOnce === true;
  let toleranceMs = null;
  if (catchUpOnce) {
    toleranceMs = decl.toleranceMs;
    if (!Number.isInteger(toleranceMs) || toleranceMs < 1) {
      throw cadenceError("CADENCE_INVALID", "catchUpOnce needs an explicit positive toleranceMs (no implicit catch-up window)", {
        field: "toleranceMs",
      });
    }
  } else if (decl.toleranceMs !== undefined) {
    throw cadenceError("CADENCE_INVALID", "toleranceMs only means something with catchUpOnce: true", { field: "toleranceMs" });
  }

  if (form === "cron") {
    const tz = assertTimezone(decl.tz);
    const raw = decl.cron;
    if (typeof raw !== "string" || !raw.trim()) throw cadenceError("CADENCE_INVALID", "cron must be a non-empty string");
    const trimmed = raw.trim();
    if (trimmed.startsWith("@")) {
      throw cadenceError("CADENCE_INVALID", `cron macros are not portable: ${JSON.stringify(trimmed)} (spell out 5 fields)`);
    }
    const fields = trimmed.split(/\s+/);
    if (fields.length !== 5) {
      throw cadenceError(
        "CADENCE_INVALID",
        `cron must have exactly 5 fields (minute hour dom month dow); got ${fields.length}${fields.length === 6 ? " — seconds are not portable" : ""}`,
      );
    }
    const [minute, hour, dom, month, dow] = fields.map((f, i) => parseCronField(f, CRON_FIELDS[i], i));
    const cron = {
      minute,
      hour,
      dom,
      month,
      dow,
      domRestricted: dom.size !== 31,
      dowRestricted: dow.size !== 8,
    };
    return Object.freeze({ form: "cron", cron: trimmed, tz, maxRuns, catchUpOnce, toleranceMs, spec: cron, every: null, at: null });
  }

  if (form === "at") {
    const atMs = parseInstant(decl.at);
    if (maxRuns !== null) {
      throw cadenceError("CADENCE_INVALID", "maxRuns is meaningless on a one-shot `at` cadence (it runs at most once)", {
        field: "maxRuns",
      });
    }
    return Object.freeze({ form: "at", at: atMs, maxRuns: null, catchUpOnce, toleranceMs, spec: null, cron: null, tz: null, every: null });
  }

  const every = decl.every;
  if (every === null || typeof every !== "object" || Array.isArray(every)) {
    throw cadenceError("CADENCE_INVALID", "every must be { n, unit }", { field: "every" });
  }
  const n = every.n;
  const unitRaw = String(every.unit ?? "");
  const unit = unitRaw.endsWith("s") ? unitRaw.slice(0, -1) : unitRaw;
  if (!Number.isInteger(n) || n < EVERY_MIN || n > EVERY_MAX) {
    throw cadenceError("CADENCE_INVALID", `every.n must be an integer ${EVERY_MIN}..${EVERY_MAX}, got ${JSON.stringify(n)}`, {
      field: "every.n",
    });
  }
  if (!EVERY_UNITS.includes(unit)) {
    throw cadenceError("CADENCE_INVALID", `every.unit must be one of ${EVERY_UNITS.join(", ")}, got ${JSON.stringify(every.unit)}`, {
      field: "every.unit",
    });
  }
  let anchorMs;
  try {
    anchorMs = parseInstant(decl.anchor);
  } catch (err) {
    throw cadenceError("CADENCE_INVALID", `every needs an explicit 'anchor' instant: ${err.message}`, { field: "anchor" });
  }
  return Object.freeze({
    form: "every",
    at: null,
    cron: null,
    tz: null,
    every: Object.freeze({ n, unit, stepMs: n * UNIT_MS[unit] }),
    anchor: anchorMs,
    maxRuns,
    catchUpOnce,
    toleranceMs,
    spec: null,
  });
}

/**
 * The next instant strictly after `fromMs`, or null when the cadence is spent
 * (a one-shot in the past). Matches `42 9 * * *` in its declared tz, steps
 * `every` from its anchor, and never reads the system clock.
 */
export function nextAfter(cadence, fromMs) {
  if (!cadence) return null;
  if (cadence.form === "at") return cadence.at > fromMs ? cadence.at : null;
  if (cadence.form === "every") {
    const { stepMs } = cadence.every;
    const anchor = cadence.anchor;
    if (fromMs < anchor) return anchor;
    const steps = Math.floor((fromMs - anchor) / stepMs) + 1;
    return anchor + steps * stepMs;
  }
  return nextCronAfter(cadence.spec, cadence.tz, fromMs);
}

/** Human-readable cadence, for read surfaces (no host words). */
export function describeCadence(cadence) {
  if (!cadence) return null;
  const base =
    cadence.form === "cron"
      ? `cron "${cadence.cron}" ${cadence.tz}`
      : cadence.form === "at"
        ? `at ${new Date(cadence.at).toISOString()}`
        : `every ${cadence.every.n} ${cadence.every.unit}`;
  const caps = [];
  if (cadence.maxRuns) caps.push(`maxRuns=${cadence.maxRuns}`);
  caps.push(cadence.catchUpOnce ? `catchUpOnce<${cadence.toleranceMs}ms` : "miss=skip");
  return `${base} (${caps.join(", ")})`;
}

// ── Run Card validation ──────────────────────────────────────────────────────

function cardError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, message, ...extra });
}

/**
 * Validate a Run Card. Hard-required (task-contract): id / input / requires /
 * acceptance / budget / deadline. `acceptance` and `deadline` are the two the
 * spec makes fatal; here all five are, because a card that omits its budget is
 * the same class of silent default.
 */
export function validateCard(card) {
  if (card === null || typeof card !== "object" || Array.isArray(card)) {
    throw cardError("CARD_INVALID", "a Run Card must be an object");
  }
  for (const forbidden of CARD_FORBIDDEN_FIELDS) {
    if (Object.hasOwn(card, forbidden)) {
      throw cardError(
        "CARD_HOST_HANDLE",
        `card field '${forbidden}' embeds a host-private handle; the envelope must not carry executor addresses, sessions or cell layout`,
        { field: forbidden },
      );
    }
  }
  const missing = ["id", "input", "requires", "acceptance", "budget", "deadline"].filter(
    (f) => card[f] === undefined || card[f] === null,
  );
  if (missing.length) {
    throw cardError("CARD_INVALID", `card is missing required field(s): ${missing.join(", ")}`, { missing });
  }
  if (typeof card.id !== "string" || !card.id.trim()) {
    throw cardError("CARD_INVALID", "card.id must be a non-empty stable string", { field: "id" });
  }
  if (typeof card.input !== "object" || Array.isArray(card.input)) {
    throw cardError("CARD_INVALID", "card.input must be an object", { field: "input" });
  }
  if (!Array.isArray(card.acceptance) || card.acceptance.length === 0) {
    throw cardError("CARD_INVALID", "card.acceptance must be a non-empty list of predicates", { field: "acceptance" });
  }
  for (const [i, predicate] of card.acceptance.entries()) {
    if (predicate === null || typeof predicate !== "object" || typeof predicate.kind !== "string") {
      throw cardError("CARD_INVALID", `acceptance[${i}] must be { kind, ... }`, { field: `acceptance[${i}]` });
    }
  }
  const deadlineOk =
    typeof card.deadline === "string" || (card.deadline && Number.isInteger(card.deadline.withinMs) && card.deadline.withinMs > 0);
  if (!deadlineOk) {
    throw cardError("CARD_INVALID", "card.deadline must be an ISO instant or { withinMs }", { field: "deadline" });
  }
  const requires = normalizeRequires(card.requires);
  return {
    ...card,
    requires,
    budget: card.budget ?? {},
    allowed_harnesses: Array.isArray(card.allowed_harnesses) ? card.allowed_harnesses : [],
    workbench: card.workbench ?? card.id,
  };
}

function normalizeRequires(requires) {
  if (Array.isArray(requires)) {
    for (const cap of requires) {
      if (typeof cap !== "string" || !cap.trim()) throw cardError("CARD_INVALID", "requires[] entries must be capability strings");
    }
    return { kind: null, capabilities: [...requires] };
  }
  if (requires === null || typeof requires !== "object") {
    throw cardError("CARD_INVALID", "card.requires must be { kind?, capabilities } or an array of capability strings");
  }
  const kind = requires.kind ?? null;
  if (kind !== null && !CANDIDATE_KINDS.includes(kind)) {
    throw cardError("CARD_INVALID", `requires.kind must be one of ${CANDIDATE_KINDS.join(", ")}`, {
      field: "requires.kind",
      legal: CANDIDATE_KINDS,
    });
  }
  const capabilities = requires.capabilities ?? [];
  if (!Array.isArray(capabilities) || capabilities.some((c) => typeof c !== "string" || !c.trim())) {
    throw cardError("CARD_INVALID", "requires.capabilities must be an array of capability strings", {
      field: "requires.capabilities",
    });
  }
  return { kind, capabilities: [...capabilities] };
}

// ── Dispatch (pure) ──────────────────────────────────────────────────────────

/**
 * Candidate selection from a listing snapshot. Pure and total: same inputs →
 * same candidate list, ordered by verification score desc then id asc. An
 * `unknown` listing is NOT a present one (host-capability-placement), and
 * `allowed_harnesses` is a hard filter — no fallback to "some default executor".
 */
export function dispatch(requires, listings = [], allowedHarnesses = []) {
  const req = normalizeRequires(requires);
  const allowed = Array.isArray(allowedHarnesses) && allowedHarnesses.length ? new Set(allowedHarnesses) : null;
  const excluded = [];
  const candidates = [];
  for (const listing of listings) {
    const id = listing?.id ?? null;
    if (!id) {
      excluded.push({ id: null, reason: "listing has no id" });
      continue;
    }
    if (listing.verified !== "present") {
      excluded.push({ id, reason: `unverified:${listing.verified ?? "unknown"}` });
      continue;
    }
    if (!CANDIDATE_KINDS.includes(listing.kind)) {
      excluded.push({ id, reason: `unknown-kind:${listing.kind ?? "none"}` });
      continue;
    }
    if (req.kind && listing.kind !== req.kind) {
      excluded.push({ id, reason: `kind:${listing.kind}≠${req.kind}` });
      continue;
    }
    const caps = Array.isArray(listing.capabilities) ? listing.capabilities : [];
    const missing = req.capabilities.filter((c) => !caps.includes(c));
    if (missing.length) {
      excluded.push({ id, reason: `missing-capability:${missing.join(",")}` });
      continue;
    }
    if (allowed && !allowed.has(listing.harness ?? null)) {
      excluded.push({ id, reason: `harness-not-allowed:${listing.harness ?? "none"}` });
      continue;
    }
    candidates.push({
      id,
      kind: listing.kind,
      harness: listing.harness ?? null,
      score: Number.isFinite(listing.score) ? listing.score : 0,
    });
  }
  candidates.sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!candidates.length) {
    return {
      ok: false,
      reason: "no_conforming_candidate",
      message: "no listed candidate satisfies requires with verified=present",
      candidates: [],
      excluded,
    };
  }
  return { ok: true, candidates, excluded };
}

// ── Evidence evaluation ──────────────────────────────────────────────────────

const FACT_MISSING = Symbol("missing");

function readFact(evidence, name) {
  if (!name) return FACT_MISSING;
  const facts = evidence?.facts ?? {};
  return Object.hasOwn(facts, name) ? facts[name] : FACT_MISSING;
}

function evaluatePredicate(predicate, evidence, judge) {
  const id = predicate.id ?? predicate.kind;
  const kind = predicate.kind;
  const out = (verdict, extra = {}) => ({ id, kind, verdict, ...extra });
  switch (kind) {
    case "exit-code": {
      const fact = predicate.fact ?? "exitCode";
      const value = readFact(evidence, fact);
      if (value === FACT_MISSING) return out("unknown", { reason: `fact '${fact}' missing from evidence` });
      const expect = predicate.expect ?? 0;
      return value === expect ? out("pass", { observed: value }) : out("fail", { observed: value, expected: expect });
    }
    case "output-contains": {
      const fact = predicate.fact ?? "output";
      const value = readFact(evidence, fact);
      if (value === FACT_MISSING) return out("unknown", { reason: `fact '${fact}' missing from evidence` });
      if (typeof predicate.value !== "string") return out("unknown", { reason: "predicate.value must be a string" });
      return String(value).includes(predicate.value)
        ? out("pass", { observed: String(value).slice(0, 200) })
        : out("fail", { expected: predicate.value, observed: String(value).slice(0, 200) });
    }
    case "artifact-exists": {
      const artifacts = evidence?.artifacts ?? {};
      if (!predicate.path) return out("unknown", { reason: "predicate.path is required" });
      if (!Object.hasOwn(artifacts, predicate.path)) return out("unknown", { reason: `artifact '${predicate.path}' not recorded` });
      const artifact = artifacts[predicate.path];
      const exists = Boolean(artifact?.exists);
      const bytes = Number(artifact?.bytes ?? 0);
      return exists && bytes > 0
        ? out("pass", { observed: { exists, bytes } })
        : out("fail", { observed: { exists, bytes } });
    }
    case "file-contains": {
      const artifacts = evidence?.artifacts ?? {};
      if (!predicate.path) return out("unknown", { reason: "predicate.path is required" });
      const artifact = artifacts[predicate.path];
      if (!artifact) return out("unknown", { reason: `artifact '${predicate.path}' not recorded` });
      if (typeof artifact.text !== "string") return out("unknown", { reason: "artifact carries no text to inspect" });
      return typeof predicate.value === "string" && artifact.text.includes(predicate.value)
        ? out("pass")
        : out("fail", { expected: predicate.value });
    }
    case "llm-judged": {
      if (typeof judge !== "function") {
        return out("unknown", { reason: "llm-judged needs an injected judge; without one the result is unknown, not pass" });
      }
      let verdict;
      try {
        verdict = judge(predicate, evidence);
      } catch (err) {
        return out("unknown", { reason: `judge threw: ${err?.message || err}` });
      }
      const resolved = typeof verdict === "string" ? verdict : verdict?.verdict;
      if (!VERDICTS.includes(resolved)) return out("unknown", { reason: `judge returned ${JSON.stringify(verdict)}` });
      return out(resolved, { reason: typeof verdict === "object" ? verdict.reason : undefined });
    }
    default:
      return out("unknown", { reason: `unknown evidence kind '${kind}' (known: ${EVIDENCE_KINDS.join(", ")})` });
  }
}

/**
 * Evaluate acceptance against an evidence bundle. Third-party recomputable:
 * the bundle is data, the predicates are data, and the aggregate is fail >
 * unknown > pass — `unknown` is never folded into `pass`.
 */
export function evaluateEvidence(acceptance, evidence, { judge = null } = {}) {
  const predicates = Array.isArray(acceptance) ? acceptance : [];
  if (!predicates.length) {
    return { outcome: "unknown", reason: "no acceptance criteria declared", items: [], evidence: evidence ?? null };
  }
  const items = predicates.map((p) => evaluatePredicate(p, evidence ?? {}, judge));
  const outcome = items.some((i) => i.verdict === "fail") ? "fail" : items.some((i) => i.verdict === "unknown") ? "unknown" : "pass";
  return { outcome, items, evidence: evidence ?? null };
}

// ── Executors ────────────────────────────────────────────────────────────────

/** Shape check so a bad executor fails at registration, not mid-run. */
export function assertExecutor(executor, { name = executor?.name ?? "unknown" } = {}) {
  if (executor === null || typeof executor !== "object") {
    throw new TypeError(`executor '${name}' must be an object`);
  }
  if (typeof executor.name !== "string" || !executor.name) {
    throw new TypeError("executor needs a non-empty `name`");
  }
  if (!EXECUTOR_KINDS.includes(executor.kind)) {
    throw new TypeError(`executor '${name}' kind must be one of ${EXECUTOR_KINDS.join(", ")} (got ${JSON.stringify(executor.kind)})`);
  }
  if (typeof executor.execute !== "function") {
    throw new TypeError(`executor '${name}' is missing required method 'execute' (refused at registration, not mid-run)`);
  }
  if (executor.capabilities !== undefined && !Array.isArray(executor.capabilities)) {
    throw new TypeError(`executor '${name}' capabilities must be an array`);
  }
  return executor;
}

/** Registration is eager: a broken executor never reaches a dispatch. */
export function createExecutorRegistry({ executors = [] } = {}) {
  const map = new Map();
  const register = (executor) => {
    assertExecutor(executor);
    if (map.has(executor.name)) {
      throw Object.assign(new Error(`executor '${executor.name}' is already registered`), { code: "EXECUTOR_DUPLICATE" });
    }
    map.set(executor.name, executor);
    return executor;
  };
  for (const executor of executors) register(executor);
  return {
    register,
    names: () => [...map.keys()],
    get: (name) => map.get(name) ?? null,
    list: () => [...map.values()],
    listings: () =>
      [...map.values()].map((e) => ({
        id: e.name,
        // The listing vocabulary is persona/cluster/a2a/tool; the executor
        // vocabulary is tool/harness. A harness executor carries a persona (or
        // whatever the host's listing says) — `candidateKind` bridges the two.
        kind: e.candidateKind ?? (e.kind === "tool" ? "tool" : "persona"),
        // Registered in this process and callable ⇒ present. Score 0.5 says
        // "self-verified locally", never a third-party attestation.
        verified: "present",
        capabilities: e.capabilities ?? [],
        harness: e.harness ?? null,
        score: Number.isFinite(e.score) ? e.score : 0.5,
      })),
  };
}

/** Tool executor: JSON-RPC `tools/call` over fetch. No harness, no SDK. */
export function createToolExecutor({
  name = "tool-jsonrpc",
  endpoint,
  tool = null,
  method = "tools/call",
  headers = {},
  timeoutMs = 30_000,
  capabilities = ["tool:jsonrpc"],
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!endpoint) throw new TypeError("createToolExecutor needs an `endpoint`");
  if (typeof fetchImpl !== "function") throw new TypeError("createToolExecutor needs a fetch implementation");
  return assertExecutor({
    name,
    kind: "tool",
    capabilities,
    harness: null,
    async execute(card) {
      const toolName = card?.input?.tool ?? tool;
      if (!toolName) {
        return { evidence: { facts: { exitCode: 1, output: "" }, error: "card.input.tool is required for a tool executor" } };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const startedAt = Date.now();
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: `${card.id}:${startedAt}`,
            method,
            params: { name: toolName, arguments: card?.input?.arguments ?? {} },
          }),
          signal: controller.signal,
        });
        const text = await res.text();
        const latencyMs = Date.now() - startedAt;
        if (!res.ok) {
          return { evidence: { facts: { exitCode: 1, output: text, httpStatus: res.status, latencyMs } } };
        }
        let payload;
        try {
          payload = JSON.parse(text);
        } catch {
          return { evidence: { facts: { exitCode: 1, output: text, latencyMs }, error: "tool endpoint returned non-JSON" } };
        }
        const error = payload?.error;
        const result = payload?.result;
        return {
          evidence: {
            facts: {
              exitCode: error ? 1 : 0,
              output: typeof result === "string" ? result : JSON.stringify(result ?? null),
              latencyMs,
            },
            refs: [{ kind: "jsonrpc", endpoint, tool: toolName, id: payload?.id ?? null }],
            ...(error ? { error: error.message ?? String(error) } : {}),
          },
        };
      } catch (err) {
        return {
          evidence: {
            facts: { exitCode: 1, output: "", latencyMs: Date.now() - startedAt },
            error: err?.name === "AbortError" ? `tool call timed out after ${timeoutMs}ms` : String(err?.message || err),
          },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  });
}

/** Harness adapter executor: one turn through the harness route's registry. */
export function createHarnessExecutor({ registry, key, name = null, capabilities = ["harness:turn"], candidateKind = "persona" } = {}) {
  if (!registry || typeof registry.create !== "function") throw new TypeError("createHarnessExecutor needs a harness registry");
  if (!key) throw new TypeError("createHarnessExecutor needs a harness `key`");
  return assertExecutor({
    name: name ?? `harness:${key}`,
    kind: "harness",
    candidateKind,
    harness: key,
    capabilities,
    async execute(card) {
      const prompt = card?.input?.prompt;
      if (typeof prompt !== "string" || !prompt) {
        return { evidence: { facts: { exitCode: 1, output: "" }, error: "card.input.prompt is required for a harness executor" } };
      }
      const adapter = registry.create(key);
      const startedAt = Date.now();
      try {
        await adapter.start?.();
        const turn = await adapter.turn(prompt);
        const text = typeof turn === "string" ? turn : (turn?.text ?? "");
        return {
          evidence: {
            facts: { exitCode: 0, output: text, latencyMs: Date.now() - startedAt },
            refs: [{ kind: "harness", harness: key, adapter: adapter.name ?? key }],
          },
        };
      } catch (err) {
        return {
          evidence: {
            facts: { exitCode: 1, output: "", latencyMs: Date.now() - startedAt },
            error: String(err?.message || err),
          },
        };
      } finally {
        try {
          await adapter.stop?.();
        } catch {}
      }
    },
  });
}

// ── Ledger ───────────────────────────────────────────────────────────────────

/** Row fields the unified ledger requires; the work route adds attribution. */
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
]);

/**
 * Attribute usage rows to task windows. A row inside exactly one window belongs
 * to it; a row inside two or more belongs to NONE, with the reason recorded —
 * overlapping windows must not double-count (task-contract cost section).
 */
export function attributeUsage(rows = [], windows = []) {
  const byTask = new Map(windows.map((w) => [w.taskId, []]));
  const excluded = [];
  for (const row of rows) {
    const ts = Number(row.ts ?? row.at ?? 0);
    const hits = windows.filter((w) => ts >= w.start && ts <= w.end);
    if (hits.length === 1) {
      byTask.get(hits[0].taskId).push(row);
    } else if (hits.length > 1) {
      excluded.push({ row, reason: "window_overlap", taskIds: hits.map((h) => h.taskId) });
    } else {
      excluded.push({ row, reason: "no_window", taskIds: [] });
    }
  }
  return { byTask: Object.fromEntries(byTask), excluded };
}

// ── Engine ───────────────────────────────────────────────────────────────────

function stateError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, message, ...extra });
}

/**
 * The work engine. Pure state machine over a store; `tick(now)` is the only
 * way time enters. A host may inject executors, a ledger, a judge, a listing
 * snapshot and a guard — it may NOT make the engine depend on a host to exist.
 */
export function createWorkEngine({
  store = null,
  root = null,
  backend = "auto",
  env = process.env,
  space = "local",
  holder = null,
  executors = [],
  ledger = null,
  judge = null,
  listings = null,
  guard = null,
  latenessMs = 60_000,
  leaseTtlMs = 120_000,
  tickLeaseTtlMs = 60_000,
  clock = () => Date.now(),
} = {}) {
  let storeRef = store;
  const open = () => {
    if (!storeRef) storeRef = createWorkStore({ root, backend, env });
    return storeRef;
  };
  const registry = executors && !Array.isArray(executors) && typeof executors.listings === "function"
    ? executors
    : createExecutorRegistry({ executors: executors ?? [] });
  const engineHolder = holder ?? `engine:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;

  const nowMs = (value) => {
    const ms = Number(value);
    if (!Number.isFinite(ms)) throw stateError("BAD_CLOCK", `tick(now) needs a finite epoch ms, got ${JSON.stringify(value)}`);
    return ms;
  };

  function saveTask(task) {
    open().putTask({ ...task, updatedAt: task.updatedAt });
  }

  /**
   * A settled window does not keep a RECURRING task out of its next window.
   * `transition()` still refuses to leave a terminal state (that is the rule
   * for one window's run); opening the next window is an explicit, recorded
   * event, never a silent rewrite of a settled run.
   */
  function openWindow(task, at) {
    if (!TERMINAL_STATES.includes(task.state)) return task;
    const next = { ...task, state: "pending", updatedAt: at };
    saveTask(next);
    open().appendEvent("transition", { taskId: task.id, from: task.state, to: "pending", reason: "new_window", at });
    return next;
  }

  function transition(task, to, { reason = null, at = null } = {}) {
    if (!WORK_STATES.includes(to)) {
      throw stateError("ILLEGAL_STATE", `'${to}' is not a work state`, { legal: WORK_STATES });
    }
    if (TERMINAL_STATES.includes(task.state) && task.state !== to) {
      throw stateError("TERMINAL_STATE", `task '${task.id}' is ${task.state}; no transition may leave a terminal state`, {
        state: task.state,
        legal: TRANSITIONS[task.state],
      });
    }
    if (task.state !== to && !TRANSITIONS[task.state].includes(to)) {
      throw stateError("ILLEGAL_TRANSITION", `task '${task.id}': ${task.state} → ${to} is not a legal move`, {
        from: task.state,
        to,
        legal: TRANSITIONS[task.state],
      });
    }
    const next = { ...task, state: to, updatedAt: at ?? task.updatedAt, ...(reason ? { lastReason: reason } : {}) };
    saveTask(next);
    open().appendEvent("transition", { taskId: task.id, from: task.state, to, reason, at: at ?? null });
    return next;
  }

  function settleNotExecuted(task, reason, { at, detail = null } = {}) {
    if (!NOT_EXECUTED_REASONS.includes(reason)) {
      throw stateError("ILLEGAL_REASON", `'${reason}' is not a not_executed reason`, { legal: NOT_EXECUTED_REASONS });
    }
    const next = transition(task, "not_executed", { reason, at });
    // The window was consumed, not retried: a recovered executor runs the NEXT
    // window, never the one it missed (no silent backfill).
    const nextAt = task.cadence ? nextAfter(task.cadence, at) : null;
    saveTask({ ...next, nextAt, cursor: at });
    open().appendEvent("run", {
      taskId: task.id,
      windowStart: at,
      state: "not_executed",
      reason,
      detail,
      executor: null,
      verdict: null,
      at,
    });
    return { ...next, nextAt, lastRun: { windowStart: at, state: "not_executed", reason } };
  }

  function appendLedgerRow(row) {
    if (ledger && typeof ledger.append === "function") ledger.append(row);
    else open().appendEvent("ledger", row);
  }

  function ledgerRows({ task, executor, outcome, windowStart, startedAt, finishedAt, evidence, catchUp }) {
    return {
      run: `${task.id}:${windowStart}`,
      principal: task.card?.principal ?? space,
      actor: task.card?.actor ?? null,
      tenant: task.card?.tenant ?? space,
      audience: task.card?.audience ?? executor.audience ?? null,
      tool: task.card?.input?.tool ?? task.card?.input?.prompt?.slice(0, 40) ?? null,
      outcome,
      rows: evidence?.facts?.rows ?? null,
      tokens: evidence?.facts?.tokens ?? null,
      latency: finishedAt - startedAt,
      ts: finishedAt,
      grant_jti: evidence?.facts?.grant_jti ?? null,
      task: task.id,
      taskId: task.id,
      windowStart,
      executor: executor.name,
      catchUp: Boolean(catchUp),
    };
  }

  function alreadyTriggered(taskId, windowStart) {
    return open()
      .listEvents("run", { taskId })
      .some((row) => row.windowStart === windowStart && row.state !== "not_executed");
  }

  function recordMissed(task, { windows, at, reason = "missed_window" }) {
    const from = windows[0];
    const to = windows[windows.length - 1];
    open().appendEvent("missed", { taskId: task.id, from, to, count: windows.length, reason, at });
  }

  function dueWindows(task, now) {
    if (!task.cadence || task.nextAt == null) return { windows: [], next: null };
    const windows = [];
    let cursor = task.nextAt;
    let guardCount = 0;
    while (cursor !== null && cursor <= now && guardCount < 1000) {
      windows.push(cursor);
      cursor = nextAfter(task.cadence, cursor);
      guardCount += 1;
    }
    return { windows, next: cursor };
  }

  async function executeDue(task, { now, windowStart, catchUp }) {
    const card = task.card;
    // Guards are data on the card, resolved by an injected provider: the kernel
    // never invents a true.
    if (card.upstream) {
      const upstream = open().getTask(card.upstream);
      if (!upstream || upstream.state !== "committed") {
        const settled = settleNotExecuted(task, "upstream_not_executed", { at: windowStart, detail: card.upstream });
        return { ...settled.lastRun, taskId: task.id, state: "not_executed", reason: "upstream_not_executed" };
      }
    }
    if (card.guard) {
      if (typeof guard !== "function") {
        settleNotExecuted(task, "when_unknown", { at: windowStart, detail: "no guard provider injected" });
        return { taskId: task.id, state: "not_executed", reason: "when_unknown", windowStart };
      }
      const verdict = await guard(card.guard, card);
      if (verdict === false) {
        settleNotExecuted(task, "when_false", { at: windowStart, detail: String(card.guard) });
        return { taskId: task.id, state: "not_executed", reason: "when_false", windowStart };
      }
      if (verdict !== true) {
        settleNotExecuted(task, "when_unknown", { at: windowStart, detail: String(card.guard) });
        return { taskId: task.id, state: "not_executed", reason: "when_unknown", windowStart };
      }
    }

    const absoluteDeadline = typeof card.deadline === "string" ? Date.parse(card.deadline) : null;
    if (absoluteDeadline !== null && Number.isFinite(absoluteDeadline) && windowStart > absoluteDeadline) {
      settleNotExecuted(task, "expired", { at: windowStart, detail: card.deadline });
      return { taskId: task.id, state: "not_executed", reason: "expired", windowStart };
    }

    // Dispatch from the listing snapshot + locally registered executors.
    const snapshot = [...(typeof listings === "function" ? listings() : (listings ?? [])), ...registry.listings()];
    const pick = dispatch(card.requires, snapshot, card.allowed_harnesses);
    if (!pick.ok) {
      settleNotExecuted(task, "no_executor", { at: windowStart, detail: pick.reason });
      return { taskId: task.id, state: "not_executed", reason: "no_executor", detail: pick.reason, windowStart };
    }
    const executor = registry.get(pick.candidates[0].id);
    if (!executor) {
      settleNotExecuted(task, "no_executor", { at: windowStart, detail: `listing ${pick.candidates[0].id} has no executor` });
      return { taskId: task.id, state: "not_executed", reason: "no_executor", windowStart };
    }

    // The mutex unit is the workbench, not the task (work-claim-lease).
    let lease;
    try {
      lease = open().acquireLease({ key: card.workbench, holder: engineHolder, ttlMs: leaseTtlMs, now });
    } catch (err) {
      if (err.code === "LEASE_BUSY") {
        return { taskId: task.id, state: task.state, reason: "workbench_busy", holder: err.holder, expiresAt: err.expiresAt, windowStart };
      }
      throw err;
    }

    let current = transition(task, "leased", { at: windowStart });
    current = transition(current, "working", { at: windowStart });
    const startedAt = clock();
    let result;
    try {
      result = await executor.execute(card, { lease, now: windowStart });
    } catch (err) {
      result = { evidence: { facts: { exitCode: 1, output: "", latencyMs: Date.now() - startedAt }, error: String(err?.message || err) } };
    }
    const evidence = result?.evidence ?? { facts: { exitCode: 1, output: "" }, error: "executor returned no evidence" };
    const evaluation = evaluateEvidence(card.acceptance, evidence, { judge });
    const finishedAt = clock();

    current = transition(current, "produced", { at: finishedAt });
    const finalState = evaluation.outcome === "pass" ? "committed" : "predicate_failed";
    current = transition(current, finalState, {
      at: finishedAt,
      reason: evaluation.outcome === "pass" ? null : (result?.error ?? evaluation.reason ?? evaluation.outcome),
    });

    const runsUsed = task.runsUsed + 1;
    const maxRuns = task.cadence?.maxRuns ?? null;
    const retired = maxRuns !== null && runsUsed >= maxRuns;
    const next = nextAfter(task.cadence, windowStart);
    saveTask({
      ...current,
      runsUsed,
      nextAt: retired ? null : next,
      retired,
      cursor: windowStart,
      lastRun: { windowStart, state: finalState, reason: null },
    });
    open().appendEvent("run", { taskId: task.id, windowStart, state: finalState, verdict: evaluation.outcome, executor: executor.name, items: evaluation.items, evidence, startedAt, finishedAt, catchUp: Boolean(catchUp), at: finishedAt, error: result?.error ?? null });
    appendLedgerRow(ledgerRows({ task, executor, outcome: evaluation.outcome, windowStart, startedAt, finishedAt, evidence, catchUp }));
    open().releaseLease({ key: card.workbench, holder: engineHolder, generation: lease.generation });

    return {
      taskId: task.id,
      windowStart,
      state: finalState,
      verdict: evaluation.outcome,
      executor: executor.name,
      catchUp: Boolean(catchUp),
      items: evaluation.items,
    };
  }

  async function runOne(task, { now, windowStart, catchUp = false, windows = [] }) {
    if (windows.length > 1) recordMissed(task, { windows: windows.slice(0, -1), at: now });
    if (alreadyTriggered(task.id, windowStart)) {
      const next = nextAfter(task.cadence, windowStart);
      saveTask({ ...task, nextAt: next, cursor: windowStart, updatedAt: now });
      return { taskId: task.id, windowStart, state: task.state, reason: "already_triggered" };
    }
    const opened = openWindow(task, windowStart);
    try {
      return await executeDue(opened, { now, windowStart, catchUp });
    } catch (err) {
      // Never leave a lease behind on an unexpected throw.
      open().releaseLease({ key: opened.card?.workbench ?? opened.id, holder: engineHolder });
      throw err;
    }
  }

  async function executeDueTasks(now) {
    const triggers = [];
    const skipped = [];
    for (const task of open().listTasks()) {
      if (task.paused) {
        skipped.push({ taskId: task.id, reason: "paused" });
        continue;
      }
      // A settled window is terminal; a recurring task keeps a nextAt and is
      // still scheduled (the next window re-opens explicitly in runOne).
      if (task.retired || task.cadence === null) continue;
      const { windows } = dueWindows(task, now);
      if (!windows.length) {
        if (task.cursor != null && task.cursor <= now && alreadyTriggered(task.id, task.cursor)) {
          skipped.push({ taskId: task.id, windowStart: task.cursor, reason: "already_triggered" });
        }
        continue;
      }
      const current = windows[windows.length - 1];
      const lateness = now - current;
      const tolerance = task.cadence?.catchUpOnce ? task.cadence.toleranceMs : 0;
      if (lateness > latenessMs && !(tolerance > 0 && lateness <= tolerance)) {
        recordMissed(task, { windows, at: now });
        if (task.cadence?.form === "at") {
          settleNotExecuted(task, "expired", { at: current });
          saveTask({ ...open().getTask(task.id), nextAt: null, retired: true, updatedAt: now });
          triggers.push({ taskId: task.id, windowStart: current, state: "not_executed", reason: "expired" });
        } else {
          // Skip policy: continue at the first window strictly after `now`.
          const futureNext = nextAfter(task.cadence, now);
          saveTask({ ...task, nextAt: futureNext, cursor: current, updatedAt: now });
          triggers.push({ taskId: task.id, windowStart: current, state: task.state, reason: "missed_window", nextAt: futureNext });
        }
        continue;
      }
      const catchUp = lateness > latenessMs;
      triggers.push(await runOne(task, { now, windowStart: current, catchUp, windows }));
    }
    return { triggers, skipped };
  }

  return {
    space,
    holder: engineHolder,
    get store() {
      return open();
    },
    get backend() {
      return open().backend;
    },

    declare(card, { now = clock() } = {}) {
      const at = nowMs(now);
      const normalized = validateCard(card);
      const existing = open().getTask(normalized.id);
      if (existing) {
        throw stateError("TASK_EXISTS", `task '${normalized.id}' already exists (addresses are stable; delete or reuse it)`, {
          id: normalized.id,
          state: existing.state,
        });
      }
      const cadence = normalized.cadence ? parseCadence(normalized.cadence) : null;
      const nextAt = cadence ? nextAfter(cadence, at) : null;
      const record = {
        id: normalized.id,
        state: "pending",
        paused: false,
        retired: false,
        nextAt,
        runsUsed: 0,
        cursor: at,
        createdAt: at,
        updatedAt: at,
        card: normalized,
        cadence,
        lastRun: null,
      };
      saveTask(record);
      open().appendEvent("declare", { taskId: normalized.id, at, cadence: cadence ? describeCadence(cadence) : null, nextAt });
      return { ok: true, id: normalized.id, state: "pending", nextAt, cadence: cadence ? describeCadence(cadence) : null };
    },

    get(id) {
      const task = open().getTask(id);
      if (!task) return null;
      return {
        id: task.id,
        state: task.state,
        paused: task.paused,
        retired: task.retired,
        nextAt: task.nextAt,
        runsUsed: task.runsUsed,
        maxRuns: task.cadence?.maxRuns ?? null,
        cadence: describeCadence(task.cadence),
        card: task.card,
        lastRun: task.lastRun,
        runs: open().listEvents("run", { taskId: task.id }),
        missed: open().listEvents("missed", { taskId: task.id }),
      };
    },

    list({ state = null } = {}) {
      return open()
        .listTasks()
        .filter((t) => (state ? t.state === state : true))
        .map((t) => ({
          id: t.id,
          state: t.state,
          paused: t.paused,
          retired: t.retired,
          nextAt: t.nextAt,
          runsUsed: t.runsUsed,
          maxRuns: t.cadence?.maxRuns ?? null,
          cadence: describeCadence(t.cadence),
        }));
    },

    transition(id, to, options = {}) {
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      return transition(task, to, options);
    },

    async tick(now = clock()) {
      const at = nowMs(now);
      let lease;
      try {
        lease = open().acquireTickLease({ space, holder: engineHolder, ttlMs: tickLeaseTtlMs, now: at });
      } catch (err) {
        if (err.code === "LEASE_BUSY") {
          return { now: at, busy: true, space, holder: err.holder, expiresAt: err.expiresAt, triggers: [], skipped: [] };
        }
        throw err;
      }
      const { triggers, skipped } = await executeDueTasks(at);
      return { now: at, busy: false, space, holder: engineHolder, leaseExpiresAt: lease.expiresAt, triggers, skipped };
    },

    async runNow(id, { now = clock() } = {}) {
      const at = nowMs(now);
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      if (TERMINAL_STATES.includes(task.state) && !task.cadence) {
        throw stateError("TERMINAL_STATE", `task '${id}' is ${task.state}; declare a new card instead`, { state: task.state });
      }
      return runOne(task, { now: at, windowStart: at });
    },

    async complete(id, { evidence = null, now = clock(), judge: localJudge = null } = {}) {
      const at = nowMs(now);
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      if (TERMINAL_STATES.includes(task.state)) {
        return { taskId: id, state: task.state, alreadySettled: true, lastRun: task.lastRun };
      }
      // Host-deferred settlement: the run is already in flight, so coming from
      // pending/leased goes through working first (a legal move, not a rewrite).
      let current = task;
      if (current.state === "pending" || current.state === "leased") {
        current = transition(current, "leased", { at });
        current = transition(current, "working", { at });
      } else if (current.state === "working") {
        current = { ...current };
      }
      const evaluation = evaluateEvidence(task.card.acceptance, evidence ?? { facts: {} }, { judge: localJudge ?? judge });
      const finalState = evaluation.outcome === "pass" ? "committed" : "predicate_failed";
      const next = transition(transition(current, "produced", { at }), finalState, { at });
      saveTask({ ...next, lastRun: { windowStart: at, state: finalState, verdict: evaluation.outcome } });
      open().appendEvent("run", { taskId: id, windowStart: at, state: finalState, verdict: evaluation.outcome, executor: "host", items: evaluation.items, evidence, startedAt: at, finishedAt: at, at });
      appendLedgerRow(ledgerRows({ task, executor: { name: "host" }, outcome: evaluation.outcome, windowStart: at, startedAt: at, finishedAt: at, evidence: evidence ?? { facts: {} }, catchUp: false }));
      return { taskId: id, state: finalState, verdict: evaluation.outcome, items: evaluation.items };
    },

    pause(id, { now = clock() } = {}) {
      const at = nowMs(now);
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      saveTask({ ...task, paused: true, updatedAt: at });
      open().appendEvent("pause", { taskId: id, at });
      return { ok: true, id, paused: true, nextAt: task.nextAt };
    },

    resume(id, { now = clock() } = {}) {
      const at = nowMs(now);
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      // Resume continues from the next FUTURE window: paused windows are not
      // replayed (no catch-up bookkeeping for a pause).
      const nextAt = task.cadence ? nextAfter(task.cadence, at) : task.nextAt;
      saveTask({ ...task, paused: false, nextAt: task.retired ? null : nextAt, cursor: at, updatedAt: at });
      open().appendEvent("resume", { taskId: id, at, nextAt });
      return { ok: true, id, paused: false, nextAt };
    },

    cancel(id, { now = clock(), reason = "cancelled" } = {}) {
      const at = nowMs(now);
      const task = open().getTask(id);
      if (!task) throw stateError("TASK_NOT_FOUND", `task '${id}' not found`, { id });
      const next = transition(task, "abandoned", { at, reason });
      saveTask({ ...next, nextAt: null, updatedAt: at });
      open().appendEvent("cancel", { taskId: id, at, reason });
      return { ok: true, id, state: "abandoned", reason };
    },

    delete(id) {
      const task = open().getTask(id);
      if (!task) return { ok: false, code: "TASK_NOT_FOUND", id };
      open().putTask({ ...task, state: "abandoned", nextAt: null, retired: true });
      open().appendEvent("delete", { taskId: id, at: clock() });
      return { ok: true, id };
    },

    ledger({ taskId = null, limit = 50 } = {}) {
      return open().listEvents("ledger", { taskId, limit });
    },

    runs({ taskId = null, limit = 50 } = {}) {
      return open().listEvents("run", { taskId, limit });
    },

    summary() {
      const tasks = open().listTasks();
      const byState = Object.fromEntries(WORK_STATES.map((s) => [s, 0]));
      for (const t of tasks) byState[t.state] = (byState[t.state] ?? 0) + 1;
      const nextAt = tasks.reduce((min, t) => (t.nextAt != null && (min === null || t.nextAt < min) ? t.nextAt : min), null);
      return {
        space,
        holder: engineHolder,
        backend: open().backend,
        routes: { work: true },
        tasks: { total: tasks.length, byState, paused: tasks.filter((t) => t.paused).length },
        nextAt,
        ledgerRows: open().listEvents("ledger").length,
        missed: open().listEvents("missed").length,
      };
    },

    releaseSpace({ now = clock() } = {}) {
      // The clock is validated even though the lease row carries no timestamp:
      // every entry point takes the same explicit clock, so a host typo fails
      // here instead of only on the paths that write.
      nowMs(now);
      return open().releaseTickLease({ space, holder: engineHolder });
    },
  };
}

/** Backends + root resolution, re-exported so a host can report them. */
export { WORK_STORE_BACKENDS, resolveWorkStoreBackend, resolveWorkRoot, createWorkStore };
