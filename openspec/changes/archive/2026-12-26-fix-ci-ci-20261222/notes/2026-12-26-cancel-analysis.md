# fix-ci-ci-20261222 取消分析（2026-12-26 接管复核）

结论：取消本 change（disposition=cancelled）——它是 2026-12-22 针对旧快照自动立案的 CI 事故卡，
原事故对象已被后续 main 快照取代，失败原因也已变化，继续按原卡执行不会使当前 CI 转绿。

## 事实

- 原 run：`51195893876`（`headSha=de88b554f2dad8d07ee317650990185f57b83813`，2026-12-22T23:17:54Z，
  `failure`）；自动立案记录见 proposal.md。
- 2026-12-26 查询公开仓 `FindDataTechnology/platform` 的 `ci.yml` 最近运行全部为后续快照，最新
  `51856545219`（`headSha=4c4be848ee...`，snapshot `c832109e80`）仍是 `failure`，但失败面与原卡
  无关：
  - Lint (Biome)：`Found 6 errors`（`react-hooks/exhaustive-deps` 类，来自近期 UI 提交）；
  - unit/e2e 各 shard 在 `Install facet CLI dependencies` 步骤失败（依赖安装面，来自近期仓库改动）。
- 这些失败对应的提交/改动属于其他在途工作（`fa181c0a44` 等近期 main 提交），不在本卡 12-22
  自动事故的范围；本卡也没有可复用的 1.1 修复提交。

## 处置

- 目录已移入 `openspec/changes/archive/2026-12-26-fix-ci-ci-20261222/`；
- PG `setChangeDirection('fix-ci-ci-20261222', { disposition: 'cancelled', reason })` 已落为 `cancelled`。
