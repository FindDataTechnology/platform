// Post-roll pre-warm (openspec: copilot-wake-latency 5.1).
//
// A deployment roll parks every non-destroyed cell as `suspended`; the first
// human to type then pays the full 12–50s wake. This pass pays a BOUNDED part
// of that bill at boot, for the cells most likely to be typed into first:
// suspended, on-demand, owned, and recently used.
//
// Bounded on purpose:
//   * at most `concurrency` wakes in flight (the spawner is a shared resource);
//   * each cell gets at most one pre-warm per `cooldownMs` (a crash-looping
//     gateway restarting twice must not stampede);
//   * only rows with an owner email and recent traffic — anonymous/demo cells
//     are never pre-warmed (they are cheap to drop and their owners are not
//     waiting on a first message).
//
// Best-effort by contract: any ensure failure is logged and skipped.

export function createPrewarmPass({
  list,
  ensure,
  now = () => Date.now(),
  freshnessMs = 6 * 3600_000,
  // 1-CPU pod 上多个 cell 同时冷启把 profile 段拉到 47s（2026-12-02 [wake-sub]）。
  // Serial by default: the heavy boot work (compose/write/briefs) contends for
  // one pod's CPU, so warming two at once made both slower than warming them
  // one after another. Deployments with headroom can raise PREWARM_CONCURRENCY.
  concurrency = Number(process.env.PREWARM_CONCURRENCY) || 1,
  cooldownMs = 10 * 60_000,
  // One random start delay for the whole pass — a roll restarts every gateway
  // at the same moment, so a fixed delay would still stampede.
  jitterMs = Number.isFinite(Number(process.env.PREWARM_JITTER_MS))
    ? Number(process.env.PREWARM_JITTER_MS)
    : 15_000,
  random = Math.random,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = (line) => console.log(line),
}) {
  const lastWarm = new Map();

  async function run() {
    const t = now();
    const candidates = (list() || []).filter((row) => {
      if (row.state !== "suspended") return false;
      if (row.policy !== "on_demand") return false;
      if (!row.ownerEmail) return false;
      const seen = Number(row.lastUserTrafficAt || 0);
      if (!seen || t - seen > freshnessMs) return false;
      const prev = lastWarm.get(row.cellId);
      if (prev !== undefined && t - prev < cooldownMs) return false;
      return true;
    });
    if (candidates.length > 0 && jitterMs > 0) {
      await sleep(Math.floor(random() * jitterMs));
    }
    let warmed = 0;
    const queue = [...candidates];
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (;;) {
        const row = queue.shift();
        if (!row) return;
        lastWarm.set(row.cellId, now());
        try {
          await ensure({ email: row.ownerEmail, groups: [] });
          warmed += 1;
        } catch (err) {
          log(`[prewarm] ${row.cellId} (${row.ownerEmail}) failed: ${err?.message || err}`);
        }
      }
    });
    await Promise.all(workers);
    const skipped = candidates.length - warmed;
    if (candidates.length > 0) log(`[prewarm] warmed ${warmed}/${candidates.length} recently-active cells (${skipped} failed)`);
    return { warmed, failed: skipped, considered: candidates.length };
  }

  return { run };
}
