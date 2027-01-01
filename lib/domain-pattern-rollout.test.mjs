import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import {
  ADOPTION_FILE,
  DOMAIN_PATTERN_ADOPTION_SCHEMA,
  applyProjectPattern,
  auditProjectPattern,
  loadProjectPortfolio,
  renderRolloutReportMarkdown,
  rolloutDomainPatterns,
} from "./domain-pattern-rollout.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Latest published retrieval-catalog pattern version (derived from the pattern
// docs, so a version bump does not leave these assertions pinning an old pin).
function latestRetrievalCatalog() {
  const dir = path.join(REPO_ROOT, "docs/domain-patterns/patterns");
  const versions = fs
    .readdirSync(dir)
    .map((name) => /^retrieval-catalog@(\d+\.\d+\.\d+)\.ya?ml$/.exec(name)?.[1])
    .filter(Boolean)
    .sort((a, b) => {
      const pa = a.split(".").map(Number);
      const pb = b.split(".").map(Number);
      return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    });
  assert.ok(versions.length > 0, "docs/domain-patterns/patterns must carry retrieval-catalog");
  return versions[versions.length - 1];
}

const LATEST_PATTERN = latestRetrievalCatalog();
const LATEST_PIN = `retrieval-catalog@${LATEST_PATTERN}`;

function tmpDir(prefix = "pattern-rollout-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeProject(dir, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

test("auditProjectPattern reports an untouched existing project as unadopted", () => {
  const project = tmpDir();
  writeProject(project, { "README.md": "# Legacy project\n", "package.json": "{}\n" });
  const audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.ok, false);
  assert.equal(audit.adoption, "unadopted");
  assert.equal(audit.pattern.id, "retrieval-catalog");
  assert.equal(audit.pattern.version, LATEST_PATTERN);
  assert.ok(audit.gaps.some((g) => g.kind === "adoption-manifest-missing"));
  assert.ok(audit.gaps.some((g) => g.kind === "module-missing"));
  assert.ok(audit.gaps.some((g) => g.kind === "contract-missing"));
  assert.ok(audit.counts.modulesMissing > 0);
  assert.equal(audit.counts.modulesImplemented, 0);
  assert.equal(audit.facts.readme, true);
  assert.equal(audit.facts.packageJson, true);
  assert.equal(fs.existsSync(path.join(project, ADOPTION_FILE)), false);
});

test("applyProjectPattern is dry-run first and --write bootstraps pin/contract/module scaffolds idempotently", () => {
  const project = tmpDir();
  const dry = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", date: "2026-12-31" });
  assert.equal(dry.schema, "domain-pattern-project-apply/v1");
  assert.equal(dry.dryRun, true);
  assert.equal(dry.ok, true);
  assert.ok(dry.actions.some((a) => a.kind === "create-manifest"));
  assert.ok(dry.actions.some((a) => a.action === "create-contract"));
  assert.equal(fs.existsSync(path.join(project, ADOPTION_FILE)), false);
  assert.equal(fs.existsSync(path.join(project, "domains")), false);

  const applied = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true, date: "2026-12-31" });
  assert.equal(applied.dryRun, false);
  assert.equal(applied.ok, true);
  assert.ok(applied.written.length > 0);
  const manifest = yaml.load(fs.readFileSync(path.join(project, ADOPTION_FILE), "utf8"));
  assert.equal(manifest.schema, DOMAIN_PATTERN_ADOPTION_SCHEMA);
  assert.equal(manifest.domain, "serious-text");
  assert.equal(manifest.pattern, LATEST_PIN);
  assert.equal(manifest.updated, "2026-12-31");

  const audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.adoption, "adopted");
  assert.equal(audit.counts.modulesMissing, 0);
  assert.equal(audit.counts.modulesStale, 0);
  assert.equal(audit.contract.status, "current");
  assert.equal(audit.counts.modulesImplemented, 0, "scaffold must not fake implementation");
  assert.equal(audit.counts.modulesPending, audit.counts.modulesTotal);
  assert.ok(audit.gaps.some((g) => g.kind === "module-pending"));
  assert.ok(audit.gaps.some((g) => g.kind === "platform-binding-missing"));

  const again = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true, date: "2026-12-31" });
  assert.equal(again.written.length, 0);
  assert.equal(again.actions.length, 0);
});

test("applyProjectPattern does not overwrite handwritten or foreign files", () => {
  const project = tmpDir();
  const foreign = "// handwritten file: must not be overwritten\n";
  writeProject(project, { "domains/serious-text/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs": foreign });
  writeProject(project, { "domains/serious-text/pattern-modules/retrieval-catalog/data-surfaces/README.md": "# Handwritten notes\n" });
  const applied = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true, date: "2026-12-31" });
  assert.equal(fs.readFileSync(path.join(project, "domains/serious-text/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs"), "utf8"), foreign);
  assert.equal(fs.readFileSync(path.join(project, "domains/serious-text/pattern-modules/retrieval-catalog/data-surfaces/README.md"), "utf8"), "# Handwritten notes\n");
  assert.ok(applied.blocked.some((b) => b.moduleId === "freshness-evidence"));
  assert.equal(applied.ok, false);
  const audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.modules.find((m) => m.moduleId === "freshness-evidence").fileStatus, "blocked");
  assert.equal(audit.modules.find((m) => m.moduleId === "data-surfaces").fileStatus, "present");
});

test("applyProjectPattern requires --upgrade to move an existing project pin", () => {
  const project = tmpDir();
  writeProject(project, {
    [ADOPTION_FILE]: yaml.dump({
      schema: DOMAIN_PATTERN_ADOPTION_SCHEMA,
      domain: "serious-text",
      pattern: "retrieval-catalog@0.2.0",
      updated: "2026-12-30",
    }),
  });
  const noUpgrade = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true, date: "2026-12-31" });
  assert.equal(noUpgrade.manifest.action, "outdated");
  assert.equal(yaml.load(fs.readFileSync(path.join(project, ADOPTION_FILE), "utf8")).pattern, "retrieval-catalog@0.2.0");
  assert.equal(auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" }).adoption, "outdated");

  const upgraded = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true, upgrade: true, date: "2026-12-31" });
  assert.equal(upgraded.manifest.action, "upgrade-manifest");
  const manifest = yaml.load(fs.readFileSync(path.join(project, ADOPTION_FILE), "utf8"));
  assert.equal(manifest.pattern, LATEST_PIN);
  assert.equal(manifest.updated, "2026-12-31");
  assert.equal(manifest.history[0].from, "retrieval-catalog@0.2.0");
  assert.equal(manifest.history[0].to, LATEST_PIN);
  const audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.adoption, "adopted");
});

test("rolloutDomainPatterns handles many projects, skips unreachable ones, and reports", () => {
  const workspace = tmpDir("pattern-portfolio-");
  const goodA = path.join(workspace, "fd-lex");
  const goodB = path.join(workspace, "fd-zhengxin");
  writeProject(goodA, { "README.md": "# lex\n" });
  writeProject(goodB, { "README.md": "# zhengxin\n" });
  const portfolio = path.join(workspace, "portfolio.yaml");
  fs.writeFileSync(
    portfolio,
    yaml.dump({
      schema: "domain-pattern-project-portfolio/v1",
      projects: [
        { id: "fd-lex", domain: "serious-text", repo: "fd-lex" },
        { id: "fd-zhengxin", domain: "gov-politics", repo: "fd-zhengxin" },
        { id: "fd-missing", domain: "education", repo: "fd-missing" },
      ],
    }),
    "utf8",
  );
  const loaded = loadProjectPortfolio({ root: workspace, portfolioFile: "portfolio.yaml" });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.projects.length, 3);

  const dry = rolloutDomainPatterns({ root: REPO_ROOT, portfolioFile: portfolio, projectsRoot: workspace });
  assert.equal(dry.schema, "domain-pattern-project-rollout/v1");
  assert.equal(dry.summary.total, 3);
  assert.equal(dry.summary.reachable, 2);
  assert.equal(dry.summary.unreachable, 1);
  assert.equal(dry.summary.unadopted, 2);
  assert.deepEqual(dry.summary.missingProjects, ["fd-missing"]);
  assert.equal(fs.existsSync(path.join(goodA, ADOPTION_FILE)), false);
  const md = renderRolloutReportMarkdown(dry);
  assert.match(md, /fd-lex/);
  assert.match(md, /fd-missing/);

  const applied = rolloutDomainPatterns({ root: REPO_ROOT, portfolioFile: portfolio, projectsRoot: workspace, write: true, date: "2026-12-31" });
  assert.equal(applied.summary.adopted, 2);
  assert.equal(applied.summary.written > 0, true);
  assert.equal(yaml.load(fs.readFileSync(path.join(goodA, ADOPTION_FILE), "utf8")).pattern, LATEST_PIN);
  assert.equal(yaml.load(fs.readFileSync(path.join(goodB, ADOPTION_FILE), "utf8")).pattern, LATEST_PIN);
});
