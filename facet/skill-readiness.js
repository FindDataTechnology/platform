// Skill runtime readiness projection.
//
// A skill in objects/skills-catalog.json declares external MCP dependencies:
//   - mcpServers: real registry names
//   - mcpToolsByServer: per-server tool names extracted from SKILL.md
//
// Installed packs declare the same servers with optional allowTools:
//   - manifest.mcpServers: [{ registryName, allowTools?: string[] } | string]
//   - missing / non-array allowTools = full tool surface
//   - allowTools: [] = explicitly no tools allowed
//
// This module compares the two declaration layers so FACET can show whether a
// bound skill's MCP dependencies are satisfied by installed packs. It does NOT
// probe upstream MCP servers or credentials: a "ready" result means declaration
// alignment (server installed + mapped tools covered), not connectivity.

// First-party MCP surfaces always provided by FACET itself (no installed pack
// declaration needed): `facet chat` / `facet work` inject the stdio facet-core
// server into every ACP session, and `facet core mcp` serves the same surface.
const FIRST_PARTY_MCP_SERVERS = [
  { server: "facet-core", packId: "facet-builtin", packName: "FACET 内置 facet-core（会话自动注入）", allowTools: null },
];

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const uniqSorted = (values) => [...new Set(arr(values).map((v) => String(v ?? "").trim()).filter(Boolean))].sort();

function normalizePackRow(row) {
  const manifest = row?.manifest && typeof row.manifest === "object" ? row.manifest : row;
  const packId = str(row?.packId ?? row?.id ?? manifest?.id ?? manifest?.name);
  const packName = str(row?.name ?? manifest?.name ?? packId);
  return { packId, packName, manifest };
}

/** Index installed pack MCP declarations by registry server name. */
export function collectInstalledMcpBindings(installedPacks = []) {
  const byServer = new Map();
  const packs = [];
  const seenPacks = new Set();
  for (const row of arr(installedPacks)) {
    const { packId, packName, manifest } = normalizePackRow(row);
    if (!manifest || typeof manifest !== "object") continue;
    if (packId && !seenPacks.has(packId)) {
      seenPacks.add(packId);
      packs.push({ packId, packName: packName || packId });
    }
    for (const spec of arr(manifest.mcpServers)) {
      let server = "";
      let allowTools = null;
      if (typeof spec === "string") {
        server = spec.trim();
      } else if (spec && typeof spec === "object") {
        server = str(spec.registryName ?? spec.name);
        allowTools = Array.isArray(spec.allowTools) ? uniqSorted(spec.allowTools) : null;
      }
      if (!server) continue;
      if (!byServer.has(server)) byServer.set(server, []);
      byServer.get(server).push({ packId, packName: packName || packId, allowTools });
    }
  }
  return { byServer, packs };
}

function dedupePacks(bindings) {
  const seen = new Set();
  const out = [];
  for (const b of bindings) {
    const key = b.packId || b.packName;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ packId: b.packId || key, packName: b.packName || key });
  }
  return out;
}

/**
 * Evaluate one skill against indexed installed MCP bindings.
 * @param {object} skill normalized catalog skill entry
 * @param {Map<string, Array<{packId:string,packName:string,allowTools:string[]|null}>>} byServer
 */
export function evaluateSkillReadiness(skill, byServer = new Map()) {
  const skillId = str(skill?.id);
  const requiredServers = uniqSorted(skill?.mcpServers);
  if (!requiredServers.length) {
    return { skillId, status: "none", servers: [], missingServers: [], missingTools: [] };
  }
  const toolMap = skill?.mcpToolsByServer && typeof skill.mcpToolsByServer === "object" && !Array.isArray(skill.mcpToolsByServer)
    ? skill.mcpToolsByServer
    : {};
  const servers = [];
  const missingServers = [];
  const missingTools = [];
  for (const server of requiredServers) {
    const declared = arr(byServer.get(server));
    if (!declared.length) {
      missingServers.push(server);
      servers.push({
        server,
        status: "missing",
        packs: [],
        fullSurface: false,
        allowedToolCount: null,
        requiredTools: [],
        missingTools: [],
        verification: "missing",
      });
      continue;
    }
    const packs = dedupePacks(declared);
    const fullSurface = declared.some((b) => b.allowTools === null);
    const allowed = new Set();
    for (const b of declared) {
      if (Array.isArray(b.allowTools)) for (const t of b.allowTools) allowed.add(t);
    }
    const requiredTools = Array.isArray(toolMap[server]) ? uniqSorted(toolMap[server]) : [];
    let verification = "verified";
    let rowMissing = [];
    if (fullSurface) {
      verification = "full_surface";
    } else if (!requiredTools.length) {
      verification = allowed.size === 0 ? "no_tools_allowed" : "unmapped";
    } else {
      rowMissing = requiredTools.filter((tool) => !allowed.has(tool));
      verification = rowMissing.length ? "missing_tools" : "verified";
    }
    const status = verification === "missing_tools" || verification === "no_tools_allowed" ? "partial" : "ready";
    for (const tool of rowMissing) missingTools.push({ server, tool });
    servers.push({
      server,
      status,
      packs,
      fullSurface,
      allowedToolCount: fullSurface ? null : allowed.size,
      requiredTools,
      missingTools: rowMissing,
      verification,
    });
  }
  const status = missingServers.length ? "missing" : servers.some((s) => s.status === "partial") ? "partial" : "ready";
  return { skillId, status, servers, missingServers, missingTools };
}

/** Evaluate a whole skill catalog against installed pack declarations. */
export function buildSkillReadiness(skills = [], installedPacks = []) {
  const { byServer, packs } = collectInstalledMcpBindings(installedPacks);
  for (const s of FIRST_PARTY_MCP_SERVERS) {
    if (!byServer.has(s.server)) byServer.set(s.server, []);
    byServer.get(s.server).push({ packId: s.packId, packName: s.packName, allowTools: s.allowTools });
  }
  const bySkill = new Map();
  const counts = { ready: 0, partial: 0, missing: 0, none: 0 };
  const requiredServers = new Set();
  const installedServers = new Set();
  const missingServerSet = new Set();
  const list = arr(skills).filter((s) => s && str(s.id));
  for (const skill of list) {
    const readiness = evaluateSkillReadiness(skill, byServer);
    bySkill.set(skill.id, readiness);
    counts[readiness.status] = (counts[readiness.status] || 0) + 1;
    for (const server of uniqSorted(skill.mcpServers)) {
      requiredServers.add(server);
      if (byServer.has(server)) installedServers.add(server);
      else missingServerSet.add(server);
    }
  }
  return {
    bySkill,
    summary: {
      installedPacks: packs.length,
      installedPackNames: packs.map((p) => p.packName || p.packId),
      skills: list.length,
      ready: counts.ready,
      partial: counts.partial,
      missing: counts.missing,
      none: counts.none,
      requiredServers: requiredServers.size,
      installedServers: installedServers.size,
      missingServers: missingServerSet.size,
      missingServerList: [...missingServerSet].sort(),
      note: "声明层对齐：校验已安装 pack 的 mcpServers/allowTools，不探测上游 MCP 连通性与凭据。",
    },
  };
}

export default { buildSkillReadiness, collectInstalledMcpBindings, evaluateSkillReadiness };