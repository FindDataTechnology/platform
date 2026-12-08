// Test-only, one-shot failure injection for the dsh boot retry ladder.
//
// keep-one-satellite-host-per-cell 4.3 needs a REAL fail→retry on a live cell:
// the first initDshAgent must fail after the per-cell satellite host started but
// BEFORE ctx.dshBridge exists, so the retry ladder's `!ctx.dshBridge` branch
// re-enters initDshAgent and calls ensureSatelliteHost a second time. Any later
// failure (e.g. the startDshRuntime handshake) leaves a bridge behind and the
// ladder only restarts it — it never exercises the singleton guard.
//
// Default off. DSH_INIT_FAIL_ONCE=1 throws exactly once per process with a
// message the classifier already treats as transient ("timed out"), so the
// ladder retries instead of giving up on a permanent shape. Production must not
// set this; it exists so an operator can drill the retry path without killing a
// real dsh child or corrupting the shared MCP host.
let consumed = false;

export function maybeFailDshInitOnce(env = process.env) {
  if (consumed) return;
  if (String(env?.DSH_INIT_FAIL_ONCE ?? "") !== "1") return;
  consumed = true;
  const err = new Error("dsh initialize handshake timed out (injected once by DSH_INIT_FAIL_ONCE=1)");
  err.code = "DSH_INIT_FAIL_ONCE";
  throw err;
}

// The test process must be able to arm the injector more than once (the live
// cell drills and the unit test share one module instance). Not exported for
// production paths.
export function resetDshInitFailureInjectionForTest() {
  consumed = false;
}
