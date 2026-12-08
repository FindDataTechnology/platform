// ── The bridge's MCP row shape, with no dependencies ─────────────────────────
//
// Lives in its own module so BOTH consumers can import it without dragging the
// satellite host (and the MCP SDK behind it) into every `manager.js` import:
// the composer builds rows through this, and `fleet-bridge.js` starts the host
// those rows point at. One shape, one place — a second inlined copy is how the
// row and the endpoint drift apart silently.
//
// Deliberately carries NO identity: one patch serves every home in the pack, so
// an env-borne member id here would sign other members' work. Identity arrives
// per turn as `turn_token`.
//
// The bridge mount base + the runner's bearer ride in `headers`, not in the
// satellite's env: `fleet`/`fleet-architect` are SHARED satellites (one child
// per cell serves every runtime), and a secret in that child's env is readable
// by every member's process — `scripts/test-mcp-satellite-sharing.mjs` fails on
// exactly that shape. Headers are per-request, which is also the shape the
// identity channel already uses.
//
// `failOnStartupError: false` matches `mcpEntry()` in compose.js on purpose:
// visibility does NOT come from making composition fail (that would turn a
// crash of one loopback host into every home refusing to start). It comes from
// the boot-time probe + `<homeRoot>/.fleet-bridge-status.json`, plus the child
// returning the door's 401/503 verbatim at call time.

// `x-fleet-bridge-base` is the GATEWAY mount (`<url>/api/runner-fleet`), NOT the
// satellite origin in `url`: the child composes `${base}${"/fleets/report"}` /
// `${base}${"/architect/fleets"}`, so an origin-shaped base sends every call to
// the satellite host with a path no mount matches and the tool answers
// `unknown satellite endpoint` — while the mount itself stays healthy. Measured
// live 2026-11-15: rows correct, host up, `/fleet/mcp` handshaking, tool calls
// failing. With no base there is no honest row to build (a row that looks fine
// and 404s on first use is exactly what this module exists to prevent).

export const FLEET_BRIDGE_SERVERS = Object.freeze(["fleet", "fleet-architect"]);

// Which bridge SERVER each tool leaf belongs to (scope-fleet-bridge-by-role 1.2).
// The `fleet` satellite serves reporting/dispatch; `fleet-architect` is the
// composition write face (fleet_apply/fleet_draft) plus architect reads. A role
// that may not reach a server's tools must not even get its row — that is how
// fleet_apply stays out of every non-conductor's hands.
const BRIDGE_SERVER_TOOLS = Object.freeze({
  fleet: [
    "report_status", "escalate", "dispatch", "decision",
    "fleet_report", "fleet_escalate",
  ],
  "fleet-architect": [
    "fleet_apply", "fleet_draft",
    "fleet_list", "fleet_spec_read", "fleet_turns_read",
  ],
});

// Default per-role tool sets (1.2). conductor owns the composition write; every
// other role is report + (escalate|decision) only. Deliberately NO fleet_apply /
// fleet_draft outside conductor — a default that leaked them would hand the
// write face to a worker with no declaration at all.
export const DEFAULT_ROLE_TOOLS = Object.freeze({
  conductor: Object.freeze([
    "report_status", "escalate", "dispatch", "decision",
    "fleet_list", "fleet_spec_read", "fleet_turns_read",
  ]),
  worker: Object.freeze(["report_status", "escalate"]),
  reviewer: Object.freeze(["report_status", "escalate"]),
  verifier: Object.freeze(["report_status", "escalate"]),
  steward: Object.freeze(["report_status", "escalate", "decision"]),
});

/**
 * The set of bridge server names a role may get, given its allowed tool leaves.
 * `undefined`/`null` → `null` (legacy: keep every server, byte-identical to
 * before this filter existed). An array → the Set of servers that hold at least
 * one allowed tool; `[]` → empty Set → zero rows (the role gets no bridge).
 */
export function roleServerFilter(allowedTools) {
  if (allowedTools === undefined || allowedTools === null) return null;
  const allowed = new Set(allowedTools);
  const keep = new Set();
  for (const [server, tools] of Object.entries(BRIDGE_SERVER_TOOLS)) {
    if (tools.some((t) => allowed.has(t))) keep.add(server);
  }
  return keep;
}

// ACP path's reason for NOT composing bridge rows (owner empty / public-facing).
// Written by the ACP spawn path in manager.js; read by fleet-bridge.js to fold
// into the bridge status the board consumes. Module-level because both modules
// share this one — no new import path needed.
let acpSkipReason = null;

/** Record why the ACP path skipped bridge rows (no owner, public-facing).
 *  Pass null to clear (e.g. when the bridge IS attached). */
export function recordAcpBridgeSkip(reason) {
  acpSkipReason = reason == null ? null : String(reason);
}

/** Read the ACP skip reason (for fleet-bridge.js to merge into status). */
export function acpBridgeSkipReason() {
  return acpSkipReason;
}

// The one honest answer both row shapes build from: `{servers:[{serverName,
// url, headers}]}` with the header RECORD (dsh shape). Null when there is no
// host or no gateway mount — a row that looks fine and 404s on first use is
// exactly what this module exists to prevent, so neither shape invents one.
export function fleetBridgeEndpoint(origin, { token = "", owner = "", bridgeBase = "", hostToken = "", identity = null, allowedTools = undefined } = {}) {
  if (!origin) return null;
  const base = String(bridgeBase || "").trim().replace(/\/+$/, "");
  if (!base) {
    console.warn(
      "[fleet-bridge-rows] bridgeBase missing — not composing fleet rows (the base must be the gateway mount, e.g. <url>/api/runner-fleet, never this satellite's origin)",
    );
    return null;
  }
  // Per-role server trim (scope-fleet-bridge-by-role). A null filter = legacy
  // (keep all servers). A non-null Set removes any server whose tools the role
  // may not reach — an empty Set yields zero servers, hence zero rows.
  const keepServers = roleServerFilter(allowedTools);
  const servers = keepServers
    ? FLEET_BRIDGE_SERVERS.filter((s) => keepServers.has(s))
    : FLEET_BRIDGE_SERVERS;
  const headers = {
    // The endpoint's credential: proves this caller is the runner, not a
    // same-container process forging the X-Fleet-* identity headers.
    ...(hostToken ? { "x-fleet-host-token": hostToken } : {}),
    // The host turns these into the reserved `__fleetBridge` argument per
    // request; the child never reads a secret from its own environment.
    "x-fleet-bridge-base": base,
    ...(token ? { "x-fleet-bridge-token": token } : {}),
    // 主人的坐标（4.4）：一行一套、按 agent 的部署者邮箱生成，所以同一
    // pod 上别人的 home 拿着自己那一行时读到的是自己的舰队。缺它时网关
    // 门回 400（宁可报错，也不拿某个默认 cell 顶替——那会把一个人的工
    // 作记进另一个人的账本）。
    ...(owner ? { "x-fleet-bridge-owner": String(owner).trim().toLowerCase() } : {}),
    // 岗位坐标（give-acp-members-fleet-attribution 2.1）：只在逐 agent 的行上
    // 成立（一个 patch 只服务一个 home）。卫星 host 按请求读这三个头注入
    // `__fleetIdentity`——与 dsh 读侧同一套键名。缺 fleetId/memberId 则不写，
    // 让上报回落到「唯一在飞回合」而不是伪造一个坐标。
    ...(identity?.fleetId && identity?.memberId
      ? {
          "x-fleet-fleet-id": String(identity.fleetId),
          "x-fleet-member-id": String(identity.memberId),
          ...(identity.persona ? { "x-fleet-persona": String(identity.persona) } : {}),
        }
      : {}),
  };
  return {
    servers: servers.map((serverName) => ({ serverName, url: `${origin}/${serverName}/mcp`, headers })),
  };
}

export function fleetBridgeMcpRows(origin, opts = {}) {
  const endpoint = fleetBridgeEndpoint(origin, opts);
  if (!endpoint) return [];
  return endpoint.servers.map(({ serverName, url, headers }) => ({
    id: `mcp-${serverName}`,
    name: "@deepseek-ai/dsh-mcp-client",
    config: { serverName, failOnStartupError: false, transport: "streamable-http", url, headers },
  }));
}

// ACP's wire shape: the installed SDK's McpServerHttp — `headers` is an ARRAY
// of {name,value} entries, not a record (see compose-acp.js::acpMcpServers).
// Same endpoint, same gate: an ACP post on the same fleet gets the same tools.
export function fleetBridgeAcpRows(origin, opts = {}) {
  const endpoint = fleetBridgeEndpoint(origin, opts);
  if (!endpoint) return [];
  return endpoint.servers.map(({ serverName, url, headers }) => ({
    type: "http",
    name: serverName,
    url,
    headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
  }));
}
