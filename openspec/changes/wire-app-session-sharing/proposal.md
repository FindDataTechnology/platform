# Proposal: wire-app-session-sharing

## Why

`mobile-app` spec 说会话历史（含分享）「SHALL behave with mini-program parity」，而小程序的历史行有每行 ↗ 分享（`miniapp/src/components/HistoryDrawer.tsx` 调用 `createShare`）。但对着 app 核：

- **app 根本没有创建分享的能力**：`grep createShare/shareToken app/src` = 0。`app/src/app/share.tsx` 只是**读**一个 token（打开别人的分享），不创建。
- web 与小程序都能创建：`web/src/components/ChatSessionMenu.tsx:159` `createShare(sessionId)`、`miniapp/src/pages/chat/index.tsx:343` `createShare(id)`，且 `@platform/core` 的 `share-api` 导出了 `createShare`/`listShares`/`revokeShare`。
- app 的历史抽屉 `HistoryDrawer` 行只有 `onSwitch`（切换会话），**无分享 / 撤销**动作。

结果：app 用户看不到「分享这个会话」的入口，也管不了已有分享——与 spec 承诺的 parity 不符，CI 绿（无测试断言分享）。

## What Changes

- app 历史抽屉每行提供分享动作（↗ 或等价）：调 `createShare(sessionId)` 生成分享链接/卡片（与 web/小程序同端点）。
- app 提供已有分享的可见与管理（`listShares` 列出、`revokeShare` 撤销），至少一个最小面（设置或历史抽屉的折叠组）。
- 全部走 `@platform/core` 的 `share-api`，不新开取数路径。
- 补测试：分享创建调对端点、撤销后列表移除；负例：离线/失败如实报错不假成功。

## Capabilities

### Modified Capabilities

- `mobile-app`: 会话历史分享从「parity 要求但 app 无实现」变为「app 可创建/管理分享，与 web/小程序同端点」。

## Impact

- `app/src/components/HistoryDrawer.tsx`：行内分享动作；或新增一个分享管理面。
- 复用 `@platform/core` `share-api`（`createShare`/`listShares`/`revokeShare`），无新依赖。
- `app/test/`：分享动作测试。
- 与既有 `share.tsx`（读 token）互补，不冲突。
