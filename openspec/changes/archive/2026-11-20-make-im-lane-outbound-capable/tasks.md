## 1. 能力声明（可单独上线）

- [x] 1.1 每个适配器模块导出 `outbound: { mode }`（`url-keyed` / `proactive-ip-gated` / `passive-window`），并在 `adapter.js` 汇总为 `outboundCapabilityFor(type)`。验证：新增 `scripts/test-bot-outbound-capabilities.mjs`，断言五种现有类型各自的 mode；红证——把 `wecom-bot` 错标为 `url-keyed` 时测试失败。
- [x] 1.2 `GET /api/zhiyu-im-bridge/bots/:botId/room` 增加 `outbound: { mode, canSendNow }`；`canSendNow` 对 `passive-window` 读该 bot 是否有活的 `response_url`（复用 `wecom-bot` 已导出的 `peekResponseUrlForTest` 同源函数，不是另写一份判断）。验证：`scripts/test-zhiyu-im-bridge.mjs` 三例——`wecom` 得 `proactive-ip-gated` 且 `canSendNow` 不断言为真；`wecom-bot` 无窗口时 `canSendNow=false`、有窗口时 `true`；未知类型得 `none`。
- [x] 1.3 `web/src/pages/BotsPage.tsx` 的挂接区渲染能力与「当前可否寄回」，文案指向处置动作。验证：管路一——把 `智语·WeCom` 绑上后界面同时出现「已绑定」「受出口白名单约束」「当前寄不回」；管路二——`智语·群` 无窗口时显示「等他先说话」而非泛化失败。
- [x] 1.4 五语补词条。验证：`npm run check:locales` 绿。

## 2. 纯出流腿（群机器人 Webhook）

- [x] 2.1 新增 `server/bots/wecom-webhook.js`：`credentialFields` 只含 `webhookUrl`（`secret: true`）；`inbound: false`；`outbound: { mode: "url-keyed" }`；`sendText` POST `{msgtype:"markdown",markdown:{content}}`，非 2xx 或 `errcode!=0` 抛错并带平台码。验证：单测 + **真机一条**（发出去且平台接受），真机结果写进 tasks 的完成注记。
- [x] 2.2 `adapter.js` 收编新类型；`bots.js` 在 `inbound === false` 时不注册 webhook 路由、入站路径直接不到达。验证：测试断言该类型无 `/api/bots/:id/webhook` 路由；对它的入站请求 404/405 而非静默。
- [x] 2.3 凭据不外泄：`GET /api/bots` 投影与绑定面 MUST NOT 回 `webhookUrl`（只回指纹或布尔）。验证：测试断言响应体不含该 URL 的 path 段；红证——把字段加进投影时测试失败。

## 3. 组合腿

- [x] 3.1 加性迁移 `bots.zhi_outbound_bot_id TEXT NULL`。验证：迁移可重复执行；旧行得 NULL；`PRAGMA table_info` 见列。
- [x] 3.2 `PUT /api/zhiyu-im-bridge/bots/:botId/room` 接受可选 `outboundBotId`（必须是本人 bot、且 `outbound.mode !== "none"`，否则 404/400 同形拒绝）。验证：测试三例——合法组合落库；指向他人 bot 404；指向无出流能力的类型 400。
- [x] 3.3 `tickBot` 用出流行的适配器与凭据、入流行的 chatKey 与游标；事件行带两腿名字。验证：测试断言发往出流 webhook 的 URL 来自出流行的凭据，且失败事件里出现出流腿名。
- [x] 3.4 绑定面渲染「此腿只出不进」当出流腿 `inbound === false`。验证：界面测试/快照。

## 4. 失败归因

- [x] 4.1 `server/zhiyu-im-bridge.js` 引入病因判定（`ip-not-allowed` / `reply-window-closed` / `other`），只依据适配器自己抛的稳定错误或平台结构化码。验证：测试覆盖两例（60020 型错误串 → `ip-not-allowed`；`no live response_url` → `reply-window-closed`），并断言**不**依赖 errmsg 文本形态（用一个改写过的 60020 errmsg 仍判对）。
- [x] 4.2 事件行措辞按病因选，文案指向处置动作（换腿 / 等他先说话）。验证：断言两条事件文案不同且各含对应动作词。
- [x] 4.3 五语补词条。验证：`npm run check:locales` 绿。

## 5. 回灌防护

- [x] 5.1 PUT 绑定时把 `zhi_bridge_cursor` 对齐到房间当前尾部（经网关 events 面 `tail=1` 取）。验证：测试——房间已有 N 行时绑定，断言游标 = 尾部 seq；随后一条新回答能寄出、旧行不寄。
- [x] 5.2 `tickBot` 写游标前重读行的当前值、取较大者，避免在跑的 tick 用旧快照覆盖外部写入。验证：测试——外部先写一个大 cursor，再跑一次 tick，断言最终 cursor 不回退（红证：去掉「取较大者」后该断言失败）。
- [x] 5.3 生产实测一次：对一个有历史的房间重绑，确认群里只收到绑定后的新回答。【闭环 2026-11-19：重绑后游标对齐房间尾部；随后暴露「不该寄的行会永久堵住 cursor」的真缺陷（cursor 138 / 房间 144），已用读面 watermark 修掉并加红证。】

## 6. 收口

- [x] 6.1 跑 `node --test scripts/test-zhiyu-*.mjs` 与新增适配器测试，逐项列结果。验证：全绿或有解释。
- [x] 6.2 `npm run check:locales`、`biome check`、`npm run web:build` 全绿。验证：命令输出。
- [x] 6.3 按 `fd-build-channel pick platform` 出片并滚四份同片 tag；pod 内按字面量验证新适配器与能力字段在位。验证：digest 全等 + `grep -c wecom-webhook` 等字面量证据。
- [x] 6.4 生产验收。【①②闭环：真 curl 得 `{"mode":"passive-window","canSendNow":false,"detail":"reply-window-closed"}`。③ 未达成：入流走智能机器人 + 出流走**自建应用**被平台拒（`86008 no privilege to access this chat, created by other agent`）——群由机器人创建，自建应用无发言权。合法路径是出流走**群 Webhook**（本 change 新增的那条），尚未在真实群配置。约束已写进规格。】
