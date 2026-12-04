# Proposal

## Why

壹座的取数面反复出现同一类缺陷：**「读不到」被当成「读到零」**——恒绿、假空、假未接、假无异常。本会话在多条 change 里各自修了它的一个表现：

- 市场：`/api/config` 首帧超时 → `packMarketplace:false` → 渲染「本部署未接市场」（实际是网络慢，`/api/packs` 有 50 包）。→ [[distinguish-market-transient-from-unconnected]]
- 万星目录：registry 不可读 → `/api/wanxing/v1/agents` 回 `200 {"agents":[]}`，控制台却显示在役。→ 在途 `degrade-wanxing-catalog-honestly`
- 舰队总览：`/api/fleets/overview` 只返 50/82 支却无 `truncated` → 「异常」少算。→ [[fix-fleets-overview-truncation-and-count-form]]
- 待办：侧栏/页签/面板三个「等你」各不相同。→ [[fix-inbox-count-and-time-consistency]]

根因是**共用的**：工作台的取数状态原语（`web/src/components/ui/states-kit.tsx` + `openspec/specs/web-operate-states`）只建模**三态**——`Skeleton`（加载）/ `EmptyState`（空，有下一步）/ `ErrorState`（错误，可重试）——**没有「不可得/降级」这一态**。于是每个面各自手搓 `SourceError`/`stale-notice`/「共 0 个」/「未接市场」，措辞与语义各判各的，且「不可得」被默认塞进 `EmptyState`（读成「空」）或 `ErrorState`（读成「错」），二者都会误导：

- 塞进「空」→ 用户以为「确实没有」（假零）。
- 塞进「错」→ 用户以为「系统坏了」（假故障），而其实是某个源暂不可读、其余面正常。

量化：`zh-CN/common.json` 里「不可用/无法读取/读取失败/暂不可得」类文案有 **30+ 种各异写法**；`TeamsOverviewBoard` 自建 `SourceError`、万星 `CatalogView` 自建 stale-notice、舰队自建 `abnormalUnknown`——同类语义三种组件。

## What Changes

在 `web-operate-states` 能力内、以 `StatesKit` 为承载，**补第四态并统一其语义与呈现**：

1. **新增共用原语 `UnavailableState`（不可得/降级态）**：与 `Skeleton/EmptyState/ErrorState` 同家、同 props 形状（`title / hint / reason? / retry? / asOf? / staleContent?`）。语义三分明确：
   - `Empty`：源可读、确实为空 → 给下一步。
   - `Error`：源出错、无数据可示 → 命名问题 + 重试。
   - `Unavailable`（新）：**源不可读，但不得据此断言空/零/未接**；可带 last-good 的 `asOf` 与「陈旧内容仍显示」的 `staleContent` 槽；MUST NOT 渲染成 `0`/`空`/「未配置」。
2. **统一措辞**：为四态各定一组 locale 键（`state.loading/empty/error/unavailable.*`，五语齐全），各面不得再自造「不可用/无法读取/共0个/未接市场」等平行文案，复用统一键（差异只在具体原因串）。
3. **一致性门（design-lint 扩展）**：新增一条规则族——`web/src/pages/**`、`web/src/components/**` 中「不可得」语义 MUST 经 `UnavailableState`（或 `StatesKit`）表达；检测 `err ? <span>共 0 个</span>`、`unreachable → '未接…'`、自建 `SourceError`-like 平行组件等模式，纳入 `scripts/design-lint.mjs` 的基线棘轮（沿用既有 per-file baseline，新债阻断、存量逐批清零）。
4. **迁移既有平行实现**：把已识别的自建 stale/unavailable 呈现（`TeamsOverviewBoard.SourceError`、`CatalogView` stale-notice 与 `catalog-total`、舰队 `abnormalUnknown`、市场 `unavailableTitle` 等）迁到 `UnavailableState`，作为基线收紧的一部分。

## Impact

- 能力：`web-operate-states`（三态 → 四态）、`StatesKit`、`design-lint`。
- 文件：`web/src/components/ui/states-kit.tsx`（加 `UnavailableState`）、`web/src/locales/*/common.json`（四态统一键，五语）、`scripts/design-lint.mjs` + `scripts/design-lint-baseline.json`（新规则族 + 基线）、上述各面的迁移改点。
- 真源：不改任何后端；纯前端状态语义与呈现统一。`asOf`/`staleContent` 由各面按现有数据填（如 `sampledAt`、last-good 快照）。
- 风险：中——触及多面渲染与一条 lint 门。要回归：三态既有行为不变；新态只用于「不可得」；lint 基线收紧不误伤已合规面；五语键齐。
- 负例自证（关键）：构造「源不可读」→ 面渲染 `UnavailableState`（含「不是空/未接」的明确措辞），**不**出现 `0`、`暂无`、「未接市场」；构造「源可读但空」→ 渲染 `EmptyState` 而非 `Unavailable`；两者在 UI 与 lint 上都可区分。
- 与已立项各条的关系：那几条是**逐面修 bug**；本条是**收口共性**，让同类不再复发（后续各面的 bug 修复可直接复用 `UnavailableState`）。不替代、不阻塞它们。

## Non-goals

- 不改任何接口契约（后端「不可读」如何编码，各域自己定；本条只统一**前端呈现语义**）。
- 不做一次性全量迁移：基线棘轮逐步清零，先落原语 + 键 + 规则，再分批迁各面。
