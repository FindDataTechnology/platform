# 任务：tide-budget-aware-ordering

- [x] 1.1 预算拒绝后优先走继承轮次 + 窗口满显式提示 — **verify**: 窗口满时输出含提示且无逐卡重复报
      · 验证：`node --test /tmp/budget-aware-ordering.test.mjs` → 7/7 pass（真 admitSession 打出 `max-new-per-hour-for-harness` 后 `budgetWindowHint` 触发一行「窗口满：N 卡留 offered 待下一窗」+ claude 建议；窗口原因不再逐卡；排序先于 `--limit` 截断）
      · 回归：`node --test openspec/changes/tide-redispatch-safety/tests/redispatch-safety.test.mjs` → 12/13（唯一红 `1.4 静态判据` 在基线 3f290ed6 同样红，属既有，非本改）
