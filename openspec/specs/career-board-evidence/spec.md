# career-board-evidence Specification

## Purpose

锁定 career 蓝图 `us-a-board-refresh` 的故事证据口径：以 `scripts/career-board.mjs refresh` 对本地四类 JSON 导出（搜索 / 会话 / 投递 / 承诺）的真实输出判定两条场景（有数据两通道合并刷新 / 空态不造数并注明数据时间），并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## Requirements

### Requirement: career 的 ready 故事 us-a-board-refresh 以看板刷新命令的真实输出为证据源

career 蓝图的 `us-a-board-refresh` SHALL 以 `scripts/career-board.mjs refresh` 对本地四类 JSON 导出（搜索 / 会话 / 投递 / 承诺）的真实刷新输出为证据对象；判据 MUST 可执行，页面 KPI 与 `--json` 计数不一致、两通道混排或空态造数时 MUST 具名报红。

#### Scenario: 有数据刷新两通道合并可判

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-board-refresh --scenario acc-a-board-1`
- **THEN** 退出 0，生成自包含单文件 HTML（零外部资源），KPI 与 `--json` 计数逐项一致，传统通道与承诺通道各有独立区块并各自标注来源，记录不跨通道混排

#### Scenario: 空态刷新不造数可判

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-board-refresh --scenario acc-a-board-2`
- **THEN** 退出 0，空态看板所有 KPI 为 0 并注明数据时间（本次刷新时间）

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-board-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-a-board-refresh` 的 `links.changes` 含 `career-board-evidence`，且 status 仍为 ready
