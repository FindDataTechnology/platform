# Tasks

## 1. App 静默续期

- [ ] 1.1 `app/src/lib/session.ts` 的 `onForeground()` 与 `reconnectNow()`：client 已存在时先 `await refresher.refreshOnce()`（成功才继续）再重连；失败则按既有错误上报。验证：模拟 token 过期回前台，WS 用新 token 重连成功。
- [ ] 1.2 `app/src/lib/platform.ts` 的 transport：捕获 401 → `await refresher.refreshOnce()` → 重发一次；仍 401 才报错。与小程 `taro-http.ts` 同款。验证：待办/资源库首次 401 后自动恢复。
- [ ] 1.3 定一条续期边界（如 refreshOnce 并发单飞），避免多处同时刷新。

## 2. 小程序切换身份

- [ ] 2.1 `miniapp/src/components/HistoryDrawer.tsx:168-171`：地址变化时 `void runtime.switchBase()`；地址未变才 `runtime.reconnectNow()`。验证：已绑定用户改地址后重新 ensureAuth 并连上新实例，无 401 循环。
- [ ] 2.2 与登录页 `switchBase` 行为一致（清 token/authFailed、重跑探测）。

## 3. 验收

- [ ] 3.1 单测/逻辑测：过期 token 下 `reconnectNow` 先刷新；transport 401 只重试一次；抽屉改址走 switchBase。
- [ ] 3.2 真机：App 后台过夜回前台恢复在线；小程序换实例地址后连接成功。附证据。
