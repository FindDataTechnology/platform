// ── MCP tool as ability + execution mode as mount policy ─────────────────────
//
// One conceptual model for session assembly:
//   · ability = ONE MCP tool, identified by `${server}/${tool}`. A server-level
//     grant with `allowTools: null` means its full tool surface is allowed.
//   · mode    = HOW this session works, which decides WHICH abilities are
//     mounted. It is a policy over the same ability catalog, not a second
//     tool system.
//
// Modes (facet chat --mode):
//   auto        默认。有岗位包 → solo（当前会话直接以岗位能力执行）；
//               无岗位包 → coordinator（主理人窗口：挂 7 个控制面 Core 工具——
//               看状态/看已装/看详情/查市场/搜市场/装包/派发岗位，不挂
//               fd-memory/library/岗位 MCP；复杂任务通过 facet_core_role_dispatch
//               派给具体岗位的 solo 会话）。
//   solo        单窗口直接解决：当前会话拿完整 Facet Core + 岗位包按角色收窄
//               后的 MCP 工具 + 平台义务 MCP（fd-memory/library）。显式选择，
//               工具多但一个窗口内可全部处理。
//   coordinator 单窗口只做协调与选型：只挂 CONTROL_CORE_TOOLS（7 个：状态、
//               已装、详情、市场列表、市场搜索、装包、派发）。选包/装包属于
//               控制面动作，所以市场检索与安装在这里；具体岗位工作用
//               facet_core_role_dispatch 派发，避免把全部岗位说明书/工具塞进
//               主会话上下文。
//
// The grants produced here are consumed by `packMcpPlan`:
//   · server allowlist null      → row passes through unchanged;
//   · server allowlist string[]  → row is wrapped by mcp-ability-gateway.mjs
//                                  (tools/list filtered, tools/call rejected);
//   · core allowlist string[]    → FACET_CORE_ALLOW_TOOLS on the facet-core
//                                  stdio row, enforced inside core-mcp.mjs;
//   · server absent from grants  → row is not mounted at all.

import { CORE_TOOL_NAMES } from "./core-tools.mjs";
import { effectiveMcpSurface } from "../../lib/pack-manifest.js";

export const ABILITY_PLAN_SCHEMA = "facet-ability-plan/1";
export const CHAT_EXECUTION_MODES = Object.freeze(["auto", "solo", "coordinator"]);
export const CONTROL_SERVER = "facet-core";

// Control-plane ability set for coordinator mode ("主理人" window). Still a
// small, deliberate set — a general chat window must not inherit every role's
// tool surface — but it now includes PROCUREMENT, because choosing and
// installing the next pack IS the coordinator's job:
//   · see    status / packs_list / pack_show  (what am I, what do I have)
//   · look   market_list / market_search      (what else exists, what it needs)
//   · add    pack_install                     (write tool: confirm + receipt)
//   · use    role_dispatch                    (run a concrete role solo)
export const CONTROL_CORE_TOOLS = Object.freeze([
  "facet_core_status",
  "facet_core_packs_list",
  "facet_core_pack_show",
  "facet_core_market_list",
  "facet_core_market_search",
  "facet_core_pack_install",
  "facet_core_role_dispatch",
]);

export const CONTROL_ABILITIES = Object.freeze(
  CONTROL_CORE_TOOLS.filter((tool) => CORE_TOOL_NAMES.includes(tool)).map((tool) => `${CONTROL_SERVER}/${tool}`),
);

export function abilityId(server, tool) {
  const s = String(server ?? "").trim();
  const t = String(tool ?? "").trim();
  if (!s || !t) throw new Error("abilityId requires non-empty server and tool");
  return `${s}/${t}`;
}

export function parseAbilityId(id) {
  const raw = String(id ?? "").trim();
  const idx = raw.indexOf("/");
  if (idx <= 0 || idx === raw.length - 1) throw new Error(`invalid ability id '${id}' (expected server/tool)`);
  return { server: raw.slice(0, idx), tool: raw.slice(idx + 1), id: raw };
}

export function normalizeChatMode(raw) {
  const value = String(raw ?? "").trim().toLowerCase() || "auto";
  if (!CHAT_EXECUTION_MODES.includes(value)) {
    throw new Error(`unknown --mode '${raw}' (expected one of: ${CHAT_EXECUTION_MODES.join(", ")})`);
  }
  return value;
}

/** auto resolves from context: a role-pack session executes (solo), a bare chat coordinates. */
export function resolveChatMode({ mode = "auto", hasPack = false } = {}) {
  const requested = normalizeChatMode(mode);
  const effective = requested === "auto" ? (hasPack ? "solo" : "coordinator") : requested;
  return { requested, effective };
}

/** Role-scoped grants for the servers the pack declares that this role keeps. */
export function grantsFromPackSurface(manifest, agent) {
  const grants = {};
  for (const entry of effectiveMcpSurface(manifest ?? {}, agent ?? null)) {
    grants[entry.registryName] = {
      allowTools: entry.allowTools === null ? null : [...entry.allowTools],
      source: "pack",
    };
  }
  return grants;
}

/**
 * Build the session ability plan. Pure: no IO, no tool discovery.
 * Platform obligations (fd-memory/library) are allowed at full surface in solo
 * mode unless the pack itself declares the same server with a role-narrowed
 * allowlist; rows only exist when the obligation gate actually wires them.
 */
export function buildChatAbilityPlan({ mode = "auto", hasPack = false, manifest = null, agent = null } = {}) {
  const { requested, effective } = resolveChatMode({ mode, hasPack });
  if (effective === "coordinator") {
    const controlTools = CONTROL_CORE_TOOLS.filter((tool) => CORE_TOOL_NAMES.includes(tool));
    return {
      schema: ABILITY_PLAN_SCHEMA,
      requestedMode: requested,
      mode: "coordinator",
      grants: {
        servers: {},
        core: { allowTools: [...controlTools], source: "control" },
      },
      labels: controlTools.map((tool) => abilityId(CONTROL_SERVER, tool)),
      excluded: ["platform-obligations", "pack-mcp"],
    };
  }

  const packGrants = manifest ? grantsFromPackSurface(manifest, agent) : {};
  const servers = { ...packGrants };
  for (const name of ["fd-memory", "library"]) {
    if (!servers[name]) servers[name] = { allowTools: null, source: "obligation" };
  }
  const labels = [];
  for (const [server, grant] of Object.entries(servers)) {
    if (grant.allowTools === null) labels.push(`${server}/*`);
    else for (const tool of grant.allowTools) labels.push(abilityId(server, tool));
  }
  return {
    schema: ABILITY_PLAN_SCHEMA,
    requestedMode: requested,
    mode: "solo",
    grants: {
      servers,
      core: { allowTools: null, source: "core" },
    },
    labels: [...labels, `${CONTROL_SERVER}/*`],
    excluded: [],
  };
}

/** One-line human summary of what actually reached the session. */
export function formatAbilityMount(abilities) {
  if (!abilities || typeof abilities !== "object") return "无 MCP ability";
  const parts = [];
  for (const server of abilities.servers ?? []) {
    if (Array.isArray(server.allowTools)) {
      parts.push(`${server.name} ${server.allowTools.length} 个工具${server.wrapped ? "（网关过滤）" : ""}`);
    } else {
      parts.push(`${server.name} 全部工具`);
    }
  }
  const excluded = Array.isArray(abilities.excluded) && abilities.excluded.length > 0
    ? `；未挂载 ${abilities.excluded.join("、")}`
    : "";
  return `${abilities.mode}（请求 ${abilities.requestedMode}）· ${parts.join(" + ") || "0 个 MCP 工具"}${excluded}`;
}

/**
 * Wrap one MCP server row in the ability gateway so its tool surface is
 * enforced (tools/list filtered, tools/call rejected outside allowTools).
 * Returns null when no allowlist is needed or the gateway script is missing.
 */
export function abilityGatewayRow({ name, target, allowTools, gateway }) {
  const server = String(name ?? "").trim();
  if (!server) return null;
  const tools = Array.isArray(allowTools) ? [...new Set(allowTools.map((t) => String(t ?? "").trim()).filter(Boolean))] : null;
  if (!tools || tools.length === 0) return null;
  if (!gateway || gateway.available !== true) return null;
  const command = typeof gateway.command === "string" ? gateway.command.trim() : "";
  const script = typeof gateway.script === "string" ? gateway.script.trim() : "";
  if (!command || !script) return null;
  const args = [script, "--allow", tools.join(",")];
  if (target?.type === "http") {
    const url = String(target.url ?? "").trim();
    if (!url) return null;
    args.push("--http-url", url);
    for (const header of Array.isArray(target.headers) ? target.headers : []) {
      if (!header || !header.name || typeof header.value !== "string") continue;
      args.push("--header", `${header.name}: ${header.value}`);
    }
    return { type: "stdio", name: server, command, args, env: [] };
  }
  if (target?.type === "stdio") {
    const targetCommand = String(target.command ?? "").trim();
    if (!targetCommand) return null;
    args.push("--stdio-command", targetCommand);
    for (const arg of Array.isArray(target.args) ? target.args : []) args.push("--stdio-arg", String(arg));
    for (const env of Array.isArray(target.env) ? target.env : []) {
      if (!env || !env.name || typeof env.value !== "string") continue;
      args.push("--stdio-env", `${env.name}=${env.value}`);
    }
    return { type: "stdio", name: server, command, args, env: [] };
  }
  return null;
}
