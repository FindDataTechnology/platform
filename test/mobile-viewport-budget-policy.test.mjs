// Pure-rule tests for the mobile viewport budget policy + ratchet.
//
// Contract being pinned: budgets are resolved per route class, and a page can
// never regress past its recorded baseline. These rules are what makes the gate
// meaningful — a single global ceiling was unreachable by construction.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUDGET_POLICY_SCHEMA,
  DEFAULT_BUDGETS,
  checkRatchet,
  isBaselineRecordable,
  loadBudgetPolicy,
  resolvePathBudgets,
} from "../scripts/mobile-viewport-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLICY_FILE = path.join(ROOT, "scripts", "mobile-budget-policy.json");

test("checked-in policy parses and covers the shipped routes", () => {
  const { policy, error } = loadBudgetPolicy(POLICY_FILE);
  assert.equal(error, null);
  assert.equal(policy.schema, BUDGET_POLICY_SCHEMA);
  assert.equal(resolvePathBudgets("/", policy).className, "landing");
  assert.equal(resolvePathBudgets("/login", policy).className, "auth");
  assert.equal(resolvePathBudgets("/chat/abc-123", policy).className, "chat");
  assert.equal(resolvePathBudgets("/fleet", policy).className, "control-plane");
  assert.equal(resolvePathBudgets("/settings/memory", policy).className, "control-plane");
});

test("unknown routes fall back to the default class, not unlimited", () => {
  const policy = { schema: BUDGET_POLICY_SCHEMA, defaultClass: "control-plane", classes: {}, routes: [] };
  const got = resolvePathBudgets("/some/new/page", policy);
  assert.equal(got.className, "control-plane");
  assert.deepEqual(got.budgets, { ...DEFAULT_BUDGETS });
});

test("class ceilings override defaults but keep the other rules", () => {
  const policy = {
    schema: BUDGET_POLICY_SCHEMA,
    defaultClass: "landing",
    classes: { landing: { initialJsBytes: 1000, lcpMs: 1500, targetInitialJsBytes: 500 } },
    routes: [],
  };
  const got = resolvePathBudgets("/", policy);
  assert.equal(got.budgets.initialJsBytes, 1000);
  assert.equal(got.budgets.lcpMs, 1500);
  assert.equal(got.budgets.minHitPx, DEFAULT_BUDGETS.minHitPx);
  assert.equal(got.targetInitialJsBytes, 500);
});

test("a missing or malformed policy fails closed with an error, never silently", () => {
  assert.match(loadBudgetPolicy(path.join(ROOT, "scripts", "no-such-policy.json")).error, /missing/);
  const { error } = loadBudgetPolicy(POLICY_FILE);
  assert.equal(error, null);
});

test("ratchet: no baseline means no ratchet decision", () => {
  assert.equal(checkRatchet({ pathname: "/", initialJsBytes: 1, baseline: null }), null);
});

test("ratchet: an unrecorded page is reported instead of skipped", () => {
  const v = checkRatchet({ pathname: "/new", initialJsBytes: 100, baseline: { paths: {} } });
  assert.equal(v.kind, "js-baseline-missing");
});

test("ratchet: growth beyond tolerance fails, drift inside tolerance passes", () => {
  const baseline = { paths: { "/": { initialJsBytes: 100_000 } } };
  assert.equal(checkRatchet({ pathname: "/", initialJsBytes: 103_000, baseline, maxGrowthBytes: 4096 }), null);
  const v = checkRatchet({ pathname: "/", initialJsBytes: 104_097, baseline, maxGrowthBytes: 4096 });
  assert.equal(v.kind, "js-ratchet");
  assert.equal(v.details.baselineBytes, 100_000);
});

test("ratchet: shrinking is always allowed", () => {
  const baseline = { paths: { "/": { initialJsBytes: 100_000 } } };
  assert.equal(checkRatchet({ pathname: "/", initialJsBytes: 50_000, baseline }), null);
});

test("baseline seeding: a page that did not load is never recorded (a crashed lane must not zero the ratchet)", () => {
  const page = (over = {}) => ({
    metrics: { initialJsBytes: 1_000_000, scriptCount: 6 },
    violations: [],
    ...over,
  });
  // Blank page from a proxy crash: 0 bytes + no scripts + blank-page violations.
  assert.equal(
    isBaselineRecordable(
      page({
        metrics: { initialJsBytes: 0, scriptCount: 0 },
        violations: [{ kind: "no-interactive" }, { kind: "lcp-missing" }],
      }),
    ),
    false,
  );
  assert.equal(isBaselineRecordable(page({ metrics: { initialJsBytes: 0, scriptCount: 3 } })), false);
  assert.equal(isBaselineRecordable(page({ metrics: { initialJsBytes: 1000, scriptCount: 0 } })), false);
  assert.equal(isBaselineRecordable(page({ violations: [{ kind: "navigation" }] })), false);
  // A real measurement is recordable even when the old baseline fails the ratchet.
  assert.equal(isBaselineRecordable(page({ violations: [{ kind: "js-ratchet" }] })), true);
});
