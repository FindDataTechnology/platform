// A turn is reaped once its lease expires without a heartbeat refresh, so the
// heartbeat must fire and must do so at least twice per lease.
export function assertLeaseInvariant({ leaseMs, heartbeatMs } = {}) {
  const ok = Number.isFinite(leaseMs) && Number.isFinite(heartbeatMs)
    && heartbeatMs > 0 && leaseMs >= 2 * heartbeatMs;
  if (!ok) {
    const err = new Error(
      `LEASE_INVARIANT_BROKEN: leaseMs=${leaseMs} heartbeatMs=${heartbeatMs} (need heartbeatMs>0 and leaseMs>=2*heartbeatMs)`,
    );
    err.code = "LEASE_INVARIANT_BROKEN";
    throw err;
  }
  return true;
}
