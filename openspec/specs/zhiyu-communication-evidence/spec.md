# zhiyu-communication-evidence Specification

## Purpose
TBD - created by archiving change zhiyu-communication-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: zhiyu-communication 的 ready 故事以真实行为锚为证据源

zhiyu-communication 蓝图的 2 条 ready 故事（`us-zc-one-table`、`us-zc-no-duplicate`）
SHALL 以可执行的真实行为判据为证据对象；判据 MUST 经真实 HTTP 路由/真实
store 断言，不得以静态 grep 或近似测试冒充；能力缺失时 MUST 报红。

#### Scenario: 场景判据可执行且全绿

- **WHEN** 运行 `node scripts/test-zhiyu-comm-stories.mjs --all`
- **THEN** 退出 0，三个场景（`us-zc-one-table.A1`、`us-zc-one-table.A2`、
  `us-zc-no-duplicate.A1`）逐条打印 `pass`，无 TODO 桩残留

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs zhiyu-communication-story-evidence`
- **THEN** 3 条 dotted 场景声明 valid；`product-blueprints/zhiyu-communication.yaml`
  两条故事 `links.changes` 均挂 `zhiyu-communication-story-evidence`
