#!/usr/bin/env node
// check-product-blueprint — the machine gate for product blueprints
// (openspec: story-driven-blueprint 2.2/2.3/2.4/3.1/3.2/3.3).
//
//   node scripts/check-product-blueprint.mjs [--strict] [--json] [files...]
//       Validate product-blueprints/*.yaml: required fields, the value triple,
//       Given/When/Then segments, uses cross-references and version monotonic.
//
//   node scripts/check-product-blueprint.mjs changes [--strict] [--json]
//       Validate every change's `stories:` / `story: none` declaration, then
//       cross-check BOTH sides of the relation (blueprint ↔ change) and print
//       the exemption audit.
//
//   node scripts/check-product-blueprint.mjs audit [--json]
//       The audit view alone: every `story: none` exemption and its reason.
//
// Exit: 0 clean, 1 violations, 2 usage error.
//
// `--strict` promotes warnings to errors (version-not-bumped, legacy change).
// Errors are always red: a blueprint missing out_of_scope must never pass.
//
// This file is the disk/YAML edge only — every rule lives in
// lib/blueprint-rules.js (zero deps), because the rule engine must also run in
// a checkout with no node_modules (see lib/blueprint-rules.test.js).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

import * as declMod from "../lib/story-evidence-decl.js";
import {
  PRODUCT_BLUEPRINT_SCHEMA,
  auditExemptions,
  checkVersionMonotonic,
  componentIdsFromIndexText,
  crossCheckRelations,
  validateBlueprint,
  validateChangeStoryDeclaration,
} from "../lib/blueprint-rules.js";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SELF_DIR, "..");
export const BLUEPRINT_DIR = "product-blueprints";

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Where `uses` ids must exist. Both sources are already in the repo and are
 * read, never copied: a duplicated species list is a future lie.
 */
export function loadSources(root = DEFAULT_ROOT) {
  const domainsDoc = readJson(path.join(root, "web", "public", "domains.json"));
  const capabilityDoc = readJson(path.join(root, "site-plaza", "capability-domains.json"));
  // Components come from the package's own agent-facing capability index (the
  // registry 2.3 names), NOT a second list invented here. The TS index is the
  // fallback so a fresh checkout without the schema dir still validates.
  const capabilityIndex = readJson(path.join(root, "packages", "facet-components", "schemas", "capability-index.json"));
  const componentsIndex = path.join(root, "packages", "facet-components", "src", "index.ts");
  const indexed = Array.isArray(capabilityIndex?.components)
    ? capabilityIndex.components.map((c) => String(c?.name ?? "")).filter(Boolean)
    : null;
  return {
    domains: new Set((Array.isArray(domainsDoc?.domains) ? domainsDoc.domains : []).map((d) => String(d?.id ?? "")).filter(Boolean)),
    capabilities: new Set((Array.isArray(capabilityDoc?.domains) ? capabilityDoc.domains : []).map((d) => String(d?.slug ?? "")).filter(Boolean)),
    components:
      indexed && indexed.length
        ? new Set(indexed)
        : existsSync(componentsIndex)
          ? componentIdsFromIndexText(readFileSync(componentsIndex, "utf8"))
          : new Set(),
  };
}

function blueprintFiles(root) {
  const dir = path.join(root, BLUEPRINT_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
    .sort()
    .map((f) => path.join(dir, f));
}

/** The committed copy of a file (for the version-monotonic comparison). */
function committedCopy(root, file) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  try {
    return loadYaml(execFileSync("git", ["-C", root, "show", `HEAD:${rel}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return null;
  }
}

/** All blueprints, parsed. A YAML syntax error is a violation, not a crash. */
export function loadBlueprints(root = DEFAULT_ROOT, files = null) {
  const list = files && files.length ? files.map((f) => path.resolve(root, f)) : blueprintFiles(root);
  return list.map((file) => {
    const rel = path.relative(root, file).split(path.sep).join("/");
    try {
      const doc = loadYaml(readFileSync(file, "utf8"));
      return { file, rel, doc, parseError: null };
    } catch (err) {
      return { file, rel, doc: null, parseError: String(err?.message ?? err) };
    }
  });
}

/** Change dirs: open ones first, then archive (archived changes keep relations). */
export function loadChanges(root = DEFAULT_ROOT) {
  const base = path.join(root, "openspec", "changes");
  const out = [];
  const push = (dir, archived) => {
    const proposalPath = path.join(dir, "proposal.md");
    if (!existsSync(proposalPath)) return;
    const changeId = archived ? path.basename(dir).replace(/^\d{4}-\d{2}-\d{2}-/, "") : path.basename(dir);
    const created = (() => {
      const meta = path.join(dir, ".openspec.yaml");
      if (existsSync(meta)) {
        const m = readFileSync(meta, "utf8").match(/^created:\s*(\d{4}-\d{2}-\d{2})\s*$/m);
        if (m) return m[1];
      }
      const dated = path.basename(dir).match(/^(\d{4}-\d{2}-\d{2})-/);
      return dated ? dated[1] : null;
    })();
    out.push({
      changeId,
      dir,
      archived,
      created,
      proposalText: readFileSync(proposalPath, "utf8"),
    });
  };
  if (existsSync(base)) {
    for (const entry of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "archive") {
        const archiveDir = path.join(base, "archive");
        for (const child of readdirSync(archiveDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (child.isDirectory()) push(path.join(archiveDir, child.name), true);
        }
        continue;
      }
      push(path.join(base, entry.name), false);
    }
  }
  return out;
}

/**
 * The whole product-blueprint check. One function so the CLI, a test and (later)
 * a CI job read the same verdict.
 */
export function check({ root = DEFAULT_ROOT, strict = false, files = null, changes = false } = {}) {
  const errors = [];
  const warnings = [];
  const reports = [];
  const sources = loadSources(root);
  const blueprints = loadBlueprints(root, files);

  if (blueprints.length === 0 && (!files || files.length === 0)) {
    errors.push({ code: "NO_BLUEPRINT", path: BLUEPRINT_DIR, message: `没有找到任何产品蓝图（${BLUEPRINT_DIR}/*.yaml）` });
  }

  const allStories = [];
  for (const bp of blueprints) {
    if (bp.parseError) {
      errors.push({ code: "BLUEPRINT_YAML_INVALID", path: bp.rel, message: `YAML 解析失败：${bp.parseError}` });
      continue;
    }
    const result = validateBlueprint(bp.doc, { file: bp.rel, sources });
    errors.push(...result.errors.map((e) => ({ ...e, file: bp.rel })));
    warnings.push(...result.warnings.map((e) => ({ ...e, file: bp.rel })));

    // Version monotonic against the committed copy (task 2.4).
    const previous = committedCopy(root, bp.file);
    if (previous) {
      const mono = checkVersionMonotonic(previous, bp.doc);
      for (const problem of mono.problems) {
        warnings.push({ ...problem, file: bp.rel, code: `WARN_${problem.code}` });
      }
    }

    for (const story of Array.isArray(bp.doc?.user_stories) ? bp.doc.user_stories : []) {
      if (typeof story?.id !== "string" || !story.id.trim()) continue;
      allStories.push({
        id: story.id.trim(),
        changes: Array.isArray(story?.links?.changes) ? story.links.changes.map(String) : [],
        file: bp.rel,
        story,
      });
    }

    const schemaOk = bp.doc?.schema === undefined || bp.doc?.schema === PRODUCT_BLUEPRINT_SCHEMA;
    reports.push({
      file: bp.rel,
      product: path.basename(bp.rel).replace(/\.ya?ml$/, ""),
      version: bp.doc?.version ?? null,
      schemaOk,
      stories: Array.isArray(bp.doc?.user_stories) ? bp.doc.user_stories.length : 0,
      errors: result.errors.length,
      warnings: result.warnings.length,
    });
  }

  // Duplicate story ids across blueprints would make every relation ambiguous.
  const seen = new Map();
  for (const s of allStories) {
    if (seen.has(s.id)) {
      errors.push({ code: "STORY_ID_DUPLICATE_ACROSS_FILES", path: s.file, message: `story id「${s.id}」同时存在于 ${seen.get(s.id)} 与本蓝图——关系无法定位到唯一故事` });
    } else {
      seen.set(s.id, s.file);
    }
  }

  let exemptionRows = [];
  if (changes) {
    const allBlueprints = reports.length ? loadBlueprints(root) : [];
    const changeRows = loadChanges(root).map((row) => {
      // acceptance.yaml (openspec: story-evidence-binding): declarations must
      // point at real stories/scenarios and a registered relation. A dangling
      // declaration would silently mint evidence ids nobody consumes — red.
      try {
        const { readAcceptanceDecl, validateAcceptanceDecl } = declMod;
        const decl = readAcceptanceDecl(row.dir);
        if (!decl.ok) {
          errors.push(...decl.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/acceptance.yaml` })));
        } else if (decl.scenarios.length > 0) {
          const v = validateAcceptanceDecl({ changeId: row.changeId, scenarios: decl.scenarios, blueprints: allBlueprints.map((b) => ({ product: b.product ?? b.rel, doc: b.doc })) });
          errors.push(...v.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/acceptance.yaml` })));
        }
      } catch (err) {
        errors.push({ code: "ACCEPTANCE_DECL_UNREADABLE", file: `openspec/changes/${row.changeId}/acceptance.yaml`, message: String(err?.message ?? err) });
      }
      const result = validateChangeStoryDeclaration({ changeId: row.changeId, proposalText: row.proposalText, created: row.created });
      errors.push(...result.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/proposal.md` })));
      warnings.push(...result.warnings.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/proposal.md` })));
      return { ...result.declaration, archived: row.archived, legacy: result.legacy, ok: result.ok };
    });
    const cross = crossCheckRelations({ stories: allStories, changes: changeRows });
    errors.push(...cross.errors);
    exemptionRows = auditExemptions(changeRows);
  }

  // `--strict` promotes WARNINGS to errors — but not the legacy ones: a legacy
  // note says "this change predates the contract", which is a fact about
  // history, not a violation a strict run can fix. Promoting it would turn the
  // 40+ in-flight changes red and teach everyone to ignore this gate.
  const promoted = strict
    ? warnings.filter((w) => !w.legacy).map((w) => ({ ...w, code: `STRICT_${w.code ?? "WARNING"}`, message: `[strict] ${w.message}` }))
    : [];
  const finalErrors = [...errors, ...promoted];

  return {
    ok: finalErrors.length === 0,
    strict,
    errors: finalErrors,
    warnings,
    reports,
    exemptions: exemptionRows,
  };
}

// ── CLI ────────────────────────────────────────────────────────────────────

function formatIssue(level, issue) {
  const where = [issue.file, issue.path].filter(Boolean).join(" ");
  return `${level} ${where ? `${where}: ` : ""}${issue.message}${issue.code ? ` [${issue.code}]` : ""}`;
}

export function main(argv = process.argv.slice(2)) {
  // `--root <dir>` takes a VALUE, so it must leave argv before flags/positionals
  // are split — otherwise the repo path reads as a blueprint file name.
  const args = [...argv];
  let root = DEFAULT_ROOT;
  const rootIdx = args.indexOf("--root");
  if (rootIdx !== -1) {
    root = path.resolve(args[rootIdx + 1] ?? ".");
    args.splice(rootIdx, 2);
  }
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));
  const json = flags.has("--json");
  const strict = flags.has("--strict");

  const mode = ["changes", "audit"].includes(positional[0]) ? positional[0] : "blueprints";
  const files = mode === "blueprints" ? positional : [];

  if (mode === "audit") {
    const result = check({ root, strict: false, changes: true });
    if (json) {
      console.log(JSON.stringify({ ok: result.ok, exemptions: result.exemptions }, null, 2));
    } else if (result.exemptions.length === 0) {
      console.log("没有 story: none 豁免（全仓 change 都登记了用户故事）");
    } else {
      console.log(`story: none 豁免（${result.exemptions.length} 条，全部列出，不隐藏）：`);
      for (const row of result.exemptions) console.log(`  ${row.changeId}${row.created ? ` (${row.created})` : ""}: ${row.reason ?? "（缺理由——见 changes 检查）"}`);
    }
    return result.ok ? 0 : 1;
  }

  const result = check({ root, strict, files, changes: mode === "changes" });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  if (mode === "blueprints" || files.length) {
    for (const report of result.reports) {
      const verdict = report.errors === 0 ? "OK" : `${report.errors} error(s)`;
      console.log(`${report.file}: ${verdict} — ${report.stories} story(ies), version ${report.version ?? "?"}`);
    }
  }
  if (mode === "changes") {
    console.log(`豁免审计：${result.exemptions.length} 条 story: none`);
  }
  for (const w of result.warnings) {
    // In strict mode a non-legacy warning was already promoted into errors;
    // legacy notes are never promoted, so they must still be shown here.
    if (strict && !w.legacy) continue;
    console.log(formatIssue("WARN ", w));
  }
  for (const e of result.errors) console.log(formatIssue("ERROR", e));

  if (result.ok) {
    console.log(strict ? "✔ strict 通过" : "✔ 通过");
    return 0;
  }
  console.log(`✘ ${result.errors.length} 处违反`);
  return 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = main();
}
