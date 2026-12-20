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
//   const { gaps, covered, claimed, unregisteredSurfaces } = blueprintGapScan({ domains, blueprints, claimedDomains, capabilitySurfaces });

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
export function claimedDomainsFromPlans({ repoRoot, plans } = {}) {
  // Pure face (tide-card-flow-pipeline-era tests): plans[].files[] → claimed ids.
  // No repoRoot at all = pure no-op, never a disk walk with undefined paths.
  if (Array.isArray(plans) || repoRoot == null) {
    const claimed = [];
    const seen = new Set();
    for (const plan of plans ?? []) {
      const files = Array.isArray(plan?.files) ? plan.files : [];
      for (const file of files) {
        if (typeof file !== "string") continue;
        const m = /^\.?\/?product-blueprints\/([^/]+)\.yaml$/.exec(file.trim());
        if (!m) continue;
        // `..`/backslash segments are not blueprint ids (path traversal cannot claim
        // a domain — the match group must be a single plain segment).
        if (m[1].includes("..") || m[1].includes("\\")) continue;
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        claimed.push(m[1]);
      }
    }
    return claimed;
  }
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
 * Surface id of a blueprint file: its basename minus the .yaml/.yml extension.
 * `ops.yaml` → `ops`. Returns null when the caller passed a bare object with no
 * file (pure unit calls do this).
 * @param {Object} bp
 * @returns {string|null}
 */
function blueprintSurfaceId(bp) {
  const file = bp?.file;
  if (typeof file !== "string" || file.length === 0) return null;
  const base = path.basename(file);
  const id = base.replace(/\.ya?ml$/i, "");
  return id && id !== base ? id : null;
}

/**
 * Surface ids a set of blueprints proves to EXIST, independent of the registry:
 *  1. `uses.capabilities` — the capability map slugs a blueprint cites;
 *  2. `uses.domains` — the domains the blueprint names (its registry identity);
 *  3. the blueprint file itself, when it declares no `uses.domains`.
 *
 * (2) is what keeps the registry from being the gate on visibility: a domain id
 * is a face's identity, so a blueprint naming `pending-face` proves that face
 * exists. Registered ids are subtracted by the caller, so a face covered by both
 * the blueprint and domains.json is reported once, as a domain — never twice.
 * Before this, a blueprint that declared an unregistered domain was invisible on
 * BOTH paths: `gaps` only iterates registered domains, and the filename was
 * skipped because the blueprint named a domain (2026-12-14 probe: declaring
 * `pending-face` gave unregisteredSurfaces=[] and gaps without it).
 *
 * (3) is the third union source named in the change proposal ("已存在蓝图文件名"):
 * a blueprint that names no domain has no registry identity at all — ops / tide /
 * facet-core / wire-platform were exactly that on 2026-12-14. Its filename is
 * only surfaced when it names no domain, so one product face is never reported
 * twice under two ids (`career.yaml` covers `commitment-market`; `career` must
 * not also show up as an unregistered surface).
 *
 * @param {Object[]} blueprints
 * @returns {string[]} surface ids, deduplicated, in input order
 */
export function blueprintSurfaces(blueprints) {
  const ids = new Set();
  for (const bp of blueprints ?? []) {
    for (const c of bp?.uses?.capabilities ?? []) ids.add(c);
    const domainLinks = Array.isArray(bp?.uses?.domains) ? bp.uses.domains : [];
    for (const d of domainLinks) if (d) ids.add(d);
    if (domainLinks.length > 0) continue;
    const id = blueprintSurfaceId(bp);
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Main gap scan function.
 * @param {Object} opts
 * @param {string[]} opts.domains - list of domain ids from domains.json
 * @param {Object[]} opts.blueprints - array of { file?: string, uses?: { domains?: string[], capabilities?: string[] } }
 * @param {string[]} opts.claimedDomains - domains already claimed by in-flight plans
 * @param {string[]} [opts.capabilitySurfaces] - slugs from site-plaza/capability-domains.json
 * @returns {{ gaps: string[], covered: string[], claimed: string[], storyGaps: Object[], unregisteredSurfaces: string[] }}
 */
export function blueprintGapScan({ domains, blueprints, claimedDomains, capabilitySurfaces = [] } = {}) {
  const covered = new Set();
  const storyGaps = []; // stories with no backing change, per blueprint
  for (const bp of blueprints ?? []) {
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

  // unregisteredSurfaces (blueprint-discovery-beyond-registry 1.1): the gap
  // scan used to see ONLY domains.json, so a product face that exists in the
  // capability map — or only as a blueprint (a declared domain or a filename) —
  // but was never hand-registered stayed invisible forever (12 capability faces
  // + 4 blueprint-only faces on 2026-12-14). Discovery = union of the capability
  // map and every surface the blueprints prove; registered domains are
  // subtracted so a face covered by both maps is reported once, as a domain.
  // Sorted: this array is logged by drive, and readdir order is not stable
  // across filesystems.
  // METRIC, not gate: promoting a surface into domains.json is a human call.
  // shortcut: in-repo sources only — sibling product repos' README clues are
  // not visible from a single-repo CI checkout; add a path list if mounted.
  const registered = new Set(domains);
  const surfaced = new Set(capabilitySurfaces);
  for (const s of blueprintSurfaces(blueprints)) surfaced.add(s);
  const unregisteredSurfaces = [...surfaced].filter((s) => !registered.has(s)).sort();

  const claimedSet = new Set(claimedDomains);
  const gaps = [];
  for (const d of domains ?? []) {
    if (!covered.has(d) && !claimedSet.has(d)) {
      gaps.push(d);
    }
  }

  return {
    gaps, // preserves domains.json order
    covered: [...covered].sort(),
    claimed: [...claimedSet].sort(),
    storyGaps, // metric: per-blueprint stories without carriers
    unregisteredSurfaces, // metric: faces that exist but are not in domains.json
    // Shallow-domain metric (user 2026-12-14 「按领域深度优化蓝图」): sorted by
    // depthGap desc, only domains with a real gap — the proposer pump reads
    // this to plan story-expansion changes, not just missing-domain ones.
    depthGaps: depthByDomain(blueprints).filter((r) => r.depthGap > 0).sort((a, b) => b.depthGap - a.depthGap),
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
 * Convenience: read site-plaza/capability-domains.json and return the slugs.
 * This is the plaza's capability map — the second product-face source that the
 * registered-domains-only scan used to miss. Absent file → [] (snapshot crops).
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function loadCapabilitySurfaces({ repoRoot }) {
  const mapPath = path.join(repoRoot, "site-plaza", "capability-domains.json");
  if (!existsSync(mapPath)) return [];
  try {
    const doc = JSON.parse(readFileSync(mapPath, "utf8"));
    const arr = Array.isArray(doc) ? doc : doc?.domains;
    return (Array.isArray(arr) ? arr : []).map((d) => d?.slug).filter(Boolean);
  } catch (e) {
    console.warn(`[blueprint-gap-scan] Failed to parse ${mapPath}: ${e.message}`);
    return [];
  }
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
export function shouldEmitSuggestion({ gaps, prevGaps } = {}) {
  if (!Array.isArray(gaps) || gaps.length === 0) return false; // nothing to suggest
  const prev = Array.isArray(prevGaps) ? prevGaps : [];
  if (gaps.length !== prev.length) return true;
  return gaps.some((g, i) => g !== prev[i]);
}

export function suggestionAction({ gaps, prevGaps, depthGaps = [], prevDepthGaps = [], storyGaps = [], prevStoryGaps = [], evidenceGaps = [], prevEvidenceGaps = [], dryRun } = {}) {
  // TWO suggestion kinds share this gate: missing domains (`gaps`) and SHALLOW
  // domains (`depthGaps`, user 2026-12-14 「按领域深度优化蓝图」). Gating only on
  // `gaps` made every shallow domain invisible the moment all domains were
  // covered — a judge whose domain is narrower than its name (the exact family
  // this workspace keeps re-learning). Either kind non-empty = not silent.
  const hasMissing = Array.isArray(gaps) && gaps.length > 0;
  const hasShallow = Array.isArray(depthGaps) && depthGaps.length > 0;
  // Third axis (2026-12-15): stories with no carrier change. Its count moving
  // (a carrier landed, or a new story arrived) must refresh the event or the
  // proposal pump reads a stale world — the same gate-narrowing the depth axis
  // had.
  const hasCarrier = Array.isArray(storyGaps) && storyGaps.length > 0;
  // Fourth axis (2026-12-18): evidence gaps — stories with changes but missing
  // scenario evidence. Same gate discipline: an empty list is a real answer
  // (no evidence gaps now) and must suppress the event.
  const hasEvidence = Array.isArray(evidenceGaps) && evidenceGaps.length > 0;
  if (!hasMissing && !hasShallow && !hasCarrier && !hasEvidence) return "silent";
  if (dryRun === true) return "print-only";
  if (hasMissing && shouldEmitSuggestion({ gaps, prevGaps })) return "print-and-emit";
  if (hasShallow) {
    const prev = (Array.isArray(prevDepthGaps) ? prevDepthGaps : []).map((d) => `${d.domain}:${d.depthGap}`).join(",");
    const cur = depthGaps.map((d) => `${d.domain}:${d.depthGap}`).join(",");
    if (prev !== cur) return "print-and-emit";
  }
  if (hasCarrier) {
    const prev = (Array.isArray(prevStoryGaps) ? prevStoryGaps : []).map((g) => `${g.product}:${g.unlinked}`).join(",");
    const cur = storyGaps.map((g) => `${g.product}:${g.unlinked}`).join(",");
    if (prev !== cur) return "print-and-emit";
  }
  if (hasEvidence) {
    const prev = (Array.isArray(prevEvidenceGaps) ? prevEvidenceGaps : []).map((g) => `${g.product}:${g.totalMissingScenarios}`).join(",");
    const cur = evidenceGaps.map((g) => `${g.product}:${g.totalMissingScenarios}`).join(",");
    if (prev !== cur) return "print-and-emit";
  }
  return "silent";
}

export function buildSuggestionEventInsert({ detail, now, pg = false } = {}) {
  if (typeof detail !== "string" || detail.length === 0) {
    throw new TypeError("buildSuggestionEventInsert: detail must be a non-empty string");
  }
  const ts = Number(now);
  if (!Number.isFinite(ts)) {
    throw new TypeError("buildSuggestionEventInsert: now must be a finite epoch-ms number");
  }
  const escaped = detail.replace(/'/g, "''");
  // PG：detail 是 JSONB，结构化等值比较用 IS DISTINCT FROM ...::jsonb；
  // SQLite 保持原来的文本 IS NOT 比较。
  const compare = pg ? `IS DISTINCT FROM '${escaped}'::jsonb` : `IS NOT '${escaped}'`;
  return (
    "INSERT INTO wave_events (wave_id, kind, detail, at) " +
    `SELECT 'drive','drive.proposal_suggestions','${escaped}',${ts} ` +
    "WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' " +
    "AND kind='drive.proposal_suggestions' ORDER BY id DESC LIMIT 1) " +
    `${compare};`
  );
}

/**
 * Evidence gaps: products that have stories with linked changes but those stories
 * have scenarios without evidence coverage (missingEvidence is non-empty).
 * This is the FOURTH discovery axis: "已挂 change 却缺场景证据" — stories that
 * have carriers but their evidence chain is broken.
 *
 * @param {Object[]} boards - array of board documents from `tide-blueprint.mjs board --json`
 * @returns {Object[]} per-product evidence gaps, sorted by missing scenario count desc
 */
export function evidenceGapsFromBoards(boards = []) {
  const gaps = [];
  for (const board of boards) {
    const product = board?.product?.id ?? board?.sourceFile ?? "?";
    const stories = Array.isArray(board?.stories) ? board.stories : [];
    // Filter stories that have linked changes AND missing evidence
    const withEvidenceGaps = stories.filter((s) =>
      (s.changes ?? []).length > 0 &&
      (s.missingEvidence ?? []).length > 0
    );
    if (withEvidenceGaps.length > 0) {
      const totalMissing = withEvidenceGaps.reduce((n, s) => n + (s.missingEvidence?.length ?? 0), 0);
      const storyIds = withEvidenceGaps.map((s) => s.id).filter(Boolean);
      gaps.push({
        product,
        storiesWithGaps: withEvidenceGaps.length,
        totalMissingScenarios: totalMissing,
        stories: storyIds,
        // Per-story detail for the proposer to build skeletons
        details: withEvidenceGaps.map((s) => ({
          storyId: s.id,
          verdict: s.verdict,
          missingScenarios: s.missingEvidence,
          linkedChanges: (s.changes ?? []).map((c) => c.changeId),
        })),
      });
    }
  }
  // Sort by total missing scenarios desc so the deepest gaps are proposed first
  return gaps.sort((a, b) => b.totalMissingScenarios - a.totalMissingScenarios);
}

/**
 * Per-DOMAIN depth over raw blueprint docs (the pump's shallow-domain signal).
 * Mirrors `tide-blueprint.mjs::computeDepth` but reads `bp.doc` directly so the
 * drive loop can consume it without building 33 board documents each tick.
 * entryFaces = outcomes + roles; target = entryFaces × 2; depthGap = target −
 * stories (positive = under-served).
 */
export function depthByDomain(blueprints = []) {
  const byDomain = new Map();
  for (const bp of blueprints) {
    // loadBlueprints spreads the parsed doc at TOP level (no `.doc` wrapper).
    const doc = bp?.doc ?? bp;
    if (!doc?.uses && !Array.isArray(doc?.user_stories)) continue;
    const domainIds = Array.isArray(doc?.uses?.domains) ? doc.uses.domains.map(String) : [];
    if (domainIds.length === 0) continue;
    const faces = (Array.isArray(doc.outcomes) ? doc.outcomes.length : 0) + (Array.isArray(doc.roles) ? doc.roles.length : 0);
    const counts = new Map();
    for (const story of Array.isArray(doc.user_stories) ? doc.user_stories : []) {
      for (const d of Array.isArray(story?.domains) ? story.domains.map(String) : []) {
        if (!domainIds.includes(d)) continue;
        const c = counts.get(d) ?? { stories: 0, scenarios: 0 };
        c.stories += 1;
        c.scenarios += Array.isArray(story?.acceptance) ? story.acceptance.length : 0;
        counts.set(d, c);
      }
    }
    for (const dom of domainIds) {
      const c = counts.get(dom) ?? { stories: 0, scenarios: 0 };
      const prev = byDomain.get(dom);
      if (!prev) byDomain.set(dom, { domain: dom, stories: c.stories, scenarios: c.scenarios, entryFaces: faces });
      else {
        prev.stories += c.stories;
        prev.scenarios += c.scenarios;
        prev.entryFaces = Math.max(prev.entryFaces, faces);
      }
    }
  }
  return [...byDomain.values()].map((r) => ({ ...r, target: r.entryFaces * 2, depthGap: r.entryFaces * 2 - r.stories }));
}

/** Active plans' declared files, flattened: [{name, files}] (archive excluded). */
export function loadPlans({ repoRoot }) {
  const changesDir = path.join(repoRoot, "openspec", "changes");
  if (!existsSync(changesDir)) return [];
  const plans = [];
  for (const entry of readdirSync(changesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const tasksPath = path.join(changesDir, entry.name, "tasks.yaml");
    if (!existsSync(tasksPath)) continue;
    try {
      const doc = loadYaml(readFileSync(tasksPath, "utf8"));
      const tasks = Array.isArray(doc?.tasks) ? doc.tasks : [];
      const files = [];
      for (const task of tasks) {
        if (!Array.isArray(task?.files)) continue;
        for (const f of task.files) if (typeof f === "string") files.push(f);
      }
      plans.push({ name: entry.name, files });
    } catch (e) {
      console.warn(`[blueprint-gap-scan] skipping unparseable plan ${tasksPath}: ${e.message}`);
    }
  }
  return plans;
}

export function runGapScan({ repoRoot }) {
  const domains = loadDomainsJson({ repoRoot });
  const blueprints = loadBlueprints({ repoRoot });
  const claimedDomains = claimedDomainsFromPlans({ repoRoot });
  const capabilitySurfaces = loadCapabilitySurfaces({ repoRoot });
  return blueprintGapScan({ domains, blueprints, claimedDomains, capabilitySurfaces });
}

export default {
  blueprintGapScan,
  blueprintSurfaces,
  claimedDomainsFromPlans,
  extractCoveredDomains,
  loadDomainsJson,
  loadCapabilitySurfaces,
  loadBlueprints,
  runGapScan,
  depthByDomain,
  evidenceGapsFromBoards,
};