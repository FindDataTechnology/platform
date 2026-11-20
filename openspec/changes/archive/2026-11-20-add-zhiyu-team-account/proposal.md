## Why

智语今天有一间房、四个门（站内 / 网站嵌入 / IM 群桥 / 会议），**但没有"这个团队对外是谁"这个地址**。
地址钉死在房间上：`zy_widget_tokens.room_id` 是 `NOT NULL`，一封令牌只属于一间具体的房——
所以「团队是主语」在产品里立不起来，换一支团队对外接待就必须换一次令牌、换一次嵌入代码，
而个人幕僚团（`docs/personal-staff-runbook.md`）和产品介绍团（`product-intro-fleet`，
前台 + 五专家）共享的是**同一种对外形态**却各挂各的房。

链条已经全在产，缺的只是把它们串成一处：`zhiyu-widget` 的令牌体系（哈希存储、域名白名单、
休克吊销、identify 并轨）、`zhiyu-im-bridge` 的群消息铸席、`guest-auth` 的访客牌、
`principal-facade` 的接待角色与披露台账、`agent-team-serving` 的团队级端点。
本 change 只新增**一层地址**，不改其中任何一条既有语义。

## What Changes

- **新增「团队号」（Team Account）**：一支团队（fleet）的一个对外可加地址，主机名下的裸标识
  （`fd_<id>`，不可预测、可吊销、可多门挂载）。号是主语；房间是号按需开出来的，不是号本身。
- **令牌从「绑房」改为「绑 target」**：`zy_widget_tokens` 增加 `target_kind` / `target_id` /
  `target_pick` 三列，回填 `('room', room_id, NULL)`；`room_id` 保留但放宽为可空（SQLite 无法改
  列约束，故以「新写入一律写三列 + 旧列继续写 room 目标的 id」保持双向可读，读取以三列为准）。
  **既有行行为逐字节等价**——同一封令牌仍落到同一间房，白名单、吊销、identify 全部不动。
- **target 解析**：`room` = 今天的行为；`fleet` = 由该团队的**前台岗**分诊，房间由号按需开出
  （`target_pick:"serving"` 复用 `fix-zhiyu-summon-serving-face` 已在用的 serving 面解析）。
- **访客牌带号**：`zy_guest` 载荷增加 `accountId`，使「同一个号下续访」在号开出多间房时仍回到
  自己那一间；不带号的旧牌按 `roomId` 解析，行为与今天一致。
- **统一挂载点**：widget 加载器、IM 群桥（bot 行的 `zhiRoomId` 旁增 `zhiAccountId`）、
  会议机器人（后续 change）都统一为「这个号在哪个门出现」，不再各造一套令牌。
- **计费归属不变**：应答仍记**实际应答席位**的部署计费键；号不引入新的账本。
- **披露台账主语上移**：号的应答台账 `principal` 由房间主办改为团队所有者
  （`principal-disclosure-accountability` 既有字段，语义不变）。

## Capabilities

### New Capabilities

- `zhiyu-team-account`: 团队号的对象、签发与吊销、target 解析（room / fleet）、多门挂载、
  号与人员的归属关系，以及「号不等于房」的边界。

### Modified Capabilities

- `zhiyu-widget`: 嵌入令牌的签发与解析从「绑房」改为「绑 target」，白名单/吊销/identify 语义不变，
  房间目标的既有行为逐字节等价。
- `zhiyu-im-bridge`: bot 绑定从只认房间扩展为可绑团队号（绑号时由前台分诊决定落哪间房）。

> 披露台账的 `principal` 不上移任何既有能力：`principal-disclosure-accountability` 只规定
> 台账**必须**有 `principal` 且校验无旁路，从未规定房间场景下它是谁。号场景下的主语
> （= 号的所有者）因此作为 `zhiyu-team-account` 自身的一条新增要求落地，不改那支 spec。

## Impact

- 数据：`zy_widget_tokens` 加三列（`target_kind` / `target_id` / `target_pick`）+ 回填；
  `zy_guest` 载荷加 `accountId`；新增 `zy_team_accounts` 表与 `zy_account_doors` 挂载行。
  无破坏性迁移——旧行全部落在 `target_kind='room'` 分支。
- 代码：`gateway/zhiyu/guest-auth.js`（令牌形状与访客牌）、`gateway/zhiyu/store.js`（表与迁移）、
  `gateway/zhiyu/index.js`（widget 路由与 target 解析）、`server/routes/zhiyu-im-bridge.js`
  （bot 绑定字段）、`server/bots.js:906`（桥径判定）、`web/`（号的设置面与房间设置里的嵌入区）。
- 兼容：`ZHIYU_WIDGET` 关闭时行为不变；未创建任何团队号时，既有 widget 路径逐字节等价。
- 不做（Non-goals）：不合并 `room` / `fleet` / `pack` 三张表；不做跨门连续身份（同一人在
  widget 与 Slack 仍是两条 guest 席，留作后续独立 change）；不改 `zy_rooms` 结构；
  不改计费归属；不做号的公开目录/搜索。
- 依赖：视频会议机器人与 Slack adapter 是**消费方**，不在本 change 内（后续各自立案）。
