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
