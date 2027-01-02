// CLI flow test for `facet governance` using an in-memory attention store.

import test from "node:test";
import assert from "node:assert/strict";
import { governanceMain } from "../facet/cli/governance-commands.mjs";

const NOW = 1_800_000_000_000;

function makeStore() {
  const items = new Map();
  return {
    items,
    async upsertManualItem({ item }) {
      if (items.has(item.itemId)) return { item: items.get(item.itemId), created: false };
      items.set(item.itemId, { ...item, metadata: { ...(item.metadata ?? {}) } });
      return { item: items.get(item.itemId), created: true };
    },
    async getItem(id) { return items.get(id) ?? null; },
    async patchItemMetadata({ itemId, patch }) {
      const current = items.get(itemId);
      if (!current) return null;
      const next = { ...current, metadata: { ...(current.metadata ?? {}), ...patch } };
      items.set(itemId, next);
      return next;
    },
    async close() {},
  };
}

async function run(argv, deps) {
  const lines = [];
  const errors = [];
  const code = await governanceMain(argv, {
    ...deps,
    log: (line) => lines.push(line),
    error: (line) => errors.push(line),
  });
  const parse = (list) => list.map((line) => { try { return JSON.parse(line); } catch { return { raw: line }; } });
  return { code, out: parse(lines), err: parse(errors) };
}

test("governance CLI: request-approval -> approve -> decide allow -> consume -> replay rejected", async () => {
  const store = makeStore();
  const base = [
    "--action", "release.apply",
    "--resource", "service:facet@production",
    "--ability", "release",
    "--modes", "production-release-approval",
    "--rbac", "allow",
    "--params", JSON.stringify({ sha: "abc123", service: "facet" }),
  ];
  const requested = await run(["request-approval", ...base, "--actor", "agent:release-bot", "--title", "发布 facet"], { store, now: NOW });
  assert.equal(requested.code, 0, JSON.stringify(requested.err));
  const req = requested.out[0];
  assert.equal(req.ok, true);
  assert.equal(req.created, true);
  assert.equal(req.item.kind, "action_approval");
  assert.equal(req.decision.decision, "require_approval");
  const itemId = req.item.itemId;

  // Pending item cannot satisfy the decision.
  const pending = await run(["decide", ...base, "--approval-id", itemId], { store, now: NOW + 1000 });
  assert.equal(pending.code, 0);
  assert.equal(pending.out[0].decision, "require_approval");

  // Human approval via attention queue (same record shape as decideAttentionItem).
  const item = await store.getItem(itemId);
  store.items.set(itemId, { ...item, status: "approved", decisionActor: "user:alice", decisionAt: NOW + 1500 });

  const allowed = await run(["decide", ...base, "--approval-id", itemId], { store, now: NOW + 2000 });
  assert.equal(allowed.code, 0);
  assert.equal(allowed.out[0].decision, "allow");
  assert.equal(allowed.out[0].reason, "approval_satisfied");
  assert.equal(allowed.out[0].approvals[0].approvalId, itemId);

  // Different params must not reuse the approval.
  const otherParams = [...base.slice(0, -1), JSON.stringify({ sha: "different" }), "--approval-id", itemId];
  const mismatch = await run(["decide", ...otherParams], { store, now: NOW + 2000 });
  assert.equal(mismatch.out[0].decision, "require_approval");
  assert.equal(mismatch.out[0].approvalIssues[0].reason, "params_digest_mismatch");

  const consumed = await run(["consume-approval", "--id", itemId, "--receipt", "deploy-1", "--actor", "agent:release-bot"], { store, now: NOW + 3000 });
  assert.equal(consumed.code, 0, JSON.stringify(consumed.err));
  assert.equal(consumed.out[0].metadata.consumedAt, NOW + 3000);

  const replay = await run(["decide", ...base, "--approval-id", itemId], { store, now: NOW + 4000 });
  assert.equal(replay.out[0].decision, "require_approval");
  assert.equal(replay.out[0].approvalIssues[0].reason, "approval_consumed");

  const replayConsume = await run(["consume-approval", "--id", itemId, "--receipt", "deploy-2"], { store, now: NOW + 5000 });
  assert.equal(replayConsume.code, 1);
  assert.equal(replayConsume.err[0].error.code, "GOVERNANCE_APPROVAL_CONSUMED");
});

test("governance CLI: require_checks must be satisfied before request-approval; unknown mode fails closed", async () => {
  const store = makeStore();
  const checkReq = await run([
    "request-approval",
    "--action", "site.deploy",
    "--resource", "site:demo@staging",
    "--modes", "guarded",
    "--rbac", "allow",
  ], { store, now: NOW });
  assert.equal(checkReq.code, 1);
  assert.equal(checkReq.err[0].error.code, "GOVERNANCE_CHECKS_REQUIRED");

  const ok = await run([
    "decide",
    "--action", "site.deploy",
    "--resource", "site:demo@staging",
    "--modes", "guarded",
    "--rbac", "allow",
    "--checks", JSON.stringify({ preflight: true }),
  ], { store, now: NOW });
  assert.equal(ok.code, 0);
  assert.equal(ok.out[0].decision, "allow");

  const bad = await run(["decide", "--action", "x", "--resource", "r", "--modes", "no-such-mode", "--rbac", "allow"], { store, now: NOW });
  assert.equal(bad.code, 1);
  assert.equal(bad.err[0].error.code, "GOVERNANCE_MODE_UNKNOWN");

  const deny = await run(["decide", "--action", "release.apply", "--resource", "service:facet@production", "--modes", "production-release-approval", "--rbac", "deny"], { store, now: NOW });
  assert.equal(deny.out[0].decision, "deny");
  assert.equal(deny.out[0].reason, "rbac_deny");
});
