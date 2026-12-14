// ── test-proposer-sweep: tests for tide-proposer-sweep pure functions ──────
//
// ACCEPTANCE: node --test scripts/test-proposer-sweep.mjs (rc=0)
// Covers: gap selection (batch cap, empty gaps, stable order, malformed events),
//         change skeleton creation (directory structure, file contents)

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  selectGapsFromEvents,
  createChangeSkeleton,
  resolveBatchSize,
} from "./tide-proposer-sweep.mjs";

const realRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let testRepo = "";

function setupTestRepo() {
  testRepo = mkdtempSync(path.join(tmpdir(), "proposer-sweep-"));
  mkdirSync(path.join(testRepo, "openspec", "changes"), { recursive: true });
  return testRepo;
}

function teardownTestRepo() {
  if (testRepo) rmSync(testRepo, { recursive: true, force: true });
  testRepo = "";
}

describe("selectGapsFromEvents", () => {
  it("returns empty when events array is empty", () => {
    assert.deepStrictEqual(selectGapsFromEvents([]), []);
  });

  it("returns empty when no drive.proposal_suggestions events", () => {
    const events = [
      { id: 1, kind: "drive.event", detail: JSON.stringify({ gaps: ["a"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events), []);
  });

  it("returns first batchSize gaps from the most recent event", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["a", "b", "c"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events, 2), ["a", "b"]);
  });

  it("returns all gaps if fewer than batchSize", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["x"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events, 5), ["x"]);
  });

  it("picks the most recent event when multiple exist", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["old1", "old2"] }) },
      { id: 2, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["new1", "new2", "new3"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events, 2), ["new1", "new2"]);
  });

  it("skips malformed detail gracefully", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: "not-json" },
      { id: 2, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["valid"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events), ["valid"]);
  });

  it("skips events with empty gaps array", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [] }) },
      { id: 2, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["a"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events), ["a"]);
  });

  it("returns empty when all events have empty gaps", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events), []);
  });

  it("preserves stable order (domains.json order)", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["z", "a", "m"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events, 3), ["z", "a", "m"]);
  });

  it("skips gaps that already have a change directory", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["video-creation", "wanxing", "erp", "ecommerce"] }) },
    ];
    const taken = new Set(["video-creation", "wanxing"]);
    assert.deepStrictEqual(selectGapsFromEvents(events, 2, (d) => taken.has(d)), ["erp", "ecommerce"]);
  });

  it("returns empty when every gap already has a change directory", () => {
    const events = [
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: ["a", "b"] }) },
    ];
    assert.deepStrictEqual(selectGapsFromEvents(events, 2, () => true), []);
  });
});

describe("createChangeSkeleton", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("creates directory and 4 files for a domain", () => {
    const result = createChangeSkeleton({ domain: "investment-research", repoRoot: testRepo });
    assert.strictEqual(result.created, true);
    assert(existsSync(result.path), "change directory should exist");
    assert.strictEqual(result.files.length, 4);
    for (const f of result.files) {
      assert(existsSync(f), `file should exist: ${f}`);
    }
  });

  it("change directory name is add-domain-<domain>", () => {
    const result = createChangeSkeleton({ domain: "marketing", repoRoot: testRepo });
    const changeName = path.basename(result.path);
    assert.strictEqual(changeName, "add-domain-marketing");
  });

  it(".openspec.yaml has skip_specs: true", () => {
    const result = createChangeSkeleton({ domain: "gov-politics", repoRoot: testRepo });
    const yaml = readFileSync(path.join(result.path, ".openspec.yaml"), "utf8");
    assert(yaml.includes("skip_specs: true"));
  });

  it("proposal.md mentions the domain", () => {
    const result = createChangeSkeleton({ domain: "education", repoRoot: testRepo });
    const md = readFileSync(path.join(result.path, "proposal.md"), "utf8");
    assert(md.includes("education"));
    assert(md.includes("product-blueprints/education.yaml"));
  });

  it("tasks.yaml has correct change id and files", () => {
    const result = createChangeSkeleton({ domain: "video-creation", repoRoot: testRepo });
    const yaml = readFileSync(path.join(result.path, "tasks.yaml"), "utf8");
    assert(yaml.includes('change: "add-domain-video-creation"'));
    assert(yaml.includes("product-blueprints/video-creation.yaml"));
  });

  it("does not throw for domains with hyphens", () => {
    const result = createChangeSkeleton({ domain: "data-ontology", repoRoot: testRepo });
    assert(existsSync(result.path));
  });

  it("tasks.yaml acceptance command points at a real judge script", () => {
    const result = createChangeSkeleton({ domain: "judge-probe", repoRoot: testRepo });
    const yaml = readFileSync(path.join(result.path, "tasks.yaml"), "utf8");
    const match = yaml.match(/command:\s*node\s+(\S+\.mjs)/);
    assert(match, "tasks.yaml must declare a node judge command");
    assert(
      existsSync(path.join(realRepoRoot, match[1])),
      `judge script must exist in repo: ${match[1]}`
    );
  });

  it("does not overwrite an existing change", () => {
    const first = createChangeSkeleton({ domain: "securities-trading", repoRoot: testRepo });
    assert.strictEqual(first.created, true);
    const proposalPath = path.join(first.path, "proposal.md");
    writeFileSync(proposalPath, "# hand-written proposal\n");
    const second = createChangeSkeleton({ domain: "securities-trading", repoRoot: testRepo });
    assert.strictEqual(second.created, false);
    assert.strictEqual(readFileSync(proposalPath, "utf8"), "# hand-written proposal\n");
  });
});

describe("resolveBatchSize", () => {
  it("defaults to 2 when neither flag nor env is given", () => {
    assert.strictEqual(resolveBatchSize([], {}), 2);
  });

  it("reads --batch flag", () => {
    assert.strictEqual(resolveBatchSize(["--batch", "5"], {}), 5);
  });

  it("reads TIDE_PROPOSER_BATCH env (design D2)", () => {
    assert.strictEqual(resolveBatchSize([], { TIDE_PROPOSER_BATCH: "3" }), 3);
  });

  it("env wins over --batch flag (launcher-facing override)", () => {
    assert.strictEqual(resolveBatchSize(["--batch", "2"], { TIDE_PROPOSER_BATCH: "4" }), 4);
  });

  it("ignores invalid env and flag values, keeping the prior value", () => {
    assert.strictEqual(resolveBatchSize(["--batch", "x"], { TIDE_PROPOSER_BATCH: "y" }), 2);
    assert.strictEqual(resolveBatchSize(["--batch", "2"], { TIDE_PROPOSER_BATCH: "y" }), 2);
    assert.strictEqual(resolveBatchSize(["--batch", "x"], { TIDE_PROPOSER_BATCH: "3" }), 3);
  });

  it("clamps to [1, 10]", () => {
    assert.strictEqual(resolveBatchSize([], { TIDE_PROPOSER_BATCH: "0" }), 1);
    assert.strictEqual(resolveBatchSize([], { TIDE_PROPOSER_BATCH: "99" }), 10);
    assert.strictEqual(resolveBatchSize(["--batch", "0"], {}), 1);
    assert.strictEqual(resolveBatchSize(["--batch", "99"], {}), 10);
  });
});
describe("selectShallowFromEvents / createShallowSkeleton (depth 路径)", () => {
  it("深度缺口按 depthGap 降序取前 N，isTaken 过滤已立案域", async () => {
    const { selectShallowFromEvents } = await import("./tide-proposer-sweep.mjs");
    const events = [{
      id: 2, kind: "drive.proposal_suggestions",
      detail: JSON.stringify({ gaps: [], depthGaps: [
        { domain: "a", depthGap: 5 }, { domain: "b", depthGap: 12 }, { domain: "c", depthGap: 9 },
      ]}),
    }];
    assert.deepStrictEqual(
      selectShallowFromEvents(events, 2, (d) => d === "b").map((r) => r.domain),
      ["c", "a"],
    );
  });
  it("最新事件无 depthGaps → 空（旧事件不复活）", async () => {
    const { selectShallowFromEvents } = await import("./tide-proposer-sweep.mjs");
    const events = [
      { id: 3, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [] }) },
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [], depthGaps: [{ domain: "x", depthGap: 9 }] }) },
    ];
    assert.deepStrictEqual(selectShallowFromEvents(events, 2), []);
  });
  it("骨架幂等：同名不覆盖", async () => {
    const { createShallowSkeleton } = await import("./tide-proposer-sweep.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "deep-"));
    try {
      const a = createShallowSkeleton({ domain: "demo", depthGap: 7, repoRoot: root });
      assert.equal(a.created, true);
      const b = createShallowSkeleton({ domain: "demo", depthGap: 7, repoRoot: root });
      assert.equal(b.created, false);
      const prop = readFileSync(path.join(root, "openspec", "changes", "deepen-demo", "proposal.md"), "utf8");
      assert.match(prop, /深度缺口 7/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("deepen 骨架判据必须判对象（command-succeeds 恒 0 ≠ 深度变浅）", () => {
  it("生成的 acceptance.command 调真探针并带立案时的 depthGap", async () => {
    const { createShallowSkeleton } = await import("./tide-proposer-sweep.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "deep-crit-"));
    try {
      createShallowSkeleton({ domain: "demo", depthGap: 9, repoRoot: root });
      const yamlText = readFileSync(path.join(root, "openspec", "changes", "deepen-demo", "tasks.yaml"), "utf8");
      assert.match(yamlText, /node scripts\/probe-blueprint-depth-gap\.mjs demo 9/);
      assert.doesNotMatch(yamlText, /tide-blueprint\.mjs depth --json/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("carrier 轴（stories-without-carrier，2026-12-15 用户点题）", () => {
  it("selectCarrierFromEvents：最新事件按 unlinked 排、isTaken 过滤", async () => {
    const { selectCarrierFromEvents } = await import("./tide-proposer-sweep.mjs");
    const ev = [{ id: 2, kind: "drive.proposal_suggestions", detail: JSON.stringify({ storyGaps: [
      { product: "career", unlinked: 20, stories: ["a"] },
      { product: "bench", unlinked: 6, stories: ["b"] },
      { product: "zero", unlinked: 0, stories: [] },
    ]})}];
    const picked = selectCarrierFromEvents(ev, 3, (p) => p === "career");
    assert.deepStrictEqual(picked.map((r) => r.product), ["bench"]);
  });
  it("无 storyGaps 的旧事件不复活", async () => {
    const { selectCarrierFromEvents } = await import("./tide-proposer-sweep.mjs");
    const ev = [
      { id: 3, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [] }) },
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ storyGaps: [{ product: "x", unlinked: 9 }] }) },
    ];
    assert.deepStrictEqual(selectCarrierFromEvents(ev, 2), []);
  });
  it("createCarrierSkeleton 幂等 + 四个文件齐", async () => {
    const { createCarrierSkeleton } = await import("./tide-proposer-sweep.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "car-skel-"));
    try {
      const a = createCarrierSkeleton({ product: "demo", stories: ["s1"], repoRoot: root });
      assert.equal(a.created, true);
      assert.equal(a.files.filter((f) => existsSync(f)).length, 4);
      const b = createCarrierSkeleton({ product: "demo", stories: ["s1"], repoRoot: root });
      assert.equal(b.created, false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
