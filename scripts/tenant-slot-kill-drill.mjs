#!/usr/bin/env node
// ── Tenant slot reclaim: multi-process kill drill (us-wxr-tenant-slot-sweep)
//
// The TTL reclaim tests prove the ledger logic in-process. This drill proves the
// two things that only show up across real processes:
//
//   1. A replica killed with SIGKILL (no release, no goodbyes) loses its slot to
//      the SURVIVORS' background sweep — not to the next admission, because the
//      tenant is idle and nobody knocks.
//   2. The freed slot reaches a waiter living in ANOTHER process through real
//      PostgreSQL LISTEN/NOTIFY: the parent waiter's poll timer is 60s away, so
//      an admission within a couple of seconds can only come from the NOTIFY.
//
// Layout: 3 child replicas each hold one slot for tenant `drill` (quota 3); the
// parent queues a 4th request, then SIGKILLs one child. Children run the same
// wiring as index.js (TTL 1200ms, heartbeat 300ms, sweep 600ms); the parent runs
// the sweep too, which is also what phase 2 needs (kill the rest).
//
//   node scripts/tenant-slot-kill-drill.mjs [--json]
//
// Uses AGENT_RUNNER_TENANT_QUOTA_PG_URL / FLOTILLA_PG_URL, else the local
// agent_runner_test database. Prints one JSON line and exits non-zero on failure.

import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import pg from "pg";

import {
  createPostgresTenantQuotaLedger,
  resolveSlotSweepInterval,
} from "../agent-runner/tenant-quota-ledger.mjs";

const { Client, Pool } = pg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SLOT_TTL_MS = 1_200;
const HEARTBEAT_MS = 300;
const SWEEP_MS = 600;

function childArgs({ schema, url, tenant }) {
  return [new URL(import.meta.url).pathname, "--child", "--url", url, "--schema", schema, "--tenant", tenant];
}

// ── Child replica: hold a slot, heartbeat it, run the sweep, stay alive ────
async function runChild({ url, schema, tenant }) {
  const pool = new Pool({ connectionString: url, max: 2 });
  const ledger = createPostgresTenantQuotaLedger({
    pool,
    schema,
    slotTtlMs: SLOT_TTL_MS,
    heartbeatIntervalMs: HEARTBEAT_MS,
    log: null,
  });
  await ledger.ensureSchema();
  await ledger.declarePolicy(tenant, { maxConcurrent: 3, weight: 1 });
  const lease = await ledger.acquire({ tenant, runnerId: `drill-child-${process.pid}`, holder: `child-${process.pid}` });
  const sweepMs = resolveSlotSweepInterval(SLOT_TTL_MS, SWEEP_MS);
  const timer = setInterval(() => {
    ledger.reclaimExpired({ trigger: "sweep" }).catch(() => {});
  }, sweepMs);
  timer.unref?.();
  process.stdout.write(`${JSON.stringify({ ready: true, pid: process.pid, slotId: lease.slotId, sweepMs })}\n`);
  const stop = async () => {
    clearInterval(timer);
    await ledger.close().catch(() => {});
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
  // Stay resident: a replica is a long-lived process, not a script.
  setInterval(() => {}, 1 << 30);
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
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
    try {
      await client.connect();
      await client.query("SELECT 1");
      return url;
    } catch {
      /* try the next candidate */
    } finally {
      await client.end().catch(() => {});
    }
  }
  return null;
}

function spawnChild(url, schema, tenant) {
  const child = spawn(process.execPath, childArgs({ schema, url, tenant }), {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(() => reject(new Error(`child ${child.pid} did not report ready in 15s`)), 15_000);
    child.stdout.on("data", (chunk) => {
      buffered += chunk.toString();
      for (const line of buffered.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.ready) {
            clearTimeout(timer);
            resolve(parsed);
            return;
          }
        } catch {
          /* partial line */
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      buffered += "";
      process.stderr.write(`[child ${child.pid}] ${chunk}`);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`child ${child.pid} exited early (code=${code})`));
    });
  });
  ready.catch(() => {});
  return { child, ready };
}

async function main() {
  const asJson = process.argv.includes("--json");
  const childIndex = process.argv.indexOf("--child");
  if (childIndex >= 0) {
    const readFlag = (name) => {
      const i = process.argv.indexOf(`--${name}`);
      return i >= 0 ? process.argv[i + 1] : null;
    };
    await runChild({ url: readFlag("url"), schema: readFlag("schema"), tenant: readFlag("tenant") });
    return;
  }

  const url = await resolvePgUrl();
  if (!url) {
    console.error("no reachable PostgreSQL: set AGENT_RUNNER_TENANT_QUOTA_PG_URL");
    process.exit(2);
  }
  const schema = `ar_kill_drill_${process.pid}_${Date.now().toString(36)}`;
  const tenant = "drill";
  const admin = new Pool({ connectionString: url, max: 2 });
  const children = [];
  const timeline = [];
  const at = (event, extra = {}) => timeline.push({ atMs: Date.now() - startedAt, event, ...extra });
  let startedAt = Date.now();
  let parentLedger = null;
  let parentPool = null;
  let waiterAbort = null;

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    parentPool = new Pool({ connectionString: url, max: 4 });
    // The parent replica: TTL + sweep like index.js, but a 60s poll ceiling so
    // the waiter can only be admitted by a real cross-process NOTIFY.
    parentLedger = createPostgresTenantQuotaLedger({
      pool: parentPool,
      schema,
      slotTtlMs: SLOT_TTL_MS,
      heartbeatIntervalMs: HEARTBEAT_MS,
      pollIntervalMs: 60_000,
      maxPollIntervalMs: 60_000,
      log: null,
    });
    await parentLedger.ensureSchema();
    await parentLedger.declarePolicy(tenant, { maxConcurrent: 3, weight: 1 });
    const parentSweep = setInterval(() => {
      parentLedger.reclaimExpired({ trigger: "sweep" }).catch(() => {});
    }, resolveSlotSweepInterval(SLOT_TTL_MS, SWEEP_MS));
    parentSweep.unref?.();

    // Independent LISTEN witness: it sees the NOTIFY payload whichever replica
    // publishes it, so "a sweep (not a release, not a knock) freed the slot" is
    // observed evidence rather than an inference from timing.
    const capture = new Client({ connectionString: url });
    const notices = [];
    capture.on("notification", (msg) => notices.push(msg?.payload ?? ""));
    await capture.connect();
    await capture.query(`LISTEN "${parentLedger.channel}"`);

    startedAt = Date.now();
    // Three child replicas fill the quota.
    for (let i = 0; i < 3; i += 1) {
      const handle = spawnChild(url, schema, tenant);
      children.push(handle);
      const info = await handle.ready;
      at("child_ready", { index: i, pid: info.pid, slotId: info.slotId });
    }
    const filled = await parentLedger.snapshot(tenant);
    if (filled.active !== 3) throw new Error(`expected 3 held slots before the kill, saw ${filled.active}`);

    // The parent queues a 4th request and will sleep on its 60s timer.
    waiterAbort = new AbortController();
    const queuedAt = Date.now();
    const waiter = parentLedger.acquire({
      tenant,
      runnerId: "drill-parent",
      holder: "parent-waiter",
      timeoutMs: 20_000,
      signal: waiterAbort.signal,
    });
    waiter.catch(() => {});
    // Wait until the waiter is actually parked (row exists + LISTEN connected).
    const parkedDeadline = Date.now() + 5_000;
    for (;;) {
      const snap = await parentLedger.snapshot(tenant);
      if (snap.waiting === 1 && parentLedger.stats().listenerConnected) break;
      if (Date.now() > parkedDeadline) throw new Error("parent waiter never parked");
      await sleep(20);
    }
    at("waiter_parked", { waiting: 1, notifications: parentLedger.stats().notificationsReceived });

    // SIGKILL one replica: no release, no SIGTERM handler, no goodbye.
    const victim = children[0];
    const killedPid = (await victim.ready).pid;
    const killAt = Date.now();
    victim.child.kill("SIGKILL");
    at("child_sigkilled", { pid: killedPid });

    const lease = await Promise.race([
      waiter,
      sleep(15_000).then(() => {
        throw new Error("parent waiter was never admitted after the kill");
      }),
    ]);
    const admittedAfterMs = Date.now() - killAt;
    const totalMs = Date.now() - queuedAt;
    at("waiter_admitted", { admittedAfterMs, totalMs, holder: lease.holder });

    const statsAfter = parentLedger.stats();
    const after = await parentLedger.snapshot(tenant);
    at("after_admission", {
      active: after.active,
      waiting: after.waiting,
      polls: statsAfter.polls,
      wakeups: statsAfter.wakeups,
      notifications: statsAfter.notificationsReceived,
      skippedOtherTenant: statsAfter.wakeupsSkippedOtherTenant,
    });
    const reclaims = parentLedger.listReclaims().filter((r) => r.trigger === "sweep");
    const sweepNotices = notices
      .map((payload) => {
        try {
          return JSON.parse(payload);
        } catch {
          return null;
        }
      })
      .filter((notice) => notice && notice.kind === "tenant_slot_reclaimed" && notice.trigger === "sweep");

    const checks = [];
    const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
    check(
      "a background sweep (not a release) reclaimed the killed replica's slot",
      after.active === 3 && sweepNotices.length >= 1,
      `active=${after.active} sweepNotifies=${sweepNotices.length} localSweepReclaims=${reclaims.length} tenant=${sweepNotices[0]?.tenant ?? "-"}`,
    );
    check(
      "reclaim happened on the TTL boundary, not on a knock (idle tenant)",
      admittedAfterMs >= SLOT_TTL_MS * 0.5 && admittedAfterMs <= SLOT_TTL_MS + 3 * SWEEP_MS + 2_000,
      `admitted ${admittedAfterMs}ms after SIGKILL (TTL ${SLOT_TTL_MS}ms, sweep ${SWEEP_MS}ms)`,
    );
    check(
      "the waiter was woken by cross-process NOTIFY, not its own poll timer",
      statsAfter.wakeups >= 1 && statsAfter.notificationsReceived >= 1 && statsAfter.polls <= 5,
      `wakeups=${statsAfter.wakeups} notifications=${statsAfter.notificationsReceived} polls=${statsAfter.polls} (timer was 60s away)`,
    );
    check("the notice was scoped to this tenant", statsAfter.wakeupsSkippedOtherTenant === 0, "skipped=0");

    // Phase 2: kill the remaining two and confirm the parent's own sweep keeps
    // the ledger honest with no traffic at all.
    for (const handle of children.slice(1)) {
      handle.child.kill("SIGKILL");
    }
    const drainDeadline = Date.now() + SLOT_TTL_MS + 6 * SWEEP_MS;
    let drained = null;
    while (Date.now() < drainDeadline) {
      // eslint-disable-next-line no-await-in-loop
      const snap = await parentLedger.snapshot(tenant);
      if (snap.active === 1) {
        drained = snap;
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      await sleep(100);
    }
    at("drained", { active: drained?.active ?? null });
    check(
      "sweep alone drains every dead replica's slot (no waiting request needed)",
      drained?.active === 1,
      `active=${drained?.active} (only the parent's own slot should remain)`,
    );

    await lease.release();
    await capture.end().catch(() => {});
    const result = {
      ok: checks.every((c) => c.ok),
      schema,
      tenant,
      slotTtlMs: SLOT_TTL_MS,
      heartbeatMs: HEARTBEAT_MS,
      sweepMs: SWEEP_MS,
      timeline,
      checks,
    };
    if (asJson) console.log(JSON.stringify(result));
    else {
      console.log(`tenant slot kill drill: ${result.ok ? "PASS" : "FAIL"} (schema=${schema})`);
      for (const c of checks) console.log(`  ${c.ok ? "✔" : "✖"} ${c.name} — ${c.detail}`);
      console.log(`  timeline: ${timeline.map((t) => `${t.atMs}ms ${t.event}`).join(" → ")}`);
    }
    process.exitCode = result.ok ? 0 : 1;
  } finally {
    waiterAbort?.abort();
    for (const handle of children) {
      try {
        handle.child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
    await sleep(200);
    await parentLedger?.close().catch(() => {});
    await parentPool?.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

await main();
