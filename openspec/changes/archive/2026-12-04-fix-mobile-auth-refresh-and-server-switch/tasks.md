# Tasks

## 1. App 静默续期

- [x] 1.1 `app/src/lib/session.ts` 的 `onForeground()` 与 `reconnectNow()`：client 已存在时先 `await refresher.refreshOnce()`（成功才继续）再重连；失败则按既有错误上报。验证：模拟 token 过期回前台，WS 用新 token 重连成功。
  - 证据：两处均改走 `refreshThenReconnect(refresher.refreshOnce, client.reconnectNow)`（`token-refresh.ts` 新增，只有 `ok` 才重连；rebind/失败不重连，`onRebind` 已路由 `/pair`）。`send()` 的断线重连路径同样受益。单测：`reconnect: mints a token first…` / `a failed non-rebind refresh does NOT redial` / `a rebind refresh does NOT redial`。
- [x] 1.2 `app/src/lib/platform.ts` 的 transport：捕获 401 → `await refresher.refreshOnce()` → 重发一次；仍 401 才报错。与小程 `taro-http.ts` 同款。验证：待办/资源库首次 401 后自动恢复。
  - 证据：新增 `app/src/lib/auth-retry.ts::retryOnceAfter401`（401→一次 refresh→原请求重放一次）；`wireCore` 增加可选 `refresh`，`session.start()` 与资源库 `resources.tsx` 均传入 `refresher.refreshOnce`。**复审修复**：core 在调 transport 前已把 `config.headers()` 快照进 `init.headers`，重放不能复用它；transport 每次 send 现算 `authProvider()` 头（`platform.ts` send 闭包），小程 `taro-http.ts` 同改为每次 `freshAuthHeaders(init?.headers, authHeaders())`（`miniapp/src/lib/request-headers.ts`）。资源库 `authProvider` 逐请求读 store。单测 `http: 401 → one refresh → the replay carries the NEW token, not the frozen one` 断言第二次 send 的 Authorization == 刷新后的新 token；小程 `request-headers.test.mjs` 覆盖替换/丢弃旧头。
- [x] 1.3 定一条续期边界（如 refreshOnce 并发单飞），避免多处同时刷新。
  - 证据：既有 `createTokenRefresher` 已是单飞（`inFlight`）；单测 `concurrent callers share ONE exchange` 与 `after settling, a NEW refresh runs again` 覆盖。

## 2. 小程序切换身份

- [x] 2.1 `miniapp/src/components/HistoryDrawer.tsx:168-171`：地址变化时 `void runtime.switchBase()`；地址未变才 `runtime.reconnectNow()`。验证：已绑定用户改地址后重新 ensureAuth 并连上新实例，无 401 循环。
  - 证据：`saveServer` 用 `serverChange(next, baseUrl())` 判定；`switch` 时 `setBaseUrl` + **`clearToken()` + `recordEmail("")`** + `void runtime.switchBase()`，`reconnect` 时仅 `runtime.reconnectNow()`。**复审修复**：`switchBase` 本身只 close+reboot、不清 token；现与 chat 页兄弟切换（`pages/chat/index.tsx:363/383`）对齐，先清 token 与账号邮箱。判定逻辑抽到 `miniapp/src/lib/server-switch.ts`（返回 `clearIdentity`）并由 `server-switch.test.mjs` 覆盖（changed→switch+clear / unchanged→reconnect）。
- [x] 2.2 与登录页 `switchBase` 行为一致（清 token/authFailed、重跑探测）。
  - 证据：`switchBase()`（`miniapp/src/lib/runtime.ts:184`）final-close client、清 boot/auth 状态、`boot()` 重跑 auth probe；抽屉现在走同一入口，并按 chat 页兄弟切换补 `clearToken()+recordEmail("")`（`switchBase` 不清身份）。

## 3. 验收

- [x] 3.1 单测/逻辑测：过期 token 下 `reconnectNow` 先刷新；transport 401 只重试一次且重放用新 token；抽屉改址走 switchBase+清身份。
  - 证据：`cd app && node --test test/session.test.mjs` → 11 pass / 0 fail（含 3 条 reconnect + 4 条 http，其中 401 用例断言重放头 == 新 token）；`cd miniapp && node --test src/lib/server-switch.test.mjs src/lib/request-headers.test.mjs` → 5 pass / 0 fail。
- [~] 3.2 真机：App 后台过夜回前台恢复在线；小程序换实例地址后连接成功。附证据。
  - 本轮不做：本机 8GB 禁止本地 build/Expo 打包，无真机/模拟器可跑；逻辑面已由 3.1 单测覆盖，真机验收需在有设备的环境补跑。
