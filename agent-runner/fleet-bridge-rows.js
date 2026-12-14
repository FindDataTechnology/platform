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
// The `fleet` satellite serves the reporting/dispatch/decision lane;
// `fleet-architect` is the composition write face (fleet_apply/fleet_draft) plus
// architect reads. A role that may not reach a server's tools must not even get
// its row — that is how `fleet_apply` stays out of every non-conductor's hands.
//
// Leaves are copied from the satellites' own declaration lists
// (server/fleet-mcp.js TOOLS, server/fleet-architect-mcp.js
// FLEET_ARCHITECT_TOOLS) rather than imported: this module is the dependency-
// free half (see the header), and a rename there must land here in the same
// change or the row silently stops matching a real tool.
export const FLEET_BRIDGE_SERVER_TOOLS = Object.freeze({
  fleet: Object.freeze([
    "report_status",
    "escalate",
    "dispatch_post",
    "decision_queue",
    "decision_resolve",
    "decision_escalate_to_owner",
    "auditor_submit_verdict",
  ]),
  "fleet-architect": Object.freeze([
    "fleet_list",
    "fleet_spec_read",
    "fleet_draft",
    "fleet_apply",
    "fleet_turns_read",
    "guidance_list",
    "guidance_submit",
  ]),
});

// Tool families (the change speaks of "report / dispatch / decision"). A caller
// may name the family instead of its leaves; expansion happens before the
// per-server match, so a family word keeps the same server a leaf would.
const TOOL_FAMILIES = Object.freeze({
  report: Object.freeze(["report_status"]),
  dispatch: Object.freeze(["dispatch_post"]),
  decision: Object.freeze(["decision_queue", "decision_resolve", "decision_escalate_to_owner"]),
});

function expandToolLeaf(name) {
  const key = typeof name === "string" ? name.trim() : "";
  if (!key) return [];
  const family = TOOL_FAMILIES[key];
  return family ? [...family] : [key];
}

// Default per-role tool sets (1.2) — the shared table both lanes read.
// conductor: report/escalate/dispatch/decision + architect READS. It does not
//   list fleet_apply/fleet_draft, yet keeps the `fleet-architect` row through
//   those reads — the conductor is the one role the write face belongs to.
// worker/reviewer/verifier: report + escalate only → the `fleet` row alone
//   (`fleet-architect`, hence fleet_apply, is not even mounted).
// steward: report + escalate + decision.
// Every non-conductor set MUST stay free of fleet_apply/fleet_draft; the
// acceptance test pins that, because a default that leaked them would hand the
// write face to a worker that declared nothing at all.
export const DEFAULT_ROLE_TOOLS = Object.freeze({
  conductor: Object.freeze([
    "report_status",
    "escalate",
    "dispatch_post",
    "decision_queue",
    "decision_resolve",
    "decision_escalate_to_owner",
    "fleet_list",
    "fleet_spec_read",
    "fleet_turns_read",
  ]),
  worker: Object.freeze(["report_status", "escalate"]),
  reviewer: Object.freeze(["report_status", "escalate"]),
  verifier: Object.freeze(["report_status", "escalate"]),
  steward: Object.freeze(["report_status", "escalate", "decision_queue", "decision_resolve", "decision_escalate_to_owner"]),
});

// Role names a deployment can carry: the tide permission ids, the runtime
// presets, and the generic words a pack author may use. `fleet-architect` is a
// conductor: it is the persona that owns the composition write face.
const ROLE_ALIASES = Object.freeze({
  conductor: "conductor",
  dispatch: "conductor",
  "tide-dispatch": "conductor",
  proposer: "conductor",
  "tide-proposer": "conductor",
  "fleet-architect": "conductor",
  worker: "worker",
  implementer: "worker",
  "tide-implementer": "worker",
  reviewer: "reviewer",
  "tide-reviewer": "reviewer",
  verifier: "verifier",
  "tide-verifier": "verifier",
  gate: "verifier",
  steward: "steward",
  "tide-steward": "steward",
  "team-steward": "steward",
});

/** Resolve one role/preset/agent id to a DEFAULT_ROLE_TOOLS key, or null.
 *  Exact alias first, then the last matching token of a composed id
 *  (`srv-<pack>-tide-verifier` → verifier) — never a guess from a substring. */
export function roleNameFor(name) {
  if (typeof name !== "string") return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (Object.hasOwn(ROLE_ALIASES, key)) return ROLE_ALIASES[key];
  const tokens = key.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    if (Object.hasOwn(ROLE_ALIASES, tokens[i])) return ROLE_ALIASES[tokens[i]];
  }
  return null;
}

/** The default allowed-tool set for a role name, or null when the name says
 *  nothing we know (null = no opinion → the legacy all-server face). */
export function roleToolsFor(name) {
  const role = roleNameFor(name);
  return role ? [...DEFAULT_ROLE_TOOLS[role]] : null;
}

/**
 * The set of bridge server names a role may get, given its allowed tool leaves.
 * `undefined`/`null` → `null` (legacy: keep every server, byte-identical to
 * before this filter existed). An array → the Set of servers that hold at least
 * one allowed tool; `[]` → empty Set → zero rows (the role gets no bridge).
 * A non-array face is a caller defect: warn and fall back to legacy instead of
 * silently emptying a working bridge.
 */
export function roleServerFilter(allowedTools) {
  if (allowedTools === undefined || allowedTools === null) return null;
  if (!Array.isArray(allowedTools)) {
    console.warn("[fleet-bridge-rows] allowedTools must be an array — keeping the legacy (all-server) face");
    return null;
  }
  const allowed = new Set();
  for (const name of allowedTools) {
    for (const leaf of expandToolLeaf(name)) allowed.add(leaf);
  }
  const keep = new Set();
  for (const server of FLEET_BRIDGE_SERVERS) {
    const tools = FLEET_BRIDGE_SERVER_TOOLS[server] ?? [];
    if (tools.some((leaf) => allowed.has(leaf))) keep.add(server);
  }
  return keep;
}

/** The bridge servers a face cuts, in declaration order. Empty for the legacy
 *  (no face) case — nothing was trimmed when nothing was filtered. */
export function fleetBridgeTrimmedServers(allowedTools) {
  const keep = roleServerFilter(allowedTools);
  return keep ? FLEET_BRIDGE_SERVERS.filter((server) => !keep.has(server)) : [];
}

// Built-in tool-face names (agent-runner/harness/acp-config-dir.js
// TOOL_FACE_NAMES) → the runtime role whose fleet face that lane owns.
// `orchestrate` coordinates and dispatches, `merge` integrates (it may merge
// and push but owns no dispatch), `code`/`docs` implement, `review`/`verify`
// check. `merge` maps to steward, NOT conductor: the two lanes differ on the
// fleet face too, and handing the integrator `dispatch_post` + the
// `fleet-architect` reads would widen the steward past its duty (tide pack
// matrix, notes/role-tooling-research.md §三). An unknown face is not a
// license to keep everything: it falls back to legacy the same way an absent
// face does (see the manifest enum that refuses unknown names at publish).
const TOOL_FACE_ROLES = Object.freeze({
  orchestrate: "conductor",
  merge: "steward",
  code: "worker",
  docs: "worker",
  review: "reviewer",
  verify: "verifier",
});

function allowedToolsForToolFace(toolFace) {
  if (typeof toolFace !== "string" || !toolFace.trim()) return undefined;
  const role = TOOL_FACE_ROLES[toolFace.trim().toLowerCase()];
  return role ? [...DEFAULT_ROLE_TOOLS[role]] : undefined;
}

/** Every tool leaf a descriptor's `mcpTools` map declares, or null when the
 *  declaration says nothing usable (absent/empty/not an object). */
function declaredToolLeaves(mcpTools) {
  if (!mcpTools || typeof mcpTools !== "object" || Array.isArray(mcpTools)) return null;
  const leaves = new Set();
  for (const list of Object.values(mcpTools)) {
    if (!Array.isArray(list)) continue;
    for (const leaf of list) {
      if (typeof leaf === "string" && leaf.trim()) leaves.add(leaf.trim());
    }
  }
  return leaves.size ? [...leaves] : null;
}

/**
 * The effective fleet-bridge face for one spawned member (task 2.1).
 *
 * Precedence, in order:
 *  1. `descriptor.mcpTools` when it actually speaks about the bridge — it has
 *     an own `fleet`/`fleet-architect` key (even an empty array: "none"), or
 *     one of its leaves is a bridge tool. Then the declared face is exact.
 *  2. Otherwise `descriptor.toolFace` — the pack's own per-role built-in face
 *     (`resources.toolFace`, materialized by acp-readonly-role-tool-face). A
 *     pack that declares `code` gets the worker's bridge face without having
 *     to restate it in `mcpTools`; this is the channel the tide roles pack
 *     actually fills (a pack cannot declare a bridge CONNECTION — see below).
 *  3. Otherwise the role's DEFAULT_ROLE_TOOLS. The role name comes from
 *     `descriptor.role` if a registry ever carries one, else the member's
 *     post/preset (`fleet_post.persona`, written by the fleet route), else the
 *     pack agent id/name.
 *  4. Otherwise `undefined` = no opinion → the legacy all-server face (byte-
 *     identical composition). Unknown roles are deliberately legacy, not
 *     guessed into a narrow face.
 *
 * A `mcpTools` map that only lists unrelated servers (memory, search) is NOT a
 * statement about the bridge: those rows are runner-injected, so a pack cannot
 * declare a bridge CONNECTION through the manifest at all (a `mcpServers` entry
 * would mount the satellite a second time). That is why step 2 exists: the
 * per-role face is declared once as `resources.toolFace`, and the bridge reads
 * it here rather than silently falling back to a name-keyed default.
 */
export function effectiveFleetAllowedTools(descriptor) {
  if (!descriptor || typeof descriptor !== "object") return undefined;
  const mcpTools = descriptor.mcpTools;
  if (mcpTools && typeof mcpTools === "object" && !Array.isArray(mcpTools)) {
    // An own bridge-server key is the exact declaration — INCLUDING an empty
    // array ("this role gets none"), which yields a zero-row face.
    const ownKeys = FLEET_BRIDGE_SERVERS.filter((server) => Array.isArray(mcpTools[server]));
    if (ownKeys.length) {
      const leaves = [];
      for (const server of ownKeys) {
        for (const leaf of mcpTools[server]) {
          if (typeof leaf === "string" && leaf.trim()) leaves.push(leaf.trim());
        }
      }
      return [...new Set(leaves)];
    }
    // A face of unrelated tools names no bridge tool → no opinion about the
    // bridge (fall through to the role default).
    const declared = declaredToolLeaves(mcpTools);
    if (declared && roleServerFilter(declared)?.size > 0) return declared;
  }
  // The pack's declared built-in face, when it names a lane we know.
  const faceTools = allowedToolsForToolFace(descriptor.toolFace);
  if (faceTools) return faceTools;
  for (const candidate of [descriptor.role, descriptor.fleet_post?.persona, descriptor.agentId, descriptor.agentName]) {
    const tools = roleToolsFor(candidate);
    if (tools) return tools;
  }
  return undefined;
}

// ── Trim record (task 2.2) ───────────────────────────────────────────────────
// What the last composed row set had to cut, in the shape the bridge status
// carries (`{trimmed:[names], reason:"not_in_face"}`). fleet-bridge.js folds it
// into fleetBridgeLastStatus so the read face shows the cut instead of a
// silently missing tool. Module-level for the same reason as the ACP skip
// reason: one runner composes sequentially, and the board reads one last
// verdict. `recordBridgeTrim(null)` clears it on every untrimmed composition.
let bridgeTrim = null;

/** Record (or clear, with null) the last bridge trim. Returns the stored copy. */
export function recordBridgeTrim(record) {
  if (!record) {
    bridgeTrim = null;
    return null;
  }
  const trimmed = Array.isArray(record.trimmed)
    ? record.trimmed.filter((name) => typeof name === "string" && name)
    : [];
  bridgeTrim = trimmed.length
    ? { trimmed: [...trimmed], reason: String(record.reason ?? "not_in_face") }
    : null;
  return bridgeTrim ? { ...bridgeTrim, trimmed: [...bridgeTrim.trimmed] } : null;
}

/** The last bridge trim (a copy), or null. */
export function bridgeTrimRecord() {
  return bridgeTrim ? { ...bridgeTrim, trimmed: [...bridgeTrim.trimmed] } : null;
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
export function fleetBridgeEndpoint(
  origin,
  { token = "", owner = "", bridgeBase = "", hostToken = "", identity = null, allowedTools = undefined, toolFace = undefined } = {},
) {
  if (!origin) return null;
  const base = String(bridgeBase || "").trim().replace(/\/+$/, "");
  if (!base) {
    console.warn(
      "[fleet-bridge-rows] bridgeBase missing — not composing fleet rows (the base must be the gateway mount, e.g. <url>/api/runner-fleet, never this satellite's origin)",
    );
    return null;
  }
  // Per-role server trim (scope-fleet-bridge-by-role 1.1). An explicit
  // allowedTools array wins; a built-in toolFace resolves to its lane's role set
  // when no array was given. Either way a null filter = legacy (keep all
  // servers), and a non-null Set removes any server whose tools the role may
  // not reach — an empty Set yields zero servers, hence zero rows.
  const face = Array.isArray(allowedTools) ? allowedTools : allowedToolsForToolFace(toolFace);
  const keepServers = roleServerFilter(face);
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
