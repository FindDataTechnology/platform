// ── blueprint-gap-scan: pure functions for domain coverage gaps ───────────────
//
// WHY THIS EXISTS:
//   drive needs to emit proposal_suggestions events for domains that have no
//   product-blueprint yet and are not already claimed by an in-flight change.
//   The logic is pure so tests can cover it without a database or process side
//   effects (D1 in design.md).
//
// USAGE:
//   import { blueprintGapScan, claimedDomainsFromPlans } from "./lib/blueprint-gap-scan.mjs";
//   const { gaps, covered, claimed } = blueprintGapScan({ domains, blueprints, claimedDomains });

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";

/**
 * Extract domains covered by product-blueprints' uses.domains sections.
 * @param {string[]} blueprintPaths - paths to product-blueprints/*.yaml files
 * @returns {Set<string>} set of domain ids that are covered
 */
export function extractCoveredDomains(blueprintPaths) {
  const covered = new Set();
  for (const bpPath of blueprintPaths) {
    try {
      const content = readFileSync(bpPath, "utf8");
      // Match uses: block, then domains: subsection
      const usesMatch = content.match(/^uses:\n(?:[ \t]+.*\n)*/m);
      if (!usesMatch) continue;
      const usesBlock = usesMatch[0];
      const domainsMatch = usesBlock.match(/domains:\n((?:[ \t]+-[ \t]+\S+\n)+)/);
      if (!domainsMatch) continue;
      const domainLines = domainsMatch[1].trim().split("\n");
      for (const line of domainLines) {
        const domain = line.replace(/^[ \t]*-\s*/, "").trim();
        if (domain) covered.add(domain);
      }
    } catch (e) {
      // Per D3 in design.md: parsing failure → warn, skip, don't treat as "not covered"
      console.warn(`[blueprint-gap-scan] Failed to parse ${bpPath}: ${e.message}`);
    }
  }
  return covered;
}

/**
 * Extract claimed domains from in-flight change plans (tasks.yaml files).
 * Scans openspec/changes/<change>/tasks.yaml (excluding archive) for files[] entries
 * matching product-blueprints/<domain>.yaml pattern.
 * @param {string} repoRoot - repository root path
 * @returns {Set<string>} set of domain ids claimed by in-flight plans
 */
export function claimedDomainsFromPlans({ repoRoot }) {
  const claimed = new Set();
  const changesDir = path.join(repoRoot, "openspec", "changes");
  if (!existsSync(changesDir)) return claimed;

  const entries = readdirSync(changesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "archive") continue; // D4: archived = delivered, coverage from blueprint file itself
    const tasksPath = path.join(changesDir, entry.name, "tasks.yaml");
    if (!existsSync(tasksPath)) continue;

    try {
      const content = readFileSync(tasksPath, "utf8");
      // Find all files: entries that are product-blueprints/<domain>.yaml
      const fileMatches = content.matchAll(/^\s*-\s*product-blueprints\/([^/]+\.yaml)\s*$/gm);
      for (const match of fileMatches) {
        const filename = match[1];
        const domain = filename.replace(/\.yaml$/, "");
        claimed.add(domain);
      }
    } catch (e) {
      console.warn(`[blueprint-gap-scan] Failed to read ${tasksPath}: ${e.message}`);
    }
  }
  return claimed;
}

/**
 * Main gap scan function.
 * @param {Object} opts
 * @param {string[]} opts.domains - list of domain ids from domains.json
 * @param {Object[]} opts.blueprints - array of { uses?: { domains?: string[] } }
 * @param {string[]} opts.claimedDomains - domains already claimed by in-flight plans
 * @returns {{ gaps: string[], covered: string[], claimed: string[] }}
 */
export function blueprintGapScan({ domains, blueprints, claimedDomains }) {
  const covered = new Set();
  const storyGaps = []; // stories with no backing change, per blueprint
  for (const bp of blueprints) {
    const bpDomains = bp?.uses?.domains ?? [];
    for (const d of bpDomains) covered.add(d);
    // A story with an empty links.changes can never climb to verified — the
    // aggregator needs a carrier change's gate evidence. Surfaced as a METRIC
    // (not a gate): the proposer pump consumes it to plan carrier changes,
    // one blueprint at a time (2026-12-14, user「以后要依靠 tide 进行优化迭代」).
    const stories = Array.isArray(bp?.user_stories) ? bp.user_stories : [];
    const unlinked = stories.filter((st) => !(Array.isArray(st?.links?.changes) && st.links.changes.length > 0));
    if (unlinked.length > 0) {
      storyGaps.push({ product: bp?.product ?? bp?.file ?? "?", total: stories.length, unlinked: unlinked.length, stories: unlinked.map((st) => st?.id).filter(Boolean) });
    }
  }

  const claimedSet = new Set(claimedDomains);
  const gaps = [];
  for (const d of domains) {
    if (!covered.has(d) && !claimedSet.has(d)) {
      gaps.push(d);
    }
  }

  return {
    gaps, // preserves domains.json order
    covered: [...covered].sort(),
    claimed: [...claimedSet].sort(),
    storyGaps, // metric: per-blueprint stories without carriers
  };
}

/**
 * Convenience: read domains.json and return domain ids array.
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function loadDomainsJson({ repoRoot }) {
  const domainsPath = path.join(repoRoot, "web", "public", "domains.json");
  const content = readFileSync(domainsPath, "utf8");
  const data = JSON.parse(content);
  const arr = Array.isArray(data) ? data : data.domains;
  return arr.map((d) => d.id);
}

/**
 * Convenience: read all product-blueprints/*.yaml and return array of
 * { uses?: { domains?: string[] } } for blueprintGapScan.
 * @param {string} repoRoot
 * @returns {Object[]}
 */
export function loadBlueprints({ repoRoot }) {
  const bpDir = path.join(repoRoot, "product-blueprints");
  if (!existsSync(bpDir)) return [];
  const files = readdirSync(bpDir).filter((f) => f.endsWith(".yaml"));
  const blueprints = [];
  for (const f of files) {
    try {
      // Real YAML parse (was a text regex on the uses: block): the story-carrier
      // metric needs user_stories[].links, which a regex cannot carry reliably.
      // js-yaml is a dev-tree dep of this repo (inlined in bundles elsewhere).
      const doc = loadYaml(readFileSync(path.join(bpDir, f), "utf8"));
      blueprints.push({ ...doc, file: f, product: doc?.product ?? f.replace(/\.ya?ml$/, "") });
    } catch (e) {
      console.warn(`[blueprint-gap-scan] Failed to parse ${f}: ${e.message}`);
      blueprints.push({ file: f });
    }
  }
  return blueprints;
}

/**
 * Full scan convenience: does everything end-to-end for drive integration.
 * @param {string} repoRoot
 * @returns {Promise<{ gaps: string[], covered: string[], claimed: string[] }>}
 */
export async function runGapScan({ repoRoot }) {
  const domains = loadDomainsJson({ repoRoot });
  const blueprints = loadBlueprints({ repoRoot });
  const claimedDomains = claimedDomainsFromPlans({ repoRoot });
  return blueprintGapScan({ domains, blueprints, claimedDomains });
}

export default {
  blueprintGapScan,
  claimedDomainsFromPlans,
  extractCoveredDomains,
  loadDomainsJson,
  loadBlueprints,
  runGapScan,
};