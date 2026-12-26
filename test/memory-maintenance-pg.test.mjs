// Real PG + HTTP + CLI tests for memory maintenance:
// · successful reuse receipts also count as success feedback and refresh lastVerifiedAt
// · maintenance policy classifies contradict-dominated / never-reused stale as expire,
//   low-confidence / unverified contradiction / stale idle as review
// · dry-run by default; explicit apply expires entries (never deletes) with audit runs
// · expired entries leave active context packs and are visible in health/overview/board payloads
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

test("memory maintenance PG store: success feedback, dry-run plan, explicit apply expiry, audited runs", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memmaint-${tag}`;
  const otherTenant = `memmaint-other-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:maint-${tag}`;
  let clock = T0;
  const store = createHarnessLayerStore({ env: process.env, now: () => clock });
  try {
    await store.ensureSchema();
    const seed = async (subject, extra = {}, opts = {}) => {
      const out = await store.writeMemoryCandidate({
        tenantId,
        projectId,
        scope,
        kind: "decision",
        subject,
        title: `Title ${subject}`,
        body: `Body for ${subject} - details that should persist across turns.`,
        confidence: 0.8,
        evidenceRefs: [`seed:${subject}`],
        tags: ["maintenance"],
        ...extra,
      }, { autoAccept: true, actor: "test", nowMs: clock, ...opts });
      return out.entry;
    };

    const eGood = await seed("good");
    const eContra = await seed("contra");
    const eOld = await seed("old");
    const eLow = await seed("low-confidence", { confidence: 0.2 });

    // Successful runtime reuse increments used_count AND success_count, refreshing lastVerifiedAt.
    clock = T0 + 1_000;
    const use1 = await store.recordMemoryUsage({
      entryIds: [eGood.entryId],
      tenantId,
      projectId,
      harness: "doubao-acp",
      turnKey: "turn:good-1",
      nowMs: clock,
    });
    assert.equal(use1.recorded, 1);
    assert.equal(use1.successRecorded, 1);
    assert.equal(use1.events[0].outcome, "success");
    const good1 = await store.getMemoryEntry(eGood.entryId);
    assert.equal(good1.usedCount, 1);
    assert.equal(good1.successCount, 1);
    assert.equal(good1.lastVerifiedAt, clock);
    const replay = await store.recordMemoryUsage({
      entryIds: [eGood.entryId],
      tenantId,
      projectId,
      harness: "doubao-acp",
      turnKey: "turn:good-1",
      nowMs: clock + 10,
    });
    assert.equal(replay.recorded, 0);
    assert.equal(replay.duplicate, 1);
    assert.equal((await store.getMemoryEntry(eGood.entryId)).usedCount, 1, "idempotent replay does not double count success");

    // Two contradictions dominate a never-successful entry without auto-expiring it.
    clock = T0 + 2_000;
    await store.recordMemoryFeedback({ entryId: eContra.entryId, outcome: "contradicted", evidenceRef: "ev:c1" });
    await store.recordMemoryFeedback({ entryId: eContra.entryId, outcome: "contradicted", evidenceRef: "ev:c2" });
    assert.equal((await store.getMemoryEntry(eContra.entryId)).status, "active", "feedback never auto-expires");

    // Also create an unrelated tenant entry that must never be touched by this tenant's maintenance.
    const other = await store.writeMemoryCandidate({
      tenantId: otherTenant,
      projectId,
      scope,
      kind: "decision",
      subject: "other-tenant",
      title: "Other tenant memory",
      body: "Should remain active when our tenant maintenance applies.",
      confidence: 0.8,
      evidenceRefs: ["seed:other"],
    }, { autoAccept: true, actor: "test", nowMs: clock });

    // Advance 100 days: refresh eGood and eLow so they remain fresh; eOld stays never-reused and stale.
    clock = T0 + 100 * DAY;
    await store.recordMemoryUsage({ entryIds: [eGood.entryId], tenantId, projectId, harness: "doubao-cdp", turnKey: "turn:good-2", nowMs: clock });
    await store.recordMemoryUsage({ entryIds: [eLow.entryId], tenantId, projectId, harness: "doubao-acp", turnKey: "turn:low-1", nowMs: clock });

    const plan = await store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: clock });
    assert.equal(plan.schema, "memory-maintenance/1");
    assert.equal(plan.summary.active, 4);
    assert.equal(plan.summary.expire, 2);
    assert.equal(plan.summary.review, 1);
    assert.equal(plan.summary.keep, 1);
    const byId = Object.fromEntries(plan.actions.map((a) => [a.entryId, a]));
    assert.equal(byId[eContra.entryId].action, "expire");
    assert.equal(byId[eContra.entryId].reason, "contradicted_dominant");
    assert.equal(byId[eOld.entryId].action, "expire");
    assert.equal(byId[eOld.entryId].reason, "never_reused_stale");
    assert.equal(byId[eLow.entryId].action, "review");
    assert.equal(byId[eLow.entryId].reason, "low_confidence");
    assert.equal(byId[eGood.entryId], undefined);
    assert.equal(plan.summary.expired, 0);

    // Dry-run is the default: writes a run row but changes no entry.
    const dry = await store.runMemoryMaintenance({ tenantId, projectId, scope, apply: false, actor: "test", nowMs: clock });
    assert.equal(dry.schema, "memory-maintenance-run/1");
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, 0);
    assert.deepEqual(dry.expiredEntryIds, []);
    assert.equal((await store.getMemoryEntry(eContra.entryId)).status, "active");
    assert.equal((await store.getMemoryEntry(eOld.entryId)).status, "active");
    assert.equal((await store.listMemoryMaintenanceRuns({ tenantId, projectId, scope })).length, 1);

    // Explicit apply transitions expire actions to status=expired with audit metadata.
    const applied = await store.runMemoryMaintenance({ tenantId, projectId, scope, apply: true, actor: "reviewer", nowMs: clock + 1 });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.applied, 2);
    assert.deepEqual(applied.expiredEntryIds.sort(), [eContra.entryId, eOld.entryId].sort());
    const contraAfter = await store.getMemoryEntry(eContra.entryId);
    const oldAfter = await store.getMemoryEntry(eOld.entryId);
    assert.equal(contraAfter.status, "expired");
    assert.equal(contraAfter.expiredAt, clock + 1);
    assert.equal(contraAfter.expireReason, "maintenance:contradicted_dominant");
    assert.equal(oldAfter.status, "expired");
    assert.equal(oldAfter.expireReason, "maintenance:never_reused_stale");
    assert.equal((await store.getMemoryEntry(eGood.entryId)).status, "active");
    assert.equal((await store.getMemoryEntry(eLow.entryId)).status, "active");
    assert.equal((await store.getMemoryEntry(other.entry.entryId)).status, "active", "cross-tenant isolation");

    // Expired memories disappear from the active context pack; active ones remain.
    const pack = await store.memoryContextPack({ tenantId, projectId, scope, harness: "doubao-acp", role: "architect" });
    const cited = pack.citations.map((c) => c.entryId);
    assert.ok(cited.includes(eGood.entryId));
    assert.ok(cited.includes(eLow.entryId));
    assert.ok(!cited.includes(eContra.entryId));
    assert.ok(!cited.includes(eOld.entryId));

    const health = await store.memoryHealth({ tenantId, nowMs: clock + 1 });
    assert.equal(health.active, 2);
    assert.equal(health.expired, 2);
    assert.equal(health.reuse.usedCount, 3);
    assert.equal(health.reuse.successCount, 3);
    assert.equal(health.reuse.contradictedCount, 0, "expired contradicted entries no longer count toward active health");

    const runs = await store.listMemoryMaintenanceRuns({ tenantId, projectId, scope, limit: 10 });
    assert.equal(runs.length, 2);
    assert.equal(runs[0].apply, true);
    assert.equal(runs[0].dryRun, false);
    assert.equal(runs[0].actor, "reviewer");
    assert.equal(runs[0].summary.applied, 2);
    assert.deepEqual(runs[0].expiredEntryIds.sort(), [eContra.entryId, eOld.entryId].sort());
    assert.equal(runs[1].apply, false);
    assert.equal(runs[1].dryRun, true);
    assert.deepEqual(runs[1].expiredEntryIds, []);
    const late = await store.listMemoryMaintenanceRuns({ tenantId: otherTenant });
    assert.equal(late.length, 0);

    // A second apply is idempotent and reports zero expire actions.
    const second = await store.runMemoryMaintenance({ tenantId, projectId, scope, apply: true, actor: "reviewer", nowMs: clock + 2 });
    assert.equal(second.applied, 0);
    assert.equal(second.plan.summary.expire, 0);
    assert.equal(second.plan.summary.expired, 2);
    assert.equal(second.plan.summary.keep, 1);
    assert.equal(second.plan.summary.review, 1);
  } finally {
    await store.close();
  }
});

test("memory maintenance HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memmaintapi${tag}`;
  const projectId = "finddata";
  const scope = `task:maint-api-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "mem-maint-test@local", "x-test-tenant": tenantId };
  try {
    assert.equal((await fetch(`${app.base}/api/harness/memory/maintenance`)).status, 401);

    const createActive = async (subject) => {
      const res = await fetch(`${app.base}/api/harness/memory/candidates`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          projectId,
          scope,
          autoAccept: true,
          kind: "decision",
          subject,
          title: `HTTP ${subject}`,
          body: `Body for ${subject} used by maintenance API tests.`,
          confidence: 0.8,
          evidenceRefs: [`manual:${subject}`],
        }),
      });
      assert.equal(res.status, 201);
      const json = await res.json();
      assert.equal(json.entry.status, "active");
      return json.entry;
    };
    const contradictTwice = async (entryId) => {
      for (const n of [1, 2]) {
        const res = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(entryId)}/feedback`, {
          method: "POST",
          headers,
          body: JSON.stringify({ tenantId, outcome: "contradicted", evidenceRef: `manual:contradiction-${n}` }),
        });
        assert.equal(res.status, 200);
      }
    };

    const entry1 = await createActive("http-maint");
    await contradictTwice(entry1.entryId);

    const dryPlan = await (await fetch(`${app.base}/api/harness/memory/maintenance?projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.equal(dryPlan.ok, true);
    assert.equal(dryPlan.plan.schema, "memory-maintenance/1");
    assert.equal(dryPlan.plan.summary.expire, 1);
    assert.equal(dryPlan.plan.actions[0].entryId, entry1.entryId);
    assert.equal(dryPlan.plan.actions[0].reason, "contradicted_dominant");
    assert.equal(dryPlan.runs.length, 0);

    let overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.memory.maintenance.schema, "memory-maintenance/1");
    assert.equal(overview.memory.maintenance.plan.summary.expire, 1);
    assert.equal(overview.memory.maintenance.lastRun, null);

    const dry = await (await fetch(`${app.base}/api/harness/memory/maintenance`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId, scope, apply: false }),
    })).json();
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, 0);
    assert.deepEqual(dry.expiredEntryIds, []);
    let active = await (await fetch(`${app.base}/api/harness/memory/entries?projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.equal(active.entries.length, 1);

    const applied = await (await fetch(`${app.base}/api/harness/memory/maintenance`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId, scope, apply: true }),
    })).json();
    assert.equal(applied.ok, true);
    assert.equal(applied.dryRun, false);
    assert.equal(applied.applied, 1);
    assert.deepEqual(applied.expiredEntryIds, [entry1.entryId]);
    active = await (await fetch(`${app.base}/api/harness/memory/entries?projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.equal(active.entries.length, 0);
    const allEntries = await (await fetch(`${app.base}/api/harness/memory/entries?projectId=${projectId}&scope=${encodeURIComponent(scope)}&status=all`, { headers })).json();
    assert.equal(allEntries.entries[0].status, "expired");
    assert.equal(allEntries.entries[0].expireReason, "maintenance:contradicted_dominant");
    assert.ok(allEntries.entries[0].expiredAt > 0);

    const runsAfterHttp = await (await fetch(`${app.base}/api/harness/memory/maintenance/runs?projectId=${projectId}&scope=${encodeURIComponent(scope)}`, { headers })).json();
    assert.equal(runsAfterHttp.runs.length, 2);
    assert.equal(runsAfterHttp.runs[0].apply, true);
    assert.equal(runsAfterHttp.runs[0].summary.applied, 1);

    overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.memory.maintenance.plan.summary.expire, 0);
    assert.equal(overview.memory.maintenance.plan.summary.expired, 1);
    assert.equal(overview.memory.maintenance.lastRun.apply, true);
    assert.equal(overview.memory.maintenance.lastRun.dryRun, false);

    // CLI dry-run + apply for a second entry.
    const entry2 = await createActive("cli-maint");
    await contradictTwice(entry2.entryId);
    const cliDry = runSpec(["memory", "maintenance", "--tenant", tenantId, "--project", projectId, "--scope", scope]);
    assert.equal(cliDry.ok, true);
    assert.equal(cliDry.dryRun, true);
    assert.equal(cliDry.applied, 0);
    assert.equal(cliDry.plan.summary.expire, 1);
    assert.equal(cliDry.plan.actions[0].entryId, entry2.entryId);
    const cliApply = runSpec(["memory", "maintenance", "--tenant", tenantId, "--project", projectId, "--scope", scope, "--apply"]);
    assert.equal(cliApply.ok, true);
    assert.equal(cliApply.dryRun, false);
    assert.equal(cliApply.applied, 1);
    assert.deepEqual(cliApply.expiredEntryIds, [entry2.entryId]);
    const cliRuns = runSpec(["memory", "maintenance-runs", "--tenant", tenantId, "--project", projectId, "--scope", scope]);
    assert.equal(cliRuns.ok, true);
    assert.equal(cliRuns.runs.length, 4);
    assert.equal(cliRuns.runs[0].apply, true);
    assert.deepEqual(cliRuns.runs[0].expiredEntryIds, [entry2.entryId]);

    const healthRes = await (await fetch(`${app.base}/api/harness/memory/health?tenantId=${tenantId}`, { headers })).json();
    assert.equal(healthRes.ok, true);
    assert.equal(healthRes.health.expired, 2);
    assert.equal(healthRes.health.active, 0);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});