## ADDED Requirements

### Requirement: 取数面 SHALL 区分「不可得」与「空」

任一依赖外部/网络源的取数面，在**源不可读**（超时、5xx、依赖服务未起、快照过期）时 SHALL 渲染「不可得/降级」态（经 `StatesKit.UnavailableState`），并 MUST NOT 将其呈现为「空」（`EmptyState`）、计数 `0`、「暂无」、「未配置/未连接」或任何暗示「确实没有」的结论。区分三类：

- **空**：源可读且返回空集 → `EmptyState`，给下一步。
- **错误**：源出错且无 last-good → `ErrorState`，命名问题 + 重试。
- **不可得/降级**：源暂不可读 → `UnavailableState`，明说「读不到，非空非未接」，可带 last-good（`asOf` / `staleContent`）。

#### Scenario: 源不可读不冒充空

- **WHEN** 某取数面的数据源超时/5xx/不可达
- **THEN** 渲染 `UnavailableState`（含「不是空/未接」的明确措辞与重试），而非 `0`、`暂无`、`未接市场`
- **AND** 若存在 last-good，仍显示其内容并标注 `asOf`

#### Scenario: 可读空集才用空态

- **WHEN** 数据源可达且返回空集
- **THEN** 渲染 `EmptyState`（原因 + 下一步），而非不可得态

### Requirement: 四态文案 SHALL 来自统一键

加载/空/错误/不可得四态的界面文案 SHALL 复用统一 locale 键（`state.*`，五语齐全）；具体面 MUST NOT 自造平行的「不可用/无法读取/共 0 个/未接…」类措辞，差异仅通过 reason/具体原因串表达。

#### Scenario: 五语键齐

- **WHEN** 任一四态面在 zh-CN/en/es/fr/ja 下渲染
- **THEN** 文案均来自 `state.*` 键，无裸键、无自造平行串

### Requirement: 一致性由 design-lint 规则族守

`scripts/design-lint.mjs` SHALL 新增「取数面不可得语义须经 StatesKit」规则族，纳入既有 per-file baseline 棘轮：新出现的「源不可读却渲染 0/空/未接/自建 stale 组件」判红（新债阻断），存量按基线逐批收紧清零。

#### Scenario: 新债阻断

- **WHEN** 任一页面/组件新写「err ? '共 0 个'」或自建 SourceError 类平行呈现
- **THEN** design-lint 判红，指出文件与规则

#### Scenario: 基线可收紧

- **WHEN** 某面迁移到 `UnavailableState`
- **THEN** 该文件对应规则计数下降，可 `--update-baseline` 收紧，不回弹
