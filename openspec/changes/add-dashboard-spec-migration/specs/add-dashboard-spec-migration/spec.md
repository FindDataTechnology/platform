# add-dashboard-spec-migration Specification

## Purpose

把声明/管理型看板从手写实现迁移为"生成器产 spec、宿主渲染"，并让读面在失败与无数据时都说真话。
本规格不覆盖 pack 数据上游口径（保持 opsUrl / solution-ops-v1 不变）。

## ADDED Requirements

### Requirement: 看板由 spec 生成

生成器 SHALL 为每块看板产出 `dashboard/spec.json`（`workbench-spec/1`）并通过 `ds workbench check`；
`/api/dashboards` 每条记录 MUST 带 `specDigest` 与来源标记；手写 `index.html` 只允许为无业务逻辑的 preview。

#### Scenario: 迁移后可打开且来源可查

- **WHEN** 重新生成并安装包含该 pack 的环境，读取 `/api/dashboards`
- **THEN** 看板可打开，内容来自 spec；每条记录带 `specDigest` 与 `source`（pack/builtin/ops）

#### Scenario: 手写实现退场

- **WHEN** 运行看板判据（E14 及后继）
- **THEN** 含业务逻辑的手写 `index.html` 计数为 0；仅存 preview，且内嵌副本与磁盘 digest 一致

#### Scenario: 卸载即消失

- **WHEN** 卸载一个带 spec 看板的 pack
- **THEN** 该看板入口返回 404，宿主核心代码 `git status` 为空

### Requirement: 读面诚实

读面 SHALL 返回 `{ data, sources[], sampledAt, reason? }`；前端 MUST 区分错误态与空态，MUST NOT 把失败渲染为 0。

#### Scenario: 上游失败显示错误态

- **WHEN** 上游返回 5xx 或超时
- **THEN** 显示 `ErrorState` 与 reason；KPI 不出现 0 值，也不显示成空账

#### Scenario: 无数据显示空态

- **WHEN** 上游正常但无数据
- **THEN** 显示 `EmptyState` 并注明 reason；文案与视觉上可与错误态区分

#### Scenario: 数字可溯源

- **WHEN** 查看任一读面数字
- **THEN** 可展开看到 `sources` 与 `sampledAt`，与响应字段一致
