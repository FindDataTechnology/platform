# Proposal

## Why

小程序登录页「高级：服务器地址 → 保存并重连」在地址变化时只 `setBaseUrl(next)` 后 `runtime.switchBase()`，**未清旧 origin 的 token 与账号邮箱**，与 `HistoryDrawer`、`chat` 页的兄弟切换不一致（`pages/chat/index.tsx:363/383` 均先 `clearToken()+recordEmail("")`）。

后果：已绑定用户把地址改到另一实例后，`runtime.switchBase()` 只 close+reboot（`miniapp/src/lib/runtime.ts:184`），不清身份；随后的 `ensureAuth()` / `installHttp()` 仍从 storage 读旧 token（`authHeaders()`），把**旧实例的凭据发往新实例**，触发 401 或错误身份探测，直到用户手动退出登录。违反 `mobile-app` 的切换语义。

## What Changes

- `miniapp/src/pages/login/index.tsx` 的「保存并重连」：地址变化时先 `clearToken(); recordEmail("");` 再 `switchBase()`；地址未变仍 `reconnectNow()`。
- 复用 `miniapp/src/lib/server-switch.ts` 的判定（`serverChange` 已带 `clearIdentity`），抽出 `applyServerChange` 让两个入口共用同一「清身份」路径并有单测。

## Capabilities

无新增/修改能力。实现既有 `mobile-app` 切换要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `miniapp/src/pages/login/index.tsx`（可能连带 `miniapp/src/components/HistoryDrawer.tsx` 改用 `applyServerChange`，行为不变）。
- 影响人群：小程序已绑定用户通过登录页改服务器地址。

**Non-goals**：不改登录/绑定协议；不动已归档的 `fix-mobile-auth-refresh-and-server-switch`。
