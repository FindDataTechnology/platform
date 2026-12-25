// ── Runner-side fleet bridge (add-fleet-bridge-endpoint-for-agent-runner 2.1) ─
//
// Why this exists: a fleet post running on an agent-runner pod could not reach
// its own fleet tools at all. Measured 2026-11-14 on the live runner: 19
// `mcp.patch.yml`, ZERO containing `fleet`; the cell's satellites listen on
// 127.0.0.1 only, and the platform bridge's trust is "loopback AND no
// x-forwarded-email" — a runner pod is neither. The row was not missing by
// accident, there was nothing for it to point at.
//
// What this module starts: ONE satellite host per runner pod (the same
// `createMcpSatelliteHost` the cell uses) serving the fleet MCP children at
// `/<name>/mcp`. Homes get plain streamable-http rows pointing at that loopback
// origin, which keeps `mcpEntry()` and the patch format unchanged.
//
// Identity deliberately does NOT live here. The runner hosts many homes per pod
// with one shared patch, so a member id in the child's env would make every
// home in the pack report as that member (that is a signature on someone else's
// work, not a weaker identity). The per-turn `turn_token` the platform writes
// into the round's prompt is the channel, and it is carrier-independent.
//
// Failure visibility (design 1.3): `failOnStartupError: false` turns "the row
// is there but the endpoint is dead" into "the tool is simply absent", which is
// indistinguishable from a pack that never declared it. So this module refuses
// to hand back a URL it could not prove: it probes the platform route first and
// records the outcome at `<homeRoot>/.fleet-bridge-status.json` — a fact
// something can fail on, instead of a log line nobody reads.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpSatelliteHost } from "../server/mcp-satellite-host.js";
import { FLEET_BRIDGE_SERVERS, fleetBridgeMcpRows, acpBridgeSkipReason, bridgeTrimRecord } from "./fleet-bridge-rows.js";

export { fleetBridgeMcpRows };

export const FLEET_BRIDGE_STATUS_FILE = ".fleet-bridge-status.json";

// The gateway mount the children call (`/api/runner-fleet/fleets/*` and
// `/api/runner-fleet/architect/*` — server.js registers both). ONE constant for
// the child env and the row header: the header is what actually reaches the
// child per call, so a base derived twice is a base that can drift into
// `unknown satellite endpoint`.
export const FLEET_BRIDGE_MOUNT = "/api/runner-fleet";

// The satellites a runner-hosted post needs: the report/decision lane, plus the
// read-only architect face (fleet_list). Draft/apply are NOT mounted on the
// runner side, so the child's write verbs cannot be used even if the model asks.
export const RUNNER_FLEET_SATELLITES = FLEET_BRIDGE_SERVERS;

const SCRIPT_FOR = {
  fleet: "fleet-mcp.js",
  "fleet-architect": "fleet-architect-mcp.js",
};

export function fleetBridgeStatusPath(homeRoot) {
  return path.join(homeRoot, FLEET_BRIDGE_STATUS_FILE);
}

// In-memory mirror of the last recorded status, so the heartbeat sampler can
// report bridge state without reading the file on every tick. Updated by
// recordFleetBridgeStatus (the single write path); null until the first record.
let lastStatus = null;

/** The most recent bridge status, or null if none has been recorded yet.
 *  Merges the ACP path's skip reason (give-acp-members-fleet-tools 3.1) so the
 *  board can read "skipped: no owner" instead of a silent absence, and folds
 *  the last per-role trim (scope-fleet-bridge-by-role 2.2) so a role-trimmed
 *  row set reads as `{trimmed:[…], reason:"not_in_face"}` rather than a
 *  silently missing tool. */
export function fleetBridgeLastStatus() {
  const skip = acpBridgeSkipReason();
  const trim = bridgeTrimRecord();
  if (!lastStatus && skip) {
    return { state: "skipped", reason: skip, ...(trim ? { trim } : {}) };
  }
  if (lastStatus && skip) {
    // The ACP lane has no bridge rows; report that as the state the board
    // reads, keeping the boot-probe verdict alongside it so bridge health is
    // not lost.
    return { ...lastStatus, state: "skipped", acpSkip: skip, ...(trim ? { trim } : {}) };
  }
  if (lastStatus && trim) return { ...lastStatus, trim };
  // No recorded status yet: a trim alone is a fact worth showing, not a state.
  if (!lastStatus && trim) return { trim };
  return lastStatus;
}

/** Record the outcome where a judge can read it. Never throws: status I/O must
 * not be able to take the runner down. */
export function recordFleetBridgeStatus(homeRoot, status, log = console) {
  lastStatus = status;
  try {
    writeFileSync(fleetBridgeStatusPath(homeRoot), `${JSON.stringify(status, null, 2)}\n`);
  } catch (err) {
    log.warn?.(`[agent-runner:fleet-bridge] status write failed: ${err?.message || err}`);
  }
  const how = status.state === "ok" ? "ready" : status.state;
  log.log?.(`[agent-runner:fleet-bridge] ${how}: ${status.reason ?? status.origin ?? ""}`);
  return status;
}

/**
 * Probe the runner-facing platform route with the SAME bearer the child will
 * use. A probe that only checked reachability would pass while the token is
 * wrong — which is exactly the failure that looks like "tools are missing".
 *
 * The gateway door (add-fleet-bridge-endpoint-for-agent-runner 4.3) answers
 * `400 x-fleet-owner is required` to a caller that presents a VALID bearer but
 * no owner — and boot-time is exactly such a caller: the owner is a per-agent
 * coordinate, while this probe runs once per pod before any agent is composed.
 * So 400-with-that-error is the success signal here: it proves the request got
 * past the token check, which is the only thing the probe can know at boot.
 * Treating it as a failure would leave every healthy pod at `state:"missing"`;
 * treating 401/503 as success would hide the real thing the probe is for.
 */
export async function probeRunnerFleetBridge({ url, token, fetchImpl = fetch, timeoutMs = 8_000 }) {
  const res = await fetchImpl(`${url}/api/runner-fleet/architect/fleets`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.ok) return true;
  const body = await res.json().catch(() => ({}));
  const error = String(body?.error ?? "");
  if (res.status === 400 && /x-fleet-owner/i.test(error)) return true;
  throw new Error(`HTTP ${res.status}${error ? ` ${error}` : ""}`);
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0] != null ? String(v[0]) : "";
      return v != null ? String(v) : "";
    }
  }
  return "";
}

/**
 * Runner 侧 MCP host 的 RBAC adapter：不自己存策略，把调用坐标（server/tool/
 * args + turn_token 或岗位头）走 runner bearer 送回平台 `/api/runner-fleet/rbac/authorize`，
 * 由平台唯一裁决点决定并落 `fleet_rbac_decisions`。
 *
 * 为什么 identity 不能只靠 headers：dsh 的共享 patch 一行服务所有 home，身份在
 * 每轮 `turn_token` 参数里；所以 phase=call 需要从 args 取 turn_token。没有身份
 * 时 call 一律 fail-closed；phase=list 没有参数/回合，只能按工具面投影（list 本来
 * 就不是安全边界，真正拦截在 call）。
 */
export function createRunnerFleetRbacAdapter({
  url,
  token,
  fetchImpl = fetch,
  log = console,
  timeoutMs = 5000,
} = {}) {
  if (!url || !token) throw new TypeError("createRunnerFleetRbacAdapter requires url and token");
  const endpoint = `${String(url).replace(/\/+$/, "")}/api/runner-fleet/rbac/authorize`;
  return {
    async decide({ server, tool, args = {}, headers = {}, phase = "call" } = {}) {
      const turnToken = typeof args?.turn_token === "string" ? args.turn_token.trim() : "";
      const fleetId = headerValue(headers, "x-fleet-fleet-id").trim();
      const memberId = headerValue(headers, "x-fleet-member-id").trim();
      const persona = headerValue(headers, "x-fleet-persona").trim();
      const identity = fleetId && memberId ? { fleetId, memberId, ...(persona ? { persona } : {}) } : null;
      if (phase === "list" && !turnToken && !identity) {
        return {
          allowed: true,
          verdict: "allow",
          reason: "Runner tools/list 无逐回合身份，仅做工具面投影；tools/call 时强制裁决",
          policyId: null,
        };
      }
      if (!turnToken && !identity) {
        return {
          allowed: false,
          verdict: "default-deny",
          reason: "缺少可验证的回合/岗位身份，Runner MCP 调用 fail-closed",
          policyId: null,
        };
      }
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({
            server,
            tool,
            args: args && typeof args === "object" ? args : {},
            phase,
            ...(turnToken ? { turnToken } : {}),
            ...(identity ? { identity } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body || typeof body.allowed !== "boolean") {
          const why = body?.error || `HTTP ${res.status}`;
          log.warn?.(`[agent-runner:fleet-bridge] RBAC remote authorize failed (${why}) — fail-closed`);
          return {
            allowed: false,
            verdict: "default-deny",
            reason: `远端 RBAC 裁决失败（${why}）fail-closed`,
            policyId: null,
          };
        }
        return {
          allowed: body.allowed,
          verdict: body.verdict ?? (body.allowed ? "allow" : "default-deny"),
          reason: body.reason ?? "",
          policyId: body.policyId ?? null,
        };
      } catch (err) {
        log.warn?.(`[agent-runner:fleet-bridge] RBAC remote authorize error: ${err?.message || err} — fail-closed`);
        return {
          allowed: false,
          verdict: "default-deny",
          reason: `远端 RBAC 裁决异常（fail-closed）：${err?.message || err}`,
          policyId: null,
        };
      }
    },
  };
}

/**
 * Start the per-pod fleet bridge. Returns `{ origin, base, host, status }` where
 * `origin` is null unless the probe AND the host both succeeded — callers add
 * MCP rows only when `origin` is non-null.
 *
 * Boot-time is the WORST moment for a single probe: the pod comes up while the
 * platform itself may be mid-roll (measured live 2026-11-14/15 — three times a
 * probe fired inside the rollout window and the pod stayed `missing` for its
 * whole life, because nothing retries). So a failed probe also arms a recovery
 * timer (see `scheduleRunnerFleetBridgeRecovery`); `index.js` calls it and the
 * handle flips in place on the first successful probe.
 */
export async function attachRunnerFleetBridge({
  url,
  token,
  homeRoot,
  log = console,
  fetchImpl = fetch,
  satellites = RUNNER_FLEET_SATELLITES,
  rbac = null,
} = {}) {
  const at = new Date().toISOString();
  const base = { url: url ?? null, at };
  if (!url || !token) {
    return {
      origin: null,
      host: null,
      base: null,
      url: url ?? null,
      token: token ?? null,
      homeRoot,
      log,
      fetchImpl,
      rbac,
      status: recordFleetBridgeStatus(
        homeRoot,
        { ...base, state: "off", reason: "AGENT_RUNNER_FLEET_BRIDGE_URL/TOKEN not set" },
        log,
      ),
    };
  }
  try {
    await probeRunnerFleetBridge({ url, token, fetchImpl });
  } catch (err) {
    return {
      origin: null,
      host: null,
      base: null,
      url,
      token,
      homeRoot,
      log,
      fetchImpl,
      rbac,
      status: recordFleetBridgeStatus(
        homeRoot,
        { ...base, state: "missing", reason: `probe failed: ${err?.message || err}` },
        log,
      ),
    };
  }
  const env = {
    ...process.env,
    FLEET_ARCHITECT_MCP_URL: String(url).replace(/\/+$/, ""),
    FLEET_MCP_BRIDGE_PREFIX: FLEET_BRIDGE_MOUNT,
    FLEET_MCP_BRIDGE_TOKEN: token,
  };
  const specs = satellites
    .filter((name) => SCRIPT_FOR[name])
    .map((name) => ({
      name,
      // Same discipline as the cell wiring: pin our own binary, never PATH.
      command: process.execPath,
      args: [fileURLToPath(new URL(`../server/${SCRIPT_FOR[name]}`, import.meta.url))],
      env,
    }));
  const hostToken = randomBytes(24).toString("hex");
  const host = createMcpSatelliteHost({ satellites: specs, port: 0, logger: log, authToken: hostToken, rbac });
  try {
    await host.start();
  } catch (err) {
    await host.stop().catch(() => {});
    return {
      origin: null,
      host: null,
      url,
      token,
      homeRoot,
      log,
      fetchImpl,
      rbac,
      status: recordFleetBridgeStatus(
        homeRoot,
        { ...base, state: "missing", reason: `satellite host failed to start: ${err?.message || err}` },
        log,
      ),
    };
  }
  const origin = `http://127.0.0.1:${host.port}`;
  // The gateway mount (not `origin`): the rows put THIS in `x-fleet-bridge-base`
  // and the child appends `/fleets/…`. Recorded in the status file too, so a
  // `unknown satellite endpoint` report can be diagnosed without a shell.
  const bridgeBase = `${String(url).replace(/\/+$/, "")}${FLEET_BRIDGE_MOUNT}`;
  const status = recordFleetBridgeStatus(homeRoot, { ...base, base: bridgeBase, state: "ok", origin }, log);
  return { origin, base: bridgeBase, host, url, token, hostToken, homeRoot, log, fetchImpl, rbac, status };
}

/**
 * Historical entry point. Same behavior as `attachRunnerFleetBridge` (one
 * probe, attach-or-record); recovery is opt-in via the scheduler below.
 */
export async function startRunnerFleetBridge(options = {}) {
  return attachRunnerFleetBridge(options);
}

/**
 * Boot-time probe retry, in the background. A single probe raced the platform
 * rollout window three times in one day (2026-11-14/15): the pod stayed
 * `missing` for its whole life while the SAME call from the same pod succeeded
 * seconds later. Retry with a bounded budget; on the first success flip the
 * handle in place (rows are composed per spawn, so the next agent home picks
 * the bridge up with no restart) and rewrite the status file.
 *
 * Returns the timer (caller owns clearing it on shutdown), or null when there
 * is nothing to recover (already ok, or off by config — an env-absence is a
 * decision, not a transient, so it must NOT silently turn itself on).
 */
export function scheduleRunnerFleetBridgeRecovery(
  handle,
  {
    intervalMs = 10_000,
    maxAttempts = 30,
    // After the fast budget is spent, keep probing at a slow cadence FOREVER
    // (2026-12-13: give-up was a life sentence — the platform rollout window
    // outlasted the 5-minute budget and the bridge stayed "missing" for good,
    // while the same probe succeeded seconds later. A failed boot probe is a
    // transient, never a verdict).
    slowIntervalMs = 60_000,
    fetchImpl = null,
    attachImpl = attachRunnerFleetBridge,
    setIntervalImpl = setInterval,
    clearIntervalImpl = clearInterval,
    rbac = null,
  } = {},
) {
  if (!handle || handle.origin) return null;
  if (!handle.url || !handle.token) return null;
  const fetchFn = fetchImpl ?? handle.fetchImpl ?? fetch;
  const log = handle.log ?? console;
  let attempts = 0;
  let timer = null;
  const tick = async () => {
    attempts += 1;
    let probeError = null;
    try {
      await probeRunnerFleetBridge({ url: handle.url, token: handle.token, fetchImpl: fetchFn });
    } catch (err) {
      probeError = err?.message || String(err);
    }
    if (probeError) {
      if (attempts >= maxAttempts && !handle.slowRearmed) {
        // Downgrade, not death: re-arm at the slow cadence after this tick.
        handle.slowRearmed = true;
        recordFleetBridgeStatus(
          handle.homeRoot,
          { url: handle.url, at: new Date().toISOString(), state: "missing", reason: `probe still failing after ${attempts} fast attempts: ${probeError}; retrying every ${Math.round(slowIntervalMs / 1000)}s` },
          log,
        );
        log.warn?.(`[agent-runner:fleet-bridge] fast budget spent after ${attempts} attempts (${probeError}) — re-arming at ${slowIntervalMs}ms`);
        clearIntervalImpl(timer);
        timer = setIntervalImpl(tick, slowIntervalMs);
        if (typeof timer?.unref === "function") timer.unref();
      }
      return;
    }
    clearIntervalImpl(timer);
    const attached = await attachImpl({
      url: handle.url,
      token: handle.token,
      homeRoot: handle.homeRoot,
      log,
      fetchImpl: fetchFn,
      rbac: rbac ?? handle.rbac ?? null,
    });
    if (attached.origin) {
      handle.origin = attached.origin;
      handle.base = attached.base;
      handle.host = attached.host;
      handle.status = attached.status;
      log.log?.(`[agent-runner:fleet-bridge] recovered after ${attempts} attempt(s): ${handle.origin}`);
    }
  };
  timer = setIntervalImpl(tick, intervalMs);
  if (typeof timer?.unref === "function") timer.unref();
  return timer;
}
