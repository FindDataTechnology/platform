# Proposal

## Why

移动端/小程序的会话续期与切换缺陷，违反 `mobile-app` spec：

1. **App 令牌过期后无法自动恢复。** spec:29「会话中其他鉴权失败 SHALL 先做一次 silent re-exchange 再报错」、spec:78「重连发现 token 过期 SHALL 先 silent re-exchange」。实际 `app/src/lib/session.ts:105` 只在 `start()` 调 `refreshOnce()`；`onForeground()`（`:166-172`）与 `reconnectNow()`（`:156-162`）在 client 已存在时直接重连、不刷新 token；`app/src/lib/platform.ts:31-39` 的 transport 是裸 `fetch`、无 401 处理（小程序 `taro-http.ts` 有「401→refresh→重试一次」）。设备 token TTL 12h → 过夜/长后台回前台用过期 token 重连必被拒，REST 401 后下拉刷新永不恢复，直到杀进程。**高**（移动端最常见场景整端失联）。
2. **小程序历史抽屉改服务器地址只重连、不重置身份。** `miniapp/src/components/HistoryDrawer.tsx:168-171` `setBaseUrl(next)` 后直接 `runtime.reconnectNow()`；`setBaseUrl` 不清 token，`reconnectNow` 不重跑 `ensureAuth`。已绑定用户换自建实例后用旧实例 token 打新实例 → WS 401/断开循环。登录页同功能却正确用 `runtime.switchBase()`（清 token、重跑 ensureAuth）。**高**（换自建实例是自足路径核心操作）。

## What Changes

- **App 续期**：`onForeground()`/`reconnectNow()` 在 client 已存在时先 `await refresher.refreshOnce()` 再重连；`platform.ts` 的 transport 增加「401 → 一次 `refreshOnce()` → 重发一次」，与小程序同款。
- **小程序切换**：`HistoryDrawer` 的 `saveServer` 在地址变化时用 `void runtime.switchBase()`（可顺手清 token），仅地址未变才 `reconnectNow()`；与登录页对齐。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `mobile-app` 的 silent re-exchange 与切换要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `app/src/lib/session.ts`、`app/src/lib/platform.ts`、`miniapp/src/components/HistoryDrawer.tsx`。
- 影响人群：App 用户（过夜/长后台）、小程序已绑定用户（换实例）。

**Non-goals**：不改登录/配对协议；不改 WS 鉴权服务端。
