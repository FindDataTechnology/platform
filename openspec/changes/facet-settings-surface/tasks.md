# Tasks

## 1. 壳与路由

- [x] 1.1 `facet/web/src/App.tsx` 增加 `settings` 视图 + 子 hash 解析（`#/settings/<pane>`），账号菜单加「设置」入口；匿名时 identity-gated pane 渲染登录引导 — 验证：三子路由直达可开、匿名不闪已登录态
- [x] 1.2 五语键集（settings 命名空间）落盘 — 验证：`node scripts/check-locales.js` 通过（rc=0，7 bundles OK）

## 2. 配对 pane

- [x] 2.1 `SettingsPairingPane`：消费 `GET /api/mp/bindcode` + `POST /api/app/pair`，二维码 + 倒计时 + 刷新 + 三态 — 验证：过期显示过期态带刷新，不冻旧码（`accept: application/json` 才拿到 JSON 分支）
- [x] 2.2 `facet/pairing.js` 裸 HTML 页改为跳转 `/#/settings/pairing`（保留地址可达）— 验证：旧 QR 链接仍解析、兑换同端点（mint 池/JSON 分支未动，页内先显示本次码再 meta+JS 跳转）
- [ ] 2.3 真机验收：浏览器真身份取码 → 壹座 FacetMarketConnectPanel 配对成功 — 验证：壹座侧连接卡显示已连接（待上线环境）

## 3. Provider pane（浏览器本地 BYOK）

- [x] 3.1 共享校验纯函数（wgk- 拒收、首存要求 baseUrl+apiKey、部分合并）+ 双调用点 fixture 测试 — 验证：pane 与 CLI 两条路径对同一 fixture 结论一致（`facet/web/src/lib/localProvider.test.mjs`，7/7 通过；校验复用 session 客户端 `normalizeByokProvider`，后者与 `facet/session-routes.js` 同规则）
- [x] 3.2 `SettingsProviderPane`：localStorage 读写、掩码回显、未配置态指向 CLI 等价命令、明示「浏览器本地/不与 CLI 同步」— 验证：保存后仅在该浏览器起会话时随请求送达，facet API 无服务端存储
- [x] 3.3 托管会话接线：pane 存的凭证注入 `POST /api/session` 的 `provider` 字段 — 验证：带凭证起会话成功一轮，不带时收到结构化 NO_PROVIDER（`ConversationWindow` open 时从 localStorage 预填 provider）

## 4. 偏好 pane

- [x] 4.1 harness.json 偏好卡从 `FleetsView.tsx` 挪入 `SettingsPrefsPane`（同一 `GET/POST /api/harness-prefs`），FleetsView 改深链 — 验证：双向一致（设置面改 ↔ `facet harness` 读）
- [x] 4.2 偏好保存不再吞掉 UI 未展示的 limits 键（`perHarnessPerHour`/`perPack`，`harnessLimitFor` 读取它们；服务端按 `{...cfg, ...value}` 整块替换 limits，旧 body 只重建 total/perHarness 会静默删除它们）— 验证：`node --test facet/web/src/lib/harnessPrefs.test.mjs` 5/5 通过；同一测试对旧构造（只重建两键）3 红，负例成立

## 5. 收口

- [ ] 5.1 DESIGN.md §8 容器律（split 内容型）+ §4 三态自查 — 验证：窄屏无横向滚动、骨架同形（结构已按 split+Rail/Measure 与 SkeletonList/EmptyState/ErrorState 落地；浏览器窄屏证据待补）。本轮补：PrefsPane 原先无加载态——GET 回来前就渲染可保存空表单，早存会把 priority/models/limits 空值 POST 覆写掉 harness.json 实值（`facet/board-dispatch.js:588` POST 的 body 恒带四字段）；已加 `!prefs` 门：错误态 ErrorState+重试、否则 SkeletonList(2)，biome/design-lint rc=0。另补：ProviderPane 在 whoami 探针未回（`user === undefined`）时把 undefined 折成 false，已登录者会先看到「登录后才能保存」并禁用保存——违背 spec「no pane SHALL claim configured/connected status before identity is known」；已改为 `signedIn: boolean | undefined` + 探针期 SkeletonList(3)，与 pairing/prefs 同门槛。浏览器窄屏证据仍待补，故不勾
- [x] 5.2 `openspec validate facet-settings-surface --strict` — 验证：通过
- [ ] 5.3 CI 全绿（facet web build + check-locales + 相关单测）— 验证：公开仓 CI run 绿（本地仅跑受影响的单文件）
- [x] 5.4 壹座侧断链核查：`FacetMarketConnectPanel` 注释所指 settings page 已存在 — 验证：注释与实现一致（注释「bind code minted on the facet market's settings page」现由 `#/settings/pairing` 兑现；该面板本身不改）
