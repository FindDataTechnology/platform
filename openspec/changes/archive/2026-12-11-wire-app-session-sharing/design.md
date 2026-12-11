# Design

## Context

- `@platform/core` `share-api.ts`：`createShare(sessionId) → {token,url}`、`listShares() → ShareInfo[]`、`revokeShare(token)`、`getSharedSession`（app `share.tsx` 已在用后者读）。
- miniapp `chat/index.tsx:343` `createShare(id)`（分享当前会话）+ `HistoryDrawer` 撤销分享；web `ChatSessionMenu.tsx` 有 create/list/revoke。
- app `HistoryDrawer`：只有 `onSwitch`/`onNewSession`；`share.tsx` 只读 token。

## Goals / Non-Goals

**Goals:**
- app 能分享当前会话（历史行动作）。
- app 能列出并撤销已有分享。
- 全部走 core `share-api`。

**Non-Goals:**
- 不改 web/miniapp 的分享（它们已实现）。
- 不做 RN 特有的「系统分享面板」（那要额外原生依赖）；首版给「复制分享链接 + 展示分享卡片」即可，与小程序「转发卡片」等价到可复制链接。

## Decisions

### D1. 分享动作放历史抽屉行（长按/行尾 ↗）

`HistoryDrawer` 行尾加一个 ↗ 按钮（与 miniapp 一致）：点按 → `createShare(item.id)` → 成功后把链接复制到剪贴板 + toast（小程序是「转发卡片」，RN 端用「复制链接」等价替代；若要系统分享面板，用 `expo-clipboard` + `Share` API 的组合，可作为后续）。不新建独立页。

**备选**：新增分享管理页。否决——app 已有 `share.tsx` 读面，创建管理放历史抽屉最省。

### D2. 分享管理面：设置页或历史抽屉折叠组

`listShares()` → 列出活跃分享（标题 + 撤销按钮）；`revokeShare(token)` 撤销。放历史抽屉的一个折叠组（与 miniapp 的「活跃分享」组同构）或设置页一节。首版选历史抽屉折叠组（贴近小程序）。

### D3. 失败如实

`createShare`/`revokeShare` 失败：toast 错误、不改本地态（不乐观）。离线保留旧列表。

## Risks / Trade-offs

- **RN 无「转发卡片」**：微信的转发卡片是平台特有；RN 端「复制链接」是最接近的等价，spec 只要求「create a share and give the user the link/card」，复制链接满足。
- **撤销误触**：撤销加二次确认（小程序 `showModal` 确认）。
- **token 泄露**：分享链接本就是公开读的 token，复制到剪贴板是预期行为；不额外落日志。
