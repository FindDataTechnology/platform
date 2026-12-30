// ── tide-blocker-extract contract (openspec: facet-agent-comm 2.1 A1/A2) ────
import test from "node:test";
import assert from "node:assert/strict";
import { extractBlockers, classifyBlocker, BLOCKER_CATEGORIES, MAX_BLOCKERS, MAX_BLOCKER_CHARS } from "./tide-blocker-extract.js";

test("classifies each signal family into its category", () => {
  const cases = [
    ["关键坑：必须走 PG 台账，旧 sqlite 影子台账别再用了", "ledger"],
    ["按卡给的 --db ~/.facet/tide.db 跑 ok:false；导出 TIDE_PG_* 后 ok:true", "ledger"],
    ["真台账在 PG，不在 sqlite", "ledger"],
    ["这个 change 从未进过 main，所以没有 CI run", "ci"],
    ["CI 永远 unknown，查不到结果", "ci"],
    ["这条判据恒绿，永远不会红，没有区分力", "verification"],
    ["上一轮白名单文件零 diff，按「零 diff 即未交付」口径不算交付", "verification"],
    ["工作树有 pre_existing_dirt，clean guard 拦下了提交", "worktree"],
    ["需要的文件在白名单外，白名单不命中", "whitelist"],
    ["这个探针 env-gated，属于环境门，needs-environment", "env"],
    ["这里的根因是路径基准目录错了，关键坑在于相对路径", "general"],
  ];
  for (const [text, expected] of cases) {
    const got = extractBlockers(text);
    assert.ok(got.length >= 1, `expected a blocker from: ${text}`);
    assert.equal(got[0].category, expected, `wrong category for: ${text}`);
  }
  for (const [, cat] of [["x", "ledger"]]) assert.ok(BLOCKER_CATEGORIES.includes(cat));
});

test("plain summaries without signal words yield []", () => {
  assert.deepEqual(extractBlockers("本轮实现完成，补了 3 个测试，改动只落在白名单两个文件里。"), []);
  assert.deepEqual(extractBlockers("三条验收全部通过，已提交并推送。"), []);
  assert.deepEqual(extractBlockers(""), []);
  assert.deepEqual(extractBlockers(null), []);
});

test("同一句重复只留一条；sha/数字归一后视为同一 fp", () => {
  const text = "旧 sqlite 影子台账问题：commit b533d62c96 缺 3 段。\n旧 sqlite 影子台账问题：commit 8bd6380e34 缺 5 段。";
  const got = extractBlockers(text);
  assert.equal(got.length, 1);
  assert.equal(got[0].fingerprint.startsWith("fp_"), true);
});

test("caps at 6 blockers, each ≤200 chars", () => {
  const sentences = [
    "旧 sqlite 影子台账坑一",
    "从未进过 main 坑二",
    "判据恒绿坑三",
    "pre_existing_dirt 坑四",
    "白名单外 坑五",
    "env-gated 坑六",
    "关键坑 坑七",
    "卡在 坑八",
  ];
  const got = extractBlockers(sentences.join("。"));
  assert.equal(got.length, MAX_BLOCKERS);
  assert.equal(got.length, 6);
  for (const b of got) {
    assert.ok(b.text.length <= MAX_BLOCKER_CHARS);
    assert.ok(b.text.length > 0);
    assert.ok(b.fingerprint.startsWith("fp_"));
  }

  const long = "关键坑：" + "很长的描述".repeat(80);
  const one = extractBlockers(long);
  assert.equal(one.length, 1);
  assert.equal(one[0].text.length, MAX_BLOCKER_CHARS);
});

test("classifyBlocker returns null on a clean sentence", () => {
  assert.equal(classifyBlocker("三条验收全部通过"), null);
});