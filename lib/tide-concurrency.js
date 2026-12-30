// Shared concurrency resolution for the Tide sprint/workstream pump.
//
// The slot target is deployment configuration (`TIDE_SLOT_TARGET`), not a
// code-level ceiling. Code only supplies a compatibility default (18) and
// validates positive integers; raising the deployment target (e.g. to 28)
// must not require editing call sites.

export const DEFAULT_TIDE_CONCURRENCY = 18;

function positiveInteger(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

export function resolveSlotTarget(env = process.env) {
  return positiveInteger(env?.TIDE_SLOT_TARGET, DEFAULT_TIDE_CONCURRENCY);
}

export function resolveSprintCapacityLimit(env = process.env) {
  return positiveInteger(
    env?.TIDE_SPRINT_CAPACITY ?? env?.TIDE_SLOT_TARGET,
    DEFAULT_TIDE_CONCURRENCY,
  );
}

export function clampConcurrency(value, limit, fallback = limit) {
  const max = positiveInteger(limit, DEFAULT_TIDE_CONCURRENCY);
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) {
    return Math.min(max, positiveInteger(fallback, max));
  }
  return Math.min(max, Math.floor(n));
}