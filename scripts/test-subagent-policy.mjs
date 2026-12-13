#!/usr/bin/env node
// ── Subagent dispatch policy tests (runtime-profile-tiers-and-subagents 6.1/6.2/6.3) ──
//
// Pins the service-face dispatch contracts:
//   6.1 service face exposes spawn only (fork suppressed); slot cap = tier
//       `subagents.max`; exhaustion carries a structured rejection code (no
//       queue, no silent reroute);
//   6.2 model whitelist gate: non-empty set refuses out-of-set models; empty
//       set follows the parent model; never silently substitutes a default;
//   6.3 non-escape: service-face child keeps the chat leak-vector drops, one
//       hop only (second-level delegation refused) with a structured depth code.
//
// Enforcement of exhaustion/depth refusal at spawn is the upstream subagent
// host; this seam owns the derived decision, the codes, and the materialized
// policy the runner hands that host.
//
// Run: node --test scripts/test-subagent-policy.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  resolveSubagentModel,
  subagentDispatchPolicy,
  subagentHostConfig,
  SUBAGENT_ERROR_CODES,
} = await import("../lib/subagent-policy.js");
const { getTier } = await import("../lib/runtime-profiles.js");
const {
  subagentToolRows,
  toolFaceDropRows,
  composeRuntimeProfilePatch,
  upstreamCompositionRowIds,
} = await import("../dsh-profile.js");

const UPSTREAM_ROWS = new Set(upstreamCompositionRowIds());

// ── 6.1 spawn-only + slot cap ────────────────────────────────────────────────

test("6.1 standard keeps the upstream slot pool and fork enabled", () => {
  const policy = subagentDispatchPolicy("standard");
  assert.equal(policy.maxSlots, 8);
  assert.equal(policy.forkEnabled, true);
  assert.equal(policy.maxDepth, null); // upstream default, no platform narrowing
  assert.deepEqual(policy.allowedModels, []);
  assert.deepEqual(subagentHostConfig("standard"), { maxActiveSubagents: 8 });
});

test("6.1 service tiers close the lane (slot 0), suppress fork, one hop", () => {
  for (const tierId of ["service-minimal", "service-reception"]) {
    const policy = subagentDispatchPolicy(tierId);
    assert.equal(policy.maxSlots, 0, `${tierId} slot`);
    assert.equal(policy.forkEnabled, false, `${tierId} fork suppressed`);
    assert.equal(policy.maxDepth, 1, `${tierId} one-hop depth`);
    assert.deepEqual(subagentHostConfig(tierId), { maxActiveSubagents: 0, maxDepth: 1 });
  }
});

test("6.1 service patch disables the fork tool and fork provider rows", () => {
  const patch = composeRuntimeProfilePatch("service-reception");
  const ids = new Set(patch.map((r) => r.id));
  assert.ok(ids.has("tool-subagent-fork"), "fork tool row disabled");
  assert.ok(ids.has("subagent-fork-in-process"), "fork provider row disabled");
  // spawn-only: when a future service tier opens the lane, the spawn row is
  // the one dispatch surface; fork stays disabled either way.
});

test("6.1 slot exhaustion and depth refusal carry structured codes", () => {
  assert.equal(typeof SUBAGENT_ERROR_CODES.SLOTS_EXHAUSTED, "string");
  assert.equal(typeof SUBAGENT_ERROR_CODES.DEPTH_LIMIT, "string");
  assert.match(SUBAGENT_ERROR_CODES.SLOTS_EXHAUSTED, /^SUBAGENT_/);
  assert.match(SUBAGENT_ERROR_CODES.DEPTH_LIMIT, /^SUBAGENT_/);
});

// ── 6.2 model whitelist gate ─────────────────────────────────────────────────

test("6.2 in-set requested model is allowed from the policy", () => {
  const out = resolveSubagentModel({
    allowedModels: ["deepseek-chat", "deepseek-reasoner"],
    requestedModel: "deepseek-chat",
    parentModel: "parent-model",
  });
  assert.equal(out.allowed, true);
  assert.equal(out.model, "deepseek-chat");
  assert.equal(out.source, "policy");
  assert.equal(out.code, null);
});

test("6.2 out-of-set model is rejected, whitelist preserved, no default swap", () => {
  const out = resolveSubagentModel({
    allowedModels: ["deepseek-chat"],
    requestedModel: "rogue-model",
    parentModel: "parent-model",
  });
  assert.equal(out.allowed, false);
  assert.equal(out.model, null);
  assert.equal(out.source, "rejected");
  assert.equal(out.code, SUBAGENT_ERROR_CODES.MODEL_NOT_ALLOWED);
  assert.deepEqual(out.allowedModels, ["deepseek-chat"]);
});

test("6.2 empty whitelist follows the parent model", () => {
  const out = resolveSubagentModel({ allowedModels: [], requestedModel: "anything", parentModel: "parent-model" });
  assert.equal(out.allowed, true);
  assert.equal(out.model, "parent-model");
  assert.equal(out.source, "parent");
  assert.equal(out.code, null);
});

test("6.2 non-empty whitelist with no requested model is rejected (no silent parent fallback)", () => {
  const out = resolveSubagentModel({ allowedModels: ["deepseek-chat"], requestedModel: null, parentModel: "parent-model" });
  assert.equal(out.allowed, false);
  assert.equal(out.code, SUBAGENT_ERROR_CODES.MODEL_NOT_ALLOWED);
  assert.equal(out.model, null);
});

// ── 6.3 non-escape / depth ───────────────────────────────────────────────────

test("6.3 service tier disable list contains every chat-face leak vector present upstream", () => {
  const tier = getTier("service-reception");
  const disabled = new Set(tier.compositionDisabledRows);
  for (const row of toolFaceDropRows("chat")) {
    if (!UPSTREAM_ROWS.has(row)) continue; // row absent from upstream: nothing to disable
    assert.ok(disabled.has(row), `leak/subagent row '${row}' must be disabled on the reception tier`);
  }
});

test("6.3 service tier strips every subagent tool row the parent face exposes", () => {
  const tier = getTier("service-reception");
  const disabled = new Set(tier.compositionDisabledRows);
  for (const row of subagentToolRows()) {
    if (!UPSTREAM_ROWS.has(row)) continue;
    assert.ok(disabled.has(row), `${row} disabled`);
  }
});

test("6.3 service tier caps delegation at one hop; standard keeps the upstream default", () => {
  assert.equal(subagentDispatchPolicy("service-minimal").maxDepth, 1);
  assert.equal(subagentDispatchPolicy("service-reception").maxDepth, 1);
  assert.equal(subagentDispatchPolicy("standard").maxDepth, null);
});
