## 1. 数据层（`gateway/zhiyu/store.js`）

- [ ] 1.1 新建 `zy_team_accounts(id, team_ref, owner_email, status, revoked_at, created_at)`；
      `id` 即号标识，`team_ref` 为团队在舰队台账里的引用。
- [ ] 1.2 `zy_widget_tokens` 加三列（探列 + `ALTER`）：`target_kind TEXT NOT NULL DEFAULT 'room'`、
      `target_id TEXT`、`target_pick TEXT`；回填 `target_id = room_id`。
- [ ] 1.3 `widgetTokenCreate` 接受 target 三参并双写（room 目标仍写 `room_id`）；`widgetTokenGet`
      读出三列。判定：既有行的读出现在逐字段等于迁移前的 `roomId`。
- [ ] 1.4 号对象的 CRUD：`teamAccountCreate/Get/Revoke/ListByOwner`。

## 2. target 解析（gateway）

- [ ] 2.1 新增解析器 `resolveTarget(tokenRow) -> {kind, roomId?, fleetRef?, pick?} | {error}`：
      `room` 直出；`fleet` 走 serving 面解析（复用 `server/routes/fleets.js:202-210` 的提取），
      空结果 → 可读错误。
- [ ] 2.2 widget 的公开装载与 iframe 路由改用解析器；`target_kind='room'` 分支行为逐字节不变
      （同一房、同一白名单、同一 `frame-ancestors`）。
- [ ] 2.3 `fleet` 目标下的开房：优先复用「该访客在此号下未结束的房」，否则按团队默认配置开房；
      房标题带号名。

## 3. 访客牌（`gateway/zhiyu/guest-auth.js`）

- [ ] 3.1 牌载荷加可选 `accountId`；仅 `fleet` 目标颁发。room 目标的牌载荷**一字不变**。
- [ ] 3.2 `verifyGuestPass` 兼容无 `accountId` 的旧牌。
- [ ] 3.3 续访解析：同号下找回该访客的上一间房；找不到则按 D3 新开。

## 4. IM 群桥（`server/routes/zhiyu-im-bridge.js` + `server/bots.js:906`）

- [ ] 4.1 bot 行加 `zhiAccountId`；`PUT/DELETE /api/zhiyu-im-bridge/bots/:botId/room` 接受它，
      与 `zhiRoomId` 互斥（同写 → 可读拒绝）。
- [ ] 4.2 桥径判定：`zhiAccountId` 存在时经号解析后落地；`zhiRoomId` 路径不变。
- [ ] 4.3 席位铸造、反输回写、计费归属沿用既有实现（零改造），只换落地点的解析来源。

## 5. 管理面（`web/`）

- [ ] 5.1 团队详情页新增「团队号」区：创建 / 吊销 / 查看各门挂载状态 / 复制 snippet。
- [ ] 5.2 房间设置的嵌入区在令牌旁显示其 target（房间 / 团队号）。
- [ ] 5.3 五语词条（zh-CN 领，en/es/fr/ja 对齐），`npm run check:locales` 过。

## 6. 验证

- [ ] 6.1 回归：迁移后既有 widget 令牌的加载、白名单拒绝、吊销、identify 并轨逐条断言不变。
- [ ] 6.2 新路径：`fleet` 目标的号进房、前台分诊、无可接待席位时的可读拒绝。
- [ ] 6.3 单门吊销只失效该门；号吊销使全部挂载失效。
- [ ] 6.4 回滚演练：上一版 gateway 读到 `target_kind='fleet'` 行时表现为拒绝而非误开房。
