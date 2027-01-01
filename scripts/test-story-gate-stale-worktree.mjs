// ── tide-story-gate-reads-main 1.1 — 故事豁免派发闸以主仓 proposal 为准 ────────
// Acceptance: node --test scripts/test-story-gate-stale-worktree.mjs
//
// 缺陷（2026-12-19 巡检 #5）：main 已给存量 change 的 story_exempt_reason 补了
// 「纯工具/测试基建：」前缀，但派发链读的是落后数百提交的 stale worktree 旧副本
// （storyGateRefusalsOf 候选顺序 [repoRoot, fallbackRoot] 先命中旧文本并 break），
// 于是 8 个已修好的 change 循环被拒 story_exemption_invalid。
//
// 本文件对拍三条场景（临时目录搭夹具，不写真实台账、不读真实仓库文件）：
//   · 夹具 A：主仓合法豁免 + worktree 旧文本 → 放行（[]）；
//   · 夹具 B：主仓非法 + worktree 副本合法 → 仍拒 story_exemption_invalid（不得洗白）；
//   · 夹具 C：主仓无该 change 的 proposal.md → 退回 worktree 副本判定（合法放行 / 非法拒）；
//   · 突变自证：把候选顺序还原为 [repoRoot, fallbackRoot] → 夹具 A 变红。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "tide-run-backlog.mjs");
const REPO_ROOT = path.resolve(HERE, "..");
const { STORY_EXEMPTION_INVALID, storyGateRefusalsOf } = await import("./tide-run-backlog.mjs");

const STALE_WORKTREE_REASON = "基础设施迁移：IdP 从超载单机搬入廉价舰队";
const LEGAL_MAIN_REASON = `纯工具/测试基建：${STALE_WORKTREE_REASON}`;

const dirs = [];
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function proposalWith(reason) {
  return `---\nstory: none\nstory_exempt_reason: "${reason}"\n---\n\n# Proposal: fixture\n`;
}

/** 临时目录当仓库根；reason 省略 = 该根里没有这个 change 的 proposal.md。 */
function makeRoot(change, reason) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "story-gate-stale-wt-"));
  dirs.push(root);
  if (reason !== undefined) {
    const cdir = path.join(root, "openspec", "changes", change);
    fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, "proposal.md"), proposalWith(reason));
  }
  return root;
}

// ── 夹具 A：主仓已修好、worktree 仍是旧文本 → 放行 ───────────────────────────

test("夹具 A：主仓合法、worktree 旧文本 → storyGateRefusalsOf 返回 []（放行）", () => {
  const main = makeRoot("x", LEGAL_MAIN_REASON);
  const worktree = makeRoot("x", STALE_WORKTREE_REASON);

  // 先证夹具本身能区分：旧文本单独判是非法豁免（否则本夹具无意义）。
  const staleAlone = storyGateRefusalsOf({ changes: ["x"], repoRoot: worktree, env: {} });
  assert.equal(staleAlone.length, 1);
  assert.equal(staleAlone[0].code, STORY_EXEMPTION_INVALID);

  const refusals = storyGateRefusalsOf({
    changes: ["x"],
    repoRoot: worktree,
    fallbackRoot: main,
    env: {},
  });
  assert.deepEqual(refusals, []);
});

// ── 夹具 B：主仓非法 → 仍拒（不得被 worktree 副本洗白）─────────────────────────

test("夹具 B：主仓非法、worktree 副本合法 → 仍拒 story_exemption_invalid", () => {
  const main = makeRoot("x", STALE_WORKTREE_REASON);
  const worktree = makeRoot("x", "纯工具/测试基建：加单测");

  const refusals = storyGateRefusalsOf({
    changes: ["x"],
    repoRoot: worktree,
    fallbackRoot: main,
    env: {},
  });
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].changeId, "x");
  assert.equal(refusals[0].code, STORY_EXEMPTION_INVALID);
  assert.equal(refusals[0].code, "story_exemption_invalid");
  // 判的是主仓文本，不是 worktree 副本
  assert.equal(refusals[0].reason, STALE_WORKTREE_REASON);
});

// ── 夹具 C：主仓无该 change → 退回 worktree 副本判定 ──────────────────────────

test("夹具 C1：主仓无该 change 的 proposal.md → 退回 worktree 副本，合法放行", () => {
  const main = makeRoot("other", "纯工具/测试基建：另一个 change");
  const worktree = makeRoot("x", "纯工具/测试基建：加单测");

  const refusals = storyGateRefusalsOf({
    changes: ["x"],
    repoRoot: worktree,
    fallbackRoot: main,
    env: {},
  });
  assert.deepEqual(refusals, []);
});

test("夹具 C2：主仓无该 change 的 proposal.md → 退回 worktree 副本，非法拒 story_exemption_invalid", () => {
  const main = makeRoot("other", "纯工具/测试基建：另一个 change");
  const worktree = makeRoot("x", STALE_WORKTREE_REASON);

  const refusals = storyGateRefusalsOf({
    changes: ["x"],
    repoRoot: worktree,
    fallbackRoot: main,
    env: {},
  });
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].changeId, "x");
  assert.equal(refusals[0].code, STORY_EXEMPTION_INVALID);
});

// ── 突变自证：候选顺序还原为 [repoRoot, fallbackRoot] → 夹具 A 变红 ────────────

test("突变自证：把候选顺序改回 [repoRoot, fallbackRoot] 后，夹具 A 变红", async () => {
  // 把脚本复制成临时模块（依赖目录软链回真实仓），只改候选顺序那一行，
  // 在夹具 A 的同一对 roots 上重跑：必须得到 story_exemption_invalid。
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "story-gate-stale-mutant-"));
  dirs.push(tmpRepo);
  const scriptsDir = path.join(tmpRepo, "scripts");
  fs.mkdirSync(scriptsDir);
  for (const entry of fs.readdirSync(HERE)) {
    if (entry === "tide-run-backlog.mjs") continue;
    fs.symlinkSync(path.join(HERE, entry), path.join(scriptsDir, entry));
  }
  for (const entry of ["lib", "server", "packages", "node_modules", "package.json"]) {
    const src = path.join(REPO_ROOT, entry);
    if (fs.existsSync(src)) fs.symlinkSync(src, path.join(tmpRepo, entry));
  }

  const source = fs.readFileSync(SCRIPT, "utf8");
  const currentOrder = "  if (canonical && existsSync(canonical)) return [canonical];\n  return [worktree];";
  const legacyOrder = "  return canonical ? [worktree, canonical] : [worktree];";
  assert.equal(source.includes(currentOrder), true, "source must contain the canonical-first candidate order to mutate");
  const mutantPath = path.join(scriptsDir, "tide-run-backlog.mjs");
  fs.writeFileSync(mutantPath, source.replace(currentOrder, legacyOrder));

  const mutant = await import(pathToFileURL(mutantPath).href);
  const main = makeRoot("x", LEGAL_MAIN_REASON);
  const worktree = makeRoot("x", STALE_WORKTREE_REASON);
  const refusals = mutant.storyGateRefusalsOf({
    changes: ["x"],
    repoRoot: worktree,
    fallbackRoot: main,
    env: {},
  });
  assert.equal(refusals.length, 1, "legacy [repoRoot, fallbackRoot] order must fail fixture A");
  assert.equal(refusals[0].changeId, "x");
  assert.equal(refusals[0].code, STORY_EXEMPTION_INVALID);
});