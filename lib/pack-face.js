// pack-face.js
// A pack's FACE when the pack declares no personas.
//
// Why this exists (onboard-commitment-market-solution 1.5, live evidence
// 2026-12-08): a "market solution" pack sells a set of MCP servers plus
// skills — e.g. 承诺市场 · 需求方 declares 6 servers (fd-commitment-registry,
// capability-catalog, fd-find-data-business-mcp, fd-legal-search-mcp,
// wire-build-mcp, fd-recruitment-mcp) and NO `agents`. Every preset/face
// derivation in this codebase iterates `manifest.agents`:
//
//   catalog.js packAgentDoc()            → no catalog entry ⇒ no preset row
//   dsh-profile packPersonaToolFaces()   → empty byPreset ⇒ no per-preset face
//   dsh-profile faceForPresetFromPacks() → null ⇒ nothing to trim to
//   dsh-profile isPackPersonaPreset()    → false ⇒ live select restarts
//
// so an installed, paid-for pack is unreachable from any thread: its servers
// only ever compose in FULL mode (defaultPreset == null), where nothing pins
// them to a role. The pack is installed and still absent from every roster —
// "the closed world" measured on cell 3fdc7b8e8ac03b68 (26 servers composed in
// full mode, fd-commitment-registry = 6 live tools, byPreset = {} because the
// installed manifest carried 0 agents).
//
// The fix is one implicit persona per persona-less pack: id `pack-<packId>`,
// resources = the pack's own mcpServers, face = each server's allowTools (via
// effectiveMcpTools, so role narrowing semantics are unchanged). A pack that
// DOES declare agents keeps exactly its current behaviour — this function
// returns `manifest.agents` untouched in that case.

import { join } from "node:path";
import { homedir } from "node:os";
import yaml from "js-yaml";

const PACK_FACE_PREFIX = "pack-";
// dsh-agent-presets' id alphabet (/^[a-z0-9][a-z0-9-]*$/): the roster id is a
// path boundary, not a style rule — anything else is silently skipped and
// reads as "preset not found" at turn time.
const PACK_FACE_ID_MAX = 48;

export function packFaceAgentId(packId) {
  const slug = String(packId ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, PACK_FACE_ID_MAX - PACK_FACE_PREFIX.length);
  return slug ? `${PACK_FACE_PREFIX}${slug}` : "";
}

export function isPackFaceAgentId(id) {
  return typeof id === "string" && id.startsWith(PACK_FACE_PREFIX) && id.length > PACK_FACE_PREFIX.length;
}

export function declaredServerNames(manifest) {
  return [...new Set(
    (Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [])
      .filter((m) => m && typeof m.registryName === "string" && m.registryName)
      .map((m) => m.registryName),
  )];
}

export function packFacePersona(installed) {
  const manifest = installed?.manifest || {};
  const servers = declaredServerNames(manifest);
  if (!servers.length) return null;
  const id = packFaceAgentId(installed?.packId ?? manifest.id ?? manifest.name);
  if (!id) return null;
  const name = manifest.name || installed?.name || installed?.packId || id;
  const description = typeof manifest.description === "string" ? manifest.description : "";
  return {
    id,
    name,
    description,
    persona: [
      `你是「${name}」${description ? `——${description}` : ""}。`,
      "用户带着这一领域的真实问题来找你：需要数据、条款或记录时，直接调用你手里的工具去取，不要凭记忆编造数字、条款或结论。",
      "工具没覆盖到或没有数据源的地方，如实说明「未启用/无数据源」，并给出可执行的下一步。",
    ].join("\n"),
    // The pack's own MCP references ARE the declaration — the same list the
    // install report and the market page show.
    resources: { mcpServers: servers },
    packFace: true,
  };
}

/**
 * The personas a pack serves LOCALLY. Declared agents win; a persona-less pack
 * contributes its single pack face (or nothing when it declares no servers —
 * a skills-only pack has no face to pin and stays as it was).
 *
 * @param {{packId?: string, name?: string, manifest?: object}} installed
 * @returns {object[]}
 */
export function packPersonas(installed) {
  const declared = Array.isArray(installed?.manifest?.agents)
    ? installed.manifest.agents.filter((a) => a && typeof a.id === "string" && a.id)
    : [];
  if (declared.length) return declared;
  // Rollback switch (same convention as the deployment's other *_ENABLED
  // flags): PACK_FACE_IMPLICIT=0 restores the pre-fix behaviour, where a
  // persona-less pack contributes no preset at all. Also the negative
  // self-proof input for scripts/test-pack-face-roster.mjs.
  if (/^(0|false|off)$/i.test(String(process.env.PACK_FACE_IMPLICIT ?? "1"))) return [];
  const face = packFacePersona(installed);
  return face ? [face] : [];
}

/**
 * mcpRoster truth for an install response: what the pack declared, what the
 * cell's MCP patch actually registered, what is still missing and what a single
 * rebuild repaired. Pure — the caller reads the patch before and after.
 */
export function rosterReport({ declared = [], before = [], after = null } = {}) {
  const decl = [...new Set(declared.filter(Boolean))];
  const reg = new Set((Array.isArray(before) ? before : []).filter(Boolean));
  const final = Array.isArray(after) ? new Set(after.filter(Boolean)) : reg;
  const repaired = [...final].filter((n) => decl.includes(n) && !reg.has(n)).sort();
  const missing = decl.filter((n) => !final.has(n));
  return {
    declared: decl,
    registered: decl.filter((n) => final.has(n)),
    missing,
    repaired,
    complete: missing.length === 0,
  };
}

// The patch the child will actually load. Same resolution dsh-profile.js binds
// at import (DSH_HOME || ~/.dsh, profile DSH_PROFILE || platform) — kept here
// so the install route can verify the roster without importing the composer
// (which would be a cycle: dsh-profile → server/*).
export function mcpPatchPathFromEnv(env = process.env) {
  const home = env.DSH_HOME || join(homedir(), ".dsh");
  return join(home, "profiles", env.DSH_PROFILE || "platform", "mcp.patch.yml");
}

// Names in a written mcp.patch.yml. Shape copied from the writer
// (`[{insert: [{id, config:{serverName}}]}]`) and tolerant of the older
// object-shaped `insert`, exactly like the injection-surface reader.
export function patchServerNames(text) {
  let doc = null;
  try {
    doc = yaml.load(text);
  } catch {
    return null; // unreadable ≠ empty; the caller must not read "0 servers"
  }
  const names = [];
  for (const row of Array.isArray(doc) ? doc : []) {
    const insert = row && typeof row === "object" ? row.insert : null;
    if (!insert) continue;
    if (Array.isArray(insert)) {
      for (const entry of insert) {
        const name = entry?.config?.serverName
          ?? (typeof entry?.id === "string" ? entry.id.replace(/^mcp-/, "") : null);
        if (typeof name === "string" && name) names.push(name);
      }
    } else {
      for (const [key, entry] of Object.entries(insert)) {
        const name = entry?.config?.serverName ?? key;
        if (typeof name === "string" && name) names.push(name);
      }
    }
  }
  return [...new Set(names)];
}