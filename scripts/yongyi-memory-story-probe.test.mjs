// yongyi-memory 故事探针 `--check-decl` 测试（声明↔探针对称闸）。
// Run: node --test scripts/yongyi-memory-story-probe.test.mjs
//
// batch1 归档进 openspec/changes/archive/ 后，探针默认的活跃路径已不存在：
// 不带 --decl 的 --check-decl 曾 rc=2 unknown（对称检查静默跑不起来）。这里钉住：
//   1. 默认路径能找到归档的 acceptance.yaml 并判绿；
//   2. 声明少一条 → rc=1 点名「探针有实现但未声明」；
//   3. 显式 --decl 指向不存在的文件 → rc=2 unknown decl（不静默绿）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = path.join(ROOT, "scripts/test-yongyi-memory-stories.mjs");
const run = (args) => spawnSync(process.execPath, [PROBE, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60000 });

const ARCHIVE_ROOT = path.join(ROOT, "openspec/changes/archive");
// openspec/changes/ is excluded from the public snapshot, so these two cases
// have no archive to assert against there; the private tree still runs them.
const archiveSkip = fs.existsSync(ARCHIVE_ROOT) ? false : "openspec/changes/archive 不在公开快照中";

function archivedDecl() {
  const archive = ARCHIVE_ROOT;
  const dir = fs.readdirSync(archive).find((n) => n.endsWith("-yongyi-memory-story-evidence-batch1"));
  assert.ok(dir, "缺归档的 yongyi-memory-story-evidence-batch1");
  return path.join(archive, dir, "acceptance.yaml");
}

/** 从 acceptance.yaml 文本里删掉 (story, scenario) 那一条（`- story:` 起头的块；其余逐行保留）。 */
function dropScenario(text, storyId, scenarioId) {
  const blocks = [];
  let cur = null;
  for (const line of text.split("\n")) {
    if (/^\s*-\s*story:\s*/.test(line)) {
      if (cur) blocks.push(cur);
      cur = [line];
    } else if (cur) {
      cur.push(line);
    } else {
      blocks.push([line]);
    }
  }
  if (cur) blocks.push(cur);
  const kept = blocks.filter((b) => {
    const blob = b.join("\n");
    return !(blob.includes(`story: ${storyId}`) && blob.includes(`scenario: ${scenarioId}`));
  });
  return kept.map((b) => b.join("\n")).join("\n");
}

test("yongyi-memory 探针 --check-decl 默认路径：活跃目录没有时落到 archive/<date>-batch1 并判绿", { skip: archiveSkip }, () => {
  const r = run(["--check-decl"]);
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.match(r.stdout, /pass decl: \d+ declared = \d+ implemented/);
});

test("yongyi-memory 探针 --check-decl 负例：删掉一条声明 → rc=1 点名探针有实现但未声明", { skip: archiveSkip }, () => {
  const src = fs.readFileSync(archivedDecl(), "utf8");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ym-decl-"));
  try {
    const dropped = path.join(tmp, "acceptance.yaml");
    fs.writeFileSync(dropped, dropScenario(src, "us-ym-links-network", "A2"));
    const r = run(["--check-decl", "--decl", dropped]);
    assert.equal(r.status, 1, `stderr: ${r.stderr}`);
    assert.match(r.stderr, /探针有实现但未声明/);
    assert.match(r.stderr, /us-ym-links-network\.A2/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("yongyi-memory 探针 --check-decl 负例：声明文件不存在 → rc=2 unknown（不静默绿）", () => {
  const r = run(["--check-decl", "--decl", path.join(os.tmpdir(), "no-such-yongyi-acceptance.yaml")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown decl/);
});