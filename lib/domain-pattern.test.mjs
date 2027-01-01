import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dump as dumpYaml, load as loadYaml } from "js-yaml";
import {
  applyAllDomainPatterns,
  applyAllModuleScaffolds,
  applyDomainPattern,
  applyModuleScaffold,
  auditDomainPatternModuleEvidence,
  buildGeneratedHeader,
  checkManagedWrite,
  collectDomainPatternGateGaps,
  collectDomainPatternModuleCoverage,
  collectPatternLag,
  diffDomainPatternPin,
  diffPatternVersions,
  domainPatternGapChangeId,
  enqueueDomainPatternGateChanges,
  findSolutionInstance,
  insertBlueprintPatternPin,
  loadPatternDocs,
  migrateBlueprintPatternText,
  parseGeneratedMarker,
  parsePatternPin,
  pinBlueprintPatternText,
  planDomainPattern,
  planModuleScaffold,
  renderManagedFile,
  updateMapPatternPinText,
  upgradeBlueprintPatternText,
  validateDomainPatterns,
  validatePatternDoc,
  verifyAllDomainPatterns,
  verifyDomainPattern,
} from "./domain-pattern.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function installFixtureEducationModules(root) {
  const pattern = loadYaml(fs.readFileSync(path.join(root, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml"), "utf8"));
  const registry = loadYaml(fs.readFileSync(path.join(root, "docs/domain-patterns/platform-capabilities.yaml"), "utf8"));
  const canonicalPath = (capability) => {
    const section = registry.capabilities[capability];
    if (!section) throw new Error(`fixture: 能力 ${capability} 未登记`);
    return `path:${section.implementations[0].path}`;
  };
  for (const module of pattern.modules) {
    const dir = path.join(root, "domains/education/pattern-modules/retrieval-catalog", module.id);
    if (!fs.existsSync(dir)) continue;
    fs.writeFileSync(
      path.join(dir, "implementation.json"),
      JSON.stringify({
        schema: "domain-pattern-module-implementation/v1",
        status: "implemented",
        evidence: ["story:us-edu-public-catalog"],
        platform_bindings: (module.uses || []).map((capability) => ({ capability, evidence: [canonicalPath(capability)] })),
      }),
      "utf8",
    );
  }
}

function bumpDocVersion(text, version) {
  return text
    .replace(/^version:\s*\d+\.\d+\.\d+$/m, `version: ${version}`)
    .replace(/^(\s*- version:)\s*\d+\.\d+\.\d+$/gm, `$1 ${version}`);
}

function fixtureRoot({ blueprintText = null, blueprintDomain = "education" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-pattern-"));
  fs.cpSync(path.join(REPO_ROOT, "docs/domain-patterns"), path.join(root, "docs/domain-patterns"), { recursive: true });
  // Fixture baseline: 0.4.0 active pins only; 0.5.0 draft pilots are stripped and
  // education is reset to 0.4.0 so legacy tests exercise a stable baseline.
  const fixturePatternsDir = path.join(root, "docs/domain-patterns/patterns");
  for (const name of fs.readdirSync(fixturePatternsDir)) {
    if (/@0\.5\.0\.yaml$/.test(name)) fs.rmSync(path.join(fixturePatternsDir, name));
  }
  const fixtureMapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
  fs.writeFileSync(
    fixtureMapFile,
    fs.readFileSync(fixtureMapFile, "utf8").replace(/@0\.5\.0/g, "@0.4.0"),
    "utf8",
  );
  const registryFile = path.join(root, "docs/domain-patterns/platform-capabilities.yaml");
  if (fs.existsSync(registryFile)) {
    const registry = loadYaml(fs.readFileSync(registryFile, "utf8"));
    for (const capability of Object.values(registry?.capabilities || {})) {
      for (const impl of capability?.implementations || []) {
        if (typeof impl?.path !== "string") continue;
        const src = path.join(REPO_ROOT, impl.path);
        if (!fs.existsSync(src)) continue;
        const dest = path.join(root, impl.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, { recursive: true });
      }
    }
  }
  fs.mkdirSync(path.join(root, "web/public"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "web/public/domains.json"), path.join(root, "web/public/domains.json"));
  fs.mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
  for (const domain of ["education", "investment-research"]) {
    let blueprintText = fs.readFileSync(path.join(REPO_ROOT, "product-blueprints", `${domain}.yaml`), "utf8");
    blueprintText = blueprintText.replace(/^(pattern:\s*\S+)@0\.5\.0\s*$/m, "$1@0.4.0");
    if (domain === "education") {
      blueprintText = blueprintText.replace(/^version: 15$/m, "version: 14").replace(/^- version: 15\n  date: '2027-01-01'\n  note: .*\n/m, "");
    }
    fs.writeFileSync(path.join(root, "product-blueprints", `${domain}.yaml`), blueprintText, "utf8");
  }
  if (blueprintText !== null) {
    fs.writeFileSync(path.join(root, "product-blueprints", `${blueprintDomain}.yaml`), blueprintText, "utf8");
  }
  return root;
}

test("parsePatternPin parses id@x.y.z and rejects malformed pins", () => {
  assert.deepEqual(parsePatternPin("retrieval-catalog@0.1.0"), { id: "retrieval-catalog", version: "0.1.0" });
  assert.equal(parsePatternPin("retrieval-catalog"), null);
  assert.equal(parsePatternPin("retrieval-catalog@1.0"), null);
  assert.equal(parsePatternPin(null), null);
});

test("real repo: 6 patterns, 17 domains, 17 blueprints pinned, 0 exemptions", () => {
  const res = validateDomainPatterns({ root: REPO_ROOT });
  assert.equal(res.ok, true, res.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
  assert.equal(res.counts.patterns, 6);
  assert.equal(res.counts.versions, 26);
  assert.equal(res.counts.domains, 17);
  assert.equal(res.counts.pinned, 17);
  assert.equal(res.counts.behind, 0);
  assert.equal(res.counts.unpinned, 0);
  assert.equal(res.counts.exempt, 0);
  assert.deepEqual(res.exempt.sort(), []);
});

test("validate reports a blueprint whose pinned pattern version is behind the latest", () => {
  const root = fixtureRoot();
  try {
    const src = path.join(root, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml");
    const next = bumpDocVersion(fs.readFileSync(src, "utf8"), "0.5.0");
    fs.writeFileSync(path.join(root, "docs/domain-patterns/patterns/retrieval-catalog@0.5.0.yaml"), next, "utf8");
    const res = validateDomainPatterns({ root });
    assert.equal(res.ok, true, JSON.stringify(res.errors.slice(0, 3)));
    assert.deepEqual(res.behind, ["education"]);
    assert.ok(res.warnings.some((w) => w.code === "BLUEPRINT_PATTERN_OUTDATED" && w.message.includes("retrieval-catalog@0.5.0")));
    const lag = collectPatternLag({ root });
    assert.deepEqual(lag.map((l) => l.domain), ["education"]);
    assert.equal(lag[0].pin, "retrieval-catalog@0.4.0");
    assert.equal(lag[0].latestPin, "retrieval-catalog@0.5.0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validate rejects an expired exemption", () => {
  const root = fixtureRoot();
  try {
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const text = fs.readFileSync(mapFile, "utf8").replace(
      /(  education:\n    line: wire\n    state: surface-only\n    pattern: retrieval-catalog@0\.4\.0\n)/,
      "$1    exempt:\n      reason: test\n      owner: test\n      expiresAt: '2000-01-01'\n",
    );
    fs.writeFileSync(mapFile, text);
    const res = validateDomainPatterns({ root });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === "MAP_EXEMPTION_EXPIRED"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validate detects blueprint pin drift and unknown map pattern", () => {
  const root = fixtureRoot();
  try {
    const bp = path.join(root, "product-blueprints/education.yaml");
    fs.writeFileSync(bp, fs.readFileSync(bp, "utf8").replace(/^pattern:\s*\S+$/m, "pattern: surface-entry@0.1.0"));
    const drift = validateDomainPatterns({ root });
    assert.equal(drift.ok, false);
    assert.ok(drift.errors.some((e) => e.code === "BLUEPRINT_PATTERN_DRIFT"));

    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    fs.writeFileSync(mapFile, fs.readFileSync(mapFile, "utf8").replace("retrieval-catalog@0.4.0", "retrieval-catalog@9.9.9"));
    const unknown = validateDomainPatterns({ root });
    assert.ok(unknown.errors.some((e) => e.code === "MAP_PATTERN_UNKNOWN"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verify education (retrieval-catalog): active 0.5.0 modules and gates pass", () => {
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "education" });
  assert.equal(report.schema, "domain-pattern-report/v1");
  assert.deepEqual(report.pattern, { id: "retrieval-catalog", version: "0.5.0", status: "active" });
  assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
  const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
  assert.equal(byId["sample-queries"].status, "pass");
  assert.equal(byId.provenance.status, "pass");
  assert.equal(byId["empty-vs-error"].status, "pass");
  assert.match(byId["empty-vs-error"].detail, /us-edu-empty-vs-error/);
  assert.equal(byId.freshness.status, "pass");
  assert.equal(report.ok, true);
  assert.ok(report.stories.ready >= 3);
});

test("item-level exemptions: map row exemptions mark matching gate exempt and count toward ok", () => {
  const root = fixtureRoot();
  try {
    fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(root, "objects"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "packs", "qicai-education"), path.join(root, "packs", "qicai-education"), { recursive: true });
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "scripts/domain-docs-patrol.mjs"), path.join(root, "scripts/domain-docs-patrol.mjs"));
    fs.mkdirSync(path.join(root, "verification/bindings"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "verification/bindings/education.yaml"), path.join(root, "verification/bindings/education.yaml"));
    applyModuleScaffold({ root, domain: "education", write: true });
    installFixtureEducationModules(root);
    // 真实仓已无缺口：在临时副本里把空/错故事降回 draft，构造一个可豁免的 gap 场景。
    const bpFile = path.join(root, "product-blueprints/education.yaml");
    const bpText = fs.readFileSync(bpFile, "utf8");
    fs.writeFileSync(bpFile, bpText.replace(/(- id: us-edu-empty-vs-error\n)([\s\S]*?)(?=\n- id: |\nhistory:)/, (_m, head, body) => `${head}${body.replace("  status: ready", "  status: draft")}`));
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const map = loadYaml(fs.readFileSync(mapFile, "utf8"));
    map.domains.education.exemptions = [
      { item: "empty-vs-error", reason: "fixture：暂以人工回执替代", owner: "planning-packs", expiresAt: "2027-06-30" },
    ];
    fs.writeFileSync(mapFile, dumpYaml(map), "utf8");
    const validation = validateDomainPatterns({ root });
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));
    const report = verifyDomainPattern({ root, domain: "education" });
    assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
    const gate = report.gates.find((g) => g.id === "empty-vs-error");
    assert.equal(gate.status, "exempt", JSON.stringify(report.gates.filter((g) => g.id === "empty-vs-error")));
    assert.equal(gate.originalStatus, "gap");
    assert.match(gate.detail, /owner=planning-packs/);
    assert.equal(report.itemExemptions.length, 1, JSON.stringify(report.itemExemptions));
    assert.equal(report.ok, true, JSON.stringify(report.openGaps));
    assert.deepEqual(report.openGaps, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("item-level exemptions: validation rejects expired/duplicate/invalid rows and warns on unknown item", () => {
  const root = fixtureRoot();
  try {
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const map = loadYaml(fs.readFileSync(mapFile, "utf8"));
    map.domains.education.exemptions = [
      { item: "empty-vs-error", reason: "expired", owner: "planning-packs", expiresAt: "2020-01-01" },
      { item: "empty-vs-error", reason: "dup", owner: "planning-packs", expiresAt: "2027-01-01" },
      { item: "not-a-gate", reason: "unknown", owner: "planning-packs", expiresAt: "2027-01-01" },
      { item: "freshness", reason: "", owner: "planning-packs", expiresAt: "2027-01-01" },
    ];
    fs.writeFileSync(mapFile, dumpYaml(map), "utf8");
    const validation = validateDomainPatterns({ root });
    const codes = validation.errors.map((e) => e.code);
    assert.ok(codes.includes("MAP_ITEM_EXEMPTION_EXPIRED"));
    assert.ok(codes.includes("MAP_ITEM_EXEMPTION_DUPLICATE"));
    assert.ok(codes.includes("MAP_ITEM_EXEMPTION_INVALID"));
    assert.ok(validation.warnings.some((w) => w.code === "MAP_ITEM_EXEMPTION_UNKNOWN"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("managed generated file markers: header/parse/write-protection boundary", () => {
  assert.equal(
    buildGeneratedHeader({ patternId: "retrieval-catalog", version: "0.1.0", moduleId: "catalog-ui" }),
    "// @generated-by: domain-pattern/retrieval-catalog@0.1.0 module=catalog-ui\n",
  );
  assert.throws(() => buildGeneratedHeader({ patternId: "retrieval-catalog", version: "1.0", moduleId: "catalog-ui" }));
  const text = renderManagedFile({ patternId: "retrieval-catalog", version: "0.1.0", moduleId: "catalog-ui", body: "export const x = 1;" });
  assert.deepEqual(parseGeneratedMarker(text), { patternId: "retrieval-catalog", version: "0.1.0", moduleId: "catalog-ui" });
  assert.equal(parseGeneratedMarker("export const x = 1;\n"), null);

  const created = checkManagedWrite({ existingText: null, patternId: "retrieval-catalog", version: "0.1.0", moduleId: "catalog-ui" });
  assert.equal(created.allowed, true);
  assert.equal(created.action, "create");
  const rewritten = checkManagedWrite({ existingText: text, patternId: "retrieval-catalog", version: "0.3.0", moduleId: "catalog-ui" });
  assert.equal(rewritten.allowed, true);
  assert.equal(rewritten.action, "rewrite");
  assert.equal(rewritten.previousVersion, "0.1.0");

  const handWritten = checkManagedWrite({ existingText: "export const x = 1;\n", patternId: "retrieval-catalog", version: "0.1.0", moduleId: "catalog-ui" });
  assert.equal(handWritten.allowed, false);
  assert.match(handWritten.reason, /不是受管生成文件/);
  const otherModule = checkManagedWrite({ existingText: text, patternId: "retrieval-catalog", version: "0.1.0", moduleId: "other-module" });
  assert.equal(otherModule.allowed, false);
  assert.match(otherModule.reason, /不匹配/);
});

test("verify investment-research (analysis-workbench): calibration gap honestly reported", () => {
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "investment-research" });
  assert.deepEqual(report.pattern, { id: "analysis-workbench", version: "0.5.0", status: "active" });
  assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
  const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
  assert.equal(byId["reproducible-sample"].status, "pass");
  assert.equal(byId["evidence-chain"].status, "pass");
  assert.equal(byId.calibration.status, "pass");
  assert.equal(byId.freshness.status, "pass");
  assert.equal(report.ok, true);
});

test("verify execution-tooling / transaction-fulfillment / surface-entry use their own evaluators (no pending)", () => {
  const video = verifyDomainPattern({ root: REPO_ROOT, domain: "video-creation" });
  assert.equal(video.pattern.id, "execution-tooling");
  assert.deepEqual(video.gates.map((g) => g.id).slice(0, 4), ["e2e-run", "failure-path", "permission-gate", "platform-bindings"]);
  assert.deepEqual(video.gates.map((g) => g.id).slice(4), ["orchestration-mode-ready", "orchestration-story-ready", "verification-bindings", "solution-iteration", "ability-composition"]);
  assert.ok(video.gates.every((g) => g.status === "pass"), JSON.stringify(video.gates));

  const erp = verifyDomainPattern({ root: REPO_ROOT, domain: "erp" });
  assert.equal(erp.pattern.id, "transaction-fulfillment");
  const erpGates = Object.fromEntries(erp.gates.map((g) => [g.id, g]));
  assert.equal(erpGates.reconciliation.status, "pass");
  assert.equal(erpGates["state-machine-tests"].status, "pass");
  assert.ok(erp.gates.every((g) => g.status === "pass" || g.status === "gap"));

  const social = verifyDomainPattern({ root: REPO_ROOT, domain: "serious-social" });
  assert.equal(social.pattern.id, "surface-entry");
  const socialGates = Object.fromEntries(social.gates.map((g) => [g.id, g]));
  assert.equal(socialGates["link-reachable"].status, "pass");
  assert.equal(socialGates["copy-fact-check"].status, "pass");
});

test("serious-text resolves its historical solution instance (legal-solution-abilities) instead of a false gap", () => {
  const found = findSolutionInstance(REPO_ROOT, "serious-text");
  assert.ok(found);
  assert.match(found.file.split(path.sep).join("/"), /objects\/instances\/legal-solution-abilities\/instance\.json$/);
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "serious-text" });
  assert.equal(report.pattern.id, "retrieval-catalog");
  assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
  const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
  assert.equal(byId["sample-queries"].status, "pass");
  assert.equal(byId["empty-vs-error"].status, "pass");
  assert.equal(report.ok, true);
});

test("plan/apply fills a missing blueprint pattern pin only with write=true", () => {
  const blueprintText = "schema: product-blueprint/v1\nversion: 1\nupdated: 2026-12-31\nvision: x\n";
  const root = fixtureRoot({ blueprintText });
  try {
    const plan = planDomainPattern({ root, domain: "education" });
    assert.equal(plan.pin, null);
    assert.ok(plan.actions.some((a) => a.action === "insert-blueprint-pin" && a.pin === "retrieval-catalog@0.4.0"));

    const dry = applyDomainPattern({ root, domain: "education", write: false });
    assert.equal(dry.written.length, 0);
    assert.equal(fs.readFileSync(path.join(root, "product-blueprints/education.yaml"), "utf8"), blueprintText);

    const applied = applyDomainPattern({ root, domain: "education", write: true, date: "2026-12-31" });
    assert.equal(applied.written.length, 1);
    assert.equal(applied.written[0].version, 2);
    const after = fs.readFileSync(path.join(root, "product-blueprints/education.yaml"), "utf8");
    assert.match(after, /^version: 2$/m);
    assert.match(after, /updated: 2026-12-31\npattern: retrieval-catalog@0\.4\.0\nvision: x/);
    assert.match(after, /history:\n  - version: 2\n    date: 2026-12-31\n    note: >-\n      .*retrieval-catalog@0\.4\.0/);

    const replan = planDomainPattern({ root, domain: "education" });
    assert.equal(replan.pin, "retrieval-catalog@0.4.0");
    assert.equal(replan.actions.length, 0);

    const again = applyDomainPattern({ root, domain: "education", write: true, date: "2026-12-31" });
    assert.equal(again.written.length, 0);
    assert.equal(fs.readFileSync(path.join(root, "product-blueprints/education.yaml"), "utf8"), after);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("pinBlueprintPatternText prepends into an existing history block and refuses duplicate pins", () => {
  const src = "schema: product-blueprint/v1\nversion: 7\nupdated: 2026-12-20\nvision: x\nhistory:\n\n  - version: 7\n    date: 2026-12-20\n    note: prior\n";
  const res = pinBlueprintPatternText(src, "surface-entry@0.1.0", { date: "2026-12-31", note: "补 pin" });
  assert.equal(res.version, 8);
  assert.match(res.text, /^version: 8$/m);
  assert.match(res.text, /updated: 2026-12-31\npattern: surface-entry@0\.1\.0\nvision: x/);
  assert.match(res.text, /history:\n\n  - version: 8\n    date: 2026-12-31\n    note: >-\n      补 pin\n  - version: 7\n/);
  assert.throws(() => pinBlueprintPatternText(res.text, "retrieval-catalog@0.1.0"), /已有 pattern/);
});

test("plan/apply --upgrade migrates an outdated pin in blueprint + map and is idempotent", () => {
  const root = fixtureRoot();
  try {
    const patDir = path.join(root, "docs/domain-patterns/patterns");
    const nextPattern = bumpDocVersion(fs.readFileSync(path.join(patDir, "retrieval-catalog@0.4.0.yaml"), "utf8"), "0.5.0");
    fs.writeFileSync(path.join(patDir, "retrieval-catalog@0.5.0.yaml"), nextPattern, "utf8");

    const plan = planDomainPattern({ root, domain: "education" });
    const act = plan.actions.find((a) => a.action === "upgrade-pattern-pin");
    assert.ok(act);
    assert.equal(act.from, "retrieval-catalog@0.4.0");
    assert.equal(act.to, "retrieval-catalog@0.5.0");
    assert.equal(act.file, "product-blueprints/education.yaml");
    assert.equal(act.mapFile, "docs/domain-patterns/domain-pattern-map.yaml");

    const bp = path.join(root, "product-blueprints/education.yaml");
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const beforeBp = fs.readFileSync(bp, "utf8");
    const beforeMap = fs.readFileSync(mapFile, "utf8");

    const noFlag = applyDomainPattern({ root, domain: "education", write: true, date: "2026-12-31" });
    assert.equal(noFlag.written.length, 0);
    assert.ok(noFlag.planned.some((a) => a.action === "upgrade-pattern-pin"));
    assert.equal(fs.readFileSync(bp, "utf8"), beforeBp);
    assert.equal(fs.readFileSync(mapFile, "utf8"), beforeMap);

    const applied = applyDomainPattern({ root, domain: "education", write: true, upgrade: true, date: "2026-12-31" });
    assert.equal(applied.written.length, 2);
    assert.equal(applied.written[0].action, "upgrade-pattern-pin");
    assert.equal(applied.written[0].from, "retrieval-catalog@0.4.0");
    assert.equal(applied.written[0].pin, "retrieval-catalog@0.5.0");
    assert.equal(applied.written[0].version, 15);
    const afterBp = fs.readFileSync(bp, "utf8");
    assert.match(afterBp, /^version: 15$/m);
    assert.match(afterBp, /^updated: 2026-12-31$/m);
    assert.match(afterBp, /^pattern: retrieval-catalog@0\.5\.0$/m);
    assert.match(afterBp, /history:\n[\s\S]*?升级领域范式 pin：retrieval-catalog@0\.4\.0 → retrieval-catalog@0\.5\.0/);
    assert.match(fs.readFileSync(mapFile, "utf8"), /  education:\n    line: wire\n    state: surface-only\n    pattern: retrieval-catalog@0\.5\.0\n/);

    const validated = validateDomainPatterns({ root });
    assert.equal(validated.ok, true, validated.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
    assert.deepEqual(validated.behind, []);
    assert.equal(planDomainPattern({ root, domain: "education" }).actions.length, 0);

    const again = applyDomainPattern({ root, domain: "education", write: true, upgrade: true, date: "2026-12-31" });
    assert.equal(again.written.length, 0);
    assert.equal(fs.readFileSync(bp, "utf8"), afterBp);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("upgrade helpers reject cross-pattern and missing-pin mutations", () => {
  const bp = "schema: product-blueprint/v1\nversion: 3\nupdated: 2026-12-31\npattern: retrieval-catalog@0.1.0\n";
  assert.throws(() => upgradeBlueprintPatternText(bp, "surface-entry@0.4.0"), /不能跨范式升级/);
  assert.throws(() => upgradeBlueprintPatternText(bp, "retrieval-catalog@0.1.0"), /已是/);
  assert.throws(() => upgradeBlueprintPatternText("version: 1\n", "retrieval-catalog@0.4.0"), /未声明 pattern/);
  assert.throws(() => updateMapPatternPinText("domains:\n  education:\n    line: wire\n", "education", "retrieval-catalog@0.4.0"), /找不到领域/);
});

test("apply --all rolls a pattern version bump across all pinned domains", () => {
  const root = fixtureRoot();
  try {
    const patDir = path.join(root, "docs/domain-patterns/patterns");
    const nextPattern = bumpDocVersion(fs.readFileSync(path.join(patDir, "retrieval-catalog@0.4.0.yaml"), "utf8"), "0.5.0");
    fs.writeFileSync(path.join(patDir, "retrieval-catalog@0.5.0.yaml"), nextPattern, "utf8");

    // fixture 只包含 education / investment-research 两份蓝图

    const dry = applyAllDomainPatterns({ root, write: false, upgrade: true, date: "2026-12-31" });
    assert.equal(dry.schema, "domain-pattern-apply-all/v1");
    assert.equal(dry.write, false);
    assert.equal(dry.written.length, 0);
    assert.ok(dry.planned.some((a) => a.domain === "education" && a.action === "upgrade-pattern-pin"));
    const facetRow = dry.domains.find((d) => d.domain === "facet");
    assert.equal(facetRow.written.length, 0);

    const applied = applyAllDomainPatterns({ root, write: true, upgrade: true, date: "2026-12-31" });
    assert.equal(applied.ok, true);
    assert.equal(applied.written.length, 2);
    const eduRow = applied.domains.find((d) => d.domain === "education");
    assert.equal(eduRow.written.length, 2);
    const invRow = applied.domains.find((d) => d.domain === "investment-research");
    assert.equal(invRow.written.length, 0);
    assert.equal(validateDomainPatterns({ root }).ok, true);
    assert.equal(validateDomainPatterns({ root }).behind.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("diffPatternVersions / diffDomainPatternPin report section-level pattern changes", () => {
  const root = fixtureRoot();
  try {
    const patDir = path.join(root, "docs/domain-patterns/patterns");
    const base = fs.readFileSync(path.join(patDir, "retrieval-catalog@0.4.0.yaml"), "utf8").replace(/^version:\s*0\.4\.0$/m, "version: 0.5.0");
    const next = base.replace(/^summary:.*$/m, "summary: 第二版摘要（测试变更）");
    fs.writeFileSync(path.join(patDir, "retrieval-catalog@0.5.0.yaml"), next, "utf8");

    const explicit = diffPatternVersions({ root, patternId: "retrieval-catalog", from: "0.4.0", to: "0.5.0" });
    assert.equal(explicit.schema, "domain-pattern-diff/v1");
    assert.equal(explicit.ok, true);
    assert.deepEqual(explicit.changedFields, ["summary"]);
    assert.equal(explicit.sections.find((s) => s.field === "summary").status, "changed");
    assert.equal(explicit.sections.find((s) => s.field === "summary").after, "第二版摘要（测试变更）");
    assert.equal(explicit.sections.find((s) => s.field === "verification").status, "unchanged");

    const byDomain = diffDomainPatternPin({ root, domain: "education" });
    assert.equal(byDomain.ok, true);
    assert.equal(byDomain.domain, "education");
    assert.equal(byDomain.pinnedPin, "retrieval-catalog@0.4.0");
    assert.equal(byDomain.latestPin, "retrieval-catalog@0.5.0");
    assert.equal(byDomain.behind, true);
    assert.deepEqual(byDomain.changedFields, ["summary"]);

    const missing = diffPatternVersions({ root, patternId: "retrieval-catalog", from: "0.4.0", to: "9.9.9" });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /9\.9\.9/);

    const realNoLag = diffDomainPatternPin({ root: REPO_ROOT, domain: "education" });
    assert.equal(realNoLag.ok, true);
    assert.equal(realNoLag.behind, false);
    assert.deepEqual(realNoLag.changedFields, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("apply --migrate moves a blueprint pin to the map's new pattern id and is gated by the flag", () => {
  const root = fixtureRoot();
  try {
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const mapText = fs.readFileSync(mapFile, "utf8").replace(
      /(  education:\n    line: wire\n    state: surface-only\n    pattern:) retrieval-catalog@0\.4\.0/,
      "$1 surface-entry@0.4.0",
    );
    assert.notEqual(mapText, fs.readFileSync(mapFile, "utf8"));
    fs.writeFileSync(mapFile, mapText, "utf8");

    const plan = planDomainPattern({ root, domain: "education" });
    const act = plan.actions.find((a) => a.action === "migrate-blueprint-pin");
    assert.ok(act);
    assert.equal(act.from, "retrieval-catalog@0.4.0");
    assert.equal(act.to, "surface-entry@0.4.0");

    const bp = path.join(root, "product-blueprints/education.yaml");
    const before = fs.readFileSync(bp, "utf8");
    const noFlag = applyDomainPattern({ root, domain: "education", write: true, date: "2026-12-31" });
    assert.equal(noFlag.written.length, 0);
    assert.ok(noFlag.planned.some((a) => a.action === "migrate-blueprint-pin"));
    assert.equal(fs.readFileSync(bp, "utf8"), before);

    const migrated = applyDomainPattern({ root, domain: "education", write: true, migrate: true, date: "2026-12-31" });
    assert.equal(migrated.written.length, 1);
    assert.equal(migrated.written[0].action, "migrate-blueprint-pin");
    assert.equal(migrated.written[0].version, 15);
    const after = fs.readFileSync(bp, "utf8");
    assert.match(after, /^version: 15$/m);
    assert.match(after, /^pattern: surface-entry@0\.4\.0$/m);
    assert.match(after, /迁移领域范式 pin：retrieval-catalog@0\.4\.0 → surface-entry@0\.4\.0/);

    const validated = validateDomainPatterns({ root });
    assert.equal(validated.ok, true, validated.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
    assert.equal(planDomainPattern({ root, domain: "education" }).actions.length, 0);

    assert.throws(() => migrateBlueprintPatternText(before, "retrieval-catalog@0.4.0"), /已是/);
    assert.throws(() => migrateBlueprintPatternText("version: 1\n", "surface-entry@0.1.0"), /未声明 pattern/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validatePatternDoc enforces changelog, unique ids and non-empty schema sections", () => {
  const base = loadYaml(fs.readFileSync(path.join(REPO_ROOT, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml"), "utf8"));
  assert.deepEqual(validatePatternDoc(base), []);
  const codesOf = (doc) => validatePatternDoc(doc).map((e) => e.code);

  let doc = structuredClone(base);
  delete doc.changelog;
  assert.ok(codesOf(doc).includes("PATTERN_CHANGELOG_MISSING"));

  doc = structuredClone(base);
  doc.changelog = [{ version: "0.9.0", date: "2026-12-31", note: "旧" }];
  assert.ok(codesOf(doc).includes("PATTERN_CHANGELOG_VERSION_MISMATCH"));

  doc = structuredClone(base);
  doc.modules.push({ ...doc.modules[0] });
  assert.ok(codesOf(doc).includes("PATTERN_MODULE_ID_DUPLICATE"));

  doc = structuredClone(base);
  doc.verification.push({ ...doc.verification[0] });
  assert.ok(codesOf(doc).includes("PATTERN_GATE_ID_DUPLICATE"));

  doc = structuredClone(base);
  doc.frontend.principles = [];
  assert.ok(codesOf(doc).includes("PATTERN_FRONTEND_PRINCIPLES"));

  doc = structuredClone(base);
  doc.frontend.i18n = "";
  assert.ok(codesOf(doc).includes("PATTERN_FRONTEND_I18N"));

  doc = structuredClone(base);
  delete doc.abilities.gates;
  assert.ok(codesOf(doc).includes("PATTERN_ABILITIES_FIELD"));

  doc = structuredClone(base);
  doc.data_integration = [];
  assert.ok(codesOf(doc).includes("PATTERN_DATA_INTEGRATION_INVALID"));

  doc = structuredClone(base);
  doc.patrol = [];
  assert.ok(codesOf(doc).includes("PATTERN_PATROL_INVALID"));
});

test("validate warns when a blueprint pins a deprecated pattern version", () => {
  const root = fixtureRoot();
  try {
    const f = path.join(root, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^status:\s*active$/m, "status: deprecated"));
    const res = validateDomainPatterns({ root });
    assert.equal(res.ok, true, res.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
    const dep = res.warnings.filter((w) => w.code === "BLUEPRINT_PATTERN_DEPRECATED");
    assert.equal(dep.length, 1);
    assert.match(dep[0].message, /education.*retrieval-catalog@0\.4\.0/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verifyAllDomainPatterns reports the real-repo portfolio without pending gates", () => {
  const p = verifyAllDomainPatterns({ root: REPO_ROOT });
  assert.equal(p.schema, "domain-pattern-portfolio/v1");
  assert.equal(p.ok, true);
  assert.equal(p.counts.domains, 17);
  assert.equal(p.counts.ok, 17);
  assert.equal(p.counts.gap, 0);
  assert.equal(p.counts.exempt, 0);
  assert.equal(p.counts.unpinned, 0);
  assert.equal(p.counts.gatePending, 0);
  assert.equal(p.counts.gateExempt, 0);
  assert.equal(p.counts.gateGap, 0);
  assert.equal(p.counts.gatePass, 161);
  const edu = p.rows.find((r) => r.domain === "education");
  assert.equal(edu.status, "ok");
  assert.equal(edu.pattern, "retrieval-catalog@0.5.0");
  assert.deepEqual(edu.openGates, []);
  const facet = p.rows.find((r) => r.domain === "facet");
  assert.equal(facet.status, "ok");
});


test("module scaffold: dry-run plans and --write creates README/manifest with managed markers idempotently", () => {
  const root = fixtureRoot();
  try {
    const plan = planModuleScaffold({ root, domain: "education" });
    assert.equal(plan.schema, "domain-pattern-scaffold/v1");
    assert.equal(plan.ok, true);
    assert.equal(plan.pattern.id, "retrieval-catalog");
    assert.equal(plan.planned.length, 10);
    assert.ok(plan.planned.some((p) => p.action === "create-generated" && p.moduleId === "freshness-evidence"));
    assert.ok(plan.planned.some((p) => p.action === "create-generated" && p.moduleId === "packet-partition"));
    assert.equal(fs.existsSync(path.join(root, "domains/education/pattern-modules")), false);

    const dry = applyModuleScaffold({ root, domain: "education", write: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.written.length, 0);
    assert.equal(fs.existsSync(path.join(root, "domains/education/pattern-modules")), false);

    const applied = applyModuleScaffold({ root, domain: "education", write: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.written.length, 11);
    const manifestFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs");
    const manifestText = fs.readFileSync(manifestFile, "utf8");
    assert.deepEqual(parseGeneratedMarker(manifestText), { patternId: "retrieval-catalog", version: "0.4.0", moduleId: "freshness-evidence" });
    assert.match(manifestText, /"status": "pending"/);
    const readmeFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/search-ui/README.md");
    assert.match(fs.readFileSync(readmeFile, "utf8"), /检索页与筛选器/);

    const contractFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/contract.mjs");
    const contractText = fs.readFileSync(contractFile, "utf8");
    assert.deepEqual(parseGeneratedMarker(contractText), { patternId: "retrieval-catalog", version: "0.4.0", moduleId: "_contract" });
    assert.match(contractText, /"schema": "domain-pattern-contract\/v1"/);
    assert.match(contractText, /"frontend":/);
    assert.match(contractText, /"abilities":/);
    assert.match(contractText, /"data_integration":/);
    const again = planModuleScaffold({ root, domain: "education" });
    assert.equal(again.contract.status, "up-to-date");
    assert.equal(again.planned.length, 0);
    assert.equal(again.modules.every((m) => m.status === "exists" || m.status === "up-to-date"), true);
    assert.equal(again.modules.every((m) => m.readiness === "pending"), true);
    const searchReadme = path.join(root, "domains/education/pattern-modules/retrieval-catalog/search-ui/README.md");
    fs.writeFileSync(searchReadme, fs.readFileSync(searchReadme, "utf8").replaceAll("- [ ]", "- [x]"), "utf8");
    const implementedPlan = planModuleScaffold({ root, domain: "education" });
    assert.equal(implementedPlan.modules.find((m) => m.moduleId === "search-ui").readiness, "implemented");
    assert.equal(implementedPlan.modules.find((m) => m.moduleId === "data-surfaces").readiness, "pending");
    const readinessReport = verifyDomainPattern({ root, domain: "education" });
    assert.equal(readinessReport.moduleFiles.implemented, 1);
    assert.equal(readinessReport.moduleFiles.pending, 9);
    const appliedAgain = applyModuleScaffold({ root, domain: "education", write: true });
    assert.equal(appliedAgain.written.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("module readiness: implementation.json overrides managed manifest and README checklist", () => {
  const root = fixtureRoot();
  try {
    applyModuleScaffold({ root, domain: "education", write: true });
    const base = path.join(root, "domains/education/pattern-modules/retrieval-catalog");
    fs.mkdirSync(path.join(root, "lib"), { recursive: true });
    fs.writeFileSync(path.join(root, "lib/example.js"), "export {};\n", "utf8");
    for (const moduleId of ["search-ui", "freshness-evidence"]) {
      fs.writeFileSync(
        path.join(base, moduleId, "implementation.json"),
        JSON.stringify({
          schema: "domain-pattern-module-implementation/v1",
          status: "implemented",
          evidence: ["path:lib/example.js", "story:us-edu-public-catalog"],
          ...(moduleId === "search-ui" ? { checks: ["node --test lib/example.test.mjs"] } : {}),
        }),
        "utf8",
      );
    }
    const plan = planModuleScaffold({ root, domain: "education" });
    assert.equal(plan.modules.find((m) => m.moduleId === "search-ui").readiness, "implemented");
    assert.equal(plan.modules.find((m) => m.moduleId === "freshness-evidence").readiness, "implemented");
    assert.equal(plan.modules.find((m) => m.moduleId === "data-surfaces").readiness, "pending");
    assert.equal(verifyDomainPattern({ root, domain: "education" }).moduleFiles.implemented, 2);
    const audit = auditDomainPatternModuleEvidence({ root });
    assert.equal(audit.ok, true);
    assert.equal(audit.counts.implemented, 2);
    assert.deepEqual(audit.items.find((i) => i.moduleId === "search-ui").checks, ["node --test lib/example.test.mjs"]);
    // 失效路径 / 空证据都不冒充实现
    fs.writeFileSync(path.join(base, "search-ui", "implementation.json"), JSON.stringify({ status: "implemented", evidence: ["path:lib/gone.js"] }), "utf8");
    assert.equal(planModuleScaffold({ root, domain: "education" }).modules.find((m) => m.moduleId === "search-ui").readiness, "pending");
    assert.equal(auditDomainPatternModuleEvidence({ root }).items.find((i) => i.moduleId === "search-ui").state, "stale");
    fs.writeFileSync(path.join(base, "search-ui", "implementation.json"), JSON.stringify({ status: "implemented", evidence: [] }), "utf8");
    assert.equal(planModuleScaffold({ root, domain: "education" }).modules.find((m) => m.moduleId === "search-ui").readiness, "pending");
    // story:/external: 只校验形状，不要求本机存在兄弟仓
    fs.writeFileSync(
      path.join(base, "search-ui", "implementation.json"),
      JSON.stringify({ status: "implemented", evidence: ["story:us-edu-public-catalog", "external:../fd-qicai-web"] }),
      "utf8",
    );
    assert.equal(planModuleScaffold({ root, domain: "education" }).modules.find((m) => m.moduleId === "search-ui").readiness, "implemented");
    // --run 巡检能发现测试回退（check 失败即判定模块不 ok）
    fs.writeFileSync(
      path.join(base, "search-ui", "implementation.json"),
      JSON.stringify({ status: "implemented", evidence: ["story:us-edu-public-catalog"], checks: ["node -e \"process.exit(1)\""] }),
      "utf8",
    );
    const failedAudit = auditDomainPatternModuleEvidence({ root, runChecks: true });
    assert.equal(failedAudit.ok, false);
    assert.equal(failedAudit.counts.checksFailed, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("module scaffold: generated files rewrite only when managed, hand-written files are refused", () => {
  const root = fixtureRoot();
  try {
    applyModuleScaffold({ root, domain: "education", write: true });
    const manifestFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs");
    const managedText = fs.readFileSync(manifestFile, "utf8");
    fs.writeFileSync(manifestFile, `${managedText.trimEnd()}\n// drifted\n`, "utf8");
    const stale = planModuleScaffold({ root, domain: "education" });
    const staleEntry = stale.modules.find((m) => m.moduleId === "freshness-evidence");
    assert.equal(staleEntry.status, "stale");
    assert.equal(staleEntry.action, "rewrite-generated");
    const rewritten = applyModuleScaffold({ root, domain: "education", write: true });
    assert.equal(rewritten.written.length, 1);
    assert.equal(fs.readFileSync(manifestFile, "utf8"), managedText);

    fs.writeFileSync(manifestFile, "export default { handWritten: true };\n", "utf8");
    const blocked = planModuleScaffold({ root, domain: "education" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blocked.length, 1);
    assert.match(blocked.blocked[0].reason, /不是受管生成文件/);
    const refused = applyModuleScaffold({ root, domain: "education", write: true });
    assert.equal(refused.ok, false);
    assert.equal(fs.readFileSync(manifestFile, "utf8"), "export default { handWritten: true };\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("module scaffold --all reports plans across all 17 pinned domains", () => {
  const root = fixtureRoot();
  try {
    for (const f of fs.readdirSync(path.join(REPO_ROOT, "product-blueprints"))) {
      if (!f.endsWith(".yaml") || f === "education.yaml") continue;
      const text = fs.readFileSync(path.join(REPO_ROOT, "product-blueprints", f), "utf8").replace(/^(pattern:\s*\S+)@0\.5\.0\s*$/m, "$1@0.4.0");
      fs.writeFileSync(path.join(root, "product-blueprints", f), text, "utf8");
    }
    const res = applyAllModuleScaffolds({ root, write: false });
    assert.equal(res.schema, "domain-pattern-scaffold-all/v1");
    assert.equal(res.ok, true);
    assert.equal(res.domains.length, 17);
    assert.deepEqual(res.domains.filter((d) => d.skipped).map((d) => d.domain), []);
    assert.ok(res.planned > 0);
    assert.equal(res.written, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("gate gaps: collect open verification gates across domains with details", () => {
  const collected = collectDomainPatternGateGaps({ root: REPO_ROOT });
  assert.equal(collected.ok, true);
  assert.equal(collected.domains, 0);
  assert.equal(collected.gates, 0);
  assert.deepEqual(collected.gaps, []);
});

test("gate gaps: enqueue writes idempotent change folders and supports dry-run", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-pattern-gaps-"));
  try {
    const gaps = [
      { domain: "education", blueprint: "product-blueprints/education.yaml", pattern: "retrieval-catalog@0.4.0", gates: [{ id: "empty-vs-error", gate: "无结果与数据源故障分别返回不同状态与文案", status: "gap", detail: "缺空结果/故障区分" }] },
      { domain: "investment-research", blueprint: "product-blueprints/investment-research.yaml", pattern: "analysis-workbench@0.4.0", gates: [{ id: "calibration", gate: "基准/校准证据存在且与当前版本一致", status: "gap", detail: "缺基准/校准证据" }] },
    ];
    assert.equal(domainPatternGapChangeId("education"), "domain-pattern-gates-education");

    const dry = enqueueDomainPatternGateChanges({ root, gaps, dryRun: true });
    assert.equal(dry.enqueued.length, 0);
    assert.equal(dry.wouldEnqueue.length, 2);
    assert.equal(fs.existsSync(path.join(root, "openspec/changes")), false);

    const created = enqueueDomainPatternGateChanges({ root, gaps });
    assert.equal(created.enqueued.length, 2);
    const dir = path.join(root, "openspec/changes/domain-pattern-gates-education");
    const proposal = fs.readFileSync(path.join(dir, "proposal.md"), "utf8");
    const tasks = fs.readFileSync(path.join(dir, "tasks.md"), "utf8");
    assert.match(proposal, /^---\ndomain: education\n/);
    assert.match(proposal, /empty-vs-error/);
    assert.match(proposal, /不得伪造 pass/);
    assert.match(tasks, /node scripts\/domain-pattern\.mjs verify --domain education --json/);
    assert.match(tasks, /product-blueprints\/education\.yaml/);
    assert.match(tasks, /exemptions/);
    assert.match(tasks, /check-domain-patterns\.mjs --strict/);

    const again = enqueueDomainPatternGateChanges({ root, gaps });
    assert.equal(again.enqueued.length, 0);
    assert.equal(again.existing.length, 2);
    assert.equal(fs.readFileSync(path.join(dir, "tasks.md"), "utf8"), tasks);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


function customPatternFixture(verification) {
  return {
    schema: "domain-pattern/v1",
    id: "custom-probe",
    version: "0.1.0",
    status: "active",
    updated: "2026-12-31",
    name: "自定义声明式校验",
    summary: "test",
    changelog: [{ version: "0.1.0", date: "2026-12-31", note: "test" }],
    applies_when: ["test"],
    blueprint_requires: ["test"],
    modules: [{ id: "demo", responsibility: "demo", kind: "scaffold", artifacts: ["a"] }],
    frontend: { pages: ["p"], principles: ["p"], i18n: "x" },
    abilities: { domains: ["d"], contract_fields: ["c"], gates: ["g"], permissions: ["p"] },
    data_integration: ["d"],
    verification,
    patrol: ["p"],
    migrations: [],
  };
}

test("declarative checks: custom pattern gates evaluate without code changes", () => {
  const root = fixtureRoot();
  try {
    const verification = [
      { id: "kw-any", gate: "任意关键词命中", check: { kind: "keyword-ready", keywords: ["检索", "绝不存在的词"], match: "any", passLabel: "关键词命中" } },
      { id: "kw-all-draft", gate: "空结果与故障", check: { kind: "keyword-ready", keywords: ["空结果", "故障"], match: "all", gapLabel: "缺空结果/故障区分" } },
      { id: "min-two", gate: "至少两条样例", check: { kind: "ready-acceptance-min", min: 2 } },
      { id: "fresh-decl", gate: "新鲜度", check: { kind: "freshness" } },
    ];
    const pattern = customPatternFixture(verification);
    fs.writeFileSync(path.join(root, "docs/domain-patterns/patterns/custom-probe.yaml"), dumpYaml(pattern), "utf8");
    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const map = loadYaml(fs.readFileSync(mapFile, "utf8"));
    map.domains.education.pattern = "custom-probe@0.1.0";
    fs.writeFileSync(mapFile, dumpYaml(map), "utf8");
    const bpFile = path.join(root, "product-blueprints/education.yaml");
    const bp = loadYaml(fs.readFileSync(bpFile, "utf8"));
    bp.pattern = "custom-probe@0.1.0";
    const eduStory = bp.user_stories.find((s) => s.id === "us-edu-empty-vs-error");
    if (eduStory) eduStory.status = "draft";
    fs.writeFileSync(bpFile, dumpYaml(bp), "utf8");

    const validation = validateDomainPatterns({ root });
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));

    const report = verifyDomainPattern({ root, domain: "education" });
    assert.deepEqual(report.pattern, { id: "custom-probe", version: "0.1.0", status: "active" });
    const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
    assert.equal(byId["kw-any"].status, "pass");
    assert.match(byId["kw-any"].detail, /关键词命中/);
    assert.equal(byId["kw-all-draft"].status, "gap");
    assert.match(byId["kw-all-draft"].detail, /仅 draft 故事覆盖/);
    assert.equal(byId["min-two"].status, "pass");
    assert.equal(byId["fresh-decl"].status, "pass");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("declarative checks: validation rejects unknown kinds and malformed parameters", () => {
  const bad = customPatternFixture([
    { id: "unknown-kind", gate: "x", check: { kind: "magic" } },
    { id: "bad-keywords", gate: "x", check: { kind: "keyword-ready", keywords: [], match: "sometimes", title: "no" } },
    { id: "bad-min", gate: "x", check: { kind: "ready-acceptance-min", min: 0 } },
    { id: "not-object", gate: "x", check: "yes" },
  ]);
  const errors = validatePatternDoc(bad, { file: "patterns/custom-probe.yaml" });
  const codes = errors.map((e) => e.code);
  assert.ok(codes.includes("PATTERN_CHECK_KIND_UNKNOWN"));
  assert.ok(codes.includes("PATTERN_CHECK_KEYWORDS_INVALID"));
  assert.ok(codes.includes("PATTERN_CHECK_MATCH_INVALID"));
  assert.ok(codes.includes("PATTERN_CHECK_TITLE_INVALID"));
  assert.ok(codes.includes("PATTERN_CHECK_MIN_INVALID"));
  assert.ok(codes.includes("PATTERN_CHECK_INVALID"));
});


test("0.4.0 pattern release: declarative checks shipped, 0.1.0 retained, all pins upgraded", () => {
  const res = validateDomainPatterns({ root: REPO_ROOT });
  assert.equal(res.ok, true, res.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
  assert.equal(res.counts.patterns, 6);
  assert.equal(res.counts.versions, 26);
  assert.equal(res.counts.behind, 0);
  const { docs } = loadPatternDocs({ root: REPO_ROOT });
  const latest = docs.filter((d) => d.doc?.version === "0.4.0" && d.doc?.id !== "orchestration-solution");
  const old = docs.filter((d) => d.doc?.version === "0.1.0");
  assert.equal(latest.length, 5);
  assert.equal(old.length, 5);
  for (const { doc } of latest) {
    assert.ok(doc.verification.every((g) => g.check && typeof g.check.kind === "string"), `${doc.id} 0.4.0 缺 check`);
  }
  for (const { doc } of old) {
    assert.ok(doc.verification.every((g) => g.check === undefined), `${doc.id} 0.1.0 不应被原地修改`);
  }
  const diff = diffPatternVersions({ root: REPO_ROOT, patternId: "retrieval-catalog", from: "0.1.0", to: "0.4.0" });
  assert.equal(diff.ok, true);
  assert.ok(diff.changedFields.includes("verification"));
  assert.ok(diff.changedFields.includes("changelog"));
  const edu = verifyDomainPattern({ root: REPO_ROOT, domain: "education" });
  assert.deepEqual(edu.pattern, { id: "retrieval-catalog", version: "0.5.0", status: "active" });
  assert.equal(edu.gates.find((g) => g.id === "empty-vs-error").status, "pass");
  assert.equal(edu.ok, true);
});

test("insertBlueprintPatternPin refuses a blueprint that already declares pattern", () => {
  assert.throws(
    () => insertBlueprintPatternPin("version: 1\nupdated: 2026-12-31\npattern: retrieval-catalog@0.1.0\n", "surface-entry@0.1.0"),
    /已有 pattern/,
  );
});


test("module files are part of verify: missing modules gap, item exemption and scaffold clear it", () => {
  const root = fixtureRoot();
  try {
    const before = verifyDomainPattern({ root, domain: "education" });
    assert.equal(before.moduleFiles.status, "gap");
    assert.equal(before.moduleFiles.missing, 10);
    assert.equal(before.moduleFiles.contract.rawStatus, "missing");
    assert.ok(before.openGaps.some((g) => g.kind === "module-file" && g.id === "search-ui:missing"));
    assert.ok(before.openGaps.some((g) => g.kind === "pattern-contract" && g.id === "contract:missing"));
    assert.equal(before.ok, false);

    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    const map = loadYaml(fs.readFileSync(mapFile, "utf8"));
    map.domains.education.exemptions = [
      { item: "freshness-evidence", reason: "fixture：模块暂缓", owner: "planning-packs", expiresAt: "2027-06-30" },
    ];
    fs.writeFileSync(mapFile, dumpYaml(map), "utf8");
    const withEx = verifyDomainPattern({ root, domain: "education" });
    assert.equal(withEx.moduleFiles.exempt, 1);
    assert.equal(withEx.moduleFiles.missing, 9);
    assert.ok(!withEx.openGaps.some((g) => g.kind === "module-file" && g.id.startsWith("freshness-evidence:")));

    applyModuleScaffold({ root, domain: "education", write: true });
    const after = verifyDomainPattern({ root, domain: "education" });
    assert.equal(after.moduleFiles.status, "ok");
    assert.equal(after.moduleFiles.missing, 0);
    assert.equal(after.moduleFiles.stale, 0);
    assert.equal(after.moduleFiles.exempt, 1);
    assert.equal(after.moduleFiles.contract.status, "ok");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("apply --scaffold bundles pin upgrade with managed module rewrite in one command", () => {
  const root = fixtureRoot();
  try {
    applyModuleScaffold({ root, domain: "education", write: true });
    const manifestFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs");
    assert.equal(parseGeneratedMarker(fs.readFileSync(manifestFile, "utf8")).version, "0.4.0");

    const patDir = path.join(root, "docs/domain-patterns/patterns");
    const basePattern = bumpDocVersion(fs.readFileSync(path.join(patDir, "retrieval-catalog@0.4.0.yaml"), "utf8"), "0.5.0");
        const doc = loadYaml(basePattern);
    doc.migrations = [{ from: "0.4.0", to: "0.5.0", steps: ["升级 pin 并重写受管模块与契约", "复验 verify --all 与严格门禁"] }];
    const nextPattern = dumpYaml(doc);
    assert.notEqual(nextPattern, basePattern);
    fs.writeFileSync(path.join(patDir, "retrieval-catalog@0.5.0.yaml"), nextPattern, "utf8");
    assert.equal(validateDomainPatterns({ root }).ok, true, JSON.stringify(validateDomainPatterns({ root }).errors.slice(0, 3)));
    const planWithMigration = planDomainPattern({ root, domain: "education" });
    assert.deepEqual(planWithMigration.migrations, ["升级 pin 并重写受管模块与契约", "复验 verify --all 与严格门禁"]);
    assert.ok(planWithMigration.decisions.some((d) => d.includes("迁移说明（retrieval-catalog@0.4.0 → @0.5.0）")));

    const dry = applyDomainPattern({ root, domain: "education", write: false, upgrade: true, scaffold: true });
    assert.equal(dry.planned.some((a) => a.action === "upgrade-pattern-pin"), true);
    assert.equal(dry.moduleScaffold.preview, true);
    assert.equal(dry.moduleScaffold.previewPin, "retrieval-catalog@0.5.0");
    assert.equal(dry.moduleScaffold.planned.length, 5);
    assert.equal(parseGeneratedMarker(fs.readFileSync(manifestFile, "utf8")).version, "0.4.0");

    const applied = applyDomainPattern({ root, domain: "education", write: true, upgrade: true, scaffold: true, date: "2026-12-31" });
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.migrations, ["升级 pin 并重写受管模块与契约", "复验 verify --all 与严格门禁"]);
    assert.equal(applied.written[0].action, "upgrade-pattern-pin");
    assert.equal(applied.moduleScaffold.written.length, 5);
    assert.ok(applied.moduleScaffold.written.every((w) => w.action === "rewrite-generated"));
    assert.equal(parseGeneratedMarker(fs.readFileSync(manifestFile, "utf8")).version, "0.5.0");
    assert.match(fs.readFileSync(manifestFile, "utf8"), /"version": "0.5.0"/);
    const contractFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/contract.mjs");
    assert.equal(parseGeneratedMarker(fs.readFileSync(contractFile, "utf8")).version, "0.5.0");
    assert.match(fs.readFileSync(contractFile, "utf8"), /"version": "0.5.0"/);
    const after = verifyDomainPattern({ root, domain: "education" });
    assert.equal(after.moduleFiles.status, "ok");
    assert.equal(after.moduleFiles.stale, 0);
    assert.equal(after.moduleFiles.contract.status, "ok");
    assert.deepEqual(after.pattern, { id: "retrieval-catalog", version: "0.5.0", status: "active" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real repo: all 17 pinned domains have materialized module files and zero module gaps", () => {
  const coverage = collectDomainPatternModuleCoverage({ root: REPO_ROOT });
  assert.equal(coverage.schema, "domain-pattern-module-coverage/v1");
  assert.equal(coverage.ok, true);
  assert.equal(coverage.counts.domains, 17);
  assert.equal(coverage.counts.ok, 17);
  assert.equal(coverage.counts.gap, 0);
  assert.equal(coverage.counts.exempt, 0);
  assert.equal(coverage.counts.missing, 0);
  assert.equal(coverage.counts.stale, 0);
  assert.equal(coverage.counts.moduleBlocked, 0);
  assert.equal(coverage.counts.contractGap, 0);
  assert.equal(coverage.counts.contractMissing, 0);
  assert.equal(coverage.counts.contractStale, 0);
  assert.equal(coverage.counts.pending, 0);
  assert.equal(coverage.counts.implemented, 192);
  const p = verifyAllDomainPatterns({ root: REPO_ROOT });
  assert.equal(p.counts.modulePending, 0);
  assert.equal(p.counts.moduleImplemented, 192);
  assert.equal(p.counts.ok, 17);
  assert.equal(p.counts.gap, 0);
  assert.equal(p.counts.moduleGap, 0);
  assert.equal(p.counts.moduleMissing, 0);
});


test("pattern migrations: accepts cross-pattern and version migrations, rejects malformed entries", () => {
  const okDoc = { ...customPatternFixture([{ id: "g", gate: "g" }]) };
  okDoc.migrations = [
    { to: "retrieval-catalog / analysis-workbench", rule: "按目标范式重新 plan/apply/verify" },
    { from: "0.1.0", to: "0.4.0", steps: ["改 pin", "重跑 verify"] },
    { to: "surface-entry", steps: ["迁移入口页"] },
  ];
  assert.equal(validatePatternDoc(okDoc).some((e) => e.code.startsWith("PATTERN_MIGRATION")), false);

  const badCases = [
    [{ from: "0.4.0", to: "0.1.0", steps: ["x"] }],
    [{ from: "0.4.0", to: "0.5.0", steps: [] }],
    [{ to: "0.4.0" }],
    [{ from: "0.4.0", to: "0.5.0" }],
    ["not-an-object"],
    [{ to: "x", rule: "" }],
  ];
  for (const migrations of badCases) {
    const doc = { ...customPatternFixture([{ id: "g", gate: "g" }]), migrations };
    const codes = validatePatternDoc(doc).map((e) => e.code);
    assert.ok(codes.includes("PATTERN_MIGRATION_INVALID"), JSON.stringify(migrations));
  }
});

test("0.3.0 platform_bindings: pattern validation enforces bindings, capability references and check shape", () => {
  const base = loadYaml(fs.readFileSync(path.join(REPO_ROOT, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml"), "utf8"));
  assert.deepEqual(validatePatternDoc(base), []);
  const codesOf = (doc) => validatePatternDoc(doc).map((e) => e.code);

  let doc = structuredClone(base);
  delete doc.platform_bindings;
  assert.ok(codesOf(doc).includes("PATTERN_PLATFORM_BINDINGS_MISSING"));

  doc = structuredClone(base);
  doc.platform_bindings.schema = "platform-bindings/v0";
  assert.ok(codesOf(doc).includes("PATTERN_PLATFORM_BINDINGS_SCHEMA"));

  doc = structuredClone(base);
  doc.platform_bindings.forbidden_reimplementations = [];
  assert.ok(codesOf(doc).includes("PATTERN_PLATFORM_BINDINGS_FORBIDDEN"));

  doc = structuredClone(base);
  doc.platform_bindings.conditional = [{ capability: "notification-router", purpose: "缺 when" }];
  assert.ok(codesOf(doc).includes("PATTERN_PLATFORM_BINDINGS_CONDITIONAL_ITEM"));

  doc = structuredClone(base);
  doc.platform_bindings.conditional = [{ capability: "connector-ability", when: "与 required 重复", purpose: "重复声明" }];
  assert.ok(codesOf(doc).includes("PATTERN_PLATFORM_BINDINGS_DUPLICATE"));

  doc = structuredClone(base);
  doc.modules[0].uses = ["not-a-declared-capability"];
  assert.ok(codesOf(doc).includes("PATTERN_MODULE_USES_UNKNOWN"));

  doc = structuredClone(base);
  doc.modules[0].uses = [];
  assert.ok(codesOf(doc).includes("PATTERN_MODULE_USES_INVALID"));

  doc = structuredClone(base);
  doc.verification.push({ id: "bad-bindings-gate", gate: "g", check: { kind: "platform-bindings", required: [] } });
  assert.ok(codesOf(doc).includes("PATTERN_CHECK_PLATFORM_BINDINGS_INVALID"));
});

test("0.3.0 platform-bindings gate: passes with bound evidence, gaps on missing capability or stale binding evidence", () => {
  const root = fixtureRoot();
  try {
    fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(root, "objects"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "packs", "qicai-education"), path.join(root, "packs", "qicai-education"), { recursive: true });
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "scripts/domain-docs-patrol.mjs"), path.join(root, "scripts/domain-docs-patrol.mjs"));
    fs.mkdirSync(path.join(root, "verification/bindings"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "verification/bindings/education.yaml"), path.join(root, "verification/bindings/education.yaml"));
    applyModuleScaffold({ root, domain: "education", write: true });
    installFixtureEducationModules(root);

    const report = verifyDomainPattern({ root, domain: "education" });
    const gate = report.gates.find((g) => g.id === "platform-bindings");
    assert.equal(gate.status, "pass", JSON.stringify(gate));
    assert.match(gate.detail, /connector-ability@data-surfaces/);
    assert.match(gate.detail, /rbac-decision@search-ui/);
    assert.equal(report.ok, true, JSON.stringify(report.openGaps));

    const modDir = path.join(root, "domains/education/pattern-modules/retrieval-catalog");
    // 去掉所有模块中的 rbac-decision 绑定证据 -> 门禁报 gap
    for (const moduleId of fs.readdirSync(modDir)) {
      const file = path.join(modDir, moduleId, "implementation.json");
      if (!fs.existsSync(file)) continue;
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      doc.platform_bindings = (doc.platform_bindings || []).filter((b) => b.capability !== "rbac-decision");
      fs.writeFileSync(file, JSON.stringify(doc), "utf8");
    }
    const missing = verifyDomainPattern({ root, domain: "education" });
    const missingGate = missing.gates.find((g) => g.id === "platform-bindings");
    assert.equal(missingGate.status, "gap");
    assert.match(missingGate.detail, /rbac-decision/);
    assert.equal(missing.ok, false);

    // 绑定证据路径失效 -> 模块变 stale，平台能力门禁同样 gap，巡检可捕获
    installFixtureEducationModules(root);
    const dsFile = path.join(modDir, "data-surfaces", "implementation.json");
    const dsDoc = JSON.parse(fs.readFileSync(dsFile, "utf8"));
    dsDoc.platform_bindings.find((b) => b.capability === "connector-ability").evidence = ["path:lib/does-not-exist.js"];
    fs.writeFileSync(dsFile, JSON.stringify(dsDoc), "utf8");
    const stale = verifyDomainPattern({ root, domain: "education" });
    assert.equal(stale.gates.find((g) => g.id === "platform-bindings").status, "gap");
    assert.equal(stale.ok, false);
    const audit = auditDomainPatternModuleEvidence({ root });
    assert.equal(audit.ok, false);
    assert.equal(audit.items.find((i) => i.moduleId === "data-surfaces").state, "stale");
    assert.deepEqual(audit.items.find((i) => i.moduleId === "data-surfaces").platformBindings, ["connector-ability", "credential-resolve", "ability-runtime", "ability-contract", "ability-manifest"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("validateDomainPatterns rejects patterns that bind an unregistered platform capability", () => {
  const root = fixtureRoot();
  try {
    const file = path.join(root, "docs/domain-patterns/patterns/retrieval-catalog@0.4.0.yaml");
    const doc = loadYaml(fs.readFileSync(file, "utf8"));
    doc.platform_bindings.required.push({ capability: "made-up-capability", purpose: "fixture 未登记能力" });
    fs.writeFileSync(file, dumpYaml(doc), "utf8");
    const res = validateDomainPatterns({ root });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === "PATTERN_PLATFORM_CAPABILITY_UNKNOWN" && e.message.includes("made-up-capability")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("module platform binding evidence must point to the capability's registered canonical implementation", () => {
  const root = fixtureRoot();
  try {
    fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(root, "objects"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "packs", "qicai-education"), path.join(root, "packs", "qicai-education"), { recursive: true });
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "scripts/domain-docs-patrol.mjs"), path.join(root, "scripts/domain-docs-patrol.mjs"));
    fs.mkdirSync(path.join(root, "verification/bindings"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "verification/bindings/education.yaml"), path.join(root, "verification/bindings/education.yaml"));
    applyModuleScaffold({ root, domain: "education", write: true });
    installFixtureEducationModules(root);

    const dsFile = path.join(root, "domains/education/pattern-modules/retrieval-catalog/data-surfaces/implementation.json");
    const dsDoc = JSON.parse(fs.readFileSync(dsFile, "utf8"));
    dsDoc.platform_bindings.find((b) => b.capability === "connector-ability").evidence = ["path:lib/ability-manifest.js"];
    fs.writeFileSync(dsFile, JSON.stringify(dsDoc), "utf8");

    const report = verifyDomainPattern({ root, domain: "education" });
    const gate = report.gates.find((g) => g.id === "platform-bindings");
    assert.equal(gate.status, "gap");
    assert.match(gate.detail, /connector-ability/);
    assert.equal(report.ok, false);

    const audit = auditDomainPatternModuleEvidence({ root });
    const item = audit.items.find((i) => i.moduleId === "data-surfaces");
    assert.equal(item.state, "stale");
    assert.equal(item.platformBindingsValid, false);
    assert.equal(item.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
