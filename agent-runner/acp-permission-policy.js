// ── ACP permission policy (gate-acp-tool-permissions-by-policy) ──────────────
//
// Pure decision module: given an inbound `session/request_permission` from an
// ACP agent, decide allow/deny based on the agent's OWN strategy — NOT a
// process-global binary switch.
//
// The dsh harness has `PUBLIC_FACING_DENIED_TOOLS` that strips dangerous
// built-ins from public-facing agents. The ACP harness previously had NO gate
// (`AGENT_RUNNER_ACP_PERMISSION=allow` unconditionally). This module bridges
// that gap: public-facing agents get the same deny set; `mcpTools`-scoped
// agents get per-server allowlists.
//
// `decide()` is pure (no I/O, no env reads) so it is trivially table-tested.

/** Extract the leaf tool name from a fully-qualified MCP tool name. */
export function acpToolLeafName(name) {
  if (typeof name !== "string") return null;
  // mcp__server__leaf → leaf; otherwise the raw name
  const parts = name.split("__");
  return parts.length > 1 ? parts[parts.length - 1] : name;
}

/** Extract server name from a fully-qualified MCP tool name (null if not MCP). */
export function acpMcpServerName(name) {
  if (typeof name !== "string") return null;
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  return m ? m[1] : null;
}

/**
 * Best-effort tool identity from an ACP `toolCall.title`.
 *
 * Real claude-code-acp (0.16.2, verified on runner sha-1f90c40) sends
 * `session/request_permission` with `toolCall = { toolCallId, rawInput, title }`
 * — NO `name`, NO `kind`. A public-facing `printf hi` request therefore arrived
 * as `title: "`printf hi`"`, matched nothing in the deny set, and was answered
 * `allow_always` (log: `ACP permission allow: allow_always (`printf hi`)`).
 * Titles are the formatted strings claude-code-acp builds in
 * `toolInfoFromToolUse`, so they are stable enough to recover execute-ness
 * when the structured fields are absent.
 *
 * @param {string} title
 * @returns {{ name: string|null, kind: string|null }}
 */
export function inferToolFromTitle(title) {
  const t = typeof title === "string" ? title.trim() : "";
  if (!t) return { name: null, kind: null };
  if (t.startsWith("`")) return { name: "Bash", kind: "execute" };
  if (/^(tail logs|kill process|terminal)\b/i.test(t)) return { name: "Bash", kind: "execute" };
  if (/^write\b/i.test(t)) return { name: "Write", kind: "edit" };
  if (/^edit\b/i.test(t)) return { name: "Edit", kind: "edit" };
  if (/^read\b/i.test(t)) return { name: "Read", kind: "read" };
  if (/^list the .*directory/i.test(t)) return { name: "LS", kind: "search" };
  return { name: null, kind: null };
}

/**
 * Fill in `name`/`kind` for a permission request whose structured fields are
 * missing, using (in order) what the adapter remembered for this tool call and
 * the title heuristic above. Keeps `decide()` a pure name/kind table lookup.
 *
 * @param {{name?:string,kind?:string,title?:string}} req
 * @param {{name?:string|null,kind?:string|null,title?:string|null}|null} remembered
 * @returns {{ name: string|null, kind: string|null, title: string|null }}
 */
export function normalizePermissionRequest(req = {}, remembered = null) {
  const name = req?.name ?? req?.toolCall?.name ?? remembered?.name ?? null;
  const kind = req?.kind ?? req?.toolCall?.kind ?? remembered?.kind ?? null;
  const title = req?.title ?? remembered?.title ?? null;
  if (name || kind) return { name: name ?? null, kind: kind ?? null, title };
  const inferred = inferToolFromTitle(title);
  return { name: inferred.name, kind: inferred.kind, title };
}

/**
 * Decide whether an ACP permission request should be allowed.
 *
 * @param {object} req  - { name, kind, title } from `session/request_permission`
 * @param {object} ctx  - { publicFacing, mcpTools, legacyMode, deniedTools }
 * @returns {{ allow: boolean, reason: string|null }}
 */
export function decide(req, ctx = {}) {
  const { publicFacing = false, mcpTools = null, legacyMode = false, deniedTools = null } = ctx;
  const name = String(req?.name ?? req?.title ?? req?.toolCall?.name ?? "");
  const kind = String(req?.kind ?? req?.toolCall?.kind ?? "");

  // Legacy mode: global binary switch, ignore everything else.
  if (legacyMode) return { allow: true, reason: "legacy-mode: allow all" };

  // MCP tool scoping: if mcpTools declares per-server allowlists,
  // an MCP tool whose server isn't listed (or leaf isn't allowed) is denied.
  const server = acpMcpServerName(name);
  if (server && mcpTools && typeof mcpTools === "object" && !Array.isArray(mcpTools)) {
    const allowed = mcpTools[server];
    if (allowed !== undefined) {
      // Server is declared: leaf must match (or array is empty = no tools allowed)
      const leaf = acpToolLeafName(name);
      if (Array.isArray(allowed) && !allowed.includes(leaf)) {
        return { allow: false, reason: `MCP tool '${name}' not in allowlist for server '${server}'` };
      }
    }
  }

  // Public-facing deny set: hit deny tools → reject immediately.
  // Case-insensitive on purpose (sh4-acp 2026-12-08): the deny list is written
  // in lowercase (`bash`), while claude-code-acp announces the built-in tool as
  // `Bash`. A case-sensitive compare let a public-facing ACP post run
  // `printf hi` on the real runner (log: `ACP permission allow: allow_always
  // (printf hi)`), i.e. the gate looked present but never fired.
  if (publicFacing && deniedTools) {
    const leaf = acpToolLeafName(name);
    const nameLc = name.toLowerCase();
    const leafLc = leaf ? leaf.toLowerCase() : "";
    for (const denied of deniedTools) {
      const d = String(denied).toLowerCase();
      if (nameLc === d || leafLc === d) {
        return { allow: false, reason: `public-facing agent denied tool '${name}' (matches deny list)` };
      }
    }
  }

  // Public-facing + execute kind → reject (dangerous operations).
  // Also case-insensitive: ACP kinds are not guaranteed to be lowercase, and a
  // built-in shell tool may announce `bash` rather than `execute`.
  if (publicFacing && kind.toLowerCase().startsWith("execute")) {
    return { allow: false, reason: `public-facing agent denied execute kind '${kind}'` };
  }

  return { allow: true, reason: null };
}

/**
 * Build the policy context for one agent from its descriptor + config.
 *
 * @param {object} descriptor  - agent entry metadata
 * @param {Array<string>} deniedTools - PUBLIC_FACING_DENIED_TOOLS
 * @param {boolean} legacyMode - AGENT_RUNNER_ACP_POLICY === "legacy"
 * @returns {object}  - context for decide()
 */
export function policyContext(descriptor, deniedTools, legacyMode = false) {
  return {
    publicFacing: descriptor?.public_facing === true,
    mcpTools: descriptor?.mcpTools ?? null,
    legacyMode,
    deniedTools: legacyMode ? null : (deniedTools ?? null),
  };
}