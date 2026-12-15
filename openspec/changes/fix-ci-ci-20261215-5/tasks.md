# 任务：fix-ci-ci-20261215-5

- [x] 1.1 复现并定位 `CI` 失败根因，最小改动修复（run 49550996593 三个失败 job 全部结清：lint 的 2 处 facet 未用 import、shard1 的 route-assembly、shard5 的 ac-oct-2 蓝图分类均已在基线转绿；本轮再补真缺口 `scripts/tide-run-backlog.mjs` —— 611e645e5 把 `withLockRetry(...)` 换成了 `writeTx(...)` 但把 import 留在解构里，`biome check .` 1 error，下一张含该提交的快照 lint 必红，已删该 import，biome rc=0；验收 rc=0）
- [ ] 2.1 审核
- [ ] 3.1 验证：`CI` 在公开仓跑绿
