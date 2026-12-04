# Proposal

## Why

一次「慢」就被渲染成永久性「这份部署没接市场」，且不会自愈——用户从此在整个会话里看到错误的空市场。

真机取证（2026-12-04，ego-browser 同一页面 load）：

- `/settings/packs` 首次渲染出现
  `本部署未启用智能体市场` + `这份部署没有接市场；已装的智能体仍在「我的」里…`（`market.agents.unavailableTitle/Body`）。但同页 `packMarketplace===false` 的判据来自 `/api/config`，而现场 `fetch('/api/config')` 明确返回 **`packMarketplace:true`**。
- `performance.getEntriesByType('resource')` 记录到 `/api/config` 的两次加载：`{d:1501, s:0}`（被 abort，`s:0`=未完成）与 `{d:909, s:200}`。**1501ms 正好是 `loadAppConfig` 的超时**（`web/src/lib/app-config-store.ts:93` `timeoutMs = 1500` + `AbortSignal.timeout`）。
- 根因链：
  1. `main.tsx:29` 在**首帧前** `await loadAppConfig()`，超时 1500ms；超时/失败时 `loadAppConfig` **吞掉错误**、保留默认值，默认里 `packMarketplace:false`（`app-config-store.ts:73`）。
  2. 该结果被 `emit()` 进全局 store 并 `useAppConfig` 消费；**没有任何重取机制**——`loadAppConfig` 只在 `main.tsx` 启动时、`WorkbenchPanel`/`BrandingSection` 的显式动作里被调，正常的页面生命周期从不重试失败的那一次。
  3. 于是「首帧那次 fetch 超时」→ 进程剩余生命里 `packMarketplace` 恒为 false → 市场面判定「未接市场」。`AgentMarketPage.tsx:177` `active==="agents" && packMarketplace===false → EmptyState(unavailableTitle)` 就是这个死结。

冷启动 pod、换版窗口、或任何让 `/api/config` 首帧 >1.5s 的情形都会踩中。这是**开局态持久化**缺陷：一个瞬时超时被当成终态写进内存，且与其它读面的真实值（`/api/config` 返回 true）矛盾。

## What Changes

把「未接市场（终态）」与「此刻拉不到配置（暂态）」拆成两种独立状态：

1. **配置读取区分「失败/超时」与「成功」**：`AppConfig.packMarketplace` 之外补一个 `configLoaded: boolean`（或 `packMarketplace: boolean | null`，`null`=未知）。超时/失败 = `null`/`configLoaded=false`，**不得**落在「false=未接市场」上。
2. **未知态渲染「重试」而不是「未接市场」**：`AgentMarketPage`（及任何消费 `packMarketplace` 的面）在 `null` 时渲染「正在读取市场配置…／没能读到市场配置，重试」+ 重试按钮（调 `loadAppConfig(0)` 无超时重取），仅在**确认 false** 时才说「本部署未接市场」。
3. **失败后有重取**：`loadAppConfig` 失败时挂一次延迟重试（或由消费面在 `configLoaded===false` 时触发一次重取），保证慢启动后市场面能自愈，不必刷新整页。
4. **判据诚实**：`unavailableTitle` 文案只在真实 `packMarketplace===false` 出现；`socket hang up` / `502` 这类实现细节不得作为面向用户的结论（另见「错误文案不外露实现细节」的通用纪律）。

## Impact

- 能力：`web` 配置 store、`AgentMarketPage`（智能体市场）、任何读 `packMarketplace` 的取景面。
- 文件：`web/src/lib/app-config-store.ts`（状态三元化 + 失败重取）、`web/src/hooks/useAppConfig.ts`、`web/src/pages/AgentMarketPage.tsx`（未知态渲染重试）、相关 locale（新增「读取中/重试」键，全语种）。
- 风险：低——纯读面状态语义。要回归：`/api/config` 首次超时 → 市场面显示「重试」而非「未接市场」；点重试或稍候 → 一旦拿到 true 即恢复市场；真正 `packMarketplace:false` 的部署仍显示「未接市场」。
- 负例自证：故意让 `/api/config` 首帧慢于 1.5s（devtools 限速或服务端延迟）→ 断言不出现「本部署未启用智能体市场」，而出现可重试态；恢复后市场出现。
