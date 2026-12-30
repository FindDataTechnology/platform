// ── Tenant-fair quota + weighted queue (us-wxr-tenant-fairness) ────────────
//
// A1: three tenants, A at quota → A's new request queues; B/C get slots and
//     complete while A waits, then A is admitted once a slot frees.
// A2: a declared tenant quota is enforced at the slot door — over-quota
//     requests queue with a structured reason and an event naming tenant/quota
//     (never a silent pass); an invalid declaration is refused with a
//     structured code and its own event.
//
//   node --test agent-runner/test/tenant-fairness.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { agentKeyFor } from "../compose.js";
import { ChildManager } from "../manager.js";
import { TenantFairQueue, tenantOfEntry, tenantPolicyOf } from "../scheduler.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeoutMs = 3_000, intervalMs = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}

// ── Fake dsh harness client (same wire shape as scripts/test-agent-runner) ──

function fakeHarnessClient({ reply = "done", delayMs = 5 } = {}) {
  const calls = { started: 0, stopped: 0, prompts: [] };
  const client = {
    calls,
    start() {
      calls.started += 1;
    },
    async initialize() {
      return { ok: true };
    },
    async request() {
      return { accepted: true };
    },
    subscribe() {
      const queue = [];
      let listeners = [];
      let died = false;
      client.__emit = (notif) => {
        queue.push(notif);
        const waiting = listeners;
        listeners = [];
        for (const r of waiting) r();
      };
      return {
        next: async () => {
          for (;;) {
            if (died) throw new Error("child gone");
            const notif = queue.shift();
            if (notif) return notif;
            await new Promise((r) => listeners.push(r));
          }
        },
      };
    },
    async prompt(sessionId, blocks) {
      calls.prompts.push({ sessionId, blocks });
      const emit = (notif) => client.__emit(notif);
      setTimeout(() => {
        emit({ method: "session.event", params: { sessionId, event: { type: "turn/start", data: {} } } });
        emit({
          method: "platform/stream",
          params: { sessionId, frame: { type: "start", attemptId: `${sessionId}:1`, revision: 1, turn: 1, step: 1 } },
        });
        emit({
          method: "platform/stream",
          params: {
            sessionId,
            frame: { type: "chunk", attemptId: `${sessionId}:1`, revision: 2, index: 0, chunk: { type: "text-delta", text: reply.slice(0, 2) } },
          },
        });
        emit({
          method: "session.event",
          params: {
            sessionId,
            event: {
              type: "assistant/message",
              data: {
                message: { content: [{ type: "text", text: reply }] },
                usage: { inputTokens: 10, outputTokens: 5 },
              },
            },
          },
        });
        emit({ method: "session.status", params: { sessionId, status: "idle" } });
      }, delayMs);
      return `msg-${calls.prompts.length}`;
    },
    async stop() {
      calls.stopped += 1;
    },
  };
  return client;
}

let entrySeq = 0;
function entryFor({ agentId, tenant, quota, packId = "pk-tf" }) {
  entrySeq += 1;
  const metadata = {
    packId,
    agentId: agentId ?? `agent-${entrySeq}`,
    packVersion: "1.0.0",
    persona: `tenant fairness test agent ${entrySeq}`,
    skills: [],
    harness: "dsh",
  };
  if (tenant !== undefined) metadata.tenant = tenant;
  if (quota !== undefined) metadata.tenant_quota = quota;
  return { path: `/packs/${packId}/${metadata.agentId}`, metadata };
}

function makeManager({ maxChildren = 4, events = [], extraConfig = {} } = {}) {
  const homeRoot = mkdtempSync(path.join(tmpdir(), "agent-runner-tenant-"));
  const spawned = [];
  const config = {
    homeRoot,
    cwd: homeRoot,
    maxChildren,
    turnTimeoutMs: 5_000,
    residencyMetering: false,
    budgetMb: 1,
    agentCostMb: 96,
    demoteCooldownMs: 0,
    idleMs: 3_600_000,
    meterFile: path.join(homeRoot, "meter.jsonl"),
    ...extraConfig,
  };
  const manager = new ChildManager({
    config,
    registryClient: {},
    clientFactory: () => () => {
      const client = fakeHarnessClient();
      spawned.push(client);
      return client;
    },
    log: { log() {}, warn() {}, error() {} },
    events: (ev) => events.push(ev),
  });
  return {
    manager,
    homeRoot,
    spawned,
    cleanup: async () => {
      await manager.stopAll();
      rmSync(homeRoot, { recursive: true, force: true });
    },
  };
}

// ── Unit: declaration parsing ───────────────────────────────────────────────

test("tenant declaration: explicit tenant wins, deployer_email falls back, default last", () => {
  assert.equal(tenantOfEntry({ metadata: { tenant: " acme " } }), "acme");
  assert.equal(tenantOfEntry({ metadata: { deployer_email: "Owner@Example.com" } }), "owner@example.com");
  assert.equal(tenantOfEntry({ metadata: {} }), "default");
  assert.equal(tenantOfEntry({}), "default");
});

test("tenant quota declaration: absent = legacy unlimited; valid parses; invalid is structured", () => {
  const legacy = tenantPolicyOf({ metadata: { tenant: "a" } });
  assert.equal(legacy.declared, false);
  assert.equal(legacy.valid, true);
  assert.equal(legacy.maxConcurrent, Infinity);
  assert.equal(legacy.weight, 1);

  const ok = tenantPolicyOf({ metadata: { tenant: "a", tenant_quota: { max_concurrent: 2, weight: 3 } } });
  assert.deepEqual(
    { declared: ok.declared, valid: ok.valid, maxConcurrent: ok.maxConcurrent, weight: ok.weight, tenant: ok.tenant },
    { declared: true, valid: true, maxConcurrent: 2, weight: 3, tenant: "a" },
  );
  const defaults = tenantPolicyOf({ metadata: { tenant: "a", tenant_quota: { max_concurrent: 1 } } });
  assert.equal(defaults.weight, 1, "weight defaults to 1");

  for (const bad of [0, -1, 1.5, "2", null]) {
    const verdict = tenantPolicyOf({ metadata: { tenant: "a", tenant_quota: { max_concurrent: bad } } });
    assert.equal(verdict.declared, true);
    assert.equal(verdict.valid, false, `max_concurrent=${JSON.stringify(bad)} must be rejected`);
    assert.match(verdict.error, /max_concurrent/);
  }
  const badShape = tenantPolicyOf({ metadata: { tenant: "a", tenant_quota: "unlimited" } });
  assert.equal(badShape.valid, false);
  const badWeight = tenantPolicyOf({ metadata: { tenant: "a", tenant_quota: { max_concurrent: 1, weight: 0 } } });
  assert.equal(badWeight.valid, false);
});

// ── Unit: TenantFairQueue ───────────────────────────────────────────────────

test("over-quota queues with a structured event naming tenant/quota; other tenants admit", async () => {
  const events = [];
  const q = new TenantFairQueue({ capacity: 4, onEvent: (ev) => events.push(ev) });
  q.declare("a", { maxConcurrent: 1, weight: 1 });
  q.declare("b", { maxConcurrent: 2, weight: 1 });

  const a1 = await q.submit({ tenant: "a", meta: { agent: "pa/a1" } });
  let a2Settled = false;
  const a2Promise = q.submit({ tenant: "a", meta: { agent: "pa/a2" } }).then((lease) => {
    a2Settled = true;
    return lease;
  });
  const b1 = await q.submit({ tenant: "b", meta: { agent: "pa/b1" } });
  assert.equal(a2Settled, false, "over-quota request waits, never bypasses the quota");
  assert.equal(q.active, 2);
  assert.equal(q.waiting, 1);

  const queuedEvent = events.find((e) => e.kind === "tenant_quota_exceeded");
  assert.ok(queuedEvent, "queueing emits a structured observability event");
  assert.equal(queuedEvent.payload.tenant, "a");
  assert.equal(queuedEvent.payload.quota, 1);
  assert.equal(queuedEvent.payload.reason, "tenant_quota");
  assert.equal(queuedEvent.payload.code, "TENANT_QUOTA_EXCEEDED");
  assert.equal(queuedEvent.payload.queued, true);
  assert.equal(queuedEvent.payload.agent, "pa/a2");

  const snap = q.snapshot();
  const tenantA = snap.tenants.find((t) => t.tenant === "a");
  assert.equal(tenantA.active, 1);
  assert.equal(tenantA.waiting, 1);
  assert.equal(tenantA.quota, 1);
  assert.equal(tenantA.queued[0].code, "TENANT_QUOTA_EXCEEDED");
  assert.equal(tenantA.queued[0].reason, "tenant_quota");

  a1.release();
  const a2 = await a2Promise;
  assert.equal(a2Settled, true);
  assert.equal(q.active, 2, "released slot went to the queued tenant");
  b1.release();
  a2.release();
  assert.equal(q.active, 0);
});

test("quota-blocked tenant does not bank credit; weighted round-robin shares freed slots", async () => {
  const q = new TenantFairQueue({ capacity: 1 });
  q.declare("a", { maxConcurrent: 10, weight: 3 });
  q.declare("b", { maxConcurrent: 10, weight: 1 });
  q.declare("c", { maxConcurrent: 10, weight: 1 });

  let held = await q.submit({ tenant: "a" });
  const admitted = [];
  const enqueue = (tenant) => {
    q.submit({ tenant }).then((lease) => {
      admitted.push({ tenant, lease });
    });
  };
  for (let i = 0; i < 5; i++) enqueue("a");
  enqueue("b");
  enqueue("c");

  // One slot: each release admits exactly one waiter in weighted order.
  const expected = ["a", "b", "a", "c", "a", "a", "a"];
  for (let i = 0; i < expected.length; i++) {
    held.release();
    await waitFor(() => admitted.length === i + 1, { label: `admission ${i + 1}` });
    assert.equal(admitted[i].tenant, expected[i], `weighted round-robin pick #${i + 1}`);
    held = admitted[i].lease;
  }
  held.release();
  assert.equal(q.waiting, 0);
});

test("at quota one tenant's queue never blocks another tenant's admission", async () => {
  const q = new TenantFairQueue({ capacity: 2 });
  q.declare("a", { maxConcurrent: 1, weight: 10 });
  q.declare("b", { maxConcurrent: 1, weight: 1 });

  const a1 = await q.submit({ tenant: "a" });
  const a2 = q.submit({ tenant: "a" });
  const b1 = await q.submit({ tenant: "b" });
  let a2Lease = null;
  a2.then((l) => {
    a2Lease = l;
  });
  await sleep(0);
  assert.equal(a2Lease, null, "A's queued request stays parked even with spare capacity");
  a1.release();
  await waitFor(() => a2Lease !== null, { label: "A2 admitted after A1 released" });
  b1.release();
  a2Lease.release();
});

test("close refuses queued waiters with a structured code", async () => {
  const q = new TenantFairQueue({ capacity: 1 });
  q.declare("a", { maxConcurrent: 1, weight: 1 });
  const held = await q.submit({ tenant: "a" });
  const queued = q.submit({ tenant: "a" });
  q.close();
  await assert.rejects(queued, (e) => e.code === "TENANT_QUEUE_CLOSED" && e.tenant === "a");
  held.release();
  assert.equal(q.waiting, 0);
});

// ── A1: three tenants; A at quota queues, B/C get slots and complete ────────

test("A1: tenant at quota queues while two other tenants obtain slots and complete", async () => {
  const events = [];
  const { manager, cleanup } = makeManager({ maxChildren: 3, events });
  try {
    const a1 = entryFor({ agentId: "a1", tenant: "tenant-a", quota: { max_concurrent: 1, weight: 1 } });
    const a2 = entryFor({ agentId: "a2", tenant: "tenant-a", quota: { max_concurrent: 1, weight: 1 } });
    const b1 = entryFor({ agentId: "b1", tenant: "tenant-b", quota: { max_concurrent: 1, weight: 1 } });
    const c1 = entryFor({ agentId: "c1", tenant: "tenant-c", quota: { max_concurrent: 1, weight: 1 } });

    // Tenant A fills its one-slot quota first.
    const first = await manager.turn(a1, "s-a1", "warm A");
    assert.equal(first.text, "done");
    assert.equal(manager.children.size, 1);
    assert.equal(manager.tenantFairnessSnapshot().tenants.find((t) => t.tenant === "tenant-a").active, 1);

    // A's new request (another agent of tenant A) must queue: its tenant is at
    // quota even though global slots are free.
    let aSecondSettled = false;
    const aSecond = manager.turn(a2, "s-a2", "A queued request").then((out) => {
      aSecondSettled = true;
      return out;
    });
    await waitFor(() => manager.tenantFairnessSnapshot().waiting === 1, { label: "A2 queued" });
    assert.equal(aSecondSettled, false);
    assert.equal(manager.children.has(agentKeyFor(a2)), false, "A2 did not take a slot while over quota");

    // B and C submit concurrently and complete while A is still parked.
    const [bOut, cOut] = await Promise.all([
      manager.turn(b1, "s-b1", "B work"),
      manager.turn(c1, "s-c1", "C work"),
    ]);
    assert.equal(bOut.text, "done");
    assert.equal(cOut.text, "done");
    assert.equal(manager.children.has(agentKeyFor(b1)), true);
    assert.equal(manager.children.has(agentKeyFor(c1)), true);
    assert.equal(aSecondSettled, false, "A's request is still queued behind its quota");
    assert.equal(manager.children.has(agentKeyFor(a2)), false);

    // Structured evidence names tenant + quota (A2 acceptance).
    const queuedEvent = events.find((e) => e.kind === "tenant_quota_exceeded" && e.payload.tenant === "tenant-a");
    assert.ok(queuedEvent, "queueing emitted a tenant_quota_exceeded event");
    assert.equal(queuedEvent.payload.quota, 1);
    assert.equal(queuedEvent.payload.reason, "tenant_quota");
    assert.equal(queuedEvent.payload.code, "TENANT_QUOTA_EXCEEDED");
    assert.equal(queuedEvent.payload.queued, true);

    // A slot eventually frees (idle demotion releases A1's lease): A2 is
    // admitted, runs its turn, and completes — no preemption of a busy child.
    manager.enforceBudget();
    const aOut = await aSecond;
    assert.equal(aOut.text, "done");
    assert.equal(aSecondSettled, true);
    const snap = manager.tenantFairnessSnapshot();
    assert.equal(snap.waiting, 0);
    assert.equal(snap.tenants.find((t) => t.tenant === "tenant-a").active, 1);
  } finally {
    await cleanup();
  }
});

test("A2: deployment declaration quota is enforced; invalid declaration is refused with structured reason", async () => {
  const events = [];
  const { manager, cleanup } = makeManager({ maxChildren: 2, events });
  let cleaned = false;
  const stop = async () => {
    if (cleaned) return;
    cleaned = true;
    await cleanup();
  };
  try {
    const heldEntry = entryFor({ agentId: "held", tenant: "tenant-q", quota: { max_concurrent: 1, weight: 2 } });
    const good = entryFor({ agentId: "good", tenant: "tenant-q", quota: { max_concurrent: 1, weight: 2 } });
    const invalid = entryFor({ agentId: "bad", tenant: "tenant-bad", quota: { max_concurrent: 0 } });

    const held = await manager.acquire(heldEntry);
    assert.ok(held, "first request takes the declared slot");
    const queued = manager.turn(good, "s-q", "second request over quota");
    await waitFor(() => manager.tenantFairnessSnapshot().waiting === 1, { label: "over-quota request queued" });
    const snapshot = manager.tenantFairnessSnapshot();
    const tq = snapshot.tenants.find((t) => t.tenant === "tenant-q");
    assert.equal(tq.quota, 1);
    assert.equal(tq.weight, 2);
    assert.equal(tq.active, 1);
    assert.equal(tq.waiting, 1);
    assert.equal(tq.queued[0].reason, "tenant_quota");
    assert.equal(tq.queued[0].code, "TENANT_QUOTA_EXCEEDED");
    const evt = events.find((e) => e.kind === "tenant_quota_exceeded" && e.payload.tenant === "tenant-q");
    assert.ok(evt);
    assert.equal(evt.payload.quota, 1);
    assert.equal(evt.payload.agent, "/packs/pk-tf/good");

    // An invalid declaration is a structured refusal, never a silent pass.
    await assert.rejects(
      manager.acquire(invalid),
      (e) => e.code === "TENANT_QUOTA_INVALID" && e.tenant === "tenant-bad" && e.quota?.max_concurrent === 0,
    );
    const invalidEvt = events.find((e) => e.kind === "tenant_quota_invalid");
    assert.ok(invalidEvt, "invalid declaration emits its own event");
    assert.equal(invalidEvt.payload.tenant, "tenant-bad");
    assert.equal(invalidEvt.payload.code, "TENANT_QUOTA_INVALID");

    // Shutdown refuses the queued turn with a structured code instead of hanging.
    await stop();
    await assert.rejects(queued, (e) => e.code === "TENANT_QUEUE_CLOSED");
  } catch (e) {
    await stop();
    throw e;
  }
});