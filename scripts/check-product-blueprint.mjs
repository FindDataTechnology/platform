#!/usr/bin/env node
// check-product-blueprint — the machine gate for product blueprints
// (openspec: story-driven-blueprint 2.2/2.3/2.4/3.1/3.2/3.3).
//
//   node scripts/check-product-blueprint.mjs [--strict] [--json] [files...]
//       Validate product-blueprints/*.yaml: required fields, the value triple,
//       Given/When/Then segments, uses cross-references and version monotonic.
//
//   node scripts/check-product-blueprint.mjs changes [--strict] [--json]
//       [--repo <id>=<path>]... [--self <id>] [--ref <ref|sha>]
//       Validate every change's `stories:` / `story: none` declaration, then
//       cross-check BOTH sides of the relation (blueprint ↔ change) and print
//       the exemption audit. Stories that declare `links.repos` also resolve
//       their changes in those repos, read at a COMMIT of `--ref` (default
//       origin/main): `--repo id=path` maps an id to a checkout (repeatable;
//       the same id twice is a usage error), `--self` names THIS repo. No
//       `links.repos` anywhere ⇒ no git subprocess for the federation, so the
//       verdict and cost of every existing blueprint stay exactly as before.
//       The gate never fetches: `origin/main` is a local ref, so each scanned
//       repo prints the sha it read — reproduce by sha, not by branch name.
//
//   node scripts/check-product-blueprint.mjs audit [--json]
//       The audit view alone: every `story: none` exemption and its reason.
//       Relation-free by construction — it never reads another repo, so it
//       keeps working on a machine with no sibling checkouts.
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
import { isScriptEntry } from "./lib/entrypoint.mjs";

import * as declMod from "../lib/story-evidence-decl.js";
import { acceptanceGateForChange } from "../lib/story-acceptance-audit.js";
import {
  HARNESS_CONTRACT_FILE,
  evaluateHarnessContract,
  validateChangeContractFile,
} from "../lib/harness-contract.js";
import {
  PRODUCT_BLUEPRINT_SCHEMA,
  REPO_ID_RE,
  auditExemptions,
  checkVersionMonotonic,
  componentIdsFromIndexText,
  crossCheckRelations,
  parseChangeStoryDeclaration,
  validateBlueprint,
  validateChangeStoryDeclaration,
} from "../lib/blueprint-rules.js";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));

// Same bundling-safe resolution as scripts/tide-blueprint.mjs (see its comment:
// a bundled facet CLI put SELF_DIR inside facet/cli/dist and every blueprint
// command died with NO_BLUEPRINT). Keep the two in step.
function resolveWorkspaceRoot() {
  const envRoot = process.env.FACET_WORKSPACE_ROOT || process.env.TIDE_WORKSPACE_ROOT;
  if (envRoot && existsSync(envRoot)) return envRoot;
  let dir = SELF_DIR;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "product-blueprints"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (existsSync(path.join(process.cwd(), "product-blueprints"))) return process.cwd();
  return path.resolve(SELF_DIR, "..");
}
export const DEFAULT_ROOT = resolveWorkspaceRoot();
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

/**
 * First `git add` date of every path under openspec/changes, from ONE batch log
 * (measured: 1.2s / 22826 entries for the whole history; per-dir `git log`
 * would be ~89 subprocesses per gate run). Used only when `.openspec.yaml`
 * carries no `created:` — openspec's own scaffolder writes just
 * `schema:`/`skip_specs:`, so without this fallback every change it mints
 * reads as legacy and the story gate never fires (measured 2026-12-14: 33/85).
 */
export function firstAddDatesByPath(root, run = defaultGit) {
  let out;
  try {
    out = run(["log", "--diff-filter=A", "--name-only", "--format=@@%ad", "--date=short", "--", "openspec/changes"], root);
  } catch {
    return new Map(); // not a git repo (public snapshot): every created stays null
  }
  const dates = new Map();
  let current = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("@@")) { current = line.slice(2).trim(); continue; }
    const file = line.trim();
    // `git log` walks newest-first; the LAST date seen for a path is its
    // earliest add (a delete+re-add must not move `created` forward).
    if (file && current) dates.set(file, current);
  }
  return dates;
}

function defaultGit(args, cwd) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Change dirs: open ones first, then archive (archived changes keep relations). */
function readChangeContractFile(changeDir) {
  const file = path.join(changeDir, HARNESS_CONTRACT_FILE);
  if (!existsSync(file)) return { present: false, contract: null, errors: [] };
  try {
    const raw = loadYaml(readFileSync(file, "utf8"));
    const validated = validateChangeContractFile(raw);
    return { present: true, contract: validated.contract ?? null, errors: validated.errors ?? [] };
  } catch (err) {
    return { present: true, contract: null, errors: [{ code: "HARNESS_CONTRACT_YAML_INVALID", path: HARNESS_CONTRACT_FILE, message: `YAML 解析失败：${err?.message ?? err}` }] };
  }
}

export function loadChanges(root = DEFAULT_ROOT) {
  const base = path.join(root, "openspec", "changes");
  const out = [];
  const addDates = firstAddDatesByPath(root);
  // One pass to fold per-file dates into per-change-dir earliest dates.
  const dirAdded = new Map();
  for (const [file, date] of addDates) {
    const m = file.match(/^openspec\/changes\/(?:archive\/\d{4}-\d{2}-\d{2}-)?([^/]+)\//);
    if (!m) continue;
    const key = m[1];
    const prev = dirAdded.get(key);
    if (!prev || date < prev) dirAdded.set(key, date);
  }
  const push = (dir, archived) => {
    const proposalPath = path.join(dir, "proposal.md");
    // Archived dirs keep relations even when the body was never committed
    // (measured 2026-12-21: handoff-lifecycle-closure archived with only
    // notes/, and RELATION_CHANGE_UNKNOWN fired on a story that legitimately
    // links it — the error text already promises "归档目录同样计入").
    if (!existsSync(proposalPath) && !archived) return;
    const proposalText = existsSync(proposalPath) ? readFileSync(proposalPath, "utf8") : "";
    const changeId = archived ? path.basename(dir).replace(/^\d{4}-\d{2}-\d{2}-/, "") : path.basename(dir);
    const created = (() => {
      const meta = path.join(dir, ".openspec.yaml");
      if (existsSync(meta)) {
        const m = readFileSync(meta, "utf8").match(/^created:\s*(\d{4}-\d{2}-\d{2})\s*$/m);
        if (m) return m[1];
      }
      const dated = path.basename(dir).match(/^(\d{4}-\d{2}-\d{2})-/);
      if (dated) return dated[1];
      // Git fallback: the date the dir's first file was added. Uncommitted dirs
      // have no entry and stay null — legacy, exactly as before this fallback.
      return dirAdded.get(path.basename(dir).replace(/^\d{4}-\d{2}-\d{2}-/, "")) ?? null;
    })();
    out.push({
      changeId,
      dir,
      archived,
      created,
      proposalText,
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
 * Where a declared `links.repos` id lives on disk.
 *
 * Candidate order: explicit `--repo` mapping, then sibling of the workspace
 * root, then the two workspace conventions (`~/finddata`, `~/code`). A lane
 * worktree under /tmp makes `root/..` point at /private/tmp, where the real
 * repo is never checked out — resolving only there turned every cross-repo
 * link into STORY_LINK_REPO_UNRESOLVED (measured 2026-12-21: fd-recruitment-mcp
 * on a /tmp lane tree). First candidate whose git can resolve origin/main wins;
 * when none does, the FIRST candidate is returned so the error message names
 * the mapping the caller most likely meant.
 */
export function resolveRepoPath(repoId, repoTargets = new Map(), root = DEFAULT_ROOT, home = process.env.HOME) {
  const mapped = repoTargets.get(repoId);
  const candidates = [
    mapped,
    path.resolve(root, "..", repoId),
    home ? path.join(home, "finddata", repoId) : null,
    home ? path.join(home, "code", repoId) : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync("git", ["-C", candidate, "rev-parse", "--verify", "origin/main^{commit}"], { stdio: "ignore" });
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return candidates[0];
}

/**
 * Read another repo's changes at a COMMIT, not from its working tree
 * (openspec: tide-cross-repo-story-links D3).
 *
 * The gate must be offline and sha-auditable: `ref` is resolved to a sha first
 * and every byte is read through that sha (`git show <sha>:<path>`), so a dirty
 * checkout, an unchecked-out branch, or a local-only edit cannot change the
 * verdict. No `git fetch` here on purpose — `origin/main` is a LOCAL
 * remote-tracking ref (measured 2026-12-12: this repo's was 238 commits behind
 * the real remote), so callers fetch and reviewers reproduce by sha.
 *
 * Enumeration mirrors `loadChanges`: `openspec/changes/<id>/proposal.md` (open)
 * and `openspec/changes/archive/<YYYY-MM-DD>-<id>/proposal.md` (archived, date
 * stripped). Same id twice inside one repo keeps the last row (history
 * re-archive must not read as ambiguity).
 *
 * Bounded scan (D3): a row is kept when its id is `wanted` (some story named it)
 * OR its frontmatter `stories:` intersects `storyIds` (this product's stories).
 * Rows serving other products are counted in `skippedForeign` — visible, never
 * red. Returns `{repo, path, error}` for an unusable repo; the caller turns
 * that into STORY_LINK_REPO_UNRESOLVED (a missing repo is red, never "no
 * relation found").
 */
export function loadRepoChanges({ repoId, repoPath, ref = "origin/main", wanted = new Set(), storyIds = new Set() } = {}) {
  const git = (...args) => execFileSync("git", ["-C", repoPath, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  let sha;
  try {
    sha = git("rev-parse", "--verify", `${ref}^{commit}`).trim();
  } catch {
    return { repo: repoId, path: repoPath, error: `不是 git 仓，或 ref「${ref}」不存在（闸不 fetch：先手动 fetch，或传显式 sha）` };
  }
  let listing;
  try {
    listing = git("ls-tree", "-r", "--name-only", sha, "--", "openspec/changes");
  } catch (err) {
    return { repo: repoId, path: repoPath, error: `读 openspec/changes 失败：${String(err?.message ?? err)}` };
  }

  // changeId → {file, archived, created}. Map.set keeps the LAST entry, which
  // is the same "last one wins" rule the in-repo loader feeds to the rules.
  const byId = new Map();
  for (const rawLine of listing.split("\n")) {
    const file = rawLine.trim();
    if (!file) continue;
    const archived = file.match(/^openspec\/changes\/archive\/(\d{4}-\d{2}-\d{2})-(.+)\/proposal\.md$/);
    if (archived) {
      byId.set(archived[2], { file, archived: true, created: archived[1] });
      continue;
    }
    const open = file.match(/^openspec\/changes\/([^/]+)\/proposal\.md$/);
    if (open && open[1] !== "archive") byId.set(open[1], { file, archived: false, created: null });
  }

  const kept = [];
  let skippedForeign = 0;
  for (const [changeId, meta] of byId) {
    let proposalText;
    try {
      proposalText = git("show", `${sha}:${meta.file}`);
    } catch {
      continue;
    }
    // Cross-repo recognises frontmatter ONLY (D2.7): the `## Stories` section
    // is this repo's readability convention, not a formal-spec requirement, and
    // must not turn another repo's layout into a red here.
    const stories = parseChangeStoryDeclaration(proposalText).stories.map(String);
    if (!wanted.has(changeId) && !stories.some((s) => storyIds.has(s))) {
      skippedForeign += 1;
      continue;
    }
    if (meta.created === null) {
      const dir = meta.file.slice(0, meta.file.lastIndexOf("/"));
      try {
        const m = git("show", `${sha}:${dir}/.openspec.yaml`).match(/^created:\s*(\d{4}-\d{2}-\d{2})\s*$/m);
        if (m) meta.created = m[1];
      } catch {
        // No .openspec.yaml on that ref: `created` stays null (reads as legacy).
      }
    }
    kept.push({ changeId, repo: repoId, archived: meta.archived, created: meta.created, proposalText, stories, ref, sha });
  }
  return { repo: repoId, path: repoPath, ref, sha, changes: kept, skippedForeign };
}

/**
 * The whole product-blueprint check. One function so the CLI, a test and (later)
 * a CI job read the same verdict.
 */
export function check({ root = DEFAULT_ROOT, strict = false, files = null, changes = false, relations = true, federate = true, repos = null, self = "paas-tide", ref = "origin/main" } = {}) {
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
        // Only well-shaped ids enter the search space: a malformed entry is
        // already red in validateStory, and scanning for it would add a second
        // (downstream) error for one bad input.
        repos: Array.isArray(story?.links?.repos)
          ? story.links.repos.filter((r) => typeof r === "string" && REPO_ID_RE.test(r.trim())).map((r) => r.trim())
          : [],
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
  let federation = [];
  if (changes) {
    const allBlueprints = reports.length ? loadBlueprints(root) : [];
    const changeRows = loadChanges(root).map((row) => {
      // acceptance.yaml (openspec: story-evidence-binding): declarations must
      // point at real stories/scenarios and a registered relation. A dangling
      // declaration would silently mint evidence ids nobody consumes — red.
      // Archived rows are frozen history: an archive commit must never mint
      // new reds (same legacy arm as the proposal-side declaration); their
      // findings surface as warnings instead.
      const archivedRow = row.archived === true;
      const pushDeclError = (e) => (archivedRow ? warnings : errors).push(archivedRow ? { ...e, legacy: true, archived: true } : e);
      let declRead = { ok: true, scenarios: [], errors: [] };
      try {
        const { readAcceptanceDecl, validateAcceptanceDecl } = declMod;
        const decl = readAcceptanceDecl(row.dir);
        declRead = decl;
        if (!decl.ok) {
          decl.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/acceptance.yaml` })).forEach(pushDeclError);
        } else if (decl.scenarios.length > 0) {
          const v = validateAcceptanceDecl({ changeId: row.changeId, scenarios: decl.scenarios, blueprints: allBlueprints.map((b) => ({ product: b.product ?? b.rel, doc: b.doc })) });
          v.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/acceptance.yaml` })).forEach(pushDeclError);
        }
      } catch (err) {
        pushDeclError({ code: "ACCEPTANCE_DECL_UNREADABLE", file: `openspec/changes/${row.changeId}/acceptance.yaml`, message: String(err?.message ?? err) });
      }
      const result = validateChangeStoryDeclaration({ changeId: row.changeId, proposalText: row.proposalText, created: row.created, archived: row.archived === true });
      errors.push(...result.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/proposal.md` })));
      warnings.push(...result.warnings.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/proposal.md` })));
      // BDD coverage gate: an OPEN change that claims a story must declare ALL
      // of that story's Given/When/Then scenarios in acceptance.yaml. Without
      // this, a change can land on one scenario and still leave the story's
      // remaining scenarios without any evidence producer. Archived rows stay
      // frozen history; the audit view reports their debt explicitly.
      if (!archivedRow) {
        const gate = acceptanceGateForChange({
          changeId: row.changeId,
          archived: false,
          proposalStories: result.declaration.stories,
          storyNone: result.declaration.storyNone === true,
          acceptanceDecl: declRead,
          blueprints: allBlueprints,
        });
        errors.push(...gate.errors.map((e) => ({ ...e, file: `openspec/changes/${row.changeId}/acceptance.yaml` })));
      }
      // Spec-Driven Harness contract gate: only enforces for stories that
      // declare a `harness_contract` block (legacy stories stay untouched).
      // Open changes must resolve capabilities, legacy touchpoints, boundaries
      // and invariants in harness-contract.yaml; archived rows keep warnings.
      const contractRead = readChangeContractFile(row.dir);
      const contractGate = evaluateHarnessContract({
        changeId: row.changeId,
        archived: archivedRow,
        proposalStories: result.declaration.stories,
        storyNone: result.declaration.storyNone === true,
        changeContract: contractRead.contract,
        blueprints: allBlueprints,
      });
      const contractIssues = contractRead.errors.length > 0 ? contractRead.errors : contractGate.errors;
      if (contractIssues.length > 0) {
        for (const e of contractIssues) {
          const issue = { ...e, changeId: row.changeId, file: `openspec/changes/${row.changeId}/${HARNESS_CONTRACT_FILE}` };
          if (archivedRow) warnings.push({ ...issue, legacy: true, archived: true });
          else errors.push(issue);
        }
      }
      return { ...result.declaration, archived: row.archived, legacy: result.legacy, ok: result.ok };
    });
    // Cross-repo federation (design D3). The repo set is the UNION of this
    // run's declared `links.repos`; a `--repo` mapping alone never widens it.
    // No declaration anywhere ⇒ zero git subprocesses — check/board cost is
    // byte-for-byte today's cost for every blueprint that has not opted in.
    // `relations: false` (the audit view) skips this stage wholesale: listing
    // exemptions must not depend on a sibling checkout being present.
    const federatedRows = [];
    if (relations) {
      const storyIds = new Set(allStories.map((s) => s.id));
      const wanted = new Set(allStories.flatMap((s) => s.changes));
      const repoTargets = repos instanceof Map ? repos : new Map();
      const declaredRepoIds = federate
        ? [...new Set(allStories.flatMap((s) => s.repos).filter((r) => r && r !== self))]
        : [];
      for (const repoId of declaredRepoIds) {
        const repoPath = resolveRepoPath(repoId, repoTargets, root);
        const loaded = loadRepoChanges({ repoId, repoPath, ref, wanted, storyIds });
        if (loaded.error) {
          // Unreachable is RED (D3): silently treating it as "no relation
          // found" is how a missing repo used to read as green.
          errors.push({
            code: "STORY_LINK_REPO_UNRESOLVED",
            file: `repo:${repoId}`,
            path: repoPath,
            message: `story 声明的 repo「${repoId}」读不到：${loaded.error}`,
            repo: repoId,
            repoPath,
          });
          federation.push({ repo: repoId, path: repoPath, ref, error: loaded.error });
          continue;
        }
        federatedRows.push(...loaded.changes);
        federation.push({ repo: repoId, ref: loaded.ref, sha: loaded.sha, changes: loaded.changes.length, skippedForeign: loaded.skippedForeign });
      }
      const cross = crossCheckRelations({ stories: allStories, changes: [...changeRows, ...federatedRows], federated: federation, self });
      errors.push(...cross.errors);
    }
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
    // Additive only (D3): `{repo, ref, sha, changes, skippedForeign}` per
    // scanned repo, or `{repo, path, error}` when it could not be read. A repo
    // error never carries a sha — we do not pretend it was scanned.
    federated: federation,
  };
}

// ── CLI ────────────────────────────────────────────────────────────────────

function formatIssue(level, issue) {
  const where = [issue.file, issue.path].filter(Boolean).join(" ");
  return `${level} ${where ? `${where}: ` : ""}${issue.message}${issue.code ? ` [${issue.code}]` : ""}`;
}

export function main(argv = process.argv.slice(2)) {
  // Value-taking flags leave argv BEFORE flags/positionals are split, otherwise
  // a `--repo R=/some/path` value reads as a blueprint file name.
  //   --repo <id>=<path>   repeatable, one per repo (this side's syntax)
  //   --self <id>          which id means "this repo" (default paas-tide)
  //   --ref <ref|sha>      which commit of each declared repo to read
  // Dispatch cards use `--repos "id:path[:branch]"` (each repo may carry its
  // own branch); here `--ref` is one global commit. The two syntaxes name each
  // other in --help so nobody half-mixes them.
  const args = [];
  const repoSpecs = [];
  let root = DEFAULT_ROOT;
  let self = "paas-tide";
  let ref = "origin/main";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const inline = arg.match(/^--(root|self|ref|repo)=([\s\S]*)$/);
    const name = inline ? `--${inline[1]}` : arg;
    let value;
    if (inline) value = inline[2];
    else if (name === "--root" || name === "--self" || name === "--ref" || name === "--repo") {
      value = argv[i + 1] ?? "";
      i += 1;
    } else {
      args.push(arg);
      continue;
    }
    if (name === "--repo") repoSpecs.push(value);
    else if (name === "--root") root = path.resolve(value || ".");
    else if (name === "--self") self = value || self;
    else if (value) ref = value;
  }

  const repos = new Map();
  for (const spec of repoSpecs) {
    const eq = spec.indexOf("=");
    if (eq <= 0 || eq === spec.length - 1) {
      console.error('--repo 语法是 --repo <id>=<path>（如 --repo fd-recruitment-mcp=/code/fd-recruitment-mcp）；派发卡那边是 --repos "id:path[:branch]"，两者不是同一种写法');
      return 2;
    }
    const id = spec.slice(0, eq).trim();
    const repoPath = spec.slice(eq + 1).trim();
    if (repos.has(id)) {
      console.error(`--repo ${id} 给了两次——同一个 repo 不静默取一个，请只给一次`);
      return 2;
    }
    repos.set(id, path.resolve(repoPath));
  }

  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));
  const json = flags.has("--json");
  const strict = flags.has("--strict");

  const mode = ["changes", "audit"].includes(positional[0]) ? positional[0] : "blueprints";
  const files = mode === "blueprints" ? positional : [];

  if (mode === "audit") {
    // The audit view answers "which exemptions exist and why" — neither a git
    // read of another repo nor the story↔change cross-check can change that
    // answer, so it stays unfederated and relation-free (and keeps working on
    // a machine with no sibling checkouts).
    const result = check({ root, strict: false, changes: true, federate: false, relations: false });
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

  const result = check({ root, strict, files, changes: mode === "changes", repos, self, ref });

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
    // Reviewers reproduce a cross-repo verdict by SHA, not by branch name:
    // `origin/main` is a local ref and may lag the real remote (D3).
    for (const fed of result.federated) {
      if (fed.error) console.log(`联邦 ${fed.repo}：读不到（${fed.path}）—— ${fed.error} [STORY_LINK_REPO_UNRESOLVED]`);
      else console.log(`联邦 ${fed.repo}@${fed.ref} ${fed.sha}：${fed.changes} 个 change（跳过 ${fed.skippedForeign} 个别产品的 change）`);
    }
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

const invokedDirectly = isScriptEntry("check-product-blueprint.mjs", import.meta.url);
if (invokedDirectly) {
  process.exitCode = main();
}
