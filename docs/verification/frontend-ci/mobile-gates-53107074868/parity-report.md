# 移动端三端能力对账报告（机器生成）

> 由 `scripts/mobile-parity-gate.mjs` 生成，勿手改。故事：`product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate`。

- 生成时间：2027-01-01T07:30:14.885Z
- 来源 commit：`6151d418c142afa0e2e3c970445cdc200593d698`
- 对账清单：`scripts/mobile-parity-classification.json`（schema `mobile-parity-classification/1`）
- 三端页面清单：web `web/src/App.tsx` · miniapp `miniapp/src/app.config.ts` · app `app/src/app`
- 生产实测证据（r27 两批，随仓可追踪）：`docs/verification/mobile-r27-rollout/`（prod-ff04373 / prod-38eb4f8 的 .md + .json）
- 结论：**PASS** — 未分类 0 项，手机主入口 PASS，控制面 PASS，返回落点 PASS，待办拍板 PASS，机群 PASS，蓝图故事 PASS，离线诚实 PASS，对话不丢话 PASS，术语缺键 PASS，深色模式 PASS，看板可读 PASS，看板分页 PASS，页面态 PASS，问题 0 条，生成候选 0 条

## 手机主入口（三端同一套）

- 规范源：`packages/core/src/lib/mobile-entries.ts`（schema `mobile-entries-parity/1`）· 主入口 4 项
- 结论：**PASS** — 问题 0 条

| slug | web | miniapp 落点 | app 落点 |
|---|---|---|---|
| `chat` | `/chat` | ready `pages/chat/index` | ready `/` |
| `projects` | `/projects` | ready `pages/projects/index` | ready `projects` |
| `machines` | `/machines` | ready `pages/facet-work/index` | ready `facet-work` |
| `inbox` | `/inbox` | ready `pages/inbox/index` | ready `inbox` |

- miniapp：ready 4 / pending 0（`miniapp/src/mobile-entries.ts`）

- app：ready 4 / pending 0（`app/src/lib/mobile-entries.ts`）

## 手机控制面（Tide 轮次 + 能力目录，只读）

- 规范源：`packages/core/src/mobile-control-plane.ts`（schema `mobile-control-plane-parity/2`）
- 时间戳：`packages/core/src/mobile-time.ts` 的 readTimestamp 两种写法都认（ISO 字符串 / epoch 毫秒），真响应样本 `test/fixtures/goal-loops-live-sample.json` 3 条
- 结论：**PASS** — 问题 0 条

| 端 | 页面 | 已注册 | 无写方法 |
|---|---|---|---|
| miniapp | `miniapp/src/pages/control/index.tsx` | 是 | 是 |
| app | `app/src/app/control.tsx` | 是 | 是 |

## 手机返回落点与底栏接线

- 规范源：`packages/core/src/lib/mobile-back.ts`（schema `mobile-back-parity/1`）
- 结论：**PASS** — 问题 0 条
- 返回落点表：miniapp 14 条 · app 10 条（另有 tab 根不画返回）
- 小程序原生 tabBar：`pages/chat/index` → `pages/projects/index` → `pages/facet-work/index` → `pages/inbox/index`

## 手机待办拍板（选项 / 冲突语义 / 只读说明三端一套）

- 规范源：`packages/core/src/inbox-decide.ts`（schema `mobile-inbox-decide-parity/1`）
- 结论：**PASS** — 问题 0 条
- web：已接内核（choice/body/失败语义/只读）
- miniapp：已接内核（choice/body/失败语义/只读）
- app：已接内核（choice/body/失败语义/只读）

## 手机机群状态（节点在线/离线/从未上报 + 心跳）

- 规范源：`packages/core/src/mobile-fleet.ts`（schema `mobile-fleet-parity/1`）
- 结论：**PASS** — 问题 0 条
- 静默阈值：内核 `30 * 60 * 1000` vs 网关 `30 * 60 * 1000`
- miniapp：已接内核（机群格 + 心跳/超时/告警）
- app：已接内核（机群格 + 心跳/超时/告警）

## 手机蓝图故事（产品蓝图故事 status/verdict，只读）

- 规范源：`packages/core/src/mobile-blueprints.ts`（schema `mobile-blueprints-parity/1`）+ 只读面 `server/routes/product-blueprints.js`
- 端点：`GET /api/product-blueprints`（一轮内核 fetch，两端不自持字面量）
- 结论：**PASS** — 问题 0 条
- miniapp：已接内核（蓝图格 + 故事状态/验收条数/未声明标注）
- app：已接内核（蓝图格 + 故事状态/验收条数/未声明标注）

## 手机离线诚实（断网显示离线 + 缓存时间戳 + 待发队列）

- 规范源：`packages/core/src/mobile-offline.ts`（schema `mobile-offline-parity/1`），存储/传输由两端适配层注入
- 结论：**PASS** — 问题 0 条
- miniapp：已接内核（离线横幅 + 缓存时间戳 + 待发/重放）
- app：已接内核（离线横幅 + 缓存时间戳 + 待发/重放）

## 手机对话不丢话（发失败留在气泡里可重试 + 转写带时间戳恢复）

- 规范源：`packages/core/src/mobile-chat.ts`（schema `mobile-chat-parity/1`），存储由适配层注入
- 覆盖：小程序（派生缓存 + 断网只读展示）与原生（本地转写 + 失败重试）
- 结论：**PASS** — 问题 0 条
- miniapp：已接内核（派生缓存 + 断网只读展示 + 重连提示）
- app：已接内核（发送中/未发出三态 + 转写缓存 + 失败重试）
- 仍未做：miniapp: 缓存是 runtime turns 的派生（只存服务端已确认的行），断网时只读展示，不冒充在线会话；本地未发出的 prompt 仍只有草稿保留 + 重连提示

## 手机术语与缺键诚实（三端同一套词 + 缺键显示待补）

- 规范源：`packages/core/src/mobile-terms.ts`（schema `mobile-terms-parity/1`），词本身留在各语言包里
- 桌面注册语言：en / zh-CN / es / fr / ja；手机已上线：zh-CN / en
- 小程序 tabBar：对话 / 项目 / 机器 / 待办
- 结论：**PASS** — 问题 0 条
- 仍未做：原生只上了 zh-CN / en 两种语言，桌面已注册 es / fr / ja：手机切换这三种语言时显示英文（不是翻译），A1 的语言覆盖仍未补齐
- 仍未做：深色模式（A2）本轮未做：web 侧尚无深色主题，三端对比度下限仍无实测

## 手机深色模式（跟着系统走，不是另做一个开关）

- 三端状态：web 已做（43 对 light-dark，跟系统 是）· 小程序 已做（darkmode 开，62 个变量 / 深色 62 个）· 原生 已做（25 个 token / 深色 25 个，跟系统配色 userInterfaceStyle=automatic）
- 颜色表：62 个 token；对比度实算 60 对（深色失败 0，浅色失败 0）
- 内联 style 与 canvas：页面/组件里写死颜色 0 处（应为 0），运行期配色 25 个 token（与表逐项相同）
- 原生取色：扫了 69 个文件，静态 import palette 的 0 个（应为 0——否则切系统不重算），对比度实算 42 对（深浅两套）
- 结论：**PASS** — 问题 0 条

## 手机潮汐看板真数据可读（状态/判定/时间）

- 规范源：`packages/core/src/tide-board.ts`（schema `mobile-tide-board-parity/1`），页面 `web/src/pages/TideTaskBoard.tsx`
- 结论：**PASS** — 问题 0 条

## 手机潮汐看板按页取数（不再一次拉 2330 条）

- 服务端：`facet/tide-overview-routes.js`（schema `mobile-tide-board-paging/1`），内核 `packages/core/src/tide-board.ts`，页面 `web/src/pages/TideTaskBoard.tsx`
- 结论：**PASS** — 问题 0 条

## 视口门等到真数据再量（骨架屏 / 报错框不算通过）

- 契约 `mobile-page-state/1`；门 `scripts/mobile-viewport-gate.mjs`；状态组件 `web/src/ds/blocks/route-skeleton.tsx`、`web/src/ds/blocks/states-kit.tsx`；页面 `web/src/pages/TideTaskBoard.tsx`
- 覆盖路由 9 组：/, /login, /chat, /settings、/inbox、/projects、/machines、/domains、/abilities、/abilities/:abilityId、/fleet、/tide
- 结论：**PASS** — 问题 0 条

## 汇总

| 指标 | 数量 |
|---|---|
| web 可达页面路由 | 48 |
| web 重定向路由（不需要单独分类） | 21 |
| miniapp 页面（主包+分包） | 66（主包 18 + 分包 48） |
| app 路由（expo-router） | 19 |
| 已分类 | 48 |
| 未分类（必须为 0） | 0 |
| 老化「计划中」（超阈值产候选，不判红） | 0 |
| 状态分布（miniapp+app 合计） | 已有 32 · 计划中 43 · 明确不做 21 |

## 逐项判定（web 可达页面路由 → 移动端分类）

| # | web 可达路由 | 能力 | miniapp | app | 判定 | 说明 |
|---|---|---|---|---|---|---|
| 1 | `/` | 首页/落地 | 已有（`pages/chat/index`） | 已有（`/`） | 已分类 | — |
| 2 | `/workbench` | 工作台 | 计划中 | 计划中 | 已分类 | miniapp: 工作台五区壳（workbench five-zone shell，4abdca8dcb）新增的桌面工作台首页；移动端尚未排期，先按计划中登记；app: 工作台五区壳（workbench five-zone shell，4abdca8dcb）新增的桌面工作台首页；移动端尚未排期，先按计划中登记 |
| 3 | `/dashboards` | 领域工作台看板列表 | 计划中 | 计划中 | 已分类 | miniapp: 领域工作台/看板读面（pack workbench，与 FACET 共用 packages/core 实现，/dashboards 与 /dashboards/:key）新增；移动端尚未排期，先按计划中登记；app: 领域工作台/看板读面（pack workbench，与 FACET 共用 packages/core 实现，/dashboards 与 /dashboards/:key）新增；移动端尚未排期，先按计划中登记 |
| 4 | `/dashboards/:key` | 领域工作台看板详情 | 计划中 | 计划中 | 已分类 | miniapp: 领域工作台/看板读面（pack workbench，与 FACET 共用 packages/core 实现，/dashboards 与 /dashboards/:key）新增；移动端尚未排期，先按计划中登记；详情页沿用只读口径；app: 领域工作台/看板读面（pack workbench，与 FACET 共用 packages/core 实现，/dashboards 与 /dashboards/:key）新增；移动端尚未排期，先按计划中登记；详情页沿用只读口径 |
| 5 | `/chat/:sessionId?` | 对话 | 已有（`pages/chat/index`） | 已有（`/`） | 已分类 | — |
| 6 | `/projects` | 项目 | 已有（`pages/projects/index`） | 已有（`/projects`） | 已分类 | — |
| 7 | `/inbox` | 待办 | 已有（`pages/inbox/index`） | 已有（`/inbox`） | 已分类 | — |
| 8 | `/knowledge` | 知识/文档 | 计划中 | 计划中 | 已分类 | miniapp: 控制面读优先（O3）；只读投影，不做移动端文档编辑；app: 控制面读优先（O3）；只读投影，不做移动端文档编辑 |
| 9 | `/resources` | 资源 | 已有（`pages/resources/index`） | 已有（`/resources`） | 已分类 | — |
| 10 | `/memory` | 记忆 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图（cand-mobile-control-plane-read）；app: 控制面只读视图（cand-mobile-control-plane-read） |
| 11 | `/agents` | 智能体市场 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图（cand-mobile-control-plane-read）；app: 控制面只读视图（cand-mobile-control-plane-read） |
| 12 | `/domains` | 领域 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图（cand-mobile-control-plane-read）；app: 控制面只读视图（cand-mobile-control-plane-read） |
| 13 | `/domains/:id` | 领域详情 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图（cand-mobile-control-plane-read）；app: 控制面只读视图（cand-mobile-control-plane-read） |
| 14 | `/abilities` | 能力目录 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读首屏（cand-mobile-control-plane-read，S-mobile-control-plane-read A1）；app: 控制面只读首屏（cand-mobile-control-plane-read，S-mobile-control-plane-read A1） |
| 15 | `/abilities/board` | 能力组合看板 | 已有（`pages/abilities-board/index`） | 已有（`/abilities-board`） | 已分类 | — |
| 16 | `/abilities/:abilityId` | 能力解释详情 | 已有（`pages/ability-detail/index`） | 已有（`/ability-detail`） | 已分类 | — |
| 17 | `/recruitment` | 招聘投递读面 | 明确不做 | 明确不做 | 已分类 | miniapp: 设备侧受控投递面（需设备在线 + write_enabled），非移动客户端能力；app: 设备侧受控投递面（需设备在线 + write_enabled），非移动客户端能力 |
| 18 | `/agents/:packId` | 智能体详情 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图（cand-mobile-control-plane-read）；安装/交易动作留桌面；app: 控制面只读视图（cand-mobile-control-plane-read）；安装/交易动作留桌面 |
| 19 | `/channels` | 渠道 | 明确不做 | 明确不做 | 已分类 | miniapp: 渠道/机器人配置属设置与重编辑面，非目标：不在移动端实现重型编辑；app: 渠道/机器人配置属设置与重编辑面，非目标：不在移动端实现重型编辑 |
| 20 | `/tuning` | 原生调优 | 明确不做 | 明确不做 | 已分类 | miniapp: 技能演化/调优配置面属桌面编辑能力（非目标：重编辑留桌面）；app: 技能演化/调优配置面属桌面编辑能力（非目标：重编辑留桌面） |
| 21 | `/apps` | 应用中心 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图候补（O3）；安装动作留桌面；app: 控制面只读视图候补（O3）；安装动作留桌面 |
| 22 | `/trace/:turnId` | 轨迹诊断详情 | 明确不做 | 明确不做 | 已分类 | miniapp: 排障诊断详情为桌面面（非目标：不重做桌面控制台）；app: 排障诊断详情为桌面面（非目标：不重做桌面控制台） |
| 23 | `/tasks` | 定时任务 | 已有（`pages/cron/index`） | 已有（`/cron`） | 已分类 | — |
| 24 | `/flows` | 任务流看板 | 计划中 | 计划中 | 已分类 | miniapp: 控制面读视图候补（O3）；移动端只读；app: 控制面读视图候补（O3）；移动端只读 |
| 25 | `/tide` | Tide 看板 | 已有（`pages/tide/index`） | 已有（`/tide`） | 已分类 | — |
| 26 | `/comm` | 交流中心 | 计划中 | 计划中 | 已分类 | miniapp: 控制面读视图候补（O3）；移动端只读；app: 控制面读视图候补（O3）；移动端只读 |
| 27 | `/product-blueprints` | 产品蓝图故事状态 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读首屏（cand-mobile-control-plane-read，S-mobile-control-plane-read A1）；app: 控制面只读首屏（cand-mobile-control-plane-read，S-mobile-control-plane-read A1） |
| 28 | `/fleet` | 机群快照 | 计划中 | 计划中 | 已分类 | miniapp: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read）；app: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read） |
| 29 | `/fleets` | 机群列表 | 计划中 | 计划中 | 已分类 | miniapp: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read）；app: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read） |
| 30 | `/fleets/:fleetId` | 机群详情 | 计划中 | 计划中 | 已分类 | miniapp: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read）；app: 机群与机器只读视图（S-mobile-fleet-status，cand-mobile-control-plane-read） |
| 31 | `/fleets/:fleetId/console` | 团队控制台 | 计划中 | 计划中 | 已分类 | miniapp: 机群只读视图候补（S-mobile-fleet-status）；编辑动作留桌面；app: 机群只读视图候补（S-mobile-fleet-status）；编辑动作留桌面 |
| 32 | `/teams/directory` | 团队通讯录 | 计划中 | 计划中 | 已分类 | miniapp: 控制面只读视图候补（O3）；app: 控制面只读视图候补（O3） |
| 33 | `/machines` | 机器状态 | 已有（`pages/facet-work/index`） | 已有（`/facet-work`） | 已分类 | — |
| 34 | `/zhiyu` | 智语列表 | 已有（`pages/zhiyu/list/index`） | 已有（`/zhiyu`） | 已分类 | — |
| 35 | `/zhiyu/:roomId` | 智语房间 | 已有（`pages/zhiyu/room/index`） | 已有（`/zhiyu/:roomId`） | 已分类 | — |
| 36 | `/meetings/:meetingId` | 会议室 | 明确不做 | 明确不做 | 已分类 | miniapp: 实时视频会议房间依赖桌面端会议配置开关，未纳入 mobile-clients v1 范围；app: 实时视频会议房间依赖桌面端会议配置开关，未纳入 mobile-clients v1 范围 |
| 37 | `/boards/:line` | 业务线看板 | 计划中 | 计划中 | 已分类 | miniapp: 控制面读视图候补（O3）；移动端只读；app: 控制面读视图候补（O3）；移动端只读 |
| 38 | `/office` | 办公文档 | 明确不做 | 明确不做 | 已分类 | miniapp: 非目标：不在移动端实现批量文件处理/办公文档编辑；app: 非目标：不在移动端实现批量文件处理/办公文档编辑 |
| 39 | `/sentinel/facet-components` | 组件哨兵调试页 | 明确不做 | 明确不做 | 已分类 | miniapp: 内部组件调试哨兵页，非产品能力；app: 内部组件调试哨兵页，非产品能力 |
| 40 | `/workbench/:specId` | 工作台对象聚焦 | 计划中 | 计划中 | 已分类 | miniapp: 工作台对象聚焦检查器（workbench five-zone shell，4abdca8dcb）；移动端尚未排期，先按计划中登记；app: 工作台对象聚焦检查器（workbench five-zone shell，4abdca8dcb）；移动端尚未排期，先按计划中登记 |
| 41 | `/external/:appId` | 外部嵌入服务 | 明确不做 | 明确不做 | 已分类 | miniapp: 外部服务 iframe 嵌入车道，小程序不支持任意 iframe 嵌入；app: 外部服务 iframe 嵌入车道，原生端不承载 |
| 42 | `/legal/terms` | 用户协议 | 已有（`pages/legal/terms/index`） | 已有（`/legal/terms`） | 已分类 | — |
| 43 | `/legal/privacy` | 隐私政策 | 已有（`pages/legal/privacy/index`） | 已有（`/legal/privacy`） | 已分类 | — |
| 44 | `/settings/:section` | 设置 | 计划中 | 已有（`/settings`） | 已分类 | miniapp: 移动端只保留账号/语言/外观等轻设置，重配置留桌面（S-mobile-shell-one-nav） |
| 45 | `/login` | 登录 | 已有（`pages/login/index`） | 明确不做 | 已分类 | app: 原生端走设备配对（/pair）与绑定，无账号登录页 |
| 46 | `/share/:rest` | 会话分享 | 已有（`pages/share/index`） | 已有（`/share`） | 已分类 | — |
| 47 | `/zhiyu/embed/:rest` | 智语访客嵌入车道 | 明确不做 | 明确不做 | 已分类 | miniapp: 外部网站访客 iframe 车道，非小程序能力；app: 外部网站访客 iframe 车道，非原生端能力 |
| 48 | `/zhiyu/join/:rest` | 智语访客加入页 | 明确不做 | 明确不做 | 已分类 | miniapp: 外部访客落地页，移动端用小程序卡/分享页承接；app: 外部访客落地页，非原生端页面 |

## web 重定向路由（归并到目标页，不要求单独分类）

| web 路由 | 重定向到 |
|---|---|
| `/packs` | 重定向 |
| `/bots` | `/channels` |
| `/trace` | `settingsPath("diagnostics")` |
| `/studio` | 重定向 |
| `/blueprints` | 重定向 |
| `/documents` | `knowledgeAccess.route ? "/knowledge" : "/chat"` |
| `/models` | `settingsPath("models")` |
| `/mcp` | `/agents?tab=tools` |
| `/skills` | `/agents?tab=skills` |
| `/extensions` | `/agents?tab=tools` |
| `/extensions/mcp` | `/agents?tab=tools` |
| `/extensions/skills` | `/agents?tab=skills` |
| `/dashboard` | `settingsPath("status")` |
| `/settings` | `settingsPath("general")` |
| `/settings/presets` | `settingsPath("general")` |
| `/settings/packs` | `/agents` |
| `/settings/websearch` | `/settings/connections?panel=search` |
| `/settings/channels` | `/channels` |
| `/settings/mcp` | `/agents?tab=tools` |
| `/settings/skills` | `/agents?tab=skills` |
| `/settings/plugins` | `/agents?tab=plugins` |

## 移动端独有页面（无对应 web 页面路由）

- miniapp（51）：`pages/bind-guide/index`、`pages/command/index`、`pages/control/index`、`pages/ue/home`、`pages/ue/product-search`、`pages/ue/product-detail`、`pages/ue/cart`、`pages/ue/order-create`、`pages/ue/order-list`、`pages/ue/order-detail`、`pages/ue/statement-confirm`、`pages/ue/invoice-apply`、`pages/ue/aftersale-apply`、`pages/ue/aftersale-detail`、`pages/ue/ai-assistant`、`pages/se/home`、`pages/se/customer-list`、`pages/se/customer-detail`、`pages/se/lead-visit`、`pages/se/order-proxy`、`pages/se/order-track`、`pages/se/aftersale-desk`、`pages/se/alert-inbox`、`pages/se/alert-handle`、`pages/se/invoice-audit`、`pages/se/statement-assist`、`pages/se/ai-assistant`、`pages/sp/home`、`pages/sp/order-accept`、`pages/sp/delivery-feedback`、`pages/sp/arrival-notice`、`pages/sp/reconciliation`、`pages/sp/invoice-upload`、`pages/sp/payment-view`、`pages/sp/ai-assistant`、`pages/cp/home`、`pages/cp/waybill-accept`、`pages/cp/dock-reserve`、`pages/cp/pickup-checkin`、`pages/cp/pod-report`、`pages/cp/track`、`pages/cp/reconciliation`、`pages/cp/ai-assistant`、`pages/ops/home`、`pages/ops/recipes`、`pages/ops/work-orders`、`pages/ops/labor`、`pages/ops/members`、`pages/entry/home`、`pages/entry/records`、`pages/entry/batches`
- app（4）：`/control`、`/dispatch`、`/pair`、`/work`

## 复跑

```bash
node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out
node --test scripts/test-mobile-parity-gate.mjs
```
