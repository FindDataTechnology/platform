import assert from "node:assert/strict";
import test from "node:test";
import { stewardOneShotScript } from "./tide-run-backlog.mjs";

const ANCHOR = "post-merge admit + file the merge card";

test("steward 8/8 之后只标记 retire：不直接 remove 车道树，静态判据全过", () => {
  const s = stewardOneShotScript({
    change: "tide-demo",
    repo: "/tmp/repo",
    worktree: "/tmp/wt",
    branch: "drive/tide-demo",
    mergeTaskId: "bl-tide-demo--merge",
  });
  const i = s.indexOf(ANCHOR);
  assert.ok(i > 0, "脚本必须保留 8/8 锚点文案");
  const tail = s.slice(i, i + 4000);
  assert.ok(tail.includes("worktree"), "8/8 后 4000 字符内必须出现 worktree");
  assert.ok(tail.includes("retire"), "8/8 后 4000 字符内必须出现 retire");
  const before = s.slice(s.indexOf("stewardOneShotScript"), i);
  assert.ok(!/worktree\s+remove/.test(before), "8/8 之前不得直接 worktree remove 车道树");
  assert.ok(!/worktree\s+remove/.test(s), "生成的脚本不得直接 worktree remove（含临时合并树）");
  assert.match(tail, /tide-worktree-maintenance\.mjs[^\n]*--retire/, "必须调用 maintenance --retire");
  assert.match(tail, /--merge-sha/, "retire 带 mergeSha");
  assert.match(tail, /--change-id/, "retire 带 changeId");
  assert.ok(tail.indexOf("--retire") > tail.indexOf("REVIEW_RC"), "retire 必须在 post-merge admit/review-state 判定之后");
  assert.match(s, /\[ "\$ADMIT_RC" = "0" \] && \[ "\$REVIEW_RC" = "0" \]/, "只有 admit 与 review-state 都通过才 retire");
  assert.match(s, /retire skipped/, "失败路径必须明示不标记 retire");
  assert.match(s, /MERGE_SHA=\$\(git -C "\$MERGE_WT" rev-parse HEAD\)/, "mergeSha 取自真实合并提交");
});

test("steward 无 merge 占位行的 legacy 回合：同样带 REVIEW_RC 闸与 retire 标记", () => {
  const s = stewardOneShotScript({ change: "tide-legacy", repo: "/tmp/repo", worktree: "/tmp/wt", branch: "drive/tide-legacy" });
  assert.match(s, /REVIEW_RC=\$ADMIT_RC/);
  assert.match(s, /tide-worktree-maintenance\.mjs[^\n]*--retire/);
  assert.ok(!/worktree\s+remove/.test(s));
});
