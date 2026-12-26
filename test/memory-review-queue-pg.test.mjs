// Real PG + HTTP + CLI tests for memory review queue & batch governance:
// · queue ranks unresolved maintenance actions and enriches last review
// · batch dry-run plans without writes; explicit apply is transactional,
//   append-only audited (harness_memory_reviews.batch_id) and recorded in
//   harness_memory_review_batches
// · one invalid/missing/cross-tenant item rejects the whole batch fail-closed
// · HTTP / review-queue, / review-batches, overview, CLI review-queue / review-batch
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerHarnessRoutes } from "../facet/harness-routes.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";
import { buildMemoryReviewQueue } from "../lib/memory-review-queue.js";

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

test("memory review queue + batch PG store: ranking, dry-run/apply, fail-closed atomicity and audit", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memrq-${tag}`;
  const otherTenant = `memrq-other-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:rq-${tag}`;
  let clock = T0;
  const store = createHarnessLayerStore({ env: process.env, now: () => clock });
  try {
    await store.ensureSchema();
    const seed = async (subject, targetTenant = tenantId, confidence = 0.8) => {
      const out = await store.writeMemoryCandidate({
        tenantId: targetTenant,
        projectId,
        scope,
        kind: "decision",
        subject,
        title: `Title ${subject}`,
        body: `Body for ${subject} - review queue store smoke.`,
        confidence,
        evidenceRefs: [`seed:${subject}:${tag}`],
        tags: ["review-queue"],
      }, { autoAccept: true, actor: "test", nowMs: clock });
      return out.entry;
    };

    const eExpireA = await seed("expire-a");
    const eKeep = await seed("keep-b");
    const ePin = await seed("pin-c");
    const eExpired = await seed("expired-d");
    const eOther = await seed("other-tenant", otherTenant);
    await store.reviewMemoryEntry({ entryId: ePin.entryId, decision: "pin", tenantId, actor: "alice", note: "evergreen", nowMs: clock + 10 });
    await store.recordMemoryFeedback({ entryId: ePin.entryId, outcome: "contradicted", evidenceRef: "ev:c1" });
    await store.recordMemoryFeedback({ entryId: ePin.entryId, outcome: "contradicted", evidenceRef: "ev:c2" });
    await store.reviewMemoryEntry({ entryId: eExpired.entryId, decision: "expire", tenantId, actor: "alice", note: "manual", nowMs: clock + 20 });

    // At day 100 unpinned never-used active entries would expire; pinned contradicted is review.
    clock = T0 + 100 * DAY;
    const plan = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: clock });
    const reviews = await store.listMemoryReviews({ tenantId, limit: 500 });
    const queue = buildMemoryReviewQueue({ actions: plan.actions, reviews, now: clock });
    assert.equal(queue.summary.total, 3);
    assert.equal(queue.summary.highPriority, 3);
    assert.equal(queue.summary.pinned, 1);
    assert.equal(queue.summary.byAction.review, 1);
    assert.equal(queue.summary.byAction.expire, 2);
    assert.equal(queue.items[0].action, "expire");
    const pinQueueItem = queue.items.find((i) => i.entryId === ePin.entryId);
    assert.equal(pinQueueItem.reason, "pinned_contradicted");
    assert.equal(pinQueueItem.priority, "high");
    assert.equal(pinQueueItem.recommendedDecision, "expire");
    assert.equal(pinQueueItem.lastReviewDecision, "pin");
    assert.equal(pinQueueItem.lastReviewActor, "alice");
    assert.equal(queue.items.some((i) => i.entryId === eOther.entryId || i.entryId === eExpired.entryId), false);

    // Dry-run batch: plans all three edits, writes batch record only.
    const items = [
      { entryId: eExpireA.entryId, decision: "expire", note: "stale" },
      { entryId: eKeep.entryId, decision: "keep", note: "still relevant" },
      { entryId: ePin.entryId, decision: "unpin", note: "drop pin before expiry" },
    ];
    const dryAt = clock + 1000;
    const dry = await store.runMemoryReviewBatch({ tenantId, projectId, items, actor: "reviewer", note: "bulk dry", apply: false, nowMs: dryAt });
    assert.equal(dry.schema, "memory-review-batch/1");
    assert.equal(dry.apply, false);
    assert.equal(dry.duplicate, false);
    assert.equal(dry.summary.planned, 3);
    assert.equal(dry.summary.applied, 0);
    assert.deepEqual(dry.summary.byDecision, { expire: 1, keep: 1, unpin: 1 });
    assert.equal(dry.items.every((i) => i.applied === false), true);
    assert.equal(dry.reviewIds.length, 0);
    assert.equal((await store.getMemoryEntry(eExpireA.entryId)).status, "active");
    assert.equal((await store.getMemoryEntry(eKeep.entryId)).reviewedAt, null);
    assert.equal((await store.getMemoryEntry(ePin.entryId)).pinned, true);
    assert.equal((await store.listMemoryReviews({ tenantId, batchId: dry.batchId })).length, 0);
    const dryReplay = await store.runMemoryReviewBatch({ tenantId, projectId, items, actor: "reviewer", note: "bulk dry", apply: false, nowMs: dryAt });
    assert.equal(dryReplay.duplicate, true);
    assert.equal(dryReplay.batchId, dry.batchId);

    // Fail-closed: one invalid/missing/cross-tenant/non-active item rejects the whole batch.
    const beforeInvalid = (await store.listMemoryReviewBatches({ tenantId })).length;
    await assert.rejects(
      () => store.runMemoryReviewBatch({ tenantId, projectId, items: [{ entryId: eExpireA.entryId, decision: "expire" }, { entryId: "me:missing", decision: "keep" }], apply: true, nowMs: clock + 2000 }),
      (err) => err.code === "MEMORY_ENTRY_NOT_FOUND",
    );
    await assert.rejects(
      () => store.runMemoryReviewBatch({ tenantId, projectId, items: [{ entryId: eExpireA.entryId, decision: "expire" }, { entryId: eOther.entryId, decision: "keep" }], apply: true, nowMs: clock + 2000 }),
      (err) => err.code === "MEMORY_ENTRY_NOT_FOUND",
    );
    await assert.rejects(
      () => store.runMemoryReviewBatch({ tenantId, projectId, items: [{ entryId: eExpired.entryId, decision: "keep" }], apply: true, nowMs: clock + 2000 }),
      (err) => err.code === "MEMORY_REVIEW_ENTRY_NOT_ACTIVE",
    );
    await assert.rejects(
      () => store.runMemoryReviewBatch({ tenantId, projectId, items: [{ entryId: eExpireA.entryId, decision: "keep" }, { entryId: eExpireA.entryId, decision: "expire" }], apply: true, nowMs: clock + 2000 }),
      (err) => err.code === "MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY",
    );
    assert.equal((await store.getMemoryEntry(eExpireA.entryId)).status, "active");
    assert.equal((await store.listMemoryReviewBatches({ tenantId })).length, beforeInvalid);

    // Explicit apply: transactional updates + append-only review rows with batchId.
    const applyAt = clock + 5000;
    const applied = await store.runMemoryReviewBatch({ tenantId, projectId, items, actor: "reviewer", note: "bulk apply", apply: true, nowMs: applyAt });
    assert.equal(applied.apply, true);
    assert.equal(applied.summary.applied, 3);
    assert.equal(applied.reviewIds.length, 3);
    assert.equal(applied.items.every((i) => i.applied === true && i.duplicate === false), true);
    const expired = await store.getMemoryEntry(eExpireA.entryId);
    assert.equal(expired.status, "expired");
    assert.equal(expired.expireReason, "review:manual");
    assert.equal(expired.expiredAt, applyAt);
    const kept = await store.getMemoryEntry(eKeep.entryId);
    assert.equal(kept.status, "active");
    assert.equal(kept.reviewedAt, applyAt);
    assert.equal(kept.reviewedBy, "reviewer");
    assert.equal(kept.reviewNote, "still relevant");
    assert.equal(kept.usedCount, 0);
    assert.equal(kept.successCount, 0);
    const unpinned = await store.getMemoryEntry(ePin.entryId);
    assert.equal(unpinned.pinned, false);
    assert.equal(unpinned.pinnedAt, null);
    assert.equal(unpinned.reviewedAt, applyAt);
    const batchReviews = await store.listMemoryReviews({ tenantId, batchId: applied.batchId });
    assert.equal(batchReviews.length, 3);
    assert.equal(batchReviews.every((r) => r.batchId === applied.batchId && r.actor === "reviewer"), true);
    assert.deepEqual(new Set(batchReviews.map((r) => r.decision)), new Set(["expire", "keep", "unpin"]));
    const replayApply = await store.runMemoryReviewBatch({ tenantId, projectId, items, actor: "reviewer", note: "bulk apply", apply: true, nowMs: applyAt });
    assert.equal(replayApply.duplicate, true);
    assert.equal((await store.listMemoryReviews({ tenantId, batchId: applied.batchId })).length, 3);
    const batches = await store.listMemoryReviewBatches({ tenantId, projectId, apply: true });
    assert.equal(batches.length, 1);
    assert.equal(batches[0].batchId, applied.batchId);
    assert.equal((await store.getMemoryReviewBatch(applied.batchId, { tenantId }))?.batchId, applied.batchId);
    assert.equal(await store.getMemoryReviewBatch(applied.batchId, { tenantId: otherTenant }), null);
    assert.equal((await store.listMemoryReviewBatches({ tenantId: otherTenant })).length, 0);
    await assert.rejects(
      () => store.runMemoryReviewBatch({ tenantId: otherTenant, projectId, items: [{ entryId: eOther.entryId, decision: "keep" }], apply: true, nowMs: applyAt, batchId: applied.batchId }),
      (err) => err.code === "MEMORY_REVIEW_BATCH_CONFLICT",
    );

    // After apply: expired entry exits context pack; unpinned contradicted entry becomes expire candidate.
    const pack = await store.memoryContextPack({ tenantId, projectId, scope, harness: "doubao-acp", role: "architect" });
    assert.equal(pack.citations.some((c) => c.entryId === eExpireA.entryId), false);
    const planAfter = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: clock });
    const pinAction = planAfter.actions.find((a) => a.entryId === ePin.entryId);
    assert.equal(pinAction?.action, "expire");
    assert.equal(pinAction?.reason, "contradicted_dominant");
  } finally {
    await store.close();
  }
});

test("memory review queue + batch HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memrqapi-${tag}`;
  const otherTenant = `memrqapi-other-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:rq-api-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "rq-test@local", "x-test-tenant": tenantId };
  const otherHeaders = { "content-type": "application/json", "x-test-user": "rq-other@local", "x-test-tenant": otherTenant };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-rq-api-"));
  try {
    // Auth required for read/write batch faces.
    assert.equal((await fetch(`${app.base}/api/harness/memory/review-queue`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/review-batches`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/review-batches`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: [] }) })).status, 401);

    const create = async (subject, { confidence = 0.8, targetHeaders = headers } = {}) => {
      const res = await fetch(`${app.base}/api/harness/memory/candidates`, {
        method: "POST",
        headers: targetHeaders,
        body: JSON.stringify({
          projectId, scope, autoAccept: true, kind: "decision", subject,
          title: `HTTP ${subject}`, body: `Body for ${subject} used by review queue tests.`,
          confidence, evidenceRefs: [`manual:${subject}`],
        }),
      });
      assert.equal(res.status, 201);
      return (await res.json()).entry;
    };
    const feedback = async (entryId, evidenceRef) => {
      const res = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(entryId)}/feedback`, {
        method: "POST", headers, body: JSON.stringify({ outcome: "contradicted", evidenceRef }),
      });
      assert.equal(res.status, 200);
    };
    const postReview = async (body) => {
      const res = await fetch(`${app.base}/api/harness/memory/reviews`, { method: "POST", headers, body: JSON.stringify({ projectId, scope, ...body }) });
      return { status: res.status, json: await res.json() };
    };
    const postBatch = async (body, targetHeaders = headers) => {
      const res = await fetch(`${app.base}/api/harness/memory/review-batches`, { method: "POST", headers: targetHeaders, body: JSON.stringify(body) });
      return { status: res.status, json: await res.json() };
    };

    const eExpireA = await create("api-expire-a");
    await feedback(eExpireA.entryId, "ev:a1");
    await feedback(eExpireA.entryId, "ev:a2");
    const ePin = await create("api-pin-b");
    assert.equal((await postReview({ entryId: ePin.entryId, decision: "pin", note: "evergreen" })).status, 200);
    await feedback(ePin.entryId, "ev:b1");
    await feedback(ePin.entryId, "ev:b2");
    const eLow = await create("api-low-c", { confidence: 0.1 });
    const eOther = await create("api-other-d", { targetHeaders: otherHeaders });
    await feedback(eOther.entryId, "ev:d1"); // other tenant isolation check below uses other headers

    const queueRes = await fetch(`${app.base}/api/harness/memory/review-queue?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers });
    assert.equal(queueRes.status, 200);
    const queueJson = await queueRes.json();
    assert.equal(queueJson.ok, true);
    assert.equal(queueJson.queue.schema, "memory-review-queue/1");
    assert.equal(queueJson.queue.summary.total, 3);
    assert.equal(queueJson.queue.summary.highPriority, 2);
    assert.equal(queueJson.queue.summary.pinned, 1);
    assert.equal(queueJson.queue.items.length, 3);
    const pinQueueItem = queueJson.queue.items.find((i) => i.entryId === ePin.entryId);
    assert.equal(pinQueueItem.reason, "pinned_contradicted");
    assert.equal(pinQueueItem.priority, "high");
    assert.equal(pinQueueItem.lastReviewDecision, "pin");
    const low = queueJson.queue.items.find((i) => i.entryId === eLow.entryId);
    assert.equal(low.priority, "normal");
    assert.equal(low.reason, "low_confidence");
    assert.equal(low.recommendedDecision, "expire");
    assert.equal(queueJson.queue.items.some((i) => i.entryId === eOther.entryId), false);
    const highOnly = await (await fetch(`${app.base}/api/harness/memory/review-queue?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(scope)}&priority=high&limit=1`, { headers })).json();
    assert.equal(highOnly.queue.filteredTotal, 2);
    assert.equal(highOnly.queue.items.length, 1);
    const expireOnly = await (await fetch(`${app.base}/api/harness/memory/review-queue?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(scope)}&action=expire`, { headers })).json();
    assert.equal(expireOnly.queue.items.length, 1);
    assert.equal(expireOnly.queue.items[0].entryId, eExpireA.entryId);

    // Invalid batch inputs.
    const emptyBatch = await postBatch({ projectId, scope, items: [] });
    assert.equal(emptyBatch.status, 400);
    assert.equal(emptyBatch.json.error, "MEMORY_REVIEW_BATCH_ITEMS_REQUIRED");
    const dupBatch = await postBatch({ projectId, scope, items: [{ entryId: eExpireA.entryId, decision: "keep" }, { entryId: eExpireA.entryId, decision: "expire" }] });
    assert.equal(dupBatch.status, 400);
    assert.equal(dupBatch.json.error, "MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY");
    const invalidDecision = await postBatch({ projectId, scope, items: [{ entryId: eExpireA.entryId, decision: "destroy" }] });
    assert.equal(invalidDecision.status, 400);
    assert.equal(invalidDecision.json.error, "MEMORY_REVIEW_DECISION_INVALID");
    const crossTenantBatch = await postBatch({ projectId, scope, items: [{ entryId: eExpireA.entryId, decision: "expire" }] }, otherHeaders);
    assert.equal(crossTenantBatch.status, 404);
    assert.equal(crossTenantBatch.json.error, "MEMORY_ENTRY_NOT_FOUND");

    // Dry-run batch leaves queue intact; apply consumes the queue.
    const batchItems = [
      { entryId: eExpireA.entryId, decision: "expire", note: "api expire" },
      { entryId: ePin.entryId, decision: "unpin", note: "api unpin" },
      { entryId: eLow.entryId, decision: "keep", note: "api keep" },
    ];
    const dry = await postBatch({ projectId, scope, items: batchItems, note: "api dry-run", actor: "api-reviewer" });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.apply, false);
    assert.equal(dry.json.summary.planned, 3);
    assert.equal(dry.json.summary.applied, 0);
    assert.equal(dry.json.items.every((i) => i.applied === false), true);
    const queueAfterDry = await (await fetch(`${app.base}/api/harness/memory/review-queue?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.equal(queueAfterDry.queue.summary.total, 3);

    const applied = await postBatch({ projectId, scope, items: batchItems, note: "api apply", actor: "api-reviewer", apply: true });
    assert.equal(applied.status, 200);
    assert.equal(applied.json.apply, true);
    assert.equal(applied.json.summary.applied, 3);
    assert.equal(applied.json.reviewIds.length, 3);
    const batchId = applied.json.batchId;
    assert.equal(batchId.startsWith("mrb:"), true);

    const entriesRes = await (await fetch(`${app.base}/api/harness/memory/entries?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(scope)}&status=all&limit=50`, { headers })).json();
    const byId = Object.fromEntries(entriesRes.entries.map((e) => [e.entryId, e]));
    assert.equal(byId[eExpireA.entryId].status, "expired");
    assert.equal(byId[eExpireA.entryId].expireReason, "review:manual");
    assert.equal(byId[ePin.entryId].pinned, false);
    assert.equal(byId[eLow.entryId].reviewedAt > 0, true);
    assert.equal(byId[eLow.entryId].reviewedBy, "rq-test@local");

    const reviewRes = await (await fetch(`${app.base}/api/harness/memory/reviews?tenantId=${tenantId}&entryId=${eLow.entryId}`, { headers })).json();
    assert.equal(reviewRes.reviews.length, 1);
    assert.equal(reviewRes.reviews[0].batchId, batchId);
    assert.equal(reviewRes.reviews[0].decision, "keep");
    const batchReviewRes = await (await fetch(`${app.base}/api/harness/memory/reviews?tenantId=${tenantId}&batchId=${encodeURIComponent(batchId)}`, { headers })).json();
    assert.equal(batchReviewRes.reviews.length, 3);
    assert.equal(batchReviewRes.reviews.every((r) => r.batchId === batchId), true);

    const batchesRes = await (await fetch(`${app.base}/api/harness/memory/review-batches?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(batchesRes.batches.length, 2);
    assert.equal(batchesRes.batches[0].batchId, batchId);
    assert.equal(batchesRes.batches[0].apply, true);
    const applyOnlyRes = await (await fetch(`${app.base}/api/harness/memory/review-batches?tenantId=${tenantId}&projectId=${projectId}&apply=true`, { headers })).json();
    assert.equal(applyOnlyRes.batches.length, 1);
    const detailRes = await fetch(`${app.base}/api/harness/memory/review-batches/${encodeURIComponent(batchId)}?tenantId=${tenantId}`, { headers });
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).batch.batchId, batchId);
    const otherDetail = await fetch(`${app.base}/api/harness/memory/review-batches/${encodeURIComponent(batchId)}?tenantId=${otherTenant}`, { headers: otherHeaders });
    assert.equal(otherDetail.status, 404);
    const conflict = await postBatch({ projectId, scope, batchId, items: [{ entryId: eOther.entryId, decision: "keep" }] }, otherHeaders);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error, "MEMORY_REVIEW_BATCH_CONFLICT");

    // Overview + CLI.
    const overview = await (await fetch(`${app.base}/api/harness/overview?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.memory.reviewQueue.schema, "memory-review-queue/1");
    assert.equal(overview.memory.reviewQueue.summary.total >= 1, true);
    assert.equal(overview.memory.reviewQueue.items.some((i) => i.entryId === ePin.entryId && i.reason === "contradicted_dominant"), true);
    assert.equal(overview.memory.reviewBatches.total, 2);
    assert.equal(overview.memory.reviewBatches.lastBatch.batchId, batchId);
    assert.equal(overview.memory.reviewBatches.lastBatch.apply, true);

    const cliQueue = runSpec(["memory", "review-queue", "--tenant", tenantId, "--project", projectId, "--scope", scope, "--priority", "high", "--limit", "10"]);
    assert.equal(cliQueue.ok, true);
    assert.equal(cliQueue.queue.schema, "memory-review-queue/1");
    assert.equal(cliQueue.queue.items.every((i) => i.priority === "high"), true);
    assert.equal(cliQueue.queue.items.some((i) => i.entryId === ePin.entryId), true);

    const cliFile = path.join(dir, "batch.json");
    fs.writeFileSync(cliFile, JSON.stringify({ items: [{ entryId: eLow.entryId, decision: "pin", note: "cli pin" }], note: "cli batch" }));
    const cliDry = runSpec(["memory", "review-batch", "--tenant", tenantId, "--project", projectId, "--file", cliFile, "--actor", "cli-reviewer"]);
    assert.equal(cliDry.ok, true);
    assert.equal(cliDry.apply, false);
    assert.equal(cliDry.summary.applied, 0);
    const cliApply = runSpec(["memory", "review-batch", "--tenant", tenantId, "--project", projectId, "--file", cliFile, "--actor", "cli-reviewer", "--apply"]);
    assert.equal(cliApply.apply, true);
    assert.equal(cliApply.summary.applied, 1);
    assert.equal(cliApply.items[0].decision, "pin");
    assert.equal(cliApply.items[0].applied, true);
    const cliBatches = runSpec(["memory", "review-batches", "--tenant", tenantId, "--project", projectId, "--limit", "10"]);
    assert.equal(cliBatches.batches.some((b) => b.batchId === cliApply.batchId && b.apply === true), true);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});