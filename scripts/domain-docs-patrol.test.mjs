import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectDomainDocGaps,
  domainDocChangeId,
  domainPatternChangeId,
  enqueueDomainDocChanges,
  enqueuePatternLagChanges,
} from "./domain-docs-patrol.mjs";
import { scanRepoGaps } from "../lib/goal-loop-scanner.js";
import { loadDevModeSnapshot, validateDevModeManifest } from "../lib/development-modes.js";
import { buildPacketPrompt, buildSprintPlan } from "../lib/facet-sprint.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function gapFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-docs-patrol-"));
  fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(root, "objects"), { recursive: true });
  fs.mkdirSync(path.join(root, "web/public"), { recursive: true });
  fs.mkdirSync(path.join(root, "facet/web/public"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "web/public/domains.json"), path.join(root, "web/public/domains.json"));
  fs.copyFileSync(path.join(REPO_ROOT, "facet/web/public/domains.json"), path.join(root, "facet/web/public/domains.json"));
  // Remove one valid domain solution instance so the deterministic patrol sees it.
  fs.rmSync(path.join(root, "objects/instances/erp-solution"), { recursive: true, force: true });
  return root;
}

test("real domain catalogs are fully covered with no deterministic gaps", () => {
  const collected = collectDomainDocGaps({ repoRoot: REPO_ROOT });
  assert.equal(collected.ok, true, collected.errors.join("\n"));
  assert.equal(collected.domains, 17);
  assert.deepEqual(collected.gaps, []);
  assert.equal(collected.runtime.skills > 0, true);
});

test("enqueue creates one deterministic change per gapy domain and is idempotent", () => {
  const root = gapFixture();
  try {
    const first = collectDomainDocGaps({ repoRoot: root });
    assert.equal(first.ok, true, first.errors.join("\n"));
    assert.deepEqual(first.gaps.map((g) => g.domainId), ["erp"]);
    assert.equal(first.gaps[0].status, "missing");
    assert.equal(domainDocChangeId("erp"), "domain-docs-erp");

    const enqueued = enqueueDomainDocChanges({ repoRoot: root, gaps: first.gaps });
    assert.equal(enqueued.enqueued.length, 1);
    assert.equal(enqueued.enqueued[0].changeId, "domain-docs-erp");
    const changeDir = path.join(root, "openspec/changes/domain-docs-erp");
    const proposal = fs.readFileSync(path.join(changeDir, "proposal.md"), "utf8");
    const tasks = fs.readFileSync(path.join(changeDir, "tasks.md"), "utf8");
    assert.match(proposal, /^---\ndomain: erp\n/);
    assert.match(tasks, /^- \[ \] 更新 `objects\/instances\/erp-solution\/instance\.json`/m);
    assert.match(tasks, /node scripts\/check-domain-documents\.mjs/);

    const again = enqueueDomainDocChanges({ repoRoot: root, gaps: first.gaps });
    assert.equal(again.enqueued.length, 0);
    assert.equal(again.existing.length, 1);
    assert.equal(fs.readFileSync(path.join(changeDir, "tasks.md"), "utf8"), tasks);

    // The standard Tide gap scanner picks it up and carries the domain metadata
    // so the solution-design mode resolves objects/instances/{domain}-solution.
    const scan = scanRepoGaps({ repoRoot: root, scanBlueprints: false, limit: 0 });
    const candidate = scan.candidates.find((c) => c.id === "change:domain-docs-erp");
    assert.ok(candidate, "domain change should become a Tide change candidate");
    assert.equal(candidate.metadata.domain, "erp");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("clean patrol enqueues nothing", () => {
  const root = gapFixture();
  try {
    fs.cpSync(
      path.join(REPO_ROOT, "objects/instances/erp-solution"),
      path.join(root, "objects/instances/erp-solution"),
      { recursive: true },
    );
    const clean = collectDomainDocGaps({ repoRoot: root });
    assert.deepEqual(clean.gaps, []);
    const result = enqueueDomainDocChanges({ repoRoot: root, gaps: clean.gaps });
    assert.deepEqual(result.enqueued, []);
    assert.equal(fs.existsSync(path.join(root, "openspec/changes")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("solution-design mode manifest is valid and pinned to the canonical capability-solution template", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "modes/solution-design/mode.json"), "utf8"));
  const validated = validateDevModeManifest(manifest, {
    expectedId: "solution-design",
    modeDir: path.join(REPO_ROOT, "modes/solution-design"),
    repoRoot: REPO_ROOT,
  });
  assert.equal(validated.ok, true, validated.errors.join("\n"));
  assert.deepEqual(validated.normalized.planning.sources, ["changes"]);
  assert.equal(validated.normalized.documents[0].path, "objects/instances/{domain}-solution");
  assert.equal(validated.normalized.documents[0].template.id, "doc-capability-solution");
  assert.equal(validated.normalized.documents[0].template.version, "1.1.0");
  assert.ok(validated.normalized.method.stages.some((s) => s.id === "review"));
});
test("solution-design sprint resolves the canonical domain instance path from change metadata", () => {
  const snapshot = loadDevModeSnapshot("solution-design", { repoRoot: REPO_ROOT });
  const plan = buildSprintPlan({
    repoRoot: REPO_ROOT,
    candidates: [
      {
        id: "change:domain-docs-erp",
        title: "完成 change：domain-docs-erp",
        value: 8,
        riskReduction: 5,
        cost: 2,
        scope: ["openspec/changes/domain-docs-erp/"],
        metadata: { source: "active_change", changeId: "domain-docs-erp", domain: "erp", uncheckedTasks: 3, checkedTasks: 0 },
      },
    ],
    limit: 1,
    capacity: 1,
    sprintId: "sprint-solution-design-test",
    now: 1767000000000,
    modeSnapshot: snapshot,
  });
  assert.equal(plan.packets.length, 1);
  const packet = plan.packets[0];
  assert.equal(packet.changeId, "domain-docs-erp");
  assert.equal(packet.documents[0].path, "objects/instances/erp-solution");
  assert.equal(packet.documents[0].format, "object");
  assert.match(packet.documents[0].template.digest, /^sha256:[0-9a-f]{64}$/);
  assert.match(buildPacketPrompt(packet, { sprint: plan }), /领域方案设计模式/);
});

test("pattern lag enqueue creates one idempotent upgrade change per lagging domain", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-pattern-lag-"));
  try {
    assert.equal(domainPatternChangeId("education"), "domain-pattern-education");
    const lag = [
      {
        domain: "education",
        blueprint: "product-blueprints/education.yaml",
        pin: "retrieval-catalog@0.1.0",
        latestPin: "retrieval-catalog@0.2.0",
      },
    ];
    const dry = enqueuePatternLagChanges({ repoRoot: root, lag, dryRun: true });
    assert.equal(dry.wouldEnqueue.length, 1);
    assert.equal(fs.existsSync(path.join(root, "openspec/changes/domain-pattern-education")), false);

    const first = enqueuePatternLagChanges({ repoRoot: root, lag });
    assert.equal(first.enqueued.length, 1);
    assert.equal(first.enqueued[0].changeId, "domain-pattern-education");
    const dir = path.join(root, "openspec/changes/domain-pattern-education");
    const proposal = fs.readFileSync(path.join(dir, "proposal.md"), "utf8");
    const tasks = fs.readFileSync(path.join(dir, "tasks.md"), "utf8");
    assert.match(proposal, /^---\ndomain: education\n/);
    assert.match(proposal, /retrieval-catalog@0\.1\.0/);
    assert.match(proposal, /retrieval-catalog@0\.2\.0/);
    assert.match(tasks, /apply --domain education --write --upgrade/);
    assert.match(tasks, /node scripts\/domain-pattern\.mjs verify --domain education/);
    assert.match(tasks, /check-domain-patterns\.mjs --strict/);

    const again = enqueuePatternLagChanges({ repoRoot: root, lag });
    assert.equal(again.enqueued.length, 0);
    assert.equal(again.existing.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, "tasks.md"), "utf8"), tasks);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
