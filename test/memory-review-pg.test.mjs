// Real PG + HTTP + CLI tests for memory review decisions (keep/pin/unpin/expire):
// · pin protects active memories from automatic expiry while contradictions still
//   surface as pinned_contradicted review
// · keep refreshes reviewedAt without inflating used/success; unpin removes protection
// · expire writes status=expired + review:manual without deleting the row
// · every decision is append-only audited in harness_memory_reviews and tenant-isolated
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerHarnessRoutes } from "../facet/harness-routes.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 26, 18, 0, 0);

function stamp() {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

function runSpec(args, env = {}) {
  const res = spawnSync(process.execPath, [FACET_CLI, "spec", ...args], {
    cwd: ROOT,
    env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1", ...env },
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(res.status, 0, `facet spec ${args.join(" ")}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  const line = String(res.stdout ?? "").trim().split("\n").filter(Boolean).pop();
  return JSON.parse(line);
}

async function startApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const resolveUser = (req) => {
    if (!req.headers["x-test-user"]) return null;
    return { email: req.headers["x-test-user"], tenantId: String(req.headers["x-test-tenant"] || "default") };
  };
  registerHarnessRoutes(app, {
    resolveUser,
    env: { ...process.env, FACET_WORKSPACE_ROOT: ROOT },
    contractRoot: ROOT,
    now: () => Date.now(),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test("memory review PG store: keep/pin/unpin/expire transitions, pin protection, audit and isolation", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memreview-${tag}`;
  const otherTenant = `memreview-other-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:review-${tag}`;
  let clock = T0;
  const store = createHarnessLayerStore({ env: process.env, now: () => clock });
  try {
    await store.ensureSchema();
    const seed = async (subject, targetTenant = tenantId) => {
      const out = await store.writeMemoryCandidate({
        tenantId: targetTenant,
        projectId,
        scope,
        kind: "decision",
        subject,
        title: `Title ${subject}`,
        body: `Body for ${subject} - review lifecycle smoke.`,
        confidence: 0.8,
        evidenceRefs: [`seed:${subject}`],
        tags: ["review"],
      }, { autoAccept: true, actor: "test", nowMs: clock });
      return out.entry;
    };
    const eKeep = await seed("keep-me");
    const ePin = await seed("pin-me");
    const eUnpin = await seed("unpin-me");
    const eExpire = await seed("manual-expire");
    const eOther = await seed("other-tenant", otherTenant);

    // At day 100, all four unpinned never-used entries would expire under maintenance.
    clock = T0 + 100 * DAY;
    const before = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: clock });
    assert.equal(before.summary.expire, 4);

    // keep: refresh reviewed_at only; used/success stay untouched.
    const kept = await store.reviewMemoryEntry({
      entryId: eKeep.entryId, decision: "keep", tenantId, actor: "reviewer-a", note: "verified still relevant", nowMs: clock + 1000,
    });
    assert.equal(kept.schema, "memory-review/1");
    assert.equal(kept.decision, "keep");
    assert.equal(kept.entry.status, "active");
    assert.equal(kept.entry.pinned, false);
    assert.equal(kept.entry.reviewedAt, clock + 1000);
    assert.equal(kept.entry.reviewedBy, "reviewer-a");
    assert.equal(kept.entry.reviewNote, "verified still relevant");
    assert.equal(kept.entry.usedCount, 0);
    assert.equal(kept.entry.successCount, 0);
    assert.equal(kept.duplicate, false);
    const keptDup = await store.reviewMemoryEntry({
      entryId: eKeep.entryId, decision: "keep", tenantId, actor: "reviewer-a", note: "verified still relevant", nowMs: clock + 1000,
    });
    assert.equal(keptDup.duplicate, true);
    assert.equal((await store.listMemoryReviews({ tenantId, entryId: eKeep.entryId })).length, 1);

    // pin protects ePin; pin then unpin removes protection from eUnpin.
    const pinned = await store.reviewMemoryEntry({ entryId: ePin.entryId, decision: "pin", tenantId, actor: "reviewer-b", note: "evergreen rule", nowMs: clock + 2000 });
    assert.equal(pinned.pinnedBefore, false);
    assert.equal(pinned.pinnedAfter, true);
    assert.equal(pinned.entry.pinned, true);
    assert.equal(pinned.entry.pinnedAt, clock + 2000);
    assert.equal(pinned.entry.pinnedBy, "reviewer-b");
    assert.equal(pinned.entry.reviewedAt, clock + 2000);

    const pinTemp = await store.reviewMemoryEntry({ entryId: eUnpin.entryId, decision: "pin", tenantId, actor: "reviewer-b", nowMs: clock + 3000 });
    assert.equal(pinTemp.entry.pinned, true);
    const unpinned = await store.reviewMemoryEntry({ entryId: eUnpin.entryId, decision: "unpin", tenantId, actor: "reviewer-b", note: "not evergreen anymore", nowMs: clock + 4000 });
    assert.equal(unpinned.pinnedBefore, true);
    assert.equal(unpinned.pinnedAfter, false);
    assert.equal(unpinned.entry.pinned, false);
    assert.equal(unpinned.entry.pinnedAt, null);
    assert.equal(unpinned.entry.pinnedBy, null);
    assert.equal(unpinned.entry.reviewedAt, clock + 4000);

    // explicit manual expire: never deletes the row; expired entries cannot be reviewed again.
    const expired = await store.reviewMemoryEntry({ entryId: eExpire.entryId, decision: "expire", tenantId, actor: "reviewer-c", note: "replaced by new policy", nowMs: clock + 5000 });
    assert.equal(expired.toStatus, "expired");
    assert.equal(expired.expireReason, "review:manual");
    assert.equal(expired.entry.status, "expired");
    assert.equal(expired.entry.expiredAt, clock + 5000);
    assert.equal(expired.entry.expireReason, "review:manual");
    assert.equal(expired.entry.reviewNote, "replaced by new policy");
    await assert.rejects(
      () => store.reviewMemoryEntry({ entryId: eExpire.entryId, decision: "keep", tenantId, nowMs: clock + 5001 }),
      (e) => e.code === "MEMORY_REVIEW_ENTRY_NOT_ACTIVE",
    );

    // Cross-tenant review must not find or mutate another tenant's entry.
    await assert.rejects(
      () => store.reviewMemoryEntry({ entryId: eOther.entryId, decision: "pin", tenantId, nowMs: clock + 5002 }),
      (e) => e.code === "MEMORY_ENTRY_NOT_FOUND",
    );
    assert.equal((await store.getMemoryEntry(eOther.entryId)).pinned, false);
    assert.equal((await store.listMemoryReviews({ tenantId: otherTenant })).length, 0);

    // Contradictions on a pinned entry escalate as review instead of automatic expiry.
    clock = clock + 6000;
    await store.recordMemoryFeedback({ entryId: ePin.entryId, outcome: "contradicted", evidenceRef: "ev:pin-c1" });
    clock = clock + 1;
    await store.recordMemoryFeedback({ entryId: ePin.entryId, outcome: "contradicted", evidenceRef: "ev:pin-c2" });

    // One day after review: eKeep/eUnpin are temporarily protected by recent activity; ePin is pinned but contradicted.
    const nextDay = clock + DAY;
    const plan1 = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: nextDay });
    const byId1 = Object.fromEntries(plan1.actions.map((a) => [a.entryId, a]));
    assert.equal(plan1.summary.active, 3);
    assert.equal(plan1.summary.pinned, 1);
    assert.equal(plan1.summary.expired, 1);
    assert.equal(plan1.summary.expire, 0);
    assert.equal(plan1.summary.review, 1);
    assert.equal(plan1.summary.keep, 2);
    assert.equal(byId1[ePin.entryId].action, "review");
    assert.equal(byId1[ePin.entryId].reason, "pinned_contradicted");
    assert.equal(byId1[ePin.entryId].pinned, true);
    assert.equal(byId1[eKeep.entryId], undefined);
    assert.equal(byId1[eUnpin.entryId], undefined);
    const apply1 = await store.runMemoryMaintenance({ tenantId, projectId, scope, apply: true, actor: "reviewer", nowMs: nextDay });
    assert.equal(apply1.applied, 0);
    assert.equal((await store.getMemoryEntry(ePin.entryId)).status, "active");

    // 91 days of idle after review/unpin: keep no longer defers; unpin loses protection; pin stays active.
    const later = nextDay + 91 * DAY;
    const plan2 = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: later });
    const byId2 = Object.fromEntries(plan2.actions.map((a) => [a.entryId, a]));
    assert.equal(plan2.summary.pinned, 1);
    assert.equal(plan2.summary.expire, 2);
    assert.equal(plan2.summary.review, 1);
    assert.equal(byId2[eKeep.entryId].action, "expire");
    assert.equal(byId2[eKeep.entryId].reason, "never_reused_stale");
    assert.equal(byId2[eUnpin.entryId].action, "expire");
    assert.equal(byId2[eUnpin.entryId].reason, "never_reused_stale");
    assert.equal(byId2[ePin.entryId].action, "review");
    assert.equal(byId2[ePin.entryId].reason, "pinned_contradicted");
    const apply2 = await store.runMemoryMaintenance({ tenantId, projectId, scope, apply: true, actor: "reviewer", nowMs: later });
    assert.deepEqual(apply2.expiredEntryIds.sort(), [eKeep.entryId, eUnpin.entryId].sort());
    assert.equal(apply2.applied, 2);
    assert.equal((await store.getMemoryEntry(ePin.entryId)).status, "active");
    assert.equal((await store.getMemoryEntry(ePin.entryId)).pinned, true);

    // Context pack: only the pinned active entry remains for this scope, pinned first and flagged.
    const pack = await store.memoryContextPack({ tenantId, projectId, scope, harness: "doubao-acp", role: "architect" });
    assert.deepEqual(pack.citations.map((c) => c.entryId), [ePin.entryId]);
    assert.equal(pack.citations[0].pinned, true);

    // Append-only audit: newest first, filterable by entry/decision; other tenants see none.
    const reviews = await store.listMemoryReviews({ tenantId, projectId, limit: 20 });
    assert.equal(reviews.length, 5);
    assert.deepEqual(reviews.map((r) => r.decision), ["expire", "unpin", "pin", "pin", "keep"]);
    assert.equal(reviews[0].note, "replaced by new policy");
    assert.equal(reviews[0].fromStatus, "active");
    assert.equal(reviews[0].toStatus, "expired");
    const pins = await store.listMemoryReviews({ tenantId, decision: "pin" });
    assert.equal(pins.length, 2);
    assert.equal((await store.listMemoryReviews({ tenantId, entryId: eKeep.entryId })).length, 1);
    assert.equal((await store.listMemoryReviews({ tenantId: otherTenant })).length, 0);
  } finally {
    await store.close();
  }
});

test("memory review HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memreviewapi-${tag}`;
  const otherTenant = `memreviewapi-other-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:review-api-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "mem-review-test@local", "x-test-tenant": tenantId };
  const otherHeaders = { "content-type": "application/json", "x-test-user": "mem-review-other@local", "x-test-tenant": otherTenant };
  try {
    // Auth is required for both read and write review faces.
    assert.equal((await fetch(`${app.base}/api/harness/memory/reviews`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/reviews`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ entryId: "me:x", decision: "keep" }) })).status, 401);

    const createActive = async (subject, targetHeaders = headers) => {
      const res = await fetch(`${app.base}/api/harness/memory/candidates`, {
        method: "POST",
        headers: targetHeaders,
        body: JSON.stringify({
          projectId, scope, autoAccept: true, kind: "decision", subject,
          title: `HTTP ${subject}`, body: `Body for ${subject} used by review API tests.`,
          confidence: 0.8, evidenceRefs: [`manual:${subject}`],
        }),
      });
      assert.equal(res.status, 201);
      return (await res.json()).entry;
    };
    const postReview = async (body, targetHeaders = headers) => {
      const res = await fetch(`${app.base}/api/harness/memory/reviews`, { method: "POST", headers: targetHeaders, body: JSON.stringify(body) });
      const json = await res.json();
      return { status: res.status, json };
    };

    const ePin = await createActive("pin-http");
    const eKeep = await createActive("keep-http");
    const eExpire = await createActive("expire-http");
    const eOther = await createActive("other-http", otherHeaders);

    // Pin, keep and expire via HTTP.
    const pinRes = await postReview({ projectId, scope, entryId: ePin.entryId, decision: "pin", note: "evergreen decision" });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.json.ok, true);
    assert.equal(pinRes.json.decision, "pin");
    assert.equal(pinRes.json.entry.pinned, true);
    assert.equal(pinRes.json.entry.pinnedBy, "mem-review-test@local");
    assert.equal(pinRes.json.entry.reviewedBy, "mem-review-test@local");

    const keepRes = await postReview({ projectId, scope, entryId: eKeep.entryId, decision: "keep", note: "still useful" });
    assert.equal(keepRes.status, 200);
    assert.equal(keepRes.json.entry.pinned, false);
    assert.equal(keepRes.json.entry.reviewedAt > 0, true);
    assert.equal(keepRes.json.entry.usedCount, 0);

    const expireRes = await postReview({ projectId, scope, entryId: eExpire.entryId, decision: "expire", note: "manual removal" });
    assert.equal(expireRes.status, 200);
    assert.equal(expireRes.json.entry.status, "expired");
    assert.equal(expireRes.json.entry.expireReason, "review:manual");
    const activeAfter = await (await fetch(`${app.base}/api/harness/memory/entries?projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.deepEqual(activeAfter.entries.map((e) => e.subject).sort(), ["keep-http", "pin-http"]);

    // Invalid decisions 400; cross-tenant entry is invisible (404).
    const invalid = await postReview({ entryId: ePin.entryId, decision: "delete" });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, "MEMORY_REVIEW_DECISION_INVALID");
    const cross = await postReview({ entryId: eOther.entryId, decision: "keep" });
    assert.equal(cross.status, 404);
    assert.equal(cross.json.error, "MEMORY_ENTRY_NOT_FOUND");

    // Contradict the pinned entry: maintenance plans it as pinned_contradicted review, not expire.
    for (const n of [1, 2]) {
      const fb = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(ePin.entryId)}/feedback`, {
        method: "POST", headers, body: JSON.stringify({ tenantId, outcome: "contradicted", evidenceRef: `manual:contradiction-${n}` }),
      });
      assert.equal(fb.status, 200);
    }
    const reviewsGet = await (await fetch(`${app.base}/api/harness/memory/reviews?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(reviewsGet.ok, true);
    assert.equal(reviewsGet.pinned, 1);
    assert.equal(reviewsGet.reviews.length, 3);
    assert.deepEqual(reviewsGet.reviews.map((r) => r.decision), ["expire", "keep", "pin"]);
    const onlyPins = await (await fetch(`${app.base}/api/harness/memory/reviews?tenantId=${tenantId}&decision=pin`, { headers })).json();
    assert.equal(onlyPins.reviews.length, 1);

    let overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.memory.reviews.schema, "memory-review/1");
    assert.equal(overview.memory.reviews.pinned, 1);
    assert.equal(overview.memory.reviews.total, 3);
    assert.equal(overview.memory.reviews.recent.length, 3);
    assert.equal(overview.memory.reviews.lastReview.decision, "expire");
    const planned = overview.memory.maintenance.plan.actions.find((a) => a.entryId === ePin.entryId);
    assert.ok(planned, "pinned contradicted entry must appear in maintenance review plan");
    assert.equal(planned.action, "review");
    assert.equal(planned.reason, "pinned_contradicted");
    assert.equal(planned.pinned, true);
    assert.equal(overview.memory.maintenance.plan.summary.pinned, 1);

    // CLI keep + pin + reviews + expire.
    const eCli = await createActive("cli-review");
    const cliKeep = runSpec(["memory", "review", "--tenant", tenantId, "--entry", eCli.entryId, "--decision", "keep", "--note", "cli keep note", "--actor", "cli-reviewer"]);
    assert.equal(cliKeep.ok, true);
    assert.equal(cliKeep.decision, "keep");
    assert.equal(cliKeep.entry.reviewedBy, "cli-reviewer");
    assert.equal(cliKeep.entry.reviewNote, "cli keep note");
    assert.equal(cliKeep.entry.pinned, false);
    const cliPin = runSpec(["memory", "review", "--tenant", tenantId, "--entry", eCli.entryId, "--decision", "pin", "--actor", "cli-reviewer"]);
    assert.equal(cliPin.ok, true);
    assert.equal(cliPin.entry.pinned, true);
    assert.equal(cliPin.pinnedAfter, true);
    const cliReviews = runSpec(["memory", "reviews", "--tenant", tenantId, "--project", projectId, "--limit", "20"]);
    assert.equal(cliReviews.ok, true);
    assert.equal(cliReviews.pinned, 2);
    assert.equal(cliReviews.reviews.length, 5);
    const cliPins = runSpec(["memory", "reviews", "--tenant", tenantId, "--decision", "pin"]);
    assert.equal(cliPins.reviews.length, 2);
    const cliExpire = runSpec(["memory", "review", "--tenant", tenantId, "--entry", eCli.entryId, "--decision", "expire", "--note", "cli manual expire", "--actor", "cli-reviewer"]);
    assert.equal(cliExpire.toStatus, "expired");
    assert.equal(cliExpire.entry.expireReason, "review:manual");
    const cliAllEntries = runSpec(["memory", "entries", "--tenant", tenantId, "--project", projectId, "--scope", scope, "--status", "all", "--limit", "20"]);
    assert.equal(cliAllEntries.entries.find((e) => e.entryId === eCli.entryId).status, "expired");
    assert.equal(cliAllEntries.entries.find((e) => e.entryId === eCli.entryId).reviewedBy, "cli-reviewer");

    overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.memory.reviews.pinned, 1);
    assert.equal(overview.memory.reviews.total, 6);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});