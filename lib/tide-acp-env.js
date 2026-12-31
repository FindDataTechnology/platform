// ACP initialize watchdog defaults to 30s inside the harness adapter. On
// macOS/8GB hosts running several Tide lanes, doubao CLI startup routinely
// takes longer than that. Keep a configurable floor in every Tide-spawned
// facet/ACP child, even when the supervisor was started outside tide-launch.sh.

export const TIDE_ACP_STARTUP_TIMEOUT_MS_DEFAULT = 120000;

export function resolveTideAcpStartupTimeoutMs(env = process.env) {
  const value = Number(env?.ACP_STARTUP_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : TIDE_ACP_STARTUP_TIMEOUT_MS_DEFAULT;
}

export function withTideAcpStartupTimeout(env = process.env) {
  return {
    ...(env ?? {}),
    ACP_STARTUP_TIMEOUT_MS: String(resolveTideAcpStartupTimeoutMs(env)),
  };
}