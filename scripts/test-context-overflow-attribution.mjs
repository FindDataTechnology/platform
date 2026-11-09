#!/usr/bin/env node
// ── Overflow must say WHY, not just that it happened ────────────────────────
//
// rotate-cron-session-on-context-pressure 4.1. Two different diseases produced
// the same symptom on 2026-11-09/10:
//
//   HISTORY ACCUMULATION — a cron session reused for months, cacheRead climbing
//     84,480 → 119,168 → 157,824 against a 128,000 window (cure: rotate);
//   ONE HUGE ROUND — a big tool reply or prompt in a single turn
//     (cure: do less per round).
//
// The cures are opposites, so `detail` has to say which one this was. The
// judgement uses the PREVIOUS round's cacheRead — once a round has failed, its
// own number is polluted by the failure path.
//
// Pinned here: the threshold, the honest-silence rule (no inputs ⇒ no claim),
// and that the failure classification itself is unchanged.
//
//   node --test scripts/test-context-overflow-attribution.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { attributionFor, contextPressureDetail } = await import(
  path.join(here, "../server/cron-runner.js")
);

const WINDOW = 128_000;

test("1. the live regression shape is history accumulation", () => {
  // 157,824 / 128,000 = 1.23 — the session was already over the window.
  const a = attributionFor({ priorCacheRead: 157_824, contextWindow: WINDOW });
  assert.equal(a.cause, "history_accumulation");
  assert.equal(a.priorCacheRatio, 1.23);
});

test("2. a small prior round means this round itself was too big", () => {
  const a = attributionFor({ priorCacheRead: 16_768, contextWindow: WINDOW });
  assert.equal(a.cause, "single_round_too_large");
  assert.equal(a.priorCacheRatio, 0.13);
});

test("3. the 70% boundary counts as accumulation (>=, matching the rotate threshold)", () => {
  const at = attributionFor({ priorCacheRead: 89_600, contextWindow: WINDOW }); // exactly 0.7
  assert.equal(at.cause, "history_accumulation");
  const under = attributionFor({ priorCacheRead: 89_599, contextWindow: WINDOW });
  assert.equal(under.cause, "single_round_too_large");
});

test("4. no inputs ⇒ no claim (a guess is worse than silence)", () => {
  assert.deepEqual(attributionFor({}), {});
  assert.deepEqual(attributionFor({ priorCacheRead: 100_000 }), {}, "window unknown");
  assert.deepEqual(attributionFor({ contextWindow: WINDOW }), {}, "prior unknown");
  assert.deepEqual(attributionFor({ priorCacheRead: null, contextWindow: null }), {});
  assert.deepEqual(attributionFor({ priorCacheRead: "x", contextWindow: WINDOW }), {});
  assert.deepEqual(attributionFor({ priorCacheRead: -1, contextWindow: WINDOW }), {});
  assert.deepEqual(attributionFor({ priorCacheRead: 1000, contextWindow: 0 }), {});
});

test("5. the classification of the failure itself is unchanged", () => {
  const d = contextPressureDetail("pi-ai detected context overflow for model x", {
    priorCacheRead: 157_824,
    contextWindow: WINDOW,
  });
  assert.equal(d.kind, "context_overflow");
  assert.equal(d.overflow, true);
  assert.equal(d.contextPressure, true);
  assert.equal(d.cause, "history_accumulation", "attribution rides alongside, never replaces");
});

test("6. a non-pressure failure keeps returning null (no detail, no attribution)", () => {
  assert.equal(contextPressureDetail("upstream 502", { priorCacheRead: 157_824, contextWindow: WINDOW }), null);
});

test("7. compaction-storm shape is attributed too (budget kind, same cause field)", () => {
  const d = contextPressureDetail("turn timed out — context pressure", {
    compactions: 4,
    priorCacheRead: 16_768,
    contextWindow: WINDOW,
  });
  assert.equal(d.kind, "turn_budget_exceeded");
  assert.equal(d.cause, "single_round_too_large");
});

test("8. attribution is absent when inputs are missing, and nothing else changes", () => {
  const d = contextPressureDetail("context overflow", { compactions: 1 });
  assert.equal(d.cause, undefined);
  assert.equal(d.priorCacheRatio, undefined);
  assert.equal(d.kind, "context_overflow");
});
