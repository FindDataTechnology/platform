# Design

## Context

- `app/src/app/(tabs)/resources.tsx`（161 行）：列表 + chart 预览 sheet；file 行 `onPress` 不做事，无动作条。
- `miniapp/src/pages/resources/index.tsx`（470 行）：file 行动作 `预览 / 转发 / 回到会话 / 重命名 / 删除`，`openSession` 用 `runtime.send({type:"switch_session"})` + navigateBack。
- `@platform/core` `resources-api`：`renameResource(id,title)`、`deleteResource(id)`、列表、订阅 `subscribeResources`（miniapp 用它自动刷新）。
- 预览：miniapp `preview(resource)`（`canPreviewFile` 类型门）；app 的 preview sheet 目前只处理 chart。

## Goals / Non-Goals

**Goals:**
- file 行有可用动作：回到会话 / 重命名 / 删除（预览可选，按可预览类型）。
- 动作走 core 既有端点。
- 列表删除/改名后同步（服务端确认才改本地态，失败保留）。

**Non-Goals:**
- 不做「转发」（微信分享是平台特有，RN 端无对应，明确不做，不是遗漏）。
- 不重写资源页布局；在现有卡片下加最小动作面（行内按钮或长按 action sheet）。
- 不改 core 端点语义。

## Decisions

### D1. 动作面用长按 ActionSheet（RN 最小改动）

RN 卡片点按已经用于 chart 预览；给 file 行加动作最省的是 `onLongPress` 弹一个 `ActionSheetIOS`/`Alert` 或简单的自制 Modal 动作表（跨平台一致用自制 Modal）。选自制 Modal（与现有 preview sheet 同形态）：点按 file 行也可直接弹动作表（file 行点按本无动作，正好占用）。动作项：回到来源会话（来源在则启用）、重命名（`Alert.prompt` 或 Modal 输入）、删除（二次确认）。

**备选**：行内按钮条——多占纵向空间、6 个动作挤；长按/点按弹表更省且与移动习惯一致。

### D2. 删除/改名：服务端确认后改本地态

沿用小程序纪律：`deleteResource`/`renameResource` 成功后更新本地列表与总数；失败保留原行 + toast 错误。不乐观删除。

### D3. 回到会话：sessionId 存活判定

复用 miniapp 的判定：`resource.sessionId && sessions.has(sessionId)` 才启用；用 core chat store 的 `switchSession`（RN 端 `runtime.send({type:"switch_session", id})`），跳 tab 到 chat。来源不存在则动作禁用并说明。

## Risks / Trade-offs

- **预览 file**：RN 预览需要文件字节与格式支持；首版可只做「元数据 + 回到会话/改名/删除」，预览留给后续（spec 场景里 file 的必做是 metadata + open action，open 用「回到会话」满足，预览非必需）。
- **ActionSheet 平台差异**：自制 Modal 规避 iOS/Android 差异。
- **删除误触**：二次确认必做。
