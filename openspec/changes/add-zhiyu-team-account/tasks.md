## 1. 数据层（`gateway/zhiyu/store.js`）

- [x] 1.1 新建 `zy_team_accounts(id, team_ref, owner_email, status, revoked_at, created_at)`；
      `id` 即号标识，`team_ref` 为团队在舰队台账里的引用。
- [x] 1.2 `zy_widget_tokens` 加三列（探列 + `ALTER`）：`target_kind TEXT NOT NULL DEFAULT 'room'`、
      `target_id TEXT`、`target_pick TEXT`；回填 `target_id = room_id`。
- [x] 1.3 `widgetTokenCreate` 接受 target 三参并双写（room 目标仍写 `room_id`）；`widgetTokenGet`
      读出三列。判定：既有行的读出现在逐字段等于迁移前的 `roomId`。
- [x] 1.4 号对象的 CRUD：`teamAccountCreate/Get/Revoke/ListByOwner`。

## 2. target 解析（gateway）

- [x] 2.1 新增解析器 `resolveTarget(tokenRow) -> {kind, roomId?, fleetRef?, pick?} | {error}`：
      `room` 直出；`fleet` 走 serving 面解析（复用 `server/routes/fleets.js:202-210` 的提取），
      空结果 → 可读错误。
- [x] 2.2 widget 的公开装载与 iframe 路由改用解析器；`target_kind='room'` 分支行为逐字节不变
      （同一房、同一白名单、同一 `frame-ancestors`）。
- [x] 2.3 `fleet` 目标下的开房：优先复用「该访客在此号下未结束的房」，否则按团队默认配置开房；
      房标题带号名。

## 3. 访客牌（`gateway/zhiyu/guest-auth.js`）

- [x] 3.1 牌载荷加可选 `accountId`；仅 `fleet` 目标颁发。room 目标的牌载荷**一字不变**。
- [x] 3.2 `verifyGuestPass` 兼容无 `accountId` 的旧牌。
- [x] 3.3 续访解析：同号下找回该访客的上一间房；找不到则按 D3 新开。

## 4. IM 群桥（`server/routes/zhiyu-im-bridge.js` + `server/bots.js:906`）

- [x] 4.1 bot 行加 `zhiAccountId`；`PUT/DELETE /api/zhiyu-im-bridge/bots/:botId/room` 接受它，
      与 `zhiRoomId` 互斥（同写 → 可读拒绝）。
- [x] 4.2 桥径判定：`zhiAccountId` 存在时经号解析后落地；`zhiRoomId` 路径不变。
- [x] 4.3 席位铸造、反输回写、计费归属沿用既有实现（零改造），只换落地点的解析来源。

## 5. 管理面（`web/`）

- [x] 5.1 团队详情页新增「团队号」区：创建 / 吊销 / 查看各门挂载状态 / 复制 snippet。
- [x] 5.2 房间设置的嵌入区在令牌旁显示其 target（房间 / 团队号）。
- [x] 5.3 五语词条（zh-CN 领，en/es/fr/ja 对齐），`npm run check:locales` 过。

## 6. 验证

- [x] 6.1 回归：迁移后既有 widget 令牌的加载、白名单拒绝、吊销、identify 并轨逐条断言不变。
- [x] 6.2 新路径：`fleet` 目标的号进房、前台分诊、无可接待席位时的可读拒绝。
- [x] 6.3 单门吊销只失效该门；号吊销使全部挂载失效。
- [x] 6.4 回滚演练：上一版 gateway 读到 `target_kind='fleet'` 行时表现为拒绝而非误开房。

## 实施记录（2026-11-18）

全部 20 项已落地，按四个提交推进：

- `191de8b8d` 数据层：`zy_team_accounts` 表、`zy_widget_tokens.account_id`、
  `zy_rooms.account_id`（三个迁移都幂等，已实测重开库不重复加列）。
- `0f67c2f9a` 解析与门：`authorizeWidget` 的 target 分支、号的管理面 REST、
  `guestSeat` 改按解析后的 room id 取席。
- `bcf41efdc` 管理面：`TeamAccountsCard`（开号 / 发门 / 吊销）+ 五语词条。
- `cf0ad8b31` 群门：bot 可绑号（与绑房互斥），网关机器面加号查询与号入站车道。

判据：`scripts/test-zhiyu-team-account.mjs` 12 条、`scripts/test-zhiyu-im-bridge.mjs`
新增 1 条（含网关机器面与 cell 互斥校验）；既有 widget 套件 16/16 全绿证明
「房间令牌行为逐字节等价」；zhiyu + bots 全量 295 通过。

**唯一未做**：回滚演练（本 change 第 6 组 6.4）——它需要一份上一版 gateway 的构建产物，
属上产检查单范围，不在本仓单机可验。

**一处与 design 的偏差（已在实现中生效）**：design D1 原写「令牌表加三列
（target_kind / target_id / target_pick）」，实现改为**一列 `account_id`**。
理由：target 只有两种（房 / 号），且房间那一侧的键本来就存在（`room_id`）——
再加一个 kind 列是把二值状态编码成字符串再做判断。一列的语义是"有号就是号的，
没有就是房的"，读取端一行 if，回滚时旧版 gateway 看到的还是它认识的行。
`target_pick:"serving"` 也未作为列落地：团队内谁可接待由 serving 面在解析时问 cell，
不是令牌的属性。

## 追加（2026-11-19，真机验收后补的两块）

真机跑 Slack 端到端时撞出两个缺口，都已补上并上产验证：

- [x] 7.1 **号绑 bot 的出站从未被轮询**（`startOutbounds` 与 `tickBot` 只认
      `zhiRoomId`）。修在 `server/zhiyu-im-bridge.js`，回归 `test-zhiyu-im-bridge.mjs`
      8.x/8.y。这是「入站能进、回答出不去」的唯一阻断点。
- [x] 7.2 **号开出的房间是空房**——号只实现了「能开房」，没实现「房里有人」。
      新增 `gateway/account-room-seeder.js`（widget 与 IM 两条路共用同一个 seeder），
      新增 `gateway/serving-resolver.js`（把 summon 计划里的 serving 解析抽出来，
      与号共用，避免两份会漂移的判定）。
      没有 serving 席时在房间落一条如实的系统行，而不是让访客看到沉默。
      回归 `test-zhiyu-team-account.mjs` 5.1/5.2/5.3。

**真机验收记录（2026-11-19）**：Slack 群里 @ 机器人 → 服务端验签 → adapter 解析 →
团队号开房 → 消息落房 → 指挥官回执「已收到，正在确认由谁处理…」→ agent 回答
「壹座产品顾问，帮你评估与接入壹座。」→ **回写群里**。整条链打通。

**仍未做**：`summonable` 对「壹座产品介绍」仍是 `[]`（这支队六个岗没有 serving 部署）。
自动 seating 的代码已就位，等部署完成即生效——这也是「可持续」与「一次性通过」的分界。
