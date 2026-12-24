// ── Three pillars: memory / toolkit / dashboard (openspec: pillar-surfaces) ──
//
// ONE derivation, many surfaces. Every restrict that presents a pack (market
// grid card, pack detail page, the wanxing agent detail page, the wanxing
// console, the team console, the machine face) consumes THIS result. A surface
// that derives its own answer from the manifest is the drift this module
// exists to prevent — three projections of the same manifest already disagreed
// once (skills+mcpServers in the plaza export, skills only on the wanxing
// detail page, three buckets in the market sheet).
//
// Three rules that are not ordinary shape checks:
//
//   · `toolkit.roles[].effective` reuses `effectiveMcpTools()` — the SAME
//     narrowing the deploy descriptor and the runner apply. A second
//     implementation would let the displayed tool face and the executed one
//     drift, which is the exact failure the pillar assertions were built for.
//   · `memory.rows` reuses `memoryRows()` — the SAME inheritance resolution
//     the memory service honours, so "declared" and "effective" can be shown
//     side by side without a second opinion.
//   · A pillar whose declaration does not validate comes back as
//     `state: "invalid"` with the named paths. It NEVER throws and NEVER
//     quietly renders a normal-looking default: a page that dies because one
//     optional section is malformed is worse than a page that says which
//     section is malformed.
//
// Zero state of its own: no DB, no env, no caches. Callers may pass
// `toolTotals` (registry tool counts) and `toolRisk` (per-server tool risk
// from the vendored tool-surface snapshot) as enrichments; without them the
// fields are simply absent (unknown ≠ zero).

import { effectiveMcpTools } from "./pack-manifest.js";
import { memoryRows, validateMemoryBlock, AGENT_MEMORY_EXTRA_KEYS, checkReadSpellingAgreement } from "./pack-memory.js";
import { validateConsoleSection, surfacesOf } from "./console-blocks-spec.js";
import {
  DASHBOARD_LIMITS,
  normalizeDashboardDeclarations,
  validateDashboardSection,
  validateDashboardsSection,
} from "./pack-dashboard-spec.js";
import { normalizeToolkits, validateToolkitsSection } from "./pack-toolkit-spec.js";
import { validateBench } from "./pack-bench.js";
import { deriveTeam } from "./team-derivation.js";

export const PILLAR_STATE = Object.freeze({
  PRESENT: "present",
  UNDECLARED: "undeclared",
  /** The declaration itself is malformed — `errors` names every path. */
  INVALID: "invalid",
});

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const invalid = (errors) => ({ state: PILLAR_STATE.INVALID, errors });

// ── memory ─────────────────────────────────────────────────────────────────

function deriveMemory(manifest, agent, scoped) {
  const packBlock = isObj(manifest?.memory) ? manifest.memory : null;
  const agentBlock = isObj(agent?.memory) ? agent.memory : null;
  const agentHasDeclarations = (manifest?.agents ?? []).some((a) => isObj(a?.memory));
  if (!packBlock && !agentBlock && !agentHasDeclarations) return { state: PILLAR_STATE.UNDECLARED };

  const errors = [];
  // The same validator the publish gate runs, so a declaration that reaches a
  // surface unvalidated (an old version, a hand-built manifest in a test) is
  // still read the same way it would be rejected.
  for (const e of validateMemoryBlock(packBlock, "memory")) errors.push(e);
  // Unscoped = every role's declaration is in view, so every one is checked.
  const agentBlocks = scoped
    ? (agentBlock ? [[agent?.id ?? null, agentBlock]] : [])
    : (manifest?.agents ?? []).filter((a) => isObj(a?.memory)).map((a) => [a.id ?? null, a.memory]);
  for (const [id, block] of agentBlocks) {
    for (const e of validateMemoryBlock(block, `agents[${id ?? "?"}].memory`, { extraKeys: AGENT_MEMORY_EXTRA_KEYS })) {
      errors.push(e);
    }
  }
  for (const e of checkReadSpellingAgreement(manifest?.knowledge?.memory, packBlock?.read)) errors.push(e);
  if (errors.length > 0) return invalid(errors);

  // Most-specific first, exactly like every other consumer of the chain.
  const levels = agentBlock ? [["agent", agentBlock], ["pack", packBlock ?? {}]] : [["pack", packBlock ?? {}]];
  const rows = memoryRows(levels);

  // Guidance is agent-only by construction (AGENT_MEMORY_EXTRA_KEYS). Pack-level
  // guidance has no consumer, so accepting one here would turn a declaration
  // into decoration.
  const guidance = [];
  for (const a of manifest?.agents ?? []) {
    const text = typeof a?.memory?.guidance === "string" ? a.memory.guidance.trim() : "";
    if (text) guidance.push({ agentId: a.id ?? null, text });
  }
  const scopedGuidance = scoped ? guidance.filter((g) => g.agentId === (agent?.id ?? null)) : guidance;

  return {
    state: PILLAR_STATE.PRESENT,
    // The four declared axes, verbatim (machine-face shape: enumerated values
    // only, never the prose).
    axes: {
      ...(isObj(packBlock?.store) ? { store: packBlock.store } : {}),
      ...(isObj(packBlock?.read) ? { read: packBlock.read } : {}),
      ...(isObj(packBlock?.write) ? { write: packBlock.write } : {}),
      ...(isObj(packBlock?.process) ? { process: packBlock.process } : {}),
    },
    // Declared vs effective, one row per sub-key — the reconciliation face.
    rows,
    // Per-role chains, so an unscoped sheet can show "this role resolves
    // differently from the pack" without the caller re-implementing the
    // inheritance order. Absent for roles with no declaration of their own:
    // absence means "this role adds nothing", never "unknown".
    ...(scoped || agentBlocks.length === 0
      ? {}
      : {
          roles: agentBlocks.map(([id, block]) => ({
            agentId: id,
            rows: memoryRows([["agent", block], ["pack", packBlock ?? {}]]),
          })),
        }),
    guidance: scopedGuidance,
    // Pack vs agent: which level carried the block, so a surface can say
    // "this role narrows what the pack declares" instead of implying both.
    declaredAt: { pack: Boolean(packBlock), agent: Boolean(agentBlock) },
  };
}

// ── toolkit ────────────────────────────────────────────────────────────────

function deriveToolkit(manifest, agent, toolTotals, toolRisk, scoped) {
  const servers = (manifest?.mcpServers ?? []).filter((m) => isObj(m) && typeof m.registryName === "string");
  const hasToolkits = manifest?.toolkits !== undefined && manifest?.toolkits !== null;
  if (servers.length === 0 && !hasToolkits) return { state: PILLAR_STATE.UNDECLARED };

  const errors = [];
  if (hasToolkits) {
    for (const e of validateToolkitsSection(manifest.toolkits, { manifest })) {
      errors.push({ error: e.error, path: e.entry ?? "toolkits", ...(e.code ? { code: e.code } : {}) });
    }
  }
  const namedToolkits = normalizeToolkits(manifest).map((tk) => ({ ...tk, roles: [] }));
  const toolkitById = new Map(namedToolkits.map((tk) => [tk.id, tk]));
  const declaredNames = new Set(servers.map((s) => s.registryName));

  const roles = [];
  for (const a of manifest?.agents ?? []) {
    const role = a?.resources?.mcpTools;
    if (role !== undefined && !isObj(role)) {
      errors.push({
        error: `agents[${a?.id ?? "?"}].resources.mcpTools must be an object mapping MCP references to tool leaf arrays`,
        path: `agents[${a?.id ?? "?"}].resources.mcpTools`,
        code: "mcp_tools_not_object",
      });
      continue;
    }
    // A role may only narrow servers the pack itself declares — the publish
    // gate enforces the same rule; repeating it here keeps a hand-built
    // manifest from rendering a tool face that nothing can execute.
    for (const name of Object.keys(role ?? {})) {
      if (!declaredNames.has(name)) {
        errors.push({
          error: `agent '${a?.id ?? "?"}' narrows '${name}' in resources.mcpTools, which the pack itself does not declare`,
          path: `agents[${a?.id ?? "?"}].resources.mcpTools['${name}']`,
          code: "mcp_tools_undeclared_server",
        });
      }
    }
    // The role's server subset — `resources.mcpServers` narrows which servers a
    // role mounts at all (absent = all of them).
    const keep = Array.isArray(a?.resources?.mcpServers) ? new Set(a.resources.mcpServers) : null;
    const effective = effectiveMcpTools(manifest, a);
    // Name + risk per tool: the names are exactly the ones effectiveMcpTools()
    // grants (same projection the runner applies); risk is the caller-supplied
    // annotation table, `null` when that tool has no annotation (unknown ≠ read).
    const effectiveTools = {};
    for (const [server, names] of Object.entries(effective)) {
      const table = isObj(toolRisk?.[server]) ? toolRisk[server] : null;
      effectiveTools[server] = names.map((name) => ({
        name,
        risk: typeof table?.[name] === "string" ? table[name] : null,
      }));
    }
    let effectiveServers = keep ? [...keep].filter((n) => declaredNames.has(n)) : [...declaredNames];
    const toolkitIds = Array.isArray(a?.resources?.toolkits) ? a.resources.toolkits : null;
    if (toolkitIds) {
      // A role bound to toolkits sees only the servers those toolkits select.
      // Record the binding back onto the named toolkit so the read face can show
      // which roles use each bundle without re-reading `agents[]` itself.
      const allowedByToolkits = new Set();
      for (const id of toolkitIds) {
        const tk = toolkitById.get(id);
        if (!tk) continue;
        if (!tk.roles.includes(a?.id ?? null)) tk.roles.push(a?.id ?? null);
        for (const ref of Array.isArray(tk.mcpServers) ? tk.mcpServers : []) {
          const name = typeof ref === "string" ? ref : ref?.registryName;
          if (declaredNames.has(name)) allowedByToolkits.add(name);
        }
      }
      effectiveServers = effectiveServers.filter((n) => allowedByToolkits.has(n));
    }
    const narrowed = effectiveServers.length < declaredNames.size
      || servers.some((s) => {
        const packList = Array.isArray(s.allowTools) ? s.allowTools : null;
        const eff = effective[s.registryName];
        if (packList === null) return eff !== undefined; // role narrowed a full-surface server
        if (eff === undefined) return true; // role dropped this server entirely
        return eff.length < packList.length;
      });
    roles.push({
      agentId: a?.id ?? null,
      declared: isObj(role) ? role : null,
      effective: effectiveTools,
      effectiveServers,
      narrowed,
      ...(toolkitIds ? { toolkits: toolkitIds } : {}),
    });
  }
  if (errors.length > 0) return invalid(errors);

  const scopedRoles = scoped ? roles.filter((r) => r.agentId === (agent?.id ?? null)) : roles;
  const outToolkits = namedToolkits.map((tk) => ({
    ...tk,
    roles: scoped ? tk.roles.filter((id) => id === (agent?.id ?? null)) : [...tk.roles],
  }));

  return {
    state: PILLAR_STATE.PRESENT,
    servers: servers.map((s) => ({
      registryName: s.registryName,
      allowTools: Array.isArray(s.allowTools) ? s.allowTools : null,
      fullSurface: s.fullSurface === true,
      ...(s.fullSurfaceReason ? { fullSurfaceReason: s.fullSurfaceReason } : {}),
      // Registry tool count is a read-face enrichment, never invented here.
      ...(toolTotals && Number.isFinite(toolTotals[s.registryName])
        ? { totalTools: toolTotals[s.registryName] }
        : {}),
    })),
    roles: scopedRoles,
    ...(outToolkits.length > 0 ? { toolkits: outToolkits } : {}),
  };
}

// ── dashboard ──────────────────────────────────────────────────────────────

function deriveDashboard(manifest) {
  const consoleSection = manifest?.console;
  const hasConsole = consoleSection !== undefined && consoleSection !== null;
  const hasLegacyDashboard = manifest?.dashboard !== undefined && manifest?.dashboard !== null;
  const hasDashboards = manifest?.dashboards !== undefined && manifest?.dashboards !== null;
  if (!hasConsole && !hasLegacyDashboard && !hasDashboards) return { state: PILLAR_STATE.UNDECLARED };

  const errors = [];
  if (hasConsole) {
    for (const e of validateConsoleSection(consoleSection)) {
      errors.push({ error: e.error, path: e.entry ?? "console", ...(e.code ? { code: e.code } : {}) });
    }
  }
  if (hasLegacyDashboard) {
    for (const e of validateDashboardSection(manifest.dashboard)) {
      errors.push({ error: e.error, path: e.entry ?? "dashboard", ...(e.code ? { code: e.code } : {}) });
    }
  }
  if (hasDashboards) {
    const legacyDashboard = isObj(manifest.dashboard);
    for (const e of validateDashboardsSection(manifest.dashboards, DASHBOARD_LIMITS, { legacyDashboard })) {
      errors.push({ error: e.error, path: e.entry ?? "dashboards", ...(e.code ? { code: e.code } : {}) });
    }
  }
  if (errors.length > 0) return invalid(errors);

  // Pack-native hosted boards (`dashboard` / `dashboards[]`) are the code face
  // the platform hosts in a sandbox; `console` is the declarative face rendered
  // with zero code. Both project through this ONE pillar so agent spec sheets
  // and team surfaces never grow a second manifest reader.
  const boards = normalizeDashboardDeclarations(manifest).map(({ id, legacy, section }) => ({
    id,
    title: typeof section.title === "string" && section.title.trim() ? section.title : id,
    entry: section.entry,
    height: section.height ?? null,
    legacy,
    fileCount: isObj(section.files) ? Object.keys(section.files).length : 0,
  }));

  if (!hasConsole) {
    return { state: PILLAR_STATE.PRESENT, ...(boards.length > 0 ? { boards } : {}) };
  }

  // KPI slots live in the roster, not in the console block (design D2). Reuse
  // deriveTeam()'s parsing rather than a second reading of `fleet.members`.
  // Absent (not an empty array) when the pack declares no slots — "undeclared"
  // must not render as "declared empty".
  const team = deriveTeam(manifest);
  const slots = ["present", "not-instantiated"].includes(team.state)
    ? (team.roster ?? []).flatMap((r) =>
        r.kpiSlots.map((s) => ({ ref: r.ref, label: s.label ?? s.key, unit: s.unit })))
    : [];
  const dashboard = {
    state: PILLAR_STATE.PRESENT,
    headline: typeof consoleSection.headline === "string" ? consoleSection.headline : null,
    blocks: (consoleSection.blocks ?? []).map((b) => ({
      block: b.block,
      ...(isObj(b.params) ? { params: b.params } : {}),
      surfaces: surfacesOf(b),
    })),
    ...(slots.length > 0 ? { slots } : {}),
    ...(boards.length > 0 ? { boards } : {}),
  };
  // flexible-surface-composition: this IS the pack's default surface spec, but
  // the marker is non-enumerable so JSON/byte output stays identical when no
  // surface override exists (pack-console spec: 缺省逐字节不变).
  Object.defineProperty(dashboard, "defaultSurfaceSpec", { value: true, enumerable: false });
  return dashboard;
}

// ── bench ──────────────────────────────────────────────────────────────────

/**
 * Declared / effective / executed for the 知验台 ability.
 *
 * `executed` is measured from what this version's install path actually does,
 * not inferred from the declaration: store.home (resolved), source (probed),
 * mode (routed). `share` has no execution path yet, so it stays false — a
 * declared-but-unexecuted key must read as such (memory's EXECUTED_MEMORY_SUBKEYS
 * discipline).
 */
function deriveBench(manifest) {
  const block = manifest?.bench;
  if (block === undefined || block === null) return { state: PILLAR_STATE.UNDECLARED };
  const errors = validateBench(block, "bench");
  if (errors.length > 0) return invalid(errors);

  const declared = (value) => ({ declared: value ?? null, effective: value ?? null, executed: true });
  const rows = {
    mode: declared(block.mode),
    "store.home": declared(block.store.home),
    source: declared(block.source),
    "fork.diff": {
      declared: block.fork?.diff ?? null,
      effective: block.fork?.diff ?? null,
      executed: block.mode === "fork",
    },
    "share.asset_classes": {
      declared: block.share?.asset_classes ?? null,
      effective: block.share?.asset_classes ?? null,
      executed: false,
    },
  };
  return {
    state: PILLAR_STATE.PRESENT,
    mode: block.mode,
    assets: [...block.assets],
    store: block.store.home,
    source: { ...block.source },
    rows,
  };
}

// ── entry ──────────────────────────────────────────────────────────────────

/**
 * Derive the three pillars from one immutable pack manifest.
 *
 * @param {object} manifest  a published manifest (already validated, or not —
 *                           a malformed section comes back as `invalid`)
 * @param {object} [options]
 * @param {string|null} [options.agentId]  scope every pillar to one role; the
 *   result is a deterministic projection of the unscoped one
 * @param {Record<string, number>|null} [options.toolTotals]  registry tool
 *   counts per server name (optional enrichment)
 * @param {Record<string, Record<string, "read"|"write"|"destructive">>|null}
 *   [options.toolRisk]  per-server tool risk (optional enrichment; absent
 *   means every tool's risk is unknown, not "read")
 * @returns {{memory: object, toolkit: object, dashboard: object}}
 */
export function derivePillars(manifest, { agentId = null, toolTotals = null, toolRisk = null } = {}) {
  const m = isObj(manifest) ? manifest : {};
  // `agentId == null` means UNSCOPED (every role). A scope that names a role
  // this pack does not carry is a real answer — the role dimension is empty —
  // not a silent fallback to "all roles", which would show a caller a tool
  // face belonging to somebody else.
  const scoped = agentId != null;
  const agent = scoped ? (m.agents ?? []).find((a) => a?.id === agentId) ?? null : null;
  return {
    memory: deriveMemory(m, agent, scoped),
    toolkit: deriveToolkit(m, agent, toolTotals, toolRisk, scoped),
    dashboard: deriveDashboard(m),
    bench: deriveBench(m),
  };
}

/** Every pillar id, in the fixed render order. Surfaces iterate THIS. */
export const PILLAR_ORDER = Object.freeze(["memory", "toolkit", "dashboard", "bench"]);
