#!/usr/bin/env node
// Verifiability policy gate: implementation changes must arrive with bound tests
// and (for user-visible surfaces) visual browser evidence registered in
// verification/verification.yaml.
//
// This is the mechanical half of the verifiability principle in AGENTS.md and
// docs/tide/development-philosophy.md: a change is not "done" because it
// compiles or passes an ad-hoc local check; its tests must be bound to a
// blueprint story/scenario so CI can run them, capture evidence, and write a
// Tide verification iteration.
//
// Usage:
//   node scripts/check-verifiability.mjs --base origin/main --head HEAD
//   node scripts/check-verifiability.mjs --changed-files changed.txt --root .
//   node scripts/check-verifiability.mjs --base HEAD~1 --json
//
// Exit 0: covered. Exit 1: violations (or invalid waiver/expired waiver).

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";

const UI_SURFACE_RE = /^(?:web\/src\/|facet\/web\/src\/|packages\/core\/src\/shared\/components\/).+\.(?:tsx?|jsx?|css)$/;
const SOURCE_RE = /^(?:server\/|lib\/|facet\/|packages\/core\/src\/|web\/src\/|gateway\/).+\.(?:m?js|tsx?|jsx?)$/;
const TEST_RE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|__tests__\/[^/]+|[^/]+\/test-[^/]+\.mjs)$/;

export function isTestFile(rel) {
  const p = String(rel || "").replace(/\\/g, "/");
  if (!/\.(?:[cm]?[jt]sx?)$/.test(p)) return false;
  return TEST_RE.test(p) || p.startsWith("e2e/");
}

export function isUiSurfaceFile(rel) {
  const p = String(rel || "").replace(/\\/g, "/");
  return UI_SURFACE_RE.test(p) && !isTestFile(p) && !p.endsWith(".d.ts");
}

export function isSourceFile(rel) {
  const p = String(rel || "").replace(/\\/g, "/");
  if (isTestFile(p) || p.endsWith(".d.ts")) return false;
  if (p.includes("/dist/") || p.includes("node_modules/")) return false;
  if (/(?:^|\/)\.(?:next|nuxt|output)\//.test(p)) return false;
  return SOURCE_RE.test(p);
}

export function bindingTestFiles(binding) {
  const tests = Array.isArray(binding?.tests) ? binding.tests : [];
  return tests
    .map((t) => (typeof t?.file === "string" ? t.file.replace(/\\/g, "/") : ""))
    .filter(Boolean);
}

export function loadBindingFragments(manifestDir) {
  const dir = path.join(manifestDir, "bindings");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml") && !name.endsWith(".yml")) continue;
    const doc = loadYaml(readFileSync(path.join(dir, name), "utf8"));
    if (doc && Array.isArray(doc.bindings)) out.push(...doc.bindings);
  }
  return out;
}

export function loadBindings(manifestPath) {
  const raw = readFileSync(manifestPath, "utf8");
  const doc = loadYaml(raw);
  if (!doc || !Array.isArray(doc.bindings)) {
    throw new Error(`manifest has no bindings array: ${manifestPath}`);
  }
  // Parallel Tide packets own disjoint verification/bindings/*.yaml fragments that
  // tide-verification merges into the manifest at load time; the gate must see the
  // same merged set or fragment-bound tests read as unbound.
  return [...doc.bindings, ...loadBindingFragments(path.dirname(manifestPath))];
}

function gitChangedFiles(base, head) {
  const args = ["diff", "--name-only", "--diff-filter=ACMR", `${base}...${head}`];
  const out = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    base: null,
    head: "HEAD",
    changedFiles: null,
    manifest: "verification/verification.yaml",
    waivers: "verification/verifiability-waivers.json",
    root: process.cwd(),
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--base") opts.base = next();
    else if (a === "--head") opts.head = next();
    else if (a === "--changed-files") opts.changedFiles = next();
    else if (a === "--manifest") opts.manifest = next();
    else if (a === "--waivers") opts.waivers = next();
    else if (a === "--root") opts.root = path.resolve(next());
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

function readChangedFileList(file) {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
}

function loadWaivers(file) {
  if (!existsSync(file)) return [];
  const doc = JSON.parse(readFileSync(file, "utf8"));
  if (!doc || !Array.isArray(doc.waivers)) throw new Error(`invalid waivers file (expected {waivers:[]}): ${file}`);
  return doc.waivers;
}

function waiverCovers(waiver, file, now) {
  const files = Array.isArray(waiver.files) ? waiver.files : [];
  if (!files.some((f) => f === file || (typeof f === "string" && f.endsWith("/") && file.startsWith(f)))) return false;
  if (!String(waiver.reason || "").trim() || !String(waiver.owner || "").trim()) return false;
  const expires = waiver.expires ? Date.parse(waiver.expires) : NaN;
  return Number.isFinite(expires) && expires > now;
}

export function evaluateVerifiability({ changedFiles, bindings, waivers = [], now = Date.now(), root = process.cwd() }) {
  const changed = [...new Set(changedFiles.map((f) => String(f).replace(/\\/g, "/")))];
  const changedSet = new Set(changed);
  const changedUi = changed.filter(isUiSurfaceFile);
  const changedSource = changed.filter(isSourceFile);
  const changedNonUiSource = changedSource.filter((f) => !isUiSurfaceFile(f));
  const changedTests = changed.filter(isTestFile);

  const bindingTests = new Map();
  for (const b of bindings) {
    for (const f of bindingTestFiles(b)) {
      if (!bindingTests.has(f)) bindingTests.set(f, []);
      bindingTests.get(f).push(b);
    }
  }

  const violations = [];
  const waived = [];
  const pushViolation = (code, file, message) => {
    const waiver = waivers.find((w) => waiverCovers(w, file, now));
    if (waiver) {
      waived.push({ code, file, reason: waiver.reason, owner: waiver.owner, expires: waiver.expires });
    } else {
      violations.push({ code, file, message });
    }
  };

  // Rule 1: user-visible surface changes require a visual Playwright binding
  // whose test file is part of this change (new or updated coverage).
  if (changedUi.length > 0) {
    const visualBindings = bindings.filter((b) => b && b.visual === true && bindingTestFiles(b).some((f) => changedSet.has(f)));
    const visualPlaywright = visualBindings.filter((b) =>
      Array.isArray(b.tests) && b.tests.some((t) => t?.kind === "playwright" && changedSet.has(String(t.file || "").replace(/\\/g, "/"))),
    );
    if (visualPlaywright.length === 0) {
      for (const f of changedUi) {
        pushViolation(
          "UI_CHANGE_WITHOUT_VISUAL_EVIDENCE_BINDING",
          f,
          `UI surface changed without a changed Playwright visual binding in verification/verification.yaml (add/update a visual:true playwright test mapping)`,
        );
      }
    }
  }

  // Rule 2: implementation source changes require at least one bound test file
  // to be added/updated in the same change.
  if (changedNonUiSource.length > 0) {
    const boundChangedTests = changedTests.filter((f) => bindingTests.has(f));
    if (boundChangedTests.length === 0) {
      for (const f of changedNonUiSource) {
        pushViolation(
          "SOURCE_CHANGE_WITHOUT_BOUND_TEST",
          f,
          `implementation changed without an added/updated test file referenced by verification/verification.yaml`,
        );
      }
    }
  }

  // Rule 3: a changed test that is not referenced by any binding is an unbound
  // test — it will never run in the Tide verification evidence loop.
  for (const f of changedTests) {
    if (!bindingTests.has(f)) {
      pushViolation(
        "CHANGED_TEST_NOT_BOUND_TO_BLUEPRINT",
        f,
        `test file changed but is not referenced by any verification/verification.yaml binding`,
      );
    }
  }

  // Rule 4: every referenced test file must exist in the workspace (unless it
  // is being deleted in this diff, which is not in the changed list due to ACMR).
  const missingTests = [];
  for (const [f, list] of bindingTests.entries()) {
    if (!existsSync(path.join(root, f))) {
      for (const b of list) missingTests.push({ file: f, binding: b.id || "(no id)" });
    }
  }
  for (const m of missingTests) {
    violations.push({
      code: "VERIFICATION_BINDING_TEST_MISSING",
      file: m.file,
      message: `binding ${m.binding} references a test file that does not exist`,
    });
  }

  const invalidWaivers = [];
  for (const w of waivers) {
    const files = Array.isArray(w.files) ? w.files : [];
    const ok = files.length > 0 && String(w.reason || "").trim() && String(w.owner || "").trim() && Number.isFinite(Date.parse(w.expires || "")) && Date.parse(w.expires) > now;
    if (!ok) invalidWaivers.push(w);
  }
  for (const w of invalidWaivers) {
    violations.push({
      code: "INVALID_OR_EXPIRED_VERIFIABILITY_WAIVER",
      file: (Array.isArray(w.files) && w.files[0]) || "(waiver)",
      message: `waiver requires files[], reason, owner and a future expires timestamp`,
    });
  }

  return { ok: violations.length === 0, changed, changedUi, changedSource, changedTests, violations, waived };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`check-verifiability: ${err.message}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log("Usage: node scripts/check-verifiability.mjs [--base <ref>] [--head <ref>] [--changed-files <file>] [--manifest <path>] [--waivers <path>] [--root <dir>] [--json]");
    return;
  }
  try {
    const root = opts.root;
    const manifestPath = path.isAbsolute(opts.manifest) ? opts.manifest : path.join(root, opts.manifest);
    const waiversPath = path.isAbsolute(opts.waivers) ? opts.waivers : path.join(root, opts.waivers);
    const bindings = loadBindings(manifestPath);
    const waivers = loadWaivers(waiversPath);
    const base = opts.base || process.env.VERIFIABILITY_BASE || null;
    let changedFiles;
    if (opts.changedFiles) changedFiles = readChangedFileList(opts.changedFiles);
    else if (base) changedFiles = gitChangedFiles(base, opts.head);
    else {
      const def = execFileSync("git", ["rev-parse", "--verify", "origin/main"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      changedFiles = gitChangedFiles(def, opts.head);
    }
    const result = evaluateVerifiability({ changedFiles, bindings, waivers, root });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(`verifiability: OK (${result.changed.length} changed files; ${result.changedUi.length} UI; ${result.changedSource.length} source; ${result.changedTests.length} tests; ${result.waived.length} waived)`);
    } else {
      console.error(`verifiability: FAIL (${result.violations.length} violation(s))`);
      for (const v of result.violations) console.error(`  [${v.code}] ${v.file}: ${v.message}`);
      if (result.waived.length) console.error(`  (${result.waived.length} covered by valid waivers)`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`check-verifiability: ${err.message}`);
    process.exit(2);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
