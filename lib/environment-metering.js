// Environment metering — per-environment usage aggregation + per-user rollup
// (openspec: virtualized-agent-environments, task 4.2).
//
// The billing inputs are per-agent-environment (envId) and roll up to the pool
// owner (userId). This is the pure aggregation over usage rows the collector
// emits; it never reads a live meter. All quantities are integers (CPU seconds,
// GB-hours, GB-months, egress GB, integer micro-USD) to avoid float drift.

const QTY = ["cpuSeconds", "memGbHours", "diskGbMonths", "egressGb", "budgetMicros"];

function zero() {
  const o = {};
  for (const k of QTY) o[k] = 0;
  return o;
}
function addInto(acc, row) {
  for (const k of QTY) {
    const n = Number(row?.[k]);
    if (Number.isFinite(n) && n > 0) acc[k] += n;
  }
}

/**
 * @param {Array<{envId:string, userId:string, cpuSeconds?:number, memGbHours?:number, diskGbMonths?:number, egressGb?:number, budgetMicros?:number}>} rows
 * @returns {{byEnv:Record<string,object>, byUser:Record<string,object>}}
 */
export function allocateUsageByEnv(rows = []) {
  const byEnv = {};
  const byUser = {};
  for (const row of rows) {
    const envId = String(row?.envId ?? "");
    if (!envId) continue; // never attribute usage to an unknown environment
    const userId = String(row?.userId ?? "");
    if (!byEnv[envId]) byEnv[envId] = { ...zero(), envId, userId };
    if (!byUser[userId]) byUser[userId] = zero();
    addInto(byEnv[envId], row);
    byUser[userId] ? addInto(byUser[userId], row) : null;
  }
  return { byEnv, byUser };
}

/**
 * Convert one turn's real resource fact (agent-runner/usage.js `resourceUsage`:
 * `{ cpu_ms, mem_mb_ms, ...tokens }`) into an env-attributed row for the
 * aggregation above. The turn knows its env/user from context; cpu_ms → seconds,
 * mem_mb_ms (MB·milliseconds) → GB·hours. Returns null when the turn carries no
 * measurable cpu/mem or no envId — absent must not become a zero row.
 *
 * @param {{envId:string, userId?:string, usage?:{cpu_ms?:number, mem_mb_ms?:number}}} args
 * @returns {{envId:string, userId:string, cpuSeconds:number, memGbHours:number}|null}
 */
export function turnUsageToEnvRow({ envId, userId = "", usage } = {}) {
  const id = String(envId ?? "");
  if (!id || !usage || typeof usage !== "object") return null;
  const cpuMs = Number(usage.cpu_ms);
  const memMbMs = Number(usage.mem_mb_ms);
  const cpuSeconds = Number.isFinite(cpuMs) && cpuMs > 0 ? cpuMs / 1000 : 0;
  const memGbHours = Number.isFinite(memMbMs) && memMbMs > 0 ? memMbMs / 1024 / 3_600_000 : 0;
  if (cpuSeconds === 0 && memGbHours === 0) return null;
  return { envId: id, userId: String(userId ?? ""), cpuSeconds, memGbHours };
}
