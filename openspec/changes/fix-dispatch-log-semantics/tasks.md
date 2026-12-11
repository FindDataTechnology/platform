# 任务：fix-dispatch-log-semantics

- [ ] 1.1 `scripts/tide-run-backlog.mjs` 派发摘要行改报 change 数（`new Set(built.map(b => b.change)).size`），测试正则不动 — **verify**: `node --test test/tide-budget-enforcement.test.mjs` 3/3

## 注意

- 精确修点（b5 取证 03:12）：`:1431` `dispatching ${built.length} change(s)`；`built` 在 legacy 三卡占位（da0ea3438）后是卡数组。
