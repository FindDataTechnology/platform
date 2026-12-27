---
stories:
  - us-a-board-refresh
---

# career 故事证据：单文件看板刷新（传统通道 + 承诺通道合并）

## Stories

- us-a-board-refresh

## Why

career 蓝图里 `us-a-board-refresh` 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

看板实现与场景探针已在本仓：

- `lib/career-board.js`：两通道（传统通道 search/chats/applied 与承诺通道 commitments）各自读本地 JSON、分开归一与计数、渲染自包含单文件 HTML，无数据时空态全 0 并注明数据时间；
- `scripts/career-board.mjs refresh --data-dir <dir> --out <board.html> --json`：刷新入口，`--json` 输出与页面 KPI 同源；
- `scripts/test-career-stories.mjs`：`us-a-board-refresh.acc-a-board-1` / `acc-a-board-2` 两条真实命令输出锚探针。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-board-refresh.acc-a-board-1` / `us-a-board-refresh.acc-a-board-2`），target 指向真实探针命令。
2. `specs/career-board-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-a-board-refresh` 双侧登记（`links.changes` 挂本 change，版本 9→10；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-a-board-1`：临时目录写入本地搜索/会话/投递/承诺 JSON 导出后执行 `node scripts/career-board.mjs refresh --json`，断言退出 0、生成单文件 HTML（无外部资源）、页面每个 KPI 与 `--json` 计数逐项一致、传统通道与承诺通道各有独立区块并各自标注来源、记录不跨通道混排。
- `acc-a-board-2`：空数据目录执行同一刷新命令，断言退出 0、识别为空态、所有计数为 0（不造数）、页面标注数据时间为本次刷新时间。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不联网、不接触真实招聘账号与平台；探针只用临时目录里的本地 JSON 导出跑真实刷新命令。