// ── test-proposer-sweep: tests for tide-proposer-sweep pure functions ──────
//
// ACCEPTANCE: node --test scripts/test-proposer-sweep.mjs (rc=0)
// Covers: gap selection (batch cap, empty gaps, stable order, malformed events),
//         change skeleton creation (directory structure, file contents)

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  selectGapsFromEvents,
  blueprintFileFor,
  createChangeSkeleton,
  createShallowSkeleton,
  createCarrierSkeleton,
  resolveBatchSize,
  changeAlreadyFiled,
  roundPlan,
  selectEvidenceFromEvents,
  createEvidenceSkeleton,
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

/** Write a minimal blueprint declaring `domains` (the resolver reads uses.domains). */
function seedBlueprint(root, name, domains = []) {
  const dir = path.join(root, "product-blueprints");
  mkdirSync(dir, { recursive: true });
  const uses = domains.length ? `uses:\n  domains:\n${domains.map((d) => `  - ${d}\n`).join("")}` : "";
  writeFileSync(path.join(dir, `${name}.yaml`), `schema: product-blueprint/v1\nproduct: ${name}\n${uses}`);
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

describe("changeAlreadyFiled：归档同名也算已立案（2026-12-18 white-account 复发）", () => {
  function makeRepo() {
    const root = mkdtempSync(path.join(tmpdir(), "filed-"));
    mkdirSync(path.join(root, "openspec", "changes", "archive"), { recursive: true });
    return root;
  }

  it("进行中的同名 change → true", () => {
    const root = makeRepo();
    try {
      mkdirSync(path.join(root, "openspec", "changes", "deepen-ecommerce"), { recursive: true });
      assert.strictEqual(changeAlreadyFiled(root, "deepen-ecommerce"), true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // The measured failure: archive has 2026-12-15-deepen-data-ontology, live dir
  // does not; a bare existsSync misses it and the pump refiles the white account.
  it("只有归档的 <日期>-<id> 同名 → true（bug 复现点）", () => {
    const root = makeRepo();
    try {
      mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-15-deepen-data-ontology"), { recursive: true });
      assert.strictEqual(changeAlreadyFiled(root, "deepen-data-ontology"), true);
      assert.strictEqual(changeAlreadyFiled(root, "deepen-ecommerce"), false, "未归档的其它域仍是缺口");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("归档里只有别的域 → false（不误伤新缺口）", () => {
    const root = makeRepo();
    try {
      mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-15-deepen-education"), { recursive: true });
      assert.strictEqual(changeAlreadyFiled(root, "deepen-marketing"), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("无 archive 目录也不炸，live 命中才算", () => {
    const root = mkdtempSync(path.join(tmpdir(), "noarch-"));
    try {
      assert.strictEqual(changeAlreadyFiled(root, "deepen-ecommerce"), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("接了 changeAlreadyFiled 的选择器跳过归档同名，把槽位让给真缺口", async () => {
    const { selectShallowFromEvents } = await import("./tide-proposer-sweep.mjs");
    const root = makeRepo();
    try {
      mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-15-deepen-data-ontology"), { recursive: true });
      mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-16-deepen-ecommerce"), { recursive: true });
      const events = [{ id: 9, kind: "drive.proposal_suggestions", detail: JSON.stringify({ depthGaps: [
        { domain: "data-ontology", depthGap: 2 }, { domain: "ecommerce", depthGap: 2 }, { domain: "education", depthGap: 2 },
      ]})}];
      const picked = selectShallowFromEvents(events, 2, (d) => changeAlreadyFiled(root, `deepen-${d}`));
      assert.deepStrictEqual(picked.map((r) => r.domain), ["education"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("dryRun：不落盘但报 created（--dry-run 验收读的就是这行）", () => {
  it("createShallowSkeleton dryRun 不建目录，非 dryRun 才建", async () => {
    const { createShallowSkeleton } = await import("./tide-proposer-sweep.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "dry-"));
    try {
      seedBlueprint(root, "demo");
      const dry = createShallowSkeleton({ domain: "demo", depthGap: 3, repoRoot: root, dryRun: true });
      assert.strictEqual(dry.created, true);
      assert.strictEqual(existsSync(path.join(root, "openspec", "changes", "deepen-demo")), false, "dry run 不应落盘");
      const wet = createShallowSkeleton({ domain: "demo", depthGap: 3, repoRoot: root });
      assert.strictEqual(wet.created, true);
      assert.strictEqual(existsSync(path.join(root, "openspec", "changes", "deepen-demo", "proposal.md")), true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createChangeSkeleton / createCarrierSkeleton 同样吃 dryRun", async () => {
    const { createCarrierSkeleton } = await import("./tide-proposer-sweep.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "dry2-"));
    try {
      // blueprintFileFor：carrier 骨架的白名单来自真蓝图文件；空根里没蓝图
      // 就按新语义不立案（created:false），这里要先种一份 career.yaml。
      seedBlueprint(root, "career");
      const d = createChangeSkeleton({ domain: "education", repoRoot: root, dryRun: true });
      assert.strictEqual(d.created, true);
      assert.strictEqual(existsSync(d.path), false);
      const c = createCarrierSkeleton({ product: "career", stories: ["s"], repoRoot: root, dryRun: true });
      assert.strictEqual(c.created, true);
      assert.strictEqual(existsSync(c.path), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("骨架幂等守卫也认归档同名（proposal 第 2 条：三道骨架守卫）", () => {
  it("三个 createX 在有归档同名时均 created:false 且不建目录", () => {
    const root = mkdtempSync(path.join(tmpdir(), "guard-"));
    try {
      seedBlueprint(root, "fresh");
      const arch = (id) => mkdirSync(path.join(root, "openspec", "changes", "archive", `2026-01-01-${id}`), { recursive: true });
      arch("deepen-demo"); arch("add-domain-demo2"); arch("carry-demo3-stories");
      assert.strictEqual(createShallowSkeleton({ domain: "demo", depthGap: 2, repoRoot: root }).created, false);
      assert.strictEqual(createChangeSkeleton({ domain: "demo2", repoRoot: root }).created, false);
      assert.strictEqual(createCarrierSkeleton({ product: "demo3", stories: ["s"], repoRoot: root }).created, false);
      for (const d of ["deepen-demo", "add-domain-demo2", "carry-demo3-stories"]) {
        assert.strictEqual(existsSync(path.join(root, "openspec", "changes", d)), false, `${d} 不应被重建`);
      }
      // 负向对照：没有归档同名的域照常立案
      assert.strictEqual(createShallowSkeleton({ domain: "fresh", depthGap: 2, repoRoot: root }).created, true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("roundPlan：main() 的轴选择把归档同名挡在批次上限之前（线上那根线）", () => {
  // The bug's real surface is the wiring in main(), not the selectors: a
  // selector test with an injected isTaken passes even when main() filters
  // nothing. roundPlan is what main() calls, so pin it.
  const ev = (detail) => [{ id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify(detail) }];

  it("gap 轴：归档同名不吃槽位，批次给到真缺口", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rp-gap-"));
    try {
      mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-15-add-domain-old"), { recursive: true });
      const plan = roundPlan(root, ev({ gaps: ["old", "fresh1", "fresh2"] }), 2);
      assert.strictEqual(plan.axis, "gaps");
      assert.deepStrictEqual(plan.gaps, ["fresh1", "fresh2"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("depth 轴：归档里已有的深域被跳过，不会把两个槽位都占满导致空转", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rp-shallow-"));
    try {
      const arch = (id) => mkdirSync(path.join(root, "openspec", "changes", "archive", `2026-12-16-${id}`), { recursive: true });
      arch("deepen-data-ontology"); arch("deepen-ecommerce");
      const plan = roundPlan(root, ev({ gaps: [], depthGaps: [
        { domain: "data-ontology", depthGap: 2 }, { domain: "ecommerce", depthGap: 2 }, { domain: "education", depthGap: 2 },
      ]}), 2);
      assert.strictEqual(plan.axis, "shallow");
      assert.deepStrictEqual(plan.shallow.map((r) => r.domain), ["education"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("三轴全被归档同名覆盖 → axis none（不重建白账）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rp-none-"));
    try {
      const arch = (id) => mkdirSync(path.join(root, "openspec", "changes", "archive", `2026-01-01-${id}`), { recursive: true });
      arch("add-domain-a"); arch("deepen-b"); arch("carry-c-stories");
      const plan = roundPlan(root, ev({
        gaps: ["a"], depthGaps: [{ domain: "b", depthGap: 5 }], storyGaps: [{ product: "c", unlinked: 3 }],
      }), 2);
      assert.strictEqual(plan.axis, "none");
    } finally { rmSync(root, { recursive: true, force: true }); }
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
describe("roundPlan：production 退场纸面骨架轴（development-lanes 2026-12-20）", () => {
  it("retirePaperAxes=true 时 evidence/shallow/carriers 都不立账，只保留缺蓝图 gaps", () => {
    const root = setupTestRepo();
    const ev = (detail) => [{ id: 9, kind: "drive.proposal_suggestions", detail: JSON.stringify(detail) }];
    const paperEvents = ev({
      gaps: [],
      depthGaps: [{ domain: "demo", depthGap: 3 }],
      storyGaps: [{ product: "demo", unlinked: 2, stories: ["S-a", "S-b"] }],
      evidenceGaps: [{ product: "demo", totalMissingScenarios: 4, details: [] }],
    });
    assert.strictEqual(roundPlan(root, paperEvents, 2).axis !== "none", true, "legacy 纯函数仍可选轴（单测兼容）");
    assert.deepStrictEqual(roundPlan(root, paperEvents, 2, { retirePaperAxes: true }), { axis: "none" });
    const gapPlan = roundPlan(root, ev({ gaps: ["brand-new-domain"] }), 2, { retirePaperAxes: true });
    assert.deepStrictEqual(gapPlan, { axis: "gaps", gaps: ["brand-new-domain"] });
    teardownTestRepo();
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
      seedBlueprint(root, "demo");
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
      seedBlueprint(root, "demo");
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
      seedBlueprint(root, "demo"); // carrier 白名单解析需要真蓝图文件
      const a = createCarrierSkeleton({ product: "demo", stories: ["s1"], repoRoot: root });
      assert.equal(a.created, true);
      assert.equal(a.files.filter((f) => existsSync(f)).length, 4);
      const b = createCarrierSkeleton({ product: "demo", stories: ["s1"], repoRoot: root });
      assert.equal(b.created, false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("evidence 轴（第四发现轴：已挂 change 却缺场景证据，2026-12-18）", () => {
  const event = (rows) => [{ id: 2, kind: "drive.proposal_suggestions", detail: JSON.stringify({ evidenceGaps: rows }) }];

  it("selectEvidenceFromEvents：最新事件按缺失场景数降序、totalMissingScenarios=0 与 isTaken 过滤", () => {
    const picked = selectEvidenceFromEvents(
      event([
        { product: "tide-dashboard", totalMissingScenarios: 32, storiesWithGaps: 12, details: [{ storyId: "us-a", missingScenarios: ["A1"] }] },
        { product: "bench", totalMissingScenarios: 4, storiesWithGaps: 2 },
        { product: "clean", totalMissingScenarios: 0, storiesWithGaps: 0 },
      ]),
      3,
      (p) => p === "tide-dashboard",
    );
    assert.deepStrictEqual(picked.map((r) => r.product), ["bench"]);
    assert.strictEqual(picked[0].totalMissingScenarios, 4);
  });

  it("selectEvidenceFromEvents：无 evidenceGaps 的旧事件不复活", () => {
    const ev = [
      { id: 3, kind: "drive.proposal_suggestions", detail: JSON.stringify({ gaps: [], storyGaps: [] }) },
      { id: 1, kind: "drive.proposal_suggestions", detail: JSON.stringify({ evidenceGaps: [{ product: "x", totalMissingScenarios: 9 }] }) },
    ];
    assert.deepStrictEqual(selectEvidenceFromEvents(ev, 2), []);
  });

  it("createEvidenceSkeleton：四件套 + acceptance.yaml dotted 声明 + 探针 TODO 桩先红", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-skel-"));
    try {
      // The evidence skeleton whitelists the real blueprint file (defect B2,
      // 2026-12-19): a product with no declaring blueprint is refused, so this
      // case must seed one — the same precondition deepen/carrier cases carry.
      seedBlueprint(root, "demo");
      const r = createEvidenceSkeleton({
        product: "demo",
        details: [
          { storyId: "us-a", missingScenarios: ["A1", "A2"] },
          { storyId: "us-b", missingScenarios: ["ac-1"] },
        ],
        repoRoot: root,
      });
      assert.equal(r.created, true);
      assert.equal(r.changeId, "demo-story-evidence-batch1");
      const dir = path.join(root, "openspec", "changes", r.changeId);
      for (const f of ["proposal.md", "tasks.md", "tasks.yaml", "acceptance.yaml", ".openspec.yaml"]) {
        assert.ok(existsSync(path.join(dir, f)), `${f} missing`);
      }
      const decl = readFileSync(path.join(dir, "acceptance.yaml"), "utf8");
      assert.match(decl, /story: us-a\n\s+scenario: A1/);
      assert.match(decl, /story: us-b\n\s+scenario: ac-1/);
      assert.match(decl, /target: node scripts\/test-demo-stories\.mjs --story us-a --scenario A1/);
      // The probe ships TODO stubs that FAIL — unfilled evidence must not read green.
      const probe = readFileSync(path.join(root, "scripts", "test-demo-stories.mjs"), "utf8");
      assert.match(probe, /"us-a\.A1"/);
      assert.match(probe, /TODO：这个场景的判据还没有写成断言/);
      // tasks.yaml judges the declaration (the real producer contract).
      const tasksYaml = readFileSync(path.join(dir, "tasks.yaml"), "utf8");
      assert.match(tasksYaml, /node scripts\/check-story-acceptance-decl\.mjs demo-story-evidence-batch1/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createEvidenceSkeleton：在批即跳过（幂等），全归档后起 next batch", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-idem-"));
    try {
      seedBlueprint(root, "demo"); // the batch only files when its blueprint resolves
      const details = [{ storyId: "us-a", missingScenarios: ["A1"] }];
      const a = createEvidenceSkeleton({ product: "demo", details, repoRoot: root });
      assert.equal(a.created, true);
      const b = createEvidenceSkeleton({ product: "demo", details, repoRoot: root });
      assert.equal(b.created, false, "a batch in flight must not stack another");
      // Archive batch1 → the next round continues at batch2.
      const changes = path.join(root, "openspec", "changes");
      mkdirSync(path.join(changes, "archive"), { recursive: true });
      renameSync(path.join(changes, a.changeId), path.join(changes, "archive", `2026-12-18-${a.changeId}`));
      const c = createEvidenceSkeleton({ product: "demo", details, repoRoot: root });
      assert.equal(c.created, true);
      assert.equal(c.changeId, "demo-story-evidence-batch2");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // ── 缺陷 B（2026-12-19 提案岗回合实测）──────────────────────────────────
  // 两条都是「判据不判对象」的同族：
  //   1. --dry-run 写穿真实树：createEvidenceSkeleton 从没接 dryRun，泵的
  //      --dry-run（验收读的那条命令）会真建目录、真写探针。负控实测：一次
  //      dry-run 建了 tide-dashboard/yongyi-memory 两个 batch1 目录。
  //   2. evidenceGaps 里的 product 可能没有任何 product-blueprints/*.yaml 声明
  //      它（实测 ai-native-language），硬拼的 `product-blueprints/<product>.yaml`
  //      白名单是幻影——立案即不可交付。deepen/carrier 骨架已有 blueprintFileFor
  //      守卫，evidence 轴漏了。
  it("createCarrierSkeleton：白名单点名真蓝图文件，不是硬拼的 <product>.yaml（同族幻影）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ca-bp-"));
    try {
      // product 字段 ≠ 文件名（yizuo-platform 住在 yizuo.yaml）。carrier 骨架
      // 早就解析出了 blueprint，却仍把 `product-blueprints/<product>.yaml`
      // 写进白名单——解析结果没被用，白名单就是幻影路径，卡片立案即不可交付。
      mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
      writeFileSync(
        path.join(root, "product-blueprints", "yizuo.yaml"),
        "schema: product-blueprint/v1\nproduct: yizuo-platform\n",
      );
      const r = createCarrierSkeleton({ product: "yizuo-platform", stories: ["us-z"], repoRoot: root });
      assert.equal(r.created, true);
      const tasksYaml = readFileSync(path.join(r.path, "tasks.yaml"), "utf8");
      assert.match(tasksYaml, /product-blueprints\/yizuo\.yaml/, "白名单应点名真蓝图文件");
      assert.doesNotMatch(tasksYaml, /product-blueprints\/yizuo-platform\.yaml/, "不该是幻影路径");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createEvidenceSkeleton dryRun 不落盘（缺陷 B1：--dry-run 写穿真实树）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-dry-"));
    try {
      seedBlueprint(root, "demo");
      const dry = createEvidenceSkeleton({
        product: "demo",
        details: [{ storyId: "us-a", missingScenarios: ["A1"] }],
        repoRoot: root,
        dryRun: true,
      });
      assert.equal(dry.created, true);
      assert.equal(dry.changeId, "demo-story-evidence-batch1");
      assert.equal(existsSync(path.join(root, "openspec", "changes", dry.changeId)), false, "dry run 不应建 change 目录");
      assert.equal(existsSync(path.join(root, "scripts", "test-demo-stories.mjs")), false, "dry run 不应写探针");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createEvidenceSkeleton：无蓝图声明的 product 不立案（缺陷 B2：幻影白名单路径）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-phantom-"));
    try {
      // 没有任何 product-blueprints/*.yaml 声明 ghost（ai-native-language 形状）
      mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
      const r = createEvidenceSkeleton({
        product: "ghost",
        details: [{ storyId: "us-g", missingScenarios: ["A1"] }],
        repoRoot: root,
      });
      assert.equal(r.created, false, "幻影白名单路径不该立案");
      assert.equal(r.skipped, "no-blueprint-file");
      assert.equal(existsSync(path.join(root, "openspec", "changes", "ghost-story-evidence-batch1")), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createEvidenceSkeleton：白名单点名真正声明它的蓝图文件（不是硬拼的 <product>.yaml）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-bp-"));
    try {
      // product 是文档里的 product 字段，文件名可以不同（yizuo-platform → yizuo.yaml）
      mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
      writeFileSync(
        path.join(root, "product-blueprints", "yizuo.yaml"),
        "schema: product-blueprint/v1\nproduct: yizuo-platform\n",
      );
      const r = createEvidenceSkeleton({
        product: "yizuo-platform",
        details: [{ storyId: "us-z", missingScenarios: ["A1"] }],
        repoRoot: root,
      });
      assert.equal(r.created, true);
      const tasksYaml = readFileSync(
        path.join(root, "openspec", "changes", r.changeId, "tasks.yaml"),
        "utf8",
      );
      assert.match(tasksYaml, /product-blueprints\/yizuo\.yaml/, "白名单应点名真蓝图文件");
      assert.doesNotMatch(tasksYaml, /product-blueprints\/yizuo-platform\.yaml/, "不该是幻影路径");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("createEvidenceSkeleton：已有探针不被覆盖（上一批的真实锚保留）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ev-probe-"));
    try {
      mkdirSync(path.join(root, "scripts"), { recursive: true });
      writeFileSync(path.join(root, "scripts", "test-demo-stories.mjs"), "// real anchors from batch1\n");
      createEvidenceSkeleton({ product: "demo", details: [{ storyId: "us-a", missingScenarios: ["A1"] }], repoRoot: root });
      assert.match(readFileSync(path.join(root, "scripts", "test-demo-stories.mjs"), "utf8"), /real anchors from batch1/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// ── fix-proposer-blueprint-path-resolution 1.1 ──────────────────────────────
// 领域 id ≠ 蓝图文件名：泵把 id 拼成 product-blueprints/<domain>.yaml，白名单里
// 就是个不存在的文件（实测 deepen-yizuo-platform）。解析优先同名，回退
// uses.domains 声明者（字典序第一），两者皆无 = 不立案。
describe("blueprintFileFor：领域 id → 真正声明它的蓝图文件", () => {
  it("同名文件存在 → 直接用它（正例）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-same-"));
    try {
      seedBlueprint(root, "career", ["commitment-market"]);
      assert.strictEqual(blueprintFileFor("career", root), "product-blueprints/career.yaml");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("无同名 → 回退 uses.domains 声明者（bug 形状：yizuo-platform 住在 yizuo.yaml）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-fallback-"));
    try {
      seedBlueprint(root, "yizuo", ["yizuo-platform"]);
      assert.strictEqual(blueprintFileFor("yizuo-platform", root), "product-blueprints/yizuo.yaml");
      assert.ok(existsSync(path.join(root, "product-blueprints", "yizuo-platform.yaml")) === false,
        "前提：同名文件确实不存在，才叫回退");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("同域两个声明者 → 取文件名字典序第一（稳定，不随 readdir 顺序漂）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-order-"));
    try {
      seedBlueprint(root, "zeta", ["facet"]);
      seedBlueprint(root, "alpha", ["facet"]);
      seedBlueprint(root, "mid", ["facet"]);
      assert.strictEqual(blueprintFileFor("facet", root), "product-blueprints/alpha.yaml");
      // 负向对照：字典序真的在起作用，不是「碰巧只有一个」
      assert.strictEqual(blueprintFileFor("zeta", root), "product-blueprints/zeta.yaml");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("谁都没声明这个域 → null（不立案的判据源）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-none-"));
    try {
      seedBlueprint(root, "ops", []);
      writeFileSync(path.join(root, "product-blueprints", "broken.yaml"), "uses: [this is: not valid");
      assert.strictEqual(blueprintFileFor("nowhere", root), null);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("没有 product-blueprints 目录也不炸 → null", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-nodir-"));
    try {
      assert.strictEqual(blueprintFileFor("anything", root), null);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("真数据钉：解析结果必须是盘上真实存在的蓝图文件", () => {
    // product-blueprints/yizuo-platform.yaml 现已在盘上（12-31 新增），同名
    // 文件直接命中；facet 仍走 uses.domains 声明者回退。两条都必须指向真文件。
    const yizuo = blueprintFileFor("yizuo-platform", realRepoRoot);
    assert.strictEqual(yizuo, "product-blueprints/yizuo-platform.yaml");
    assert.ok(existsSync(path.join(realRepoRoot, yizuo)));
    // facet 现也有同名蓝图文件（product-blueprints/facet.yaml）→ 同名直取。
    const facet = blueprintFileFor("facet", realRepoRoot);
    assert.strictEqual(facet, "product-blueprints/facet.yaml");
    assert.ok(existsSync(path.join(realRepoRoot, facet)));
  });
});

describe("deepen 骨架用解析结果作白名单，解析不出就不立案", () => {
  it("tasks.yaml 的 files 是真文件，不是 product-blueprints/<domain>.yaml", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-skel-"));
    try {
      seedBlueprint(root, "yizuo", ["yizuo-platform"]);
      const r = createShallowSkeleton({ domain: "yizuo-platform", depthGap: 5, repoRoot: root });
      assert.strictEqual(r.created, true);
      assert.strictEqual(r.blueprint, "product-blueprints/yizuo.yaml");
      const text = readFileSync(path.join(root, "openspec", "changes", "deepen-yizuo-platform", "tasks.yaml"), "utf8");
      assert.match(text, /files:\n      - product-blueprints\/yizuo\.yaml/);
      assert.doesNotMatch(text, /product-blueprints\/yizuo-platform\.yaml/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("解析不出 → created:false 且不落盘（诚实跳过，不造幻影卡）", () => {
    const root = mkdtempSync(path.join(tmpdir(), "bp-skip-"));
    try {
      mkdirSync(path.join(root, "openspec", "changes"), { recursive: true });
      seedBlueprint(root, "ops", []);
      const r = createShallowSkeleton({ domain: "ghost-domain", depthGap: 4, repoRoot: root });
      assert.strictEqual(r.created, false);
      assert.strictEqual(r.skipped, "no-blueprint-file");
      assert.strictEqual(r.blueprint, null);
      assert.strictEqual(existsSync(path.join(root, "openspec", "changes", "deepen-ghost-domain")), false);
      // 负向对照：同一棵树里能解析出的域照常立案
      seedBlueprint(root, "real", ["real-domain"]);
      assert.strictEqual(createShallowSkeleton({ domain: "real-domain", depthGap: 4, repoRoot: root }).created, true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
