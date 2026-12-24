// tide-lane-seed-change-dir 1.1 验收夹具
// Run: node --test scripts/test-lane-seed-change-dir.mjs
//
// 病历（2026-12-19）：隔离 lane worktree 缺 openspec/changes/<id>/（只主树有、
// 未跟踪），tide-run-backlog 对 4/4 张卡打 (⚠ change dir missing)。计划面文件
// 须从派发源树补齐；已有计划面不覆盖；两处都没有不建目录。
// 病历（补充，A4）：二次派发时 lane 树的 change 目录已被 gate 写成只剩
// notes/verify-*.md——「目录存在」不等于「计划面齐备」，只看 exists 就会假绿
// （hasSpec=true 而 proposal/tasks/specs 全缺），故 notes-only 目录仍须补齐。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hasLanePlanSurface, seedLaneChangeDir } from "../lib/lane-change-dir.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "lane-seed-change-dir-"));
const write = (p, content) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
};

const PLAN_FILES = {
  ".openspec.yaml": "schema: spec-driven\n",
  "proposal.md": "# proposal\n",
  "tasks.yaml": "tasks: []\n",
  "design.md": "# design\n",
  "acceptance.yaml": "scenarios: []\n",
};

function makeA1Fixture() {
  const root = tmp();
  const planRoot = path.join(root, "plan");
  const lane = path.join(root, "lane");
  const changeDir = path.join(planRoot, "openspec", "changes", "demo");
  for (const [name, body] of Object.entries(PLAN_FILES)) write(path.join(changeDir, name), body);
  write(path.join(changeDir, "specs", "demo", "spec.md"), "## ADDED Requirements\n");
  write(path.join(changeDir, "notes", "old.md"), "gate notes must not be copied\n");
  mkdirSync(path.join(lane, "openspec", "changes"), { recursive: true });
  return { root, planRoot, lane };
}

function assertA1(seedFn) {
  const { root, planRoot, lane } = makeA1Fixture();
  try {
    const res = seedFn({ repoRoot: lane, planRootRepo: planRoot, change: "demo" });
    assert.equal(res.seeded, true);
    const laneChange = path.join(lane, "openspec", "changes", "demo");
    assert.equal(existsSync(laneChange), true, "lane 树 change 目录应出现（hasSpec 自然为 true）");
    for (const [name, body] of Object.entries(PLAN_FILES)) {
      assert.equal(readFileSync(path.join(laneChange, name), "utf8"), body, `${name} 内容应与源树一致`);
    }
    assert.equal(
      readFileSync(path.join(laneChange, "specs", "demo", "spec.md"), "utf8"),
      "## ADDED Requirements\n",
      "specs/ 应递归复制",
    );
    assert.equal(existsSync(path.join(laneChange, "notes")), false, "notes/ 不应被复制");
    assert.equal(res.files.length, 6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("A1 源树有 change 目录、lane 树缺 → 补齐计划面文件，notes 不复制", () => {
  assertA1(seedLaneChangeDir);
});

test("A2 lane 树已有 change 目录 → 不覆盖（seeded:false reason=exists）", () => {
  const root = tmp();
  try {
    const planRoot = path.join(root, "plan");
    const lane = path.join(root, "lane");
    write(path.join(planRoot, "openspec", "changes", "demo", "proposal.md"), "source proposal\n");
    write(path.join(planRoot, "openspec", "changes", "demo", "tasks.yaml"), "tasks: []\n");
    const laneProposal = path.join(lane, "openspec", "changes", "demo", "proposal.md");
    write(laneProposal, "lane 本地改动\n");
    const res = seedLaneChangeDir({ repoRoot: lane, planRootRepo: planRoot, change: "demo" });
    assert.equal(res.seeded, false);
    assert.equal(res.reason, "exists");
    assert.equal(readFileSync(laneProposal, "utf8"), "lane 本地改动\n", "已有文件不得被覆盖");
    assert.equal(
      existsSync(path.join(lane, "openspec", "changes", "demo", "tasks.yaml")),
      false,
      "已存在目录不得被补入其他文件",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("A3 两处都没有 → 不建目录（seeded:false reason=missing）", () => {
  const root = tmp();
  try {
    const planRoot = path.join(root, "plan");
    const lane = path.join(root, "lane");
    mkdirSync(path.join(planRoot, "openspec", "changes"), { recursive: true });
    mkdirSync(path.join(lane, "openspec", "changes"), { recursive: true });
    const res = seedLaneChangeDir({ repoRoot: lane, planRootRepo: planRoot, change: "demo" });
    assert.equal(res.seeded, false);
    assert.equal(res.reason, "missing");
    assert.equal(existsSync(path.join(lane, "openspec", "changes", "demo")), false, "不得新建空目录");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A4：真实病历形态——lane 树的 change 目录已被 gate 写成只剩 notes/verify-*.md。
// 只看「目录存在」就会假绿（hasSpec=true 而计划面全缺），必须照样补齐且不碰 notes/。
function makeA4Fixture() {
  const root = tmp();
  const planRoot = path.join(root, "plan");
  const lane = path.join(root, "lane");
  const srcChange = path.join(planRoot, "openspec", "changes", "demo");
  for (const [name, body] of Object.entries(PLAN_FILES)) write(path.join(srcChange, name), body);
  write(path.join(srcChange, "specs", "demo", "spec.md"), "## ADDED Requirements\n");
  write(path.join(srcChange, "notes", "old.md"), "gate notes must not be copied\n");
  const laneChange = path.join(lane, "openspec", "changes", "demo");
  write(path.join(laneChange, "notes", "verify-1797760247282.md"), "gate verdict: pending\n");
  return { root, planRoot, lane, laneChange };
}

function assertA4(seedFn) {
  const { root, planRoot, lane, laneChange } = makeA4Fixture();
  try {
    assert.equal(hasLanePlanSurface(laneChange), false, "notes-only 目录不算计划面齐备（前置）");
    const res = seedFn({ repoRoot: lane, planRootRepo: planRoot, change: "demo" });
    assert.equal(res.seeded, true, "notes-only 目录必须被补齐，而不是当作 exists 跳过");
    assert.equal(res.reason, "exists_planless");
    assert.equal(res.files.length, 6);
    for (const [name, body] of Object.entries(PLAN_FILES)) {
      assert.equal(readFileSync(path.join(laneChange, name), "utf8"), body, `${name} 应补进已有目录`);
    }
    assert.equal(
      readFileSync(path.join(laneChange, "specs", "demo", "spec.md"), "utf8"),
      "## ADDED Requirements\n",
    );
    assert.equal(
      readFileSync(path.join(laneChange, "notes", "verify-1797760247282.md"), "utf8"),
      "gate verdict: pending\n",
      "已有 notes/ 产物必须原样保留",
    );
    assert.equal(existsSync(path.join(laneChange, "notes", "old.md")), false, "源树 notes/ 不得被复制");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("A4 lane 树只剩 gate 写的 notes/ → 仍补齐计划面，notes 原样保留", () => {
  assertA4(seedLaneChangeDir);
});

test("same_tree：repoRoot === planRootRepo → 不动作", () => {
  const root = tmp();
  try {
    write(path.join(root, "openspec", "changes", "demo", "proposal.md"), "# proposal\n");
    const res = seedLaneChangeDir({ repoRoot: root, planRootRepo: root, change: "demo" });
    assert.equal(res.seeded, false);
    assert.equal(res.reason, "same_tree");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 突变自证：复制逻辑被去掉 / 已存在守卫被去掉，夹具必须变红 ─────────────
async function expectRed(mutantSource, fixtureCheck, label) {
  const dir = tmp();
  try {
    const file = path.join(dir, "mutant.mjs");
    writeFileSync(file, mutantSource);
    const mod = await import(pathToFileURL(file).href);
    let failed = false;
    try {
      fixtureCheck(mod.seedLaneChangeDir);
    } catch {
      failed = true;
    }
    assert.equal(failed, true, `${label}：突变体必须让夹具红`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("突变自证：去掉复制 → A1 红；去掉已存在守卫 → A2 红；把计划面判据写成恒真 → A4 红", async () => {
  const original = readFileSync(path.resolve(HERE, "../lib/lane-change-dir.js"), "utf8");
  const copyLine = "copyFileSync(src, dst);";
  const existsLine = 'if (targetExists && hasLanePlanSurface(targetRoot)) return { seeded: false, reason: "exists", files: [] };';
  const surfaceCall = "hasLanePlanSurface(targetRoot)";
  assert.ok(original.includes(copyLine), "突变锚点 copyLine 必须存在于实现");
  assert.ok(original.includes(existsLine), "突变锚点 existsLine 必须存在于实现");
  assert.ok(original.includes(surfaceCall), "突变锚点 surfaceCall 必须存在于实现");

  await expectRed(original.replace(copyLine, "/* mutation: copy removed */"), assertA1, "去掉复制逻辑");

  const noGuard = original.replace(existsLine, "/* mutation: exists guard removed */");
  const a2Check = (seedFn) => {
    const root = tmp();
    try {
      const planRoot = path.join(root, "plan");
      const lane = path.join(root, "lane");
      write(path.join(planRoot, "openspec", "changes", "demo", "proposal.md"), "source proposal\n");
      const laneProposal = path.join(lane, "openspec", "changes", "demo", "proposal.md");
      write(laneProposal, "lane 本地改动\n");
      const res = seedFn({ repoRoot: lane, planRootRepo: planRoot, change: "demo" });
      assert.equal(res.seeded, false);
      assert.equal(res.reason, "exists");
      assert.equal(readFileSync(laneProposal, "utf8"), "lane 本地改动\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  await expectRed(noGuard, a2Check, "改成覆盖已存在目录");

  const alwaysExists = original.replace(surfaceCall, "true");
  await expectRed(alwaysExists, assertA4, "把计划面判据写成恒真（退回「目录存在即 exists」）");
});