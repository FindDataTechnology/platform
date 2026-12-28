// Boot-time installation of the built-in domain-solution MCP declaration packs.
//
// Domain capability-solution documents (`#/objects`) bind real skills from
// objects/skills-catalog.json, and those skills depend on a known set of MCP
// servers/tools. The declarations live as bundled packs under
// `packs/domain-mcp-*` (allowlists mirrored from official domain packs in the
// market, restricted to tools the skill catalog actually names). Refreshing
// them at boot makes the standalone FACET read face compare skills against
// real installed-pack declarations instead of an empty set, while keeping the
// provenance/tombstone rules of the shared builtin-pack refresher.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refreshBuiltinPacks } from "../server/builtin-pack-bootstrap.js";

export const DOMAIN_SOLUTION_MCP_PACK_IDS = [
  "domain-mcp-investment",
  "domain-mcp-legal",
  "domain-mcp-education",
  "domain-mcp-erp",
  "domain-mcp-text",
];

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function refreshDomainSolutionMcpPacks({ db, appDir = REPO_ROOT, log = console.warn, dashboardBaseDir = null } = {}) {
  if (!db?.isDbReady?.()) return { installed: [], refreshed: [], skipped: [] };
  return refreshBuiltinPacks({ db, appDir, packIds: DOMAIN_SOLUTION_MCP_PACK_IDS, log, dashboardBaseDir });
}

export default { DOMAIN_SOLUTION_MCP_PACK_IDS, refreshDomainSolutionMcpPacks };
