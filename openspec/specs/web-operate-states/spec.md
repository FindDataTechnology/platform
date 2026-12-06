# web-operate-states Specification

## Purpose
壹座 web 工作台（浏览器与桌面同一代码）的跨页操作状态与反馈契约：任何取数面的三态覆盖、破坏性操作的主题化确认、异步成败的统一反馈通道、键盘与 aria 底线，以及 design-lint 棘轮门的终态全量阻断。批①②已供给原语与门；本能力约束全部页面接线到位后的系统行为。

## Requirements

### Requirement: 取数面三态覆盖

任何依赖网络取数的页面与懒载抽屉 SHALL 渲染三态：加载期同形骨架（MUST NOT 呈现空白或 `fallback={null}` 式隐形）、空态必给说明与下一步（动作或指引，裸「无数据」文本为违规）、错误态命名问题并给重试动作。三态由 StatesKit 原语承载；既有缓存命中面（listCache 种子渲染）在后台再验证失败时 MUST 保留既有内容并仅呈现错误消息，不得清屏。

#### Scenario: 懒载抽屉不再隐形

- WHEN 任一懒载抽屉（Suspense 包裹）处于加载期
- THEN 抽屉容器呈现同形骨架占位，用户可见「正在装载」

#### Scenario: 缓存命中面后台失败不清屏

- WHEN 已有缓存数据的列表在后台 revalidate 失败
- THEN 既有内容保留，错误以消息呈现；页面不回退到空白

### Requirement: 破坏性操作主题化确认

一切删除/解散/归档/解绑/移除类操作 SHALL 经 ConfirmDialog（危险操作用 danger 变体，焦点落取消侧，Esc 等同取消）；需要人类输入（原因/标题/路径等）的阻塞式操作 SHALL 经主题化输入对话框（复用 `ui/dialog` 的焦点陷阱、Esc、aria，焦点落输入框），不得用原生 prompt；浏览器原生 `confirm()`/`window.confirm` 与 `prompt()`/`window.prompt` MUST 全量清零，`scripts/design-lint.mjs` 的 native-confirm 规则 SHALL 覆盖 confirm 与 prompt 两种原生对话框，并对 `pages/**` 与 `components/**` 全量阻断（基线清零，新债无处生）。

#### Scenario: 全量阻断生效

- WHEN 任一页面/组件新增裸 confirm 调用并跑单测链
- THEN design-lint 判红，指出文件与规则

#### Scenario: 原生输入对话框全量阻断

- WHEN 任一页面/组件新增 `window.prompt(` 调用并跑单测链
- THEN design-lint 判红，指出文件与规则

#### Scenario: 确认对话框语义统一

- WHEN 用户触发任一破坏性操作
- THEN 弹出 ConfirmDialog，取消按钮获得初始焦点；确认文案说明后果（沿用既有 i18n confirm 串）

#### Scenario: 输入对话框语义统一

- WHEN 用户触发需要输入原因/标题/路径的操作
- THEN 弹出主题化输入对话框，取消或 Esc 不提交；焦点落输入框

### Requirement: 异步成败反馈双通道

异步操作的成败反馈 SHALL 走双通道制：操作型结果（保存/删除/发布/解绑等）经 Toast v2（severity 对应成败，error 可手动关闭），页内表单校验与上下文错误走 inline 呈现；两类 MUST NOT 混用于同一反馈点。静默成功（操作成功且无任何回执）为违规。成功提示文案 SHALL 复用既有 i18n 串或随本批新增（五语言齐）。

#### Scenario: 静默成功清零

- WHEN 用户完成一次删除/保存类操作
- THEN 出现 toast 回执（或页内可见的状态翻转）；无任何反馈视为违规

### Requirement: 键盘与 aria 底线

全部页面 SHALL 具备：交互控件可聚焦且焦点环可见（focus-visible ring）、图标类无文字按钮携带 aria-label（i18n 来源）、对话框/抽屉关闭后焦点还原（由 ui/dialog 契约统一供给）。全局键盘加速器 SHALL 提供最小集：跨面跳转（g 前缀导航）与设置直达（既有 Ctrl+, 保留）。SettingsDialog 自建的重复焦点陷阱 SHALL 删除并复用 ui/dialog 的实现。

#### Scenario: 图标按钮可名

- WHEN 屏读器遍历任一页面的图标按钮
- THEN 每个图标按钮可读出其动作名（aria-label 来自 locale）

#### Scenario: 跨面跳转加速器

- WHEN 用户在任意面按下 g 随后面 slug 首字母（如 g c → chat）
- THEN 焦点跳转至对应面导航项并激活，无需鼠标

### Requirement: 取数面 SHALL 全站经 StatesKit 呈现三态

所有取数工作面在加载、无数据、出错时 SHALL 经 `StatesKit`（Skeleton/SkeletonList/EmptyState/ErrorState）呈现同形骨架、带下一步的解释性空态、可重试错误态；MUST NOT 以裸「加载中…」灰字、裸「暂无」或空白占位呈现。

#### Scenario: 加载同形

- **WHEN** 某取数面正在加载
- **THEN** 渲染与真实内容同形的 Skeleton，而非一行「加载中…」

#### Scenario: 空态给出路

- **WHEN** 某取数面数据为空
- **THEN** 呈现原因与可执行下一步，而非裸「暂无」

### Requirement: 懒载 SHALL NOT 使用 fallback={null}

懒载组件/抽屉的 `Suspense` 回退 SHALL 呈现同形 Skeleton，MUST NOT 为 `null` 造成加载期留白。

#### Scenario: 懒抽屉不留白

- **WHEN** 舰队页懒载抽屉打开且其 chunk 仍在加载
- **THEN** 呈现同形 Skeleton 占位，而非空白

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
