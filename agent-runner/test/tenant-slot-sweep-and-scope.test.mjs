// ── Known-risk closing tests: sweep cadence, tenant-scoped wakeups, admin CLI
//
// Covers the three follow-ups the v7 packets listed as "known residual risk":
//
// A1 (us-wxr-tenant-slot-sweep): a crashed replica's slot used to be reclaimed
//    only lazily — the next admission/poll/`reclaimExpired` call. In an idle
//    tenant nobody knocks, so the dead slot outlived its TTL. The sweep now
//    reclaims on a timer; this case drives a global `reclaimExpired({trigger:
//    "sweep"})` over TWO tenants' expired rows and asserts both are reclaimed
//    in one pass, one NOTIFY per tenant (a global sweep must not wake only the
//    first tenant), and each record carries trigger=sweep.
// A2 (us-wxr-tenant-queue-wakeup scoping): notifications are tenant-scoped on
//    the receiving side. A release for tenant A wakes only A's local waiters;
//    a notice for a tenant with no local waiter is counted as skipped and
//    wakes nobody. Previously every notice woke every waiter in the process.
//
// A3 (`facet fleet tenant-quota`): the declared-policy admin entry — snapshot,
//    declare, refuse-on-conflict (exit 3 + structured details), --force
//    override. Reuses the runner's own ledger module, so no rule duplication.
//
// The PG cases probe AGENT_RUNNER_TENANT_QUOTA_PG_URL (or FLOTILLA_PG_URL),
// else the local `agent_runner_test` database, create an isolated schema per
// run and drop it. Without a reachable PG they skip with the reason — never
// fake a pass.
//
//   node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

import {
  TENANT_QUOTA_LEDGER_TABLES,
  createPostgresTenantQuotaLedger,
  resolveSlotSweepInterval,
} from "../tenant-quota-ledger.mjs";
import { fleetMain } from "../../facet/cli/fleet-commands.mjs";

const { Client, Pool } = pg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeoutMs = 4_000, intervalMs = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}

function within(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

// ── PostgreSQL discovery (isolated schema per test; skip when unreachable) ──

async function probeWritableSchema(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
  const probe = `agent_runner_sw_probe_${process.pid}_${Date.now().toString(36)}`;
  try {
    await client.connect();
    await client.query(`CREATE SCHEMA "${probe}"`);
    await client.query(`DROP SCHEMA "${probe}" CASCADE`);
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

async function resolvePgUrl() {
  const candidates = [];
  const explicit = String(process.env.AGENT_RUNNER_TENANT_QUOTA_PG_URL || process.env.FLOTILLA_PG_URL || "").trim();
  if (explicit) candidates.push(explicit);
  const user = encodeURIComponent(process.env.PGUSER || userInfo().username || "postgres");
  const password = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : "";
  const host = process.env.PGHOST || "127.0.0.1";
  const port = process.env.PGPORT || "5432";
  const database = process.env.AGENT_RUNNER_TEST_PG_DATABASE || "agent_runner_test";
  candidates.push(`postgresql://${user}${password}@${host}:${port}/${database}`);
  for (const url of candidates) {
    if (await probeWritableSchema(url)) return url;
  }
  return null;
}

const PG_URL = await resolvePgUrl();
const NO_PG_REASON = "PostgreSQL not reachable: set AGENT_RUNNER_TENANT_QUOTA_PG_URL or create the local agent_runner_test database";

async function withLedgerSchema(fn) {
  const schema = `ar_sw_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 2 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  try {
    return await fn(schema, admin);
  } finally {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

const quiet = { warn() {} };

// Every tryAdmitWaiter() attempt begins with this exact waiter-state SELECT;
// recording its $1 (waiter id) makes "which tenant re-checked" an external,
// pool-level measurement instead of a guess based on admission order.
const WAITER_PROBE_SQL_RE = /SELECT waiter_id, tenant, runner_id, holder, state FROM/;

function instrumentWaiterProbes(pool) {
  const probes = new Map(); // waiterId → count
  const wrapped = {
    options: pool.options,
    connect: (...args) => pool.connect(...args),
    query: (...args) => {
      const text = typeof args[0] === "string" ? args[0] : args[0]?.text ?? "";
      if (WAITER_PROBE_SQL_RE.test(text)) {
        const params = typeof args[0] === "string" ? args[1] : args[0]?.values;
        const id = Array.isArray(params) ? params[0] : undefined;
        if (id != null) probes.set(id, (probes.get(id) ?? 0) + 1);
      }
      return pool.query(...args);
    },
  };
  return { pool: wrapped, probes: (id) => probes.get(id) ?? 0 };
}

// ── A0: sweep cadence resolution (pure, no PG) ────────────────────────────

test("A0: sweep cadence follows the TTL (default half-TTL floored at 1s, explicit value wins, 0 disables, TTL off ⇒ no sweep)", () => {
  assert.equal(resolveSlotSweepInterval(null), null, "TTL off ⇒ no sweep");
  assert.equal(resolveSlotSweepInterval(0), null, "TTL 0 ⇒ no sweep");
  assert.equal(resolveSlotSweepInterval(60_000), 30_000, "default is half the TTL");
  assert.equal(resolveSlotSweepInterval(1_200), 1_000, "default is floored at 1s so a tiny TTL cannot spin");
  assert.equal(resolveSlotSweepInterval(60_000, 5_000), 5_000, "explicit cadence wins");
  assert.equal(resolveSlotSweepInterval(60_000, 0), null, "explicit 0 disables the timer");
  assert.equal(resolveSlotSweepInterval(60_000, null), 30_000, "unset env falls back to the default");
});

// ── A1: background sweep reclaims several tenants in one pass ──────────────

test("A1: a global sweep reclaims expired slots across tenants, one NOTIFY per tenant, records carry trigger=sweep", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema, admin) => {
    const poolOwner = new Pool({ connectionString: PG_URL, max: 2 });
    const poolSweeper = new Pool({ connectionString: PG_URL, max: 2 });
    const owner = createPostgresTenantQuotaLedger({ pool: poolOwner, schema, log: quiet, slotTtlMs: 300 });
    const sweeper = createPostgresTenantQuotaLedger({ pool: poolSweeper, schema, log: quiet, slotTtlMs: 300 });
    const notified = [];
    const unsubscribe = sweeper.subscribe((ev) => notified.push(ev));
    try {
      await owner.ensureSchema();
      // Two tenants whose slots belong to a replica that never renews them.
      const staleAt = Date.now() - 5_000;
      const slots = `"${schema}"."${TENANT_QUOTA_LEDGER_TABLES.slots}"`;
      for (const [tenant, holder] of [
        ["tenant-sweep-a", "dead-runner-1"],
        ["tenant-sweep-b", "dead-runner-2"],
      ]) {
        await admin.query(
          `INSERT INTO ${slots} (slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at) VALUES ($1, $2, $3, $4, $5, $6)`,
          [`slot-${tenant}`, tenant, "runner-dead", holder, staleAt, staleAt],
        );
      }
      const before = await owner.snapshot();
      assert.equal(before.active, 2, "two dead slots are visible before the sweep");

      // One global pass — no tenant filter: exactly what index.js's timer does.
      const out = await within(sweeper.reclaimExpired({ trigger: "sweep" }), 5_000, "global sweep");
      assert.equal(out.count, 2, "both tenants' expired slots reclaimed in one pass");
      assert.deepEqual(
        out.reclaimed.map((r) => r.tenant).sort(),
        ["tenant-sweep-a", "tenant-sweep-b"],
        "no tenant was starved by the sweep",
      );
      for (const record of out.reclaimed) {
        assert.equal(record.trigger, "sweep", "record carries the triggering sweeper");
        assert.equal(record.reason, "heartbeat_ttl_expired");
        assert.equal(record.expiredAt, record.heartbeatAt + 300);
      }
      const after = await owner.snapshot();
      assert.equal(after.active, 0, "quota is actually freed, not just logged");

      // One notice per tenant: a scoped receiver ignores the other tenant.
      await waitFor(() => sweeper.stats().notificationsSent >= 2, { timeoutMs: 2_000, label: "one NOTIFY per tenant" });
      assert.equal(sweeper.stats().notificationsSent, 2, `one NOTIFY per reclaimed tenant (got ${sweeper.stats().notificationsSent})`);

      // The in-process listener sees every record even when nobody is waiting.
      assert.equal(notified.length, 2, "listeners got both reclaim events");
      t.diagnostic(`sweep: reclaimed=${out.count} tenants=${out.reclaimed.map((r) => r.tenant).join(",")} notify=${sweeper.stats().notificationsSent}`);
    } finally {
      unsubscribe?.();
      await owner.close().catch(() => {});
      await sweeper.close().catch(() => {});
      await poolOwner.end().catch(() => {});
      await poolSweeper.end().catch(() => {});
    }
  });
});

// ── A2: notifications are tenant-scoped on the receiving side ──────────────

test("A2: a release wakes only the released tenant's local waiter; a notice with no local waiter is skipped, not broadcast", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema) => {
    const holderPool = new Pool({ connectionString: PG_URL, max: 2 });
    const waiterPool = new Pool({ connectionString: PG_URL, max: 2 });
    const instrumented = instrumentWaiterProbes(waiterPool);
    const holder = createPostgresTenantQuotaLedger({ pool: holderPool, schema, log: quiet });
    // Long poll ceiling: only a scoped notice can re-check within the assertion
    // window, so a broadcast-to-everyone regression fails this test loudly.
    // Both the base poll and its ceiling are far away: after each waiter's
    // single initial probe it sleeps until a notice arrives, so any extra probe
    // inside the assertion window is evidence of a cross-tenant wake.
    const waiter = createPostgresTenantQuotaLedger({
      pool: instrumented.pool,
      schema,
      log: quiet,
      pollIntervalMs: 60_000,
      maxPollIntervalMs: 60_000,
    });
    const leases = [];
    const controllers = [];
    try {
      await holder.ensureSchema();
      for (const tenant of ["tenant-scope-a", "tenant-scope-b", "tenant-scope-c"]) {
        await holder.declarePolicy(tenant, { maxConcurrent: 1, weight: 1 });
      }
      const heldA = await holder.acquire({ tenant: "tenant-scope-a", runnerId: "runner-1", holder: "holder-a" });
      const heldB = await holder.acquire({ tenant: "tenant-scope-b", runnerId: "runner-1", holder: "holder-b" });
      leases.push(heldA, heldB);

      const ca = new AbortController();
      const cb = new AbortController();
      controllers.push(ca, cb);
      const queuedA = waiter.acquire({ tenant: "tenant-scope-a", runnerId: "runner-2", holder: "waiter-a", timeoutMs: 10_000, signal: ca.signal });
      const queuedB = waiter.acquire({ tenant: "tenant-scope-b", runnerId: "runner-2", holder: "waiter-b", timeoutMs: 10_000, signal: cb.signal });
      queuedA.catch(() => {});
      queuedB.catch(() => {});
      await waitFor(async () => (await waiter.snapshot("tenant-scope-a")).waiting === 1 && (await waiter.snapshot("tenant-scope-b")).waiting === 1, {
        label: "both tenants have a local waiter",
      });
      await waitFor(() => waiter.stats().listenerConnected, { timeoutMs: 3_000, label: "scoped ledger LISTEN connected" });
      // Both waiters are asleep on their (long) timers after the initial probe.
      await sleep(150);
      assert.equal(instrumented.probes((await waiter.listWaiters("tenant-scope-a"))[0]?.waiterId), 1, "tenant A probed exactly once before its notice");
      assert.equal(instrumented.probes((await waiter.listWaiters("tenant-scope-b"))[0]?.waiterId), 1, "tenant B probed exactly once before any notice");

      const waiterAId = (await waiter.listWaiters("tenant-scope-a"))[0]?.waiterId;
      const waiterBId = (await waiter.listWaiters("tenant-scope-b"))[0]?.waiterId;
      assert.ok(waiterAId != null && waiterBId != null, "both waiter ids are resolvable");

      // Release A only. Whatever path admits A (scoped wake resolver or the
      // in-flight recheck), tenant B must not be re-checked at all.
      const probesBBefore = instrumented.probes(waiterBId);
      const releasedAt = Date.now();
      assert.equal(await heldA.release(), true);
      const leaseA = await within(queuedA, 2_000, "tenant A's waiter admitted by its own release notice");
      leases.push(leaseA);
      const latencyA = Date.now() - releasedAt;
      assert.equal(leaseA.holder, "waiter-a");
      assert.ok(latencyA < 500, `tenant A admitted promptly (${latencyA}ms, its poll timer was ~60s away)`);

      // B is still queued, and — the scoping proof — B issued zero extra
      // waiter probes when A's notice landed.
      await sleep(150);
      const snapB = await waiter.snapshot("tenant-scope-b");
      assert.equal(snapB.waiting, 1, "tenant B's waiter is still queued until its own notice");
      // B's quota is still fully held by the original holder: the queued waiter
      // must not have been admitted off tenant A's freed slot.
      assert.equal(snapB.active, 1);
      const snapBFull = await waiter.snapshot();
      assert.deepEqual(
        snapBFull.tenants.find((row) => row.tenant === "tenant-scope-b").slots.map((slot) => slot.holder),
        ["holder-b"],
        "the only B slot still belongs to the original holder",
      );
      assert.equal(
        instrumented.probes(waiterBId),
        probesBBefore,
        "A's release notice caused no tenant-B re-check (no cross-tenant broadcast)",
      );
      assert.ok(waiter.stats().wakeups <= 1, `at most one local waiter woke (wakeups=${waiter.stats().wakeups})`);
      assert.equal(waiter.stats().wakeupsSkippedOtherTenant, 0, "A's notice was scoped to a local waiter, not skipped");

      // While B is still queued (so this process keeps its LISTEN connection
      // alive), release a tenant nobody here is waiting for: the notice must be
      // counted as skipped and must not re-check B.
      const heldC = await holder.acquire({ tenant: "tenant-scope-c", runnerId: "runner-1", holder: "holder-c" });
      leases.push(heldC);
      const probesBBeforeC = instrumented.probes(waiterBId);
      const skippedBefore = waiter.stats().wakeupsSkippedOtherTenant;
      const notificationsBefore = waiter.stats().notificationsReceived;
      assert.equal(await heldC.release(), true);
      await waitFor(() => waiter.stats().notificationsReceived > notificationsBefore, { timeoutMs: 2_000, label: "tenant C notice received" });
      await waitFor(() => waiter.stats().wakeupsSkippedOtherTenant > skippedBefore, { timeoutMs: 2_000, label: "tenant C notice skipped" });
      assert.equal(instrumented.probes(waiterBId), probesBBeforeC, "the skipped notice did not re-check tenant B");
      assert.equal((await waiter.snapshot("tenant-scope-c")).active, 0, "C's slot stayed free: nobody local consumed it");

      // Now release B: its own waiter must be re-checked and admitted.
      const probesBBeforeOwnRelease = instrumented.probes(waiterBId);
      assert.equal(await heldB.release(), true);
      const leaseB = await within(queuedB, 2_000, "tenant B's waiter admitted by its own release notice");
      leases.push(leaseB);
      assert.equal(leaseB.holder, "waiter-b");
      assert.ok(
        instrumented.probes(waiterBId) > probesBBeforeOwnRelease,
        "B's own notice did re-check B (scoping is per tenant, not a mute)",
      );
      assert.equal(
        (await waiter.listWaiters("tenant-scope-a", { state: "waiting" })).length,
        0,
        "no dangling waiter left behind",
      );
      // C's slot row is free again; nothing local consumed it.
      assert.equal((await waiter.snapshot("tenant-scope-c")).active, 0);
      t.diagnostic(
        `scoped wakeups: a=${latencyA}ms wakeups=${waiter.stats().wakeups} skipped=${waiter.stats().wakeupsSkippedOtherTenant} notifications=${waiter.stats().notificationsReceived} probesB=${instrumented.probes(waiterBId)}`,
      );
    } finally {
      for (const c of controllers) c.abort();
      await holder.close().catch(() => {});
      await waiter.close().catch(() => {});
      await Promise.allSettled(leases.map((l) => l.release()));
      await holderPool.end().catch(() => {});
      await waiterPool.end().catch(() => {});
    }
  });
});

// ── A3: `facet fleet tenant-quota` admin entry ─────────────────────────────

test("A3: fleet tenant-quota prints a snapshot, declares idempotently, refuses a conflicting declaration (exit 3, recorded) and overrides with --force", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema) => {
    const pool = new Pool({ connectionString: PG_URL, max: 2 });
    const lines = [];
    const errors = [];
    const deps = { pool, env: {}, log: (line) => lines.push(line), logError: (line) => errors.push(line) };
    const lastJson = () => JSON.parse([...lines].reverse().find((line) => String(line).startsWith("{")));
    try {
      // Empty ledger snapshot.
      assert.equal(await fleetMain(["tenant-quota", "--url", "ignored-when-pool-injected", "--schema", schema, "--json"], deps), 0);
      assert.equal(lastJson().ok, true);
      assert.equal(lastJson().ledger.schema, schema);
      assert.deepEqual(lastJson().snapshot.tenants, []);

      // Declare.
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--tenant", "acme", "--max-concurrent", "2", "--weight", "3", "--json"], deps), 0);
      const declared = lastJson().declared;
      assert.equal(declared.tenant, "acme");
      assert.equal(declared.maxConcurrent, 2);
      assert.equal(declared.weight, 3);
      assert.equal(declared.overridden, undefined, "first declaration is not an override");
      const tenantRow = lastJson().snapshot.tenants.find((row) => row.tenant === "acme");
      assert.equal(tenantRow.quota, 2);
      assert.equal(tenantRow.weight, 3);

      // Same declaration again: idempotent, no conflict.
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--tenant", "acme", "--max-concurrent", "2", "--weight", "3", "--json"], deps), 0);
      assert.equal(lastJson().declared.unchanged, true);

      // Conflicting declaration without --force: refused, exit 3, structured.
      errors.length = 0;
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--tenant", "acme", "--max-concurrent", "5", "--json"], deps), 3);
      const refusal = JSON.parse(errors.at(-1));
      assert.equal(refusal.ok, false);
      assert.equal(refusal.error.code, "POLICY_CONFLICT");
      assert.deepEqual(refusal.error.details.existing, { maxConcurrent: 2, weight: 3 });
      assert.deepEqual(refusal.error.details.requested, { maxConcurrent: 5, weight: 1 });
      assert.ok(refusal.error.details.conflict?.conflictId > 0, "the refusal is recorded in the conflict table");

      // The policy did NOT change, and the conflict is visible on the snapshot.
      lines.length = 0;
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--json"], deps), 0);
      const afterRefusal = lastJson();
      assert.equal(afterRefusal.snapshot.tenants.find((row) => row.tenant === "acme").quota, 2, "refused declaration never overwrote the ledger");
      assert.equal(afterRefusal.snapshot.policyConflicts.length, 1, "the conflict stays queryable");

      // --force overrides, and the previous policy is reported.
      lines.length = 0;
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--tenant", "acme", "--max-concurrent", "5", "--force", "--json"], deps), 0);
      const forced = lastJson().declared;
      assert.equal(forced.overridden, true);
      assert.deepEqual(forced.previous, { maxConcurrent: 2, weight: 3 });
      assert.equal(lastJson().snapshot.tenants.find((row) => row.tenant === "acme").quota, 5);

      // Usage guards.
      assert.equal(await fleetMain(["tenant-quota", "--url", "x", "--schema", schema, "--tenant", "acme"], deps), 2, "--tenant without --max-concurrent is a usage error");
      assert.equal(await fleetMain(["tenant-quota", "--schema", schema], { ...deps, env: {} }), 2, "missing PG url is a usage error");
      t.diagnostic(`cli: declare/conflict/force ok schema=${schema}`);
    } finally {
      await pool.end().catch(() => {});
    }
  });
});

// ── A4: the CLI contract across a real process boundary ─────────────────────
//
// A3 drives fleetMain() in-process, where an exit code is just a return value.
// An operator meets the CLI as a process, and that is where a code can be lost
// (an unhandled rejection, a swallowed throw, process.exit ordering). This case
// spawns the real module in a child process and reads the real exit status.

test("A4: tenant-quota exit codes survive the real CLI process boundary (0 declared, 3 conflict, 2 usage, 0 forced)", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema) => {
    // The real front door an operator types, not a synthetic entry: facet.js
    // parses argv, dispatches to fleetMain and exits with its code, so a code
    // lost in dispatch, an unhandled rejection or a stray process.exit shows up
    // here and nowhere else.
    const cliPath = fileURLToPath(new URL("../../facet/cli/facet.js", import.meta.url));
    const run = (args, env = {}) =>
      spawnSync(process.execPath, [cliPath, "fleet", "tenant-quota", ...args], {
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, ...env },
      });
    const lastJson = (text) => {
      const lines = String(text ?? "").split("\n").filter((line) => line.trim().startsWith("{"));
      assert.ok(lines.length > 0, `no JSON line in output: ${text}`);
      return JSON.parse(lines.at(-1));
    };
    const base = ["--url", PG_URL, "--schema", schema, "--json"];
    try {
      const declared = run([...base, "--tenant", "proc", "--max-concurrent", "2"]);
      assert.equal(declared.status, 0, `declare exited ${declared.status}: ${declared.stderr}`);
      assert.equal(lastJson(declared.stdout).declared.maxConcurrent, 2);

      const conflict = run([...base, "--tenant", "proc", "--max-concurrent", "9"]);
      assert.equal(conflict.status, 3, `a conflicting declaration must exit 3, got ${conflict.status}: ${conflict.stderr}`);
      assert.equal(lastJson(conflict.stderr).error.code, "POLICY_CONFLICT");

      // No URL and no env: the CLI refuses to guess a database.
      const usage = run(["--schema", schema, "--tenant", "proc", "--max-concurrent", "9"], {
        AGENT_RUNNER_TENANT_QUOTA_PG_URL: "",
        FLOTILLA_PG_URL: "",
      });
      assert.equal(usage.status, 2, `a missing PG url must exit 2, got ${usage.status}: ${usage.stderr}`);
      assert.equal(lastJson(usage.stderr).error.code, "USAGE");

      const forced = run([...base, "--tenant", "proc", "--max-concurrent", "9", "--force"]);
      assert.equal(forced.status, 0, `--force must succeed, got ${forced.status}: ${forced.stderr}`);
      assert.equal(lastJson(forced.stdout).declared.overridden, true);

      const snapshot = run(base);
      assert.equal(snapshot.status, 0, snapshot.stderr);
      assert.equal(lastJson(snapshot.stdout).snapshot.tenants.find((row) => row.tenant === "proc").quota, 9);
      t.diagnostic(`real CLI: declare=0 conflict=3 usage=2 force=0 schema=${schema}`);
    } finally {
      // nothing to clean locally: the isolated schema (and its rows) drops with
      // withLedgerSchema, so a failure never leaves quota policy behind.
    }
  });
});

// ── A5: the waiter poll ceiling is reachable from the environment ───────────
//
// The v7 wakeup packet left `maxPollIntervalMs` unexposed: an operator whose
// NOTIFYs get lost (long-lived connection through a proxy that drops it) could
// not trade wakeup latency for poll load. The env var now reaches the runner's
// ledger, and the ledger reports the ceiling it actually uses.

test("A5: AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS reaches the ledger's poll ceiling (unset = default, invalid = default)", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  const { loadConfig } = await import("../config.js");
  const withEnv = (value) => loadConfig({ ...process.env, AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS: value });
  assert.equal(withEnv("250").tenantQueueMaxPollMs, 250);
  assert.equal(withEnv("").tenantQueueMaxPollMs, null, "unset/empty means 'use the ledger default'");
  assert.equal(withEnv("0").tenantQueueMaxPollMs, null, "0 is not a ceiling: it falls back to the default");
  assert.equal(withEnv("abc").tenantQueueMaxPollMs, null);

  await withLedgerSchema(async (schema) => {
    const pool = new Pool({ connectionString: PG_URL, max: 2 });
    try {
      const capped = createPostgresTenantQuotaLedger({
        pool,
        schema,
        log: quiet,
        pollIntervalMs: 5,
        maxPollIntervalMs: withEnv("250").tenantQueueMaxPollMs,
      });
      assert.equal(capped.stats().maxPollIntervalMs, 250, "the configured ceiling is the one in use");
      assert.equal(capped.stats().pollIntervalMs, 5);
      const uncapped = createPostgresTenantQuotaLedger({ pool, schema, log: quiet, pollIntervalMs: 5 });
      assert.equal(uncapped.stats().maxPollIntervalMs, 1000, "no env means the documented 1s default");
      await capped.close();
      await uncapped.close();
      t.diagnostic(`poll ceiling: env=250 → 250, unset → 1000, schema=${schema}`);
    } finally {
      await pool.end().catch(() => {});
    }
  });
});
