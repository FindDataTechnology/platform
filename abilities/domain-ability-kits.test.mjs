import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateAbilityComposition,
  validatePackAbilityReferences,
  resolveAbilityReferences,
  loadAbilityManifests,
  auditAbilityComposition,
} from "../lib/ability-composition.js";
import { validatePackManifest } from "../lib/pack-manifest.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

const DOMAIN_KITS = {
  bench: ["bench-eval-query", "packs/bench"],
  "commitment-market": ["commitment-contract", "packs/facet-commitment-market"],
  "data-ontology": ["ontology-entity-query", "packs/facet-data-ontology"],
  ecommerce: ["ecommerce-storefront-catalog", "packs/facet-ecommerce"],
  education: ["lesson-preparation", "packs/domain-mcp-education"],
  erp: ["erp-ledger-core", "packs/domain-mcp-erp"],
  facet: ["market-supply", "packs/facet-guide"],
  "gov-politics": ["policy-transmission-analysis", "packs/wire-gov-politics"],
  "investment-research": ["industry-chain-analysis", "packs/domain-mcp-investment"],
  "law-workbench": ["matter-workspace", "packs/domain-mcp-legal"],
  marketing: ["marketing-signal-watch", "packs/facet-marketing"],
  "securities-trading": ["paper-trading-conversation", "packs/wire-securities-trading"],
  "serious-text": ["literature-evidence-search", "packs/domain-mcp-text"],
  "video-creation": ["video-production", "packs/constellation-video-creation"],
  wanxing: ["wanxing-declare-run", "packs/facet-wanxing"],
  "yizuo-platform": ["base-workspace-assembly", "packs/facet-yizuo-platform"],
};

function findAbilityKitDir(domain) {
  const base = path.join(repoRoot, "domains", domain, "pattern-modules");
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(base, entry.name, "ability-kits");
    if (fs.existsSync(path.join(dir, "implementation.json"))) return dir;
  }
  return null;
}

test("all 16 domain ability contracts validate and point at real sources", () => {
  const { manifests } = loadAbilityManifests(repoRoot);
  for (const [domain, [abilityId, packDir]] of Object.entries(DOMAIN_KITS)) {
    const abilityPath = path.join(repoRoot, "abilities", abilityId, "ability.json");
    assert.ok(fs.existsSync(abilityPath), `${domain}: missing ${abilityPath}`);
    const manifest = JSON.parse(fs.readFileSync(abilityPath, "utf8"));
    assert.equal(manifest.schema, "ability/1");
    assert.equal(manifest.id, abilityId);
    assert.match(manifest.version, /^1\.1\.\d+$/);
    assert.equal(manifest.domain, domain);
    const result = validateAbilityComposition(manifest, { root: repoRoot });
    assert.equal(result.ok, true, `${domain}: ${JSON.stringify(result.errors)}`);
    assert.deepEqual(result.declared_surfaces, ["contract"]);
    for (const src of manifest.sources || []) {
      assert.ok(fs.existsSync(path.join(repoRoot, src)), `${domain}: missing source ${src}`);
    }
    assert.ok(manifests.has(abilityId), `${domain}: manifest not loaded`);

    const packManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, packDir, "manifest.json"), "utf8"));
    const errors = validatePackManifest(packManifest);
    assert.deepEqual(errors, [], `${domain}/${packDir}: ${JSON.stringify(errors)}`);
    const resolved = resolveAbilityReferences([{ id: abilityId, range: "^1.0.0" }], manifests);
    assert.equal(resolved.ok, true, `${domain}: ${JSON.stringify(resolved.errors)}`);
    assert.ok(
      (packManifest.abilityRefs || []).some((r) => r.id === abilityId && r.range === "^1.0.0"),
      `${domain}: ${packDir} missing abilityRefs ${abilityId}@^1.0.0`,
    );

    const kitDir = findAbilityKitDir(domain);
    assert.ok(kitDir, `${domain}: missing ability-kits module`);
    const impl = JSON.parse(fs.readFileSync(path.join(kitDir, "implementation.json"), "utf8"));
    assert.equal(impl.status, "implemented");
    assert.ok(impl.evidence.includes(`path:abilities/${abilityId}/ability.json`), `${domain}: impl missing ability evidence`);
    assert.ok(impl.evidence.includes(`path:${packDir}/manifest.json`), `${domain}: impl missing pack evidence`);
    const readme = fs.readFileSync(path.join(kitDir, "README.md"), "utf8");
    assert.doesNotMatch(readme, /- \[ \] /, `${domain}: README still has unchecked items`);
  }
});

test("every pack abilityRef resolves and all full kits (chat/meeting) pass the composition audit", () => {
  const refs = validatePackAbilityReferences(repoRoot);
  assert.equal(refs.ok, true, JSON.stringify(refs.errors));
  for (const [domain, [abilityId, packDir]] of Object.entries(DOMAIN_KITS)) {
    const pack = path.basename(packDir);
    assert.ok(refs.checked.some((p) => p.pack === pack), `${domain}: pack ${pack} not checked`);
    assert.ok(refs.references.some((r) => r.pack === pack && r.id === abilityId), `${domain}: ref not resolved`);
  }
  const audit = auditAbilityComposition(repoRoot);
  assert.equal(audit.ok, true, JSON.stringify(audit.errors));
  for (const kitId of ["meeting", "chat"]) {
    const kit = audit.crossPackKits.find((k) => k.id === kitId);
    assert.ok(kit, `missing cross-pack kit ${kitId}`);
    assert.deepEqual(kit.surfaces, ["contract", "toolkit", "components", "dashboards"]);
    assert.ok(kit.consumers.length >= 2, `${kitId} consumers=${kit.consumers.length}`);
  }
});
