// dispatch-ladder 纯函数判据（tide-dispatch-resilience 1.1）。
// 每条正例 + 负例；TIDE_DISPATCH_LADDER=0 字节等价。
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAMILIES, LADDERS, classifyFailure, resolveStep, EXHAUSTED_REASON } from "./dispatch-ladder.js";

test("七族齐全，每族阶梯非空且末级是终止步（block_exhausted / block_card_defect / wait_next_tick）", () => {
  assert.equal(FAMILIES.length, 7);
  for (const f of FAMILIES) {
    if (f === "all_exhausted") continue;
    const ladder = LADDERS[f];
    assert.ok(Array.isArray(ladder) && ladder.length > 0, `${f} 阶梯为空`);
    const last = ladder[ladder.length - 1];
    assert.ok(["block_exhausted", "block_card_defect", "wait_next_tick"].includes(last), `${f} 末级 ${last} 不是终止步`);
  }
});

test("classifyFailure 归类各族代表 reason", () => {
  assert.equal(classifyFailure("acp_spawn_failed").family, "env_death");
  assert.equal(classifyFailure("env_death").family, "env_death");
  assert.equal(classifyFailure("turn_timeout").family, "model_loop");
  assert.equal(classifyFailure("opening_only_no_deliverable").family, "model_loop");
  assert.equal(classifyFailure("capability_mismatch").family, "capability");
  assert.equal(classifyFailure("whitelist_empty").family, "bad_card");
  assert.equal(classifyFailure("stale_worktree").family, "stale_worktree");
  assert.equal(classifyFailure("max-live-sessions").family, "budget_refusal");
});

test("负例：未知 reason 返回 null（不吞、不动卡）", () => {
  assert.equal(classifyFailure("some_brand_new_reason"), null);
  assert.equal(classifyFailure(""), null);
  assert.equal(classifyFailure(null), null);
});

test("resolveStep 按阶梯推进、不重复迈步", () => {
  assert.equal(resolveStep("env_death", []).step, "retry_same");
  assert.equal(resolveStep("env_death", ["retry_same"]).step, "switch_harness");
  assert.equal(resolveStep("env_death", ["retry_same", "switch_harness"]).step, "retry_after_backoff");
  const last = resolveStep("env_death", ["retry_same", "switch_harness", "retry_after_backoff"]);
  assert.equal(last.step, "block_exhausted");
  assert.equal(last.exhausted, true);
});

test("负例：阶梯走完 → exhausted，只写一次（再解析无 step）", () => {
  const all = LADDERS.env_death;
  const end = resolveStep("env_death", all);
  assert.equal(end.step, null);
  assert.equal(end.exhausted, true);
  assert.equal(end.done, true);
  const again = resolveStep("env_death", [...all]);
  assert.equal(again.step, null, "耗尽后不得再迈步（不重复写事件）");
});

test("坏卡直接终止；预算不迈步；all_exhausted 无阶梯", () => {
  assert.equal(resolveStep("bad_card", []).step, "block_card_defect");
  assert.equal(resolveStep("budget_refusal", []).step, "wait_next_tick");
  assert.equal(resolveStep("all_exhausted", []).exhausted, true);
  assert.equal(resolveStep("no_such_family", []).done, true, "未知族不迈步");
});

test("耗尽原因常量具名", () => {
  assert.equal(EXHAUSTED_REASON, "dispatch_exhausted");
});

test("负例：TIDE_DISPATCH_LADDER=0 → classifyFailure 返回 null（回滚字节等价面）", () => {
  const prev = process.env.TIDE_DISPATCH_LADDER;
  process.env.TIDE_DISPATCH_LADDER = "0";
  try {
    assert.equal(classifyFailure("acp_spawn_failed"), null, "开关关闭时必须完全不介入");
  } finally {
    if (prev === undefined) delete process.env.TIDE_DISPATCH_LADDER;
    else process.env.TIDE_DISPATCH_LADDER = prev;
  }
});
