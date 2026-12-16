# bootstrap 例外审计 — 1.2 reader 接线补做（2026-12-17 03:0x）

## 事实
- change 已归档（2026-12-17），但 1.2「reader 接线」从未真正交付：
  `scripts/lib/ci-rerun.mjs` 的 `decideRerun` 返回 `full` 列表（1.1 交付），
  而 `scripts/tide-ci-reader.mjs:257` 仍硬编码 `gh run rerun --failed` —— 决策没有读者。
- 更糟：gitee/main 的树里只有测试 `scripts/test-ci-rerun-aggregator.mjs`（rescue 收编）
  而没有它测的 lib 变更（4c650e992 的 lib 半边不在 gitee/main 祖先链）——
  `node --test scripts/test-ci-rerun-aggregator.mjs` 在 main 上是红的（full=undefined）。
  这正是「提交存在零价值，只认最终文件内容」的又一实例。

## 处置（用户 2026-12-15 授权 bootstrap 例外通道）
1. 把 4c650e992 的 `scripts/lib/ci-rerun.mjs` 变更应用到 gitee/main 基线；
2. 抽出纯函数 `rerunArgsFor(decision, runId, repoSlug)`（聚合形态→全量 rerun，无 --failed）；
3. reader 调用点改为 `gh(rerunArgsFor(...))`，dry-run 输出同时点名 full/--failed；
4. 测试补 1.2 判据的正式用例：两种决策各产出正确 gh argv（含负例）——9/9 绿。

## 为什么走例外而不是重开 lane
- 代码已在 main 半交付，缺口是一个调用点 + 一个纯函数 + 两条断言；
- 归档 change 的行不能重开（archive 后 pump 不再扫）；重派成本远大于手做。
