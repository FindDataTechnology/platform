import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  abilityManifestDigest,
  abilitySpecDigest,
  checkArtifactBoundary,
  checkSpecLock,
  classifyAbilityChange,
  inventoryAssets,
  planRebuild,
  rebuildArtifacts,
  writeSpecLock,
} from "./asset-durability.js";
import { applyModuleScaffold, buildGeneratedHeader } from "./domain-pattern.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function writeFile(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, "utf8");
}

function patternYaml({ version = "1.0.0", extraModule = false } = {}) {
  const modules = [
    "  - id: alpha",
    "    kind: generated",
    "    responsibility: demo generated module",
    "    artifacts:",
    "      - alpha.json",
  ];
  if (extraModule) {
    modules.push(
      "  - id: beta",
      "    kind: scaffold",
      "    responsibility: demo scaffold module",
      "    artifacts:",
      "      - beta.md",
    );
  }
  return [
    "schema: domain-pattern/v1",
    "id: demo-pattern",
    `version: ${version}`,
    "name: Demo Pattern",
    "modules:",
    ...modules,
    "",
  ].join("\n");
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asset-durability-"));
  fs.mkdirSync(path.join(root, "config/durability"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "config/durability/policy.json"), path.join(root, "config/durability/policy.json"));
  writeFile(root, "docs/domain-patterns/patterns/demo-pattern@1.0.0.yaml", patternYaml({ version: "1.0.0" }));
  writeFile(root, "docs/domain-patterns/patterns/demo-pattern@1.1.0.yaml", patternYaml({ version: "1.1.0", extraModule: true }));
  writeFile(
    root,
    "docs/domain-patterns/domain-pattern-map.yaml",
    [
      "schema: domain-pattern-map/v1",
      "version: 0.1.0",
      "domains:",
      "  alpha-domain:",
      "    pattern: demo-pattern@1.0.0",
      "  beta-domain:",
      "    pattern: demo-pattern@1.0.0",
      "",
    ].join("\n"),
  );
  for (const domain of ["alpha-domain", "beta-domain"]) {
    writeFile(root, `product-blueprints/${domain}.yaml`, `schema: product-blueprint/v1\nversion: 1\npattern: demo-pattern@1.0.0\n`);
  }
  return root;
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

test("inventory classifies spec / fact / artifact and rejects invalid policy", () => {
  const root = makeFixture();
  try {
    applyModuleScaffold({ root, domain: "alpha-domain", write: true });
    applyModuleScaffold({ root, domain: "beta-domain", write: true });
    writeFile(root, "domains/alpha-domain/pattern-modules/demo-pattern/implementation.json", JSON.stringify({ status: "implemented" }));
    const res = inventoryAssets({ root });
    assert.equal(res.ok, true);
    assert.equal(res.counts.spec, 5); // 2 pattern + 2 blueprint + 1 pattern map
    assert.equal(res.counts.artifact, 4); // 2 contract.mjs + 2 alpha manifest.mjs (generated kind) per domain
    assert.equal(res.counts.fact, 1);
    assert.equal(res.counts.derived, 0);
    assert.ok(res.rules.find((r) => r.id === "managed-generated-artifact").count >= 4);
  } finally {
    cleanup(root);
  }
});

test("spec lock allows version bumps and new files but rejects same-version mutation and removal", () => {
  const root = makeFixture();
  try {
    const lock = writeSpecLock({ root });
    assert.equal(lock.ok, true);
    assert.equal(lock.written, "config/durability/spec-lock.json");
    assert.ok(lock.entries.some((e) => e.key === "pattern:demo-pattern@1.0.0"));
    assert.ok(lock.entries.some((e) => e.key === "blueprint:alpha-domain"));

    let check = checkSpecLock({ root });
    assert.equal(check.ok, true);
    assert.equal(check.counts.matched, lock.entries.length);

    // Same-version pattern edit → immutable-file violation (semantic change; comments/formatting are normalized away)
    writeFile(
      root,
      "docs/domain-patterns/patterns/demo-pattern@1.0.0.yaml",
      `${patternYaml({ version: "1.0.0" }).replace("name: Demo Pattern", "name: Demo Pattern Mutated")}`,
    );
    check = checkSpecLock({ root });
    assert.equal(check.ok, false);
    assert.ok(check.violations.some((v) => v.code === "IMMUTABLE_SPEC_MUTATED" && v.key === "pattern:demo-pattern@1.0.0"));

    // New version file is allowed (unlocked info; strictLock fails)
    writeFile(root, "docs/domain-patterns/patterns/demo-pattern@1.2.0.yaml", patternYaml({ version: "1.2.0" }));
    check = checkSpecLock({ root });
    assert.equal(check.ok, false); // still the 1.0.0 mutation above
    assert.ok(check.info.some((i) => i.code === "UNLOCKED_SPEC" && i.key === "pattern:demo-pattern@1.2.0"));
    const strict = checkSpecLock({ root, strictLock: true });
    assert.ok(strict.violations.some((v) => v.code === "UNLOCKED_SPEC_STRICT"));

    // Blueprint same version content change → version-not-bumped
    writeFile(root, "product-blueprints/alpha-domain.yaml", `schema: product-blueprint/v1\nversion: 1\npattern: demo-pattern@1.0.0\nvision: changed\n`);
    check = checkSpecLock({ root });
    assert.ok(check.violations.some((v) => v.code === "SPEC_VERSION_NOT_BUMPED" && v.key === "blueprint:alpha-domain"));

    // Blueprint version bump → allowed advanced drift, not a violation
    writeFile(root, "product-blueprints/beta-domain.yaml", `schema: product-blueprint/v1\nversion: 2\npattern: demo-pattern@1.1.0\n`);
    check = checkSpecLock({ root });
    assert.ok(check.info.some((i) => i.code === "SPEC_VERSION_ADVANCED" && i.key === "blueprint:beta-domain"));
  } finally {
    cleanup(root);
  }
});

test("spec lock reports removed locked specs", () => {
  const root = makeFixture();
  try {
    writeSpecLock({ root });
    fs.rmSync(path.join(root, "docs/domain-patterns/patterns/demo-pattern@1.0.0.yaml"));
    const check = checkSpecLock({ root });
    assert.equal(check.ok, false);
    assert.ok(check.violations.some((v) => v.code === "LOCKED_SPEC_REMOVED" && v.key === "pattern:demo-pattern@1.0.0"));
  } finally {
    cleanup(root);
  }
});

test("artifact boundary requires generated markers and owner/path consistency", () => {
  const root = makeFixture();
  try {
    applyModuleScaffold({ root, domain: "alpha-domain", write: true });
    let res = checkArtifactBoundary({ root });
    assert.equal(res.ok, true);
    assert.equal(res.counts.checked, 2); // contract.mjs + alpha/manifest.mjs

    // Hand-written file inside managed generated path → unmarked violation
    writeFile(root, "domains/alpha-domain/pattern-modules/demo-pattern/extra.mjs", "export const handwritten = true;\n");
    res = checkArtifactBoundary({ root });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.code === "GENERATED_ARTIFACT_UNMARKED" && v.path.endsWith("extra.mjs")));

    fs.rmSync(path.join(root, "domains/alpha-domain/pattern-modules/demo-pattern/extra.mjs"));
    // Marker belonging to another pattern → owner mismatch
    const wrongHeader = buildGeneratedHeader({ patternId: "other-pattern", version: "1.0.0", moduleId: "_contract" });
    writeFile(root, "domains/alpha-domain/pattern-modules/demo-pattern/contract.mjs", `${wrongHeader}export default {};\n`);
    res = checkArtifactBoundary({ root });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.code === "GENERATED_ARTIFACT_OWNER_MISMATCH"));
  } finally {
    cleanup(root);
  }
});

test("rebuild plan is a cache: only the domain whose pin changed is stale, rebuild writes only it", () => {
  const root = makeFixture();
  try {
    for (const domain of ["alpha-domain", "beta-domain"]) {
      const applied = applyModuleScaffold({ root, domain, write: true });
      assert.equal(applied.ok, true);
    }
    let plan = planRebuild({ root });
    assert.equal(plan.ok, true);
    assert.equal(plan.totals.liveDomains, 2);
    assert.equal(plan.totals.freshDomains, 2);
    assert.equal(plan.totals.staleDomains, 0);
    assert.equal(plan.totals.filesToRebuild, 0);
    assert.equal(plan.totals.cacheHitRatio, 1);

    // Move only alpha-domain to a new pattern version (contract changes + new module added)
    writeFile(
      root,
      "product-blueprints/alpha-domain.yaml",
      "schema: product-blueprint/v1\nversion: 2\npattern: demo-pattern@1.1.0\n",
    );
    plan = planRebuild({ root });
    assert.equal(plan.totals.freshDomains, 1);
    assert.equal(plan.totals.staleDomains, 1);
    assert.equal(plan.domains.find((d) => d.domain === "alpha-domain").state, "stale");
    assert.equal(plan.domains.find((d) => d.domain === "beta-domain").state, "fresh");
    const alphaPlan = plan.domains.find((d) => d.domain === "alpha-domain");
    assert.ok(alphaPlan.filesToRebuild.length >= 2); // stale contract + new beta scaffold README
    assert.ok(alphaPlan.filesToRebuild.some((f) => f.file.endsWith("contract.mjs")));
    assert.ok(alphaPlan.filesToRebuild.some((f) => f.file.endsWith("beta-domain/pattern-modules/demo-pattern/beta/README.md") || f.file.endsWith("/beta/README.md")));

    // Dry-run does not write
    const dry = rebuildArtifacts({ root, domain: "alpha-domain", write: false });
    assert.equal(dry.dryRun, true);
    assert.ok(dry.planned.length >= 2);
    assert.equal(planRebuild({ root }).totals.staleDomains, 1);

    // Write only alpha-domain
    const receipt = rebuildArtifacts({ root, domain: "alpha-domain", write: true });
    assert.equal(receipt.ok, true);
    assert.equal(receipt.dryRun, false);
    assert.ok(receipt.written.length >= 2);
    assert.ok(receipt.written.every((w) => w.domain === "alpha-domain"));
    assert.ok(receipt.outputsDigest);
    const after = planRebuild({ root });
    assert.equal(after.totals.staleDomains, 0);
    assert.equal(after.totals.freshDomains, 2);
    assert.equal(after.totals.filesToRebuild, 0);

    // Second rebuild is a pure cache hit (0 writes)
    const second = rebuildArtifacts({ root, write: true });
    assert.equal(second.ok, true);
    assert.equal(second.written.length, 0);
  } finally {
    cleanup(root);
  }
});

test("ability spec digest ignores implementation bindings; change classification enforces versioning/training rules", () => {
  const prev = {
    schema: "ability/1",
    id: "meeting",
    version: "1.0.0",
    contract: { input: "audio", output: "minutes", boundary: "no raw storage" },
    skills: [{ name: "minutes", content: "skill v1" }],
    mcpServers: [{ registryName: "voice", allowTools: ["transcribe"] }],
    permissions: ["meeting:read"],
    toolkit: [{ name: "transcribe", entry: "toolkit/transcribe.mjs", tests: ["tests/transcribe.test.mjs"] }],
    components: [{ name: "ChatPanel", props: ["roomId"], entry: "ui/chat-panel.tsx" }],
    exposes: ["index.mjs"],
  };
  const implOnly = {
    ...prev,
    toolkit: [{ name: "transcribe", entry: "toolkit/transcribe-v2.mjs", tests: ["tests/transcribe-v2.test.mjs"] }],
    components: [{ name: "ChatPanel", props: ["roomId"], entry: "ui/chat-panel-v2.tsx" }],
  };
  assert.equal(abilitySpecDigest(prev), abilitySpecDigest(implOnly));
  assert.notEqual(abilityManifestDigest(prev), abilityManifestDigest(implOnly));

  // Same version + implementation change is still forbidden (published version immutable)
  let res = classifyAbilityChange(prev, implOnly);
  assert.equal(res.ok, false);
  assert.equal(res.code, "IMMUTABLE_VERSION_MUTATED");

  // New version with same spec → implementation regeneration, training keyed to new version
  const implNext = { ...implOnly, version: "1.0.1" };
  res = classifyAbilityChange(prev, implNext);
  assert.equal(res.ok, true);
  assert.equal(res.kind, "implementation-regeneration");
  assert.equal(res.trainingImpact, "same-spec-new-version");
  assert.deepEqual(res.changedSpecFields, []);

  // New minor spec change → requires lineage review / new spec version
  const specNext = {
    ...prev,
    version: "1.1.0",
    contract: { ...prev.contract, output: "minutes + action items" },
  };
  res = classifyAbilityChange(prev, specNext);
  assert.equal(res.ok, true);
  assert.equal(res.kind, "spec-change");
  assert.deepEqual(res.changedSpecFields, ["contract"]);
  assert.equal(res.trainingImpact, "new-spec-version");

  // Major spec change without compatibility.breaking → rejected
  const breaking = { ...prev, version: "2.0.0", skills: [{ name: "minutes", content: "skill v2" }] };
  res = classifyAbilityChange(prev, breaking);
  assert.equal(res.ok, false);
  assert.equal(res.code, "BREAKING_CHANGE_UNDECLARED");

  // Declared breaking change → allowed and lineage review required
  res = classifyAbilityChange(prev, { ...breaking, compatibility: { breaking: true, notes: "new skill semantics" } });
  assert.equal(res.ok, true);
  assert.equal(res.kind, "breaking-spec-change");
  assert.equal(res.requiresLineageReview, true);

  // No-op, downgrade, id change
  assert.equal(classifyAbilityChange(prev, prev).kind, "noop");
  assert.equal(classifyAbilityChange(prev, { ...prev, version: "0.9.0" }).code, "VERSION_DOWNGRADE");
  assert.equal(classifyAbilityChange(prev, { ...prev, id: "meeting-v2" }).code, "ABILITY_ID_CHANGED");
});

test("real repository passes inventory and rebuild plan smoke", () => {
  const inventory = inventoryAssets({ root: REPO_ROOT });
  assert.equal(inventory.ok, true);
  assert.ok(inventory.counts.spec > 0);
  assert.ok(inventory.counts.artifact > 0);
  const plan = planRebuild({ root: REPO_ROOT });
  assert.equal(plan.schema, "asset-rebuild-plan/1");
  assert.ok(plan.totals.liveDomains > 0);
  assert.equal(plan.totals.errorDomains, 0);
});
