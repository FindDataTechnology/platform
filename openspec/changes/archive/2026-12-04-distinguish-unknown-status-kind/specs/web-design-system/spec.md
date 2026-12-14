## MODIFIED Requirements

### Requirement: StatesKit 三态语义

StatesKit SHALL 提供 Skeleton、EmptyState、ErrorState、**UnavailableState** 四件：Skeleton 的占位块 MUST 可与消费组件同形配置（治加载隐形）；EmptyState MUST 承载「下一步」动作槽（可为空但默认给引导文案）；ErrorState MUST 携带错误说明与重试动作槽；**UnavailableState MUST 表达「源不可得，非空非未接」，携带可选 `asOf` 与 `staleContent`（last-good）槽，并 MUST NOT 渲染为数值 0/「暂无」/「未连接」**。四件均按零硬编码文案律接收 props。

#### Scenario: 加载不再隐形

- WHEN 懒载抽屉或取数列表处于 pending
- THEN 渲染同形 Skeleton 而非空白或 null

#### Scenario: 空态给出路

- WHEN 列表数据为空
- THEN EmptyState 呈现原因说明与可执行下一步（动作或指引），而非裸「无数据」文本

#### Scenario: 不可得态不冒充空

- WHEN 取数源不可读（超时/5xx/未起/快照过期）
- THEN 渲染 UnavailableState 且明示「读不到 ≠ 空/未接」，可带 asOf 与 last-good
- AND MUST NOT 渲染 0、暂无、未连接

### Requirement: 色彩三层纪律 token 供给

主题层 SHALL 向全站暴露三层色彩语义名：灯（`primary`，唯一含义=正在干活/焦点/用户发言/每视图唯一主操作）、状态（`--status-running` / `--status-paused` / `--status-failed` / `--status-waiting` / `--status-unknown` 五个钉扎别名，前四者分别钉扎既有 success/muted-foreground/destructive/warning 色值，`unknown` 从既有中性 token 派生且须配合可辨形态/label）、序列（`--series-1..4`，从灯色同 hue 派生的等差色阶，唯一合法多系列计量色源）。新增或改值的色 SHALL 只经主题层单点声明；页面与组件 MUST 消费语义名，不得直接消费色值字面量。

#### Scenario: 状态钉扎唯一

- WHEN 任一页面渲染 running/paused/failed/waiting/unknown 之一的状态指示
- THEN 其颜色取自对应状态语义名之一，且与 DESIGN.md 词表逐一对应

#### Scenario: 序列色阶只在多系列处启用

- WHEN 一张计量图表面同时显示两个及以上系列的条/线
- THEN 各系列颜色取自 `--series-1..4`；单系列计量 MUST 用灯色

## ADDED Requirements

### Requirement: 状态徽标的「未知」与「中性」MUST 可分

`StatusKind` SHALL 含 `unknown` 与 `neutral` 两种且 MUST NOT 合并：`unknown` = 状态不可得（读不到/快照过期/源未答），`neutral` = 读到且无特别状态。`asStatusKind()` 对无法识别的值、`null`、`undefined` 的兜底 SHALL 为 `unknown`（非 `neutral`）。`StatusPill` MUST 以可区分于 `neutral` 的视觉（带「状态未知」label，色/形态不单表意）渲染 `unknown`；MUST NOT 把未知显式映射为 `neutral` 或自造第六色。

#### Scenario: 未知不等于正常

- WHEN 某条目的状态不可得（源未答/Snapshot 过期）
- THEN 徽标渲染 `unknown`（带「状态未知」label，视觉可区分于 neutral）
- AND 不渲染成 neutral 的普通灰

#### Scenario: 读到正常仍是 neutral

- WHEN 某条目状态读到且无特别状态
- THEN 渲染 `neutral`（非 `unknown`），二者不混
