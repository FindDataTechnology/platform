// ── Knowledge lint (openspec: knowledge-wiki-okf) ───────────────────────────
//
// Deterministic, no LLM: the same rules back the save path, the health view and
// the CI CLI. Errors are conformance failures (a write is refused or reported);
// warnings are optional conventions (never block a save).

import fs from "node:fs";
import path from "node:path";
import { COMPUTATION_RUNTIMES, COMPUTATION_SPECS } from "./knowledge-computations.js";
import { daasAllowlist } from "./knowledge-daas.js";
import {
  splitFrontmatter,
  conceptIdFromRel,
  isReservedRel,
  isValidType,
  extractLinks,
  resolveLink,
  trustTier,
  generatedAt,
  statusOf,
  isStale,
  supersededBy,
} from "./knowledge-okf.js";

function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      const rel = path.relative(base, abs).split(path.sep).join("/");
      if (!isReservedRel(rel)) out.push(rel);
    }
  }
  return out;
}

function readBundle(bundleDir) {
  const concepts = [];
  for (const rel of walk(bundleDir)) {
    try {
      const page = splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"));
      concepts.push({ rel, id: conceptIdFromRel(rel), ...page });
    } catch (err) {
      concepts.push({ rel, id: conceptIdFromRel(rel), frontmatter: {}, body: "", readError: err.message });
    }
  }
  // index.md is not a concept, but its links count as reachability for orphans.
  let indexLinks = [];
  const indexPath = path.join(bundleDir, "index.md");
  if (fs.existsSync(indexPath)) {
    const page = splitFrontmatter(fs.readFileSync(indexPath, "utf8"));
    indexLinks = extractLinks(page.body);
  }
  return { concepts, indexLinks };
}

function diag(severity, ruleId, rel, message) {
  return { severity, ruleId, rel, message };
}

export function lintConcept({ rel, frontmatter = {}, parseError = false }) {
  const out = [];
  if (parseError) out.push(diag("error", "frontmatter-parse", rel, "frontmatter is not a YAML mapping"));
  if (!isValidType(frontmatter)) out.push(diag("error", "required-type", rel, "missing non-empty `type`"));
  if (!frontmatter.description) out.push(diag("warning", "recommended-description", rel, "missing `description`"));
  return out;
}

export function lintBundle(bundleDir, { now = Date.now(), reviewAgeDays = 0 } = {}) {
  const { concepts, indexLinks } = readBundle(bundleDir);
  const ids = new Set(concepts.map((c) => c.id));
  const inbound = new Map();
  const diagnostics = [];

  const addInbound = (toId, fromId) => {
    if (!inbound.has(toId)) inbound.set(toId, new Set());
    inbound.get(toId).add(fromId);
  };
  for (const link of indexLinks) {
    const r = resolveLink("index.md", link.target);
    if (r.kind === "concept") addInbound(r.id, "index.md");
  }

  for (const c of concepts) {
    diagnostics.push(...lintConcept(c));
    for (const id of Array.isArray(c.frontmatter?.related) ? c.frontmatter.related : []) {
      if (typeof id === "string" && id && !ids.has(id)) {
        diagnostics.push(diag("warning", "unresolved-related", c.rel, `related id does not exist: ${id}`));
      }
    }
    for (const link of extractLinks(c.body)) {
      const r = resolveLink(c.rel, link.target);
      if (r.kind !== "concept") continue;
      addInbound(r.id, c.id);
      if (!ids.has(r.id)) {
        diagnostics.push(diag("warning", "unresolved-link", c.rel, `link target does not exist: ${link.target}`));
      }
    }
    if (c.frontmatter?.type === "Attested Computation") {
      if (!c.frontmatter.runtime) {
        diagnostics.push(diag("error", "attested-missing-runtime", c.rel, "Attested Computation requires `runtime`"));
      } else if (!COMPUTATION_RUNTIMES.includes(c.frontmatter.runtime)) {
        diagnostics.push(diag("warning", "attested-unknown-runtime", c.rel, `unknown runtime: ${c.frontmatter.runtime}`));
      }
      if (c.frontmatter.computation && !COMPUTATION_SPECS[c.frontmatter.computation]) {
        if (c.frontmatter.runtime === "daas") {
          // daas indicators live in operator config, not the static registry.
          const id = String(c.frontmatter.computation);
          if (!id.startsWith("daas.")) {
            diagnostics.push(diag("warning", "attested-invalid-daas-computation", c.rel, `daas computation must be daas.<indicator>: ${id}`));
          } else {
            const indicator = id.slice("daas.".length);
            const allowed = daasAllowlist();
            if (allowed.length && !allowed.includes(indicator)) {
              diagnostics.push(diag("warning", "attested-daas-indicator-not-allowlisted", c.rel, `indicator not allowlisted: ${indicator}`));
            }
          }
        } else {
          diagnostics.push(diag("warning", "attested-unknown-computation", c.rel, `unknown computation: ${c.frontmatter.computation}`));
        }
      }
    }
    if (statusOf(c.frontmatter) === "deprecated" && !supersededBy(c.frontmatter)) {
      diagnostics.push(diag("warning", "deprecated-without-replacement", c.rel, "deprecated concept has no `superseded_by`"));
    }
    if (isStale(c.frontmatter)) {
      diagnostics.push(diag("warning", "stale", c.rel, "concept is past `stale_after`"));
    }
    const genBy = c.frontmatter?.generated?.by;
    // "Agent-generated" means a producer actor; team:/process: are not agents.
    const isAgentActor = typeof genBy === "string" && !/^(human|team|process):/.test(genBy);
    if (isAgentActor && trustTier(c.frontmatter) !== "human-reviewed") {
      diagnostics.push(diag("warning", "unreviewed-agent-page", c.rel, "agent-generated content has no current human verification"));
      const at = generatedAt(c.frontmatter);
      if (reviewAgeDays > 0 && at != null) {
        const ageDays = (now - at) / 86_400_000;
        if (ageDays > reviewAgeDays) {
          diagnostics.push(
            diag("warning", "review-age", c.rel, `awaiting human review for ${Math.floor(ageDays)} day(s)`),
          );
        }
      }
    }
  }

  for (const c of concepts) {
    if (!inbound.has(c.id)) {
      diagnostics.push(diag("warning", "orphan", c.rel, "no inbound links and not reachable from index.md"));
    }
  }

  diagnostics.sort((a, b) => a.rel.localeCompare(b.rel) || a.ruleId.localeCompare(b.ruleId));
  const reviewDebt = diagnostics
    .filter((d) => d.ruleId === "review-age")
    .map((d) => ({ rel: d.rel, message: d.message }));
  return {
    diagnostics,
    reviewDebt,
    errorCount: diagnostics.filter((d) => d.severity === "error").length,
    warningCount: diagnostics.filter((d) => d.severity === "warning").length,
    conceptCount: concepts.length,
  };
}

export function formatReport(result) {
  if (!result.diagnostics.length) return `OK: ${result.conceptCount} concepts, no findings.`;
  return result.diagnostics
    .map((d) => `${d.rel}  ${d.severity}  ${d.ruleId}  ${d.message}`)
    .concat("", `${result.errorCount} error(s), ${result.warningCount} warning(s)`)
    .join("\n");
}

// ── CLI ─────────────────────────────────────────────────────────────────────
// node knowledge-lint.js [bundleDir] [--max-warnings N] [--json]
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const maxIdx = args.indexOf("--max-warnings");
  const maxWarnings = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity;
  const json = args.includes("--json");
  const dir = args.find((a, i) => !a.startsWith("--") && (maxIdx < 0 || i !== maxIdx + 1)) ||
    process.env.KNOWLEDGE_DIR ||
    path.join(process.env.PLATFORM_DATA_DIR || ".", "knowledge");
  const result = lintBundle(dir);
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatReport(result));
  process.exit(result.errorCount > 0 || result.warningCount > maxWarnings ? 1 : 0);
}
