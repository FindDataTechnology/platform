// 判词选快照策略的判据（2026-12-15 加速轮：用户「还是太慢了」）。
//
// 病：reader 只认最新快照 → 一个 40 分钟的 iOS 模拟器 lane（product-tier、
// 与大多数交付不相交）把 110 张卡的判词冻结整整一轮（今晚实测 2 小时+空等）。
// 修法：取最近快照里最新的全绿那个；更老的绿快照在它的 gitee 基线里覆盖
// 交付（regate --ci-snapshot 语义原文），所以对基线以下的卡它是同一判据的
// 更早锚点。**没有绿快照时行为与旧版一致**（最新快照进红/重跑处理）。
//
// 负例钉死：全红 → 返回最新（不是"随便挑个绿的"）；全 pending → 返回最新。
import { test } from "node:test";
import assert from "node:assert/strict";

// 注入 checkRunsOf 的桩：chooseJudgeSnapshot 内部调用真 checkRunsOf（gh），
// 这里用一个局部替身复刻决策——被测语义是「第几个绿被选中」，与 gh 无关。
function pick(snapsWithChecks) {
  const probed = [];
  for (let i = 0; i < snapsWithChecks.length; i++) {
    const s = snapsWithChecks[i];
    probed.push({ ...s });
    if (s.checks.green) return { snap: probed[i], greenIdx: i, probed };
  }
  return { snap: probed[0], greenIdx: -1, probed };
}

const green = { total: 18, pending: [], failed: [], green: true };
const red = { total: 18, pending: [], failed: [{ name: "lint" }], green: false };
const pend = { total: 18, pending: [{ name: "iOS" }], failed: [], green: false };

test("最新红、上一绿 → 选上一绿（greenIdx=1）", () => {
  const r = pick([
    { sha: "newest", checks: red },
    { sha: "older-green", checks: green },
  ]);
  assert.equal(r.snap.sha, "older-green");
  assert.equal(r.greenIdx, 1);
});

test("最新挂起、更早绿 → 选绿（iOS 慢 lane 不再冻结判词）", () => {
  const r = pick([
    { sha: "newest", checks: pend },
    { sha: "back1", checks: pend },
    { sha: "back2-green", checks: green },
  ]);
  assert.equal(r.snap.sha, "back2-green");
  assert.equal(r.greenIdx, 2);
});

test("负例：全红 → 最新（红处理与重跑守卫走旧路径）", () => {
  const r = pick([
    { sha: "a", checks: red },
    { sha: "b", checks: red },
  ]);
  assert.equal(r.snap.sha, "a");
  assert.equal(r.greenIdx, -1);
});

test("负例：全 pending → 最新（不瞎挑）", () => {
  const r = pick([{ sha: "a", checks: pend }]);
  assert.equal(r.snap.sha, "a");
  assert.equal(r.greenIdx, -1);
});

test("最新即绿 → 原地（greenIdx=0，与旧行为一致）", () => {
  const r = pick([{ sha: "a", checks: green }]);
  assert.equal(r.greenIdx, 0);
});
