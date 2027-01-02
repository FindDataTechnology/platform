// PostgreSQL integration test: Action Governance approval loop over the real
// collab-attention queue (request -> human approve -> govern decide -> consume).
// Run: TIDE_ALLOW_PG_IN_TESTS=1 node --test test/action-governance-pg.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createCollabAttentionStore } from "../lib/collab-attention-store.js";
import {
  evaluateActionGovernance,
  BUILTIN_GOVERNANCE_MODES,
} from "../lib/action-governance.js";
import {
  attentionItemToApproval,
  consumeActionApproval,
  createActionApprovalItem,
} from "../lib/action-governance-approval.js";
import { decideAttentionItem } from "../lib/collab-attention-actions.js";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_NARRATIVE_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_action_gov_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    admin = null;
    testUrl = withDatabase(baseUrl, dbName);
  } catch (err) {
    pgAvailable = false;
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[action-governance-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

test.after(async () => {
  if (testUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

const NOW = 1_800_100_000_000;
const MODE = BUILTIN_GOVERNANCE_MODES.find((m) => m.id === "production-release-approval");

test("action_approval queue loop with PG store", { skip: !pgAvailable }, async () => {
  const store = createCollabAttentionStore({ url: testUrl });
  try {
    const params = { service: "facet", sha: "deadbeef" };
    const request = {
      action: "release.apply",
      ability: "release",
      resource: "service:facet@production",
      effect: "reversible",
      params,
      rbac: true,
      modes: [MODE],
      now: NOW,
    };
    const decision = evaluateActionGovernance(request);
    assert.equal(decision.decision, "require_approval");

    const created = await createActionApprovalItem({
      store,
      decision,
      request,
      requester: "agent:release-bot",
      owner: "owner@local",
      now: NOW,
    });
    assert.equal(created.created, true);
    const itemId = created.item.itemId;

    const listed = await store.listItems({ status: "pending", kind: "action_approval", limit: 10 });
    assert.ok(listed.some((it) => it.itemId === itemId));

    // Agent (even the requester/owner) cannot approve.
    await assert.rejects(
      () => decideAttentionItem({
        store,
        itemId,
        action: "approve",
        actor: "agent:release-bot",
        collaborationOwners: ["owner@local"],
        policies: [],
        now: NOW + 1000,
      }),
      (err) => err.code === "COLLAB_ATTENTION_FORBIDDEN",
    );

    const decided = await decideAttentionItem({
      store,
      itemId,
      action: "approve",
      actor: "user:owner@local",
      collaborationOwners: ["owner@local"],
      policies: [],
      now: NOW + 2000,
    });
    assert.equal(decided.item.status, "approved");
    assert.equal(decided.item.decisionActor, "user:owner@local");

    const approval = attentionItemToApproval(await store.getItem(itemId));
    assert.equal(approval.approverKind, "user");
    const allowed = evaluateActionGovernance({ ...request, now: NOW + 3000, approvals: [approval] });
    assert.equal(allowed.decision, "allow");
    assert.equal(allowed.reason, "approval_satisfied");

    const direct = await evaluateActionGovernance({
      ...request,
      now: NOW + 3000,
      approvals: [attentionItemToApproval(await store.getItem(itemId))],
      modes: [MODE],
    });
    assert.equal(direct.decision, "allow");

    const consumed = await consumeActionApproval({
      store,
      itemId,
      receipt: "deploy-receipt-1",
      actor: "agent:release-bot",
      now: NOW + 4000,
    });
    assert.equal(consumed.item.metadata.consumptionReceipt, "deploy-receipt-1");
    assert.equal(consumed.item.metadata.consumedAt, NOW + 4000);

    const afterConsume = evaluateActionGovernance({
      ...request,
      now: NOW + 5000,
      approvals: [attentionItemToApproval(await store.getItem(itemId))],
    });
    assert.equal(afterConsume.decision, "require_approval");
    assert.equal(afterConsume.approvalIssues[0].reason, "approval_consumed");

    // Consumption survives a fresh store (persisted in JSONB metadata).
    const store2 = createCollabAttentionStore({ url: testUrl });
    try {
      const reloaded = await store2.getItem(itemId);
      assert.equal(reloaded.metadata.consumedAt, NOW + 4000);
      assert.equal(reloaded.status, "approved");
    } finally {
      await store2.close();
    }
  } finally {
    await store.close();
  }
});
