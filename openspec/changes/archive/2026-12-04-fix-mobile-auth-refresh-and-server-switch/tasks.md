# Tasks

## 1. App 静默续期

- [x] 1.1 `app/src/lib/session.ts` 的 `onForeground()` 与 `reconnectNow()`：client 已存在时先 `await refresher.refreshOnce()`（成功才继续）再重连；失败则按既有错误上报。验证：模拟 token 过期回前台，WS 用新 token 重连成功。
  - 证据：两处均改走 `refreshThenReconnect(refresher.refreshOnce, client.reconnectNow)`（`token-refresh.ts` 新增，只有 `ok` 才重连；rebind/失败不重连，`onRebind` 已路由 `/pair`）。`send()` 的断线重连路径同样受益。单测：`reconnect: mints a token first…` / `a failed non-rebind refresh does NOT redial` / `a rebind refresh does NOT redial`。
- [x] 1.2 `app/src/lib/platform.ts` 的 transport：捕获 401 → `await refresher.refreshOnce()` → 重发一次；仍 401 才报错。与小程 `taro-http.ts` 同款。验证：待办/资源库首次 401 后自动恢复。
  - 证据：新增 `app/src/lib/auth-retry.ts::retryOnceAfter401`（401→一次 refresh→原请求重放一次）；`wireCore` 增加可选 `refresh`，`session.start()` 与资源库 `resources.tsx` 均传入 `refresher.refreshOnce`。资源库 `authProvider` 改为逐请求读 store，确保重试用的是新 token。单测：`http: 401 → one refresh → the request replays exactly once` / `a failed refresh leaves the 401 surfaced` / `a second 401 is NOT retried again`。
- [x] 1.3 定一条续期边界（如 refreshOnce 并发单飞），避免多处同时刷新。
  - 证据：既有 `createTokenRefresher` 已是单飞（`inFlight`）；单测 `concurrent callers share ONE exchange` 与 `after settling, a NEW refresh runs again` 覆盖。

## 2. 小程序切换身份

- [x] 2.1 `miniapp/src/components/HistoryDrawer.tsx:168-171`：地址变化时 `void runtime.switchBase()`；地址未变才 `runtime.reconnectNow()`。验证：已绑定用户改地址后重新 ensureAuth 并连上新实例，无 401 循环。
  - 证据：`saveServer` 用 `serverChangeAction(next, baseUrl())` 判定；`switch` 时 `setBaseUrl` + `void runtime.switchBase()`，`reconnect` 时仅 `runtime.reconnectNow()`。判定逻辑抽到 `miniapp/src/lib/server-switch.ts` 并由 `server-switch.test.mjs` 覆盖（changed→switch / unchanged→reconnect）。
- [x] 2.2 与登录页 `switchBase` 行为一致（清 token/authFailed、重跑探测）。
  - 证据：`switchBase()`（`miniapp/src/lib/runtime.ts:184`）final-close client、清 boot/auth 状态、`boot()` 重跑 auth probe；抽屉现在走同一入口，与登录页 `pages/login/index.tsx:163` 的 changed→`switchBase` 语义一致。

## 3. 验收

- [x] 3.1 单测/逻辑测：过期 token 下 `reconnectNow` 先刷新；transport 401 只重试一次；抽屉改址走 switchBase。
  - 证据：`cd app && node --test test/session.test.mjs` → 11 pass / 0 fail（含 3 条 reconnect + 4 条 http）；`cd miniapp && node --test src/lib/server-switch.test.mjs` → 2 pass / 0 fail。
- [~] 3.2 真机：App 后台过夜回前台恢复在线；小程序换实例地址后连接成功。附证据。
  - 本轮不做：本机 8GB 禁止本地 build/Expo 打包，无真机/模拟器可跑；逻辑面已由 3.1 单测覆盖，真机验收需在有设备的环境补跑。
