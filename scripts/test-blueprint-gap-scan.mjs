// ── test-blueprint-gap-scan: tests for blueprint-gap-scan pure functions ───────
//
// ACCEPTANCE: node --test scripts/test-blueprint-gap-scan.mjs (rc=0)
// Covers: positive gaps, all covered → empty, all claimed → empty, archive ignored

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  blueprintGapScan,
  claimedDomainsFromPlans,
  extractCoveredDomains,
  loadDomainsJson,
  loadBlueprints,
  runGapScan,
} from "./lib/blueprint-gap-scan.mjs";

let testRepo = "";

function setupTestRepo() {
  testRepo = mkdtempSync(path.join(tmpdir(), "bp-gap-scan-"));
  // Create directory structure
  mkdirSync(path.join(testRepo, "web", "public"), { recursive: true });
  mkdirSync(path.join(testRepo, "product-blueprints"), { recursive: true });
  mkdirSync(path.join(testRepo, "openspec", "changes", "archive"), { recursive: true });

  // Minimal domains.json
  writeFileSync(
    path.join(testRepo, "web", "public", "domains.json"),
    JSON.stringify({
      domains: [
        { id: "serious-text", visibility: "public" },
        { id: "data-ontology", visibility: "public" },
        { id: "serious-social", visibility: "public" },
        { id: "bench", visibility: "public" },
        { id: "investment-research", visibility: "public" },
        { id: "facet", visibility: "public" },
        { id: "yizuo-platform", visibility: "public" },
      ],
    })
  );

  // Product blueprints (only 4 of 7 covered)
  writeFileSync(
    path.join(testRepo, "product-blueprints", "serious-text.yaml"),
    `uses:
  domains:
    - serious-text
`
  );
  writeFileSync(
    path.join(testRepo, "product-blueprints", "facet.yaml"),
    `uses:
  domains:
    - facet
`
  );
  writeFileSync(
    path.join(testRepo, "product-blueprints", "yizuo.yaml"),
    `uses:
  domains:
    - yizuo-platform
`
  );
  writeFileSync(
    path.join(testRepo, "product-blueprints", "career.yaml"),
    `uses:
  domains:
    - commitment-market
`
  );

  // In-flight change claiming data-ontology and serious-social
  mkdirSync(path.join(testRepo, "openspec", "changes", "add-domain-blueprints-lex"), { recursive: true });
  writeFileSync(
    path.join(testRepo, "openspec", "changes", "add-domain-blueprints-lex", "tasks.yaml"),
    `tasks:
  - id: "1.1"
    kind: implement
    files:
      - product-blueprints/data-ontology.yaml
  - id: "1.2"
    kind: implement
    files:
      - product-blueprints/serious-social.yaml
`
  );

  // Archived change (should NOT count as claimed)
  mkdirSync(path.join(testRepo, "openspec", "changes", "archive", "old-change-123"), { recursive: true });
  writeFileSync(
    path.join(testRepo, "openspec", "changes", "archive", "old-change-123", "tasks.yaml"),
    `tasks:
  - id: "1.1"
    kind: implement
    files:
      - product-blueprints/bench.yaml
`
  );

  return testRepo;
}

function teardownTestRepo() {
  if (testRepo) rmSync(testRepo, { recursive: true, force: true });
  testRepo = "";
}

describe("blueprintGapScan", () => {
  it("returns gaps for uncovered and unclaimed domains", () => {
    const domains = ["serious-text", "data-ontology", "serious-social", "bench", "investment-research", "facet", "yizuo-platform"];
    const blueprints = [
      { uses: { domains: ["serious-text"] } },
      { uses: { domains: ["facet"] } },
      { uses: { domains: ["yizuo-platform"] } },
      { uses: { domains: ["commitment-market"] } }, // not in domains.json, ignored
    ];
    const claimedDomains = ["data-ontology", "serious-social"];

    const result = blueprintGapScan({ domains, blueprints, claimedDomains });
    assert.deepStrictEqual(result.gaps, ["bench", "investment-research"]);
    assert.deepStrictEqual(result.covered.sort(), ["commitment-market", "facet", "serious-text", "yizuo-platform"].sort());
    assert.deepStrictEqual(result.claimed.sort(), ["data-ontology", "serious-social"].sort());
  });

  it("returns empty gaps when all domains are covered", () => {
    const domains = ["a", "b", "c"];
    const blueprints = [
      { uses: { domains: ["a"] } },
      { uses: { domains: ["b"] } },
      { uses: { domains: ["c"] } },
    ];
    const claimedDomains = [];

    const result = blueprintGapScan({ domains, blueprints, claimedDomains });
    assert.deepStrictEqual(result.gaps, []);
    assert.deepStrictEqual(result.covered.sort(), ["a", "b", "c"].sort());
  });

  it("returns empty gaps when all uncovered domains are claimed", () => {
    const domains = ["a", "b", "c", "d"];
    const blueprints = [
      { uses: { domains: ["a"] } },
    ];
    const claimedDomains = ["b", "c", "d"]; // all uncovered are claimed

    const result = blueprintGapScan({ domains, blueprints, claimedDomains });
    assert.deepStrictEqual(result.gaps, []);
  });

  it("preserves domains.json order in gaps output", () => {
    const domains = ["z", "a", "m"];
    const blueprints = [{ uses: { domains: ["a"] } }];
    const claimedDomains = [];

    const result = blueprintGapScan({ domains, blueprints, claimedDomains });
    assert.deepStrictEqual(result.gaps, ["z", "m"]);
  });

  it("handles blueprints without uses.domains gracefully", () => {
    const domains = ["a", "b"];
    const blueprints = [{}, { uses: {} }, { uses: { domains: ["a"] } }];
    const claimedDomains = [];

    const result = blueprintGapScan({ domains, blueprints, claimedDomains });
    assert.deepStrictEqual(result.gaps, ["b"]);
    assert.deepStrictEqual(result.covered, ["a"]);
  });
});

describe("claimedDomainsFromPlans", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("extracts claimed domains from in-flight tasks.yaml files", () => {
    const claimed = claimedDomainsFromPlans({ repoRoot: testRepo });
    assert(claimed.has("data-ontology"));
    assert(claimed.has("serious-social"));
    assert.strictEqual(claimed.size, 2);
  });

  it("ignores archived changes", () => {
    const claimed = claimedDomainsFromPlans({ repoRoot: testRepo });
    assert(!claimed.has("bench"), "archived change should not count as claimed");
  });

  it("ignores non-blueprint files", () => {
    // Add a change with non-blueprint files
    const otherChange = path.join(testRepo, "openspec", "changes", "other-change");
    mkdirSync(otherChange, { recursive: true });
    writeFileSync(
      path.join(otherChange, "tasks.yaml"),
      `tasks:
  - id: "1.1"
    files:
      - scripts/something.mjs
      - product-blueprints/not-a-domain.txt
`
    );

    const claimed = claimedDomainsFromPlans({ repoRoot: testRepo });
    assert(!claimed.has("not-a-domain"), "non-yaml files should be ignored");
    assert(!claimed.has("something.mjs"), "non-blueprint files should be ignored");

    rmSync(otherChange, { recursive: true, force: true });
  });

  it("returns empty set when no changes dir", () => {
    const emptyRepo = mkdtempSync(path.join(tmpdir(), "empty-"));
    mkdirSync(path.join(emptyRepo, "openspec", "changes"), { recursive: true });
    const claimed = claimedDomainsFromPlans({ repoRoot: emptyRepo });
    assert.strictEqual(claimed.size, 0);
    rmSync(emptyRepo, { recursive: true, force: true });
  });
});

describe("extractCoveredDomains", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("extracts domains from blueprint yaml files", () => {
    const bpDir = path.join(testRepo, "product-blueprints");
    const files = ["serious-text.yaml", "facet.yaml", "yizuo.yaml", "career.yaml"].map((f) => path.join(bpDir, f));
    const covered = extractCoveredDomains(files);
    assert(covered.has("serious-text"));
    assert(covered.has("facet"));
    assert(covered.has("yizuo-platform"));
    assert(covered.has("commitment-market"));
    assert.strictEqual(covered.size, 4);
  });

  it("handles missing uses.domains gracefully", () => {
    const bpDir = path.join(testRepo, "product-blueprints");
    writeFileSync(path.join(bpDir, "empty.yaml"), "name: empty\n");
    const files = [path.join(bpDir, "empty.yaml")];
    const covered = extractCoveredDomains(files);
    assert.strictEqual(covered.size, 0);
  });

  it("warns on parse failure but continues", () => {
    const bpDir = path.join(testRepo, "product-blueprints");
    // Truly malformed YAML that regex can't parse
    writeFileSync(path.join(bpDir, "bad.yaml"), "uses:\n  domains: [unclosed\n");
    const files = [path.join(bpDir, "bad.yaml")];
    // Should not throw, just warn
    const covered = extractCoveredDomains(files);
    assert.strictEqual(covered.size, 0);
  });
});

describe("loadDomainsJson", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("loads domain ids from domains.json", () => {
    const domains = loadDomainsJson({ repoRoot: testRepo });
    assert.deepStrictEqual(domains, [
      "serious-text",
      "data-ontology",
      "serious-social",
      "bench",
      "investment-research",
      "facet",
      "yizuo-platform",
    ]);
  });
});

describe("loadBlueprints", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("loads blueprints with uses.domains parsed", () => {
    const blueprints = loadBlueprints({ repoRoot: testRepo });
    assert.strictEqual(blueprints.length, 4); // 4 yaml files
    const seriousText = blueprints.find((bp) => bp.uses?.domains?.includes("serious-text"));
    assert(seriousText, "should find serious-text blueprint");
  });
});

describe("runGapScan (integration)", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("runs end-to-end and returns expected gaps", async () => {
    const result = await runGapScan({ repoRoot: testRepo });
    // covered: serious-text, facet, yizuo-platform, commitment-market (not in domains)
    // claimed: data-ontology, serious-social
    // gaps should be: bench, investment-research
    assert.deepStrictEqual(result.gaps.sort(), ["bench", "investment-research"].sort());
    assert(result.covered.includes("serious-text"));
    assert(result.covered.includes("facet"));
    assert(result.covered.includes("yizuo-platform"));
    assert(result.claimed.includes("data-ontology"));
    assert(result.claimed.includes("serious-social"));
    assert(!result.claimed.includes("bench"), "archived claim should be excluded");
  });
});