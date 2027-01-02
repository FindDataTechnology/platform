# facet-console-block-declaration Specification

## Purpose
TBD - created by archiving change proposer-dashboard-display-optimization. Update Purpose after archive.

## Requirements

### Requirement: 共享 dashboard 只用两端都有的 lookup

壹座与 FACET 共享的 pack dashboard 组件 MUST 通过两端都存在的单一 lookup（`GET /api/fleets/console-handle`）解析目标舰队，MUST NOT 依赖仅某一宿主存在的路由。当某宿主缺失该 lookup 时，补齐 MUST 发生在该宿主的读面，而非在共享组件里分支判断宿主。

#### Scenario: 壹座与 FACET 都能解析到 pack 的舰队

- **WHEN** 某 pack 在壹座与 FACET 各自部署了舰队，且两端都渲染该 pack 的 dashboard
- **THEN** 两端 MUST 都通过同一 lookup 解析到对应舰队并渲染，MUST NOT 一端命中、另一端显示「读不到」

#### Scenario: 缺 lookup 判红

- **WHEN** 共享组件调用的 lookup 在某一宿主上返回 404 或落到其它路由
- **THEN** 验收 MUST 判红并点名该宿主缺的 lookup
