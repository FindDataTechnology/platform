# Proposal

## Why

蓝图说「智语是组织的会议室」（`paas/docs/roadmap-agents-native-teams.md` L4）。但今天会议室的结论**流不进团队执行**：

- 房间决策端点 `/api/zhiyu/rooms/:id/decisions/:interruptId` 只处理 `approval_pending` 并 resume AG-UI run（`gateway/zhiyu/index.js:1135-1200`）。
- 舰队决策是另一套账：`/api/fleets/:id/decisions/:itemId/(approve|reject|reopen|amend)`（`server/routes/fleets.js:4016`）+ `fleet-decisions.js`。
- 房间里唯一能把结论带出去的显式动作是 `promoteRoomConclusion`，但它只写**知识草稿**（`zhiyu-promote.js`，commit `4577f1385`）。
- `zy_rooms` 只有 `owner_email`，没有 `fleet_id`；房间与团队不是数据关系，只有 widget token 间接绑 `fleet_id`。

后果：开会形成了结论、甚至做了决定，但团队的任务/编导/决策账上看不到；要靠人再手工搬到舰队，且搬运不留溯源。这不是「缺一个按钮」，是会议与执行之间没有写路径。

## What Changes

- **房间可显式绑定一支团队**：`zy_rooms` 增可空 `fleet_id`（或等价绑定），只有绑定的房间才能向该队写。未绑定房间保持现状。
- **新增一个显式动作：房间结论 → 舰队决策项**：照 `promoteRoomConclusion` 的形状——一次人工动作、按来源幂等（`zhiyu:<roomId>/<seq>`）、**不自动执行**。产生的决策项进入舰队既有的 decision 账，由团队主人照常 approve/reject。
- **双向溯源**：决策项记录房间/消息序号/参与者；房间记录已晋升的 decision id。重复晋升同一结论幂等，不产生第二条。
- **授权**：只有房间所有者或该队主人能晋升；不能跨队写；未绑定房间被拒并说明。
- **不做**：不自动把房间所有发言捕获成决策；不自动执行；不改 AG-UI approval_pending 的既有语义。

## Capabilities

### New Capabilities

- `room-team-decision-bridge`：一支绑定到某团队的智语房间，可把某条结论经显式人工动作晋升为该队的一条决策项；动作幂等、有双向溯源、不自动执行、不跨队。

### Modified Capabilities

（无。）

## Impact

- **网关**：`gateway/zhiyu/store.js`（`zy_rooms.fleet_id` 迁移与读写）、`gateway/zhiyu/index.js`（新端点，复用 promote 的幂等/溯源模式）、`gateway/zhiyu/im-bridge.js`（团队账户已绑 fleet，可直接给出可晋升目标）。
- **舰队**：`server/fleet-decisions.js` / `server/routes/fleets.js` 增「由房间来源创建决策项」的入口（复用既有校验与写入，不引入第二写源）。
- **前端**：房间结论卡上的「提交给团队决策」动作（仅绑定房间显示）。
- **测试**：晋升→决策项出现且待主人拍板；重复晋升幂等；未绑定/跨队被拒；决策项带房间溯源。
- 无数据迁移（新列可空）。

## Assumptions

- 舰队决策项是合适的落点（而不是直接建 task）：会议室产出的是「要不要做/怎么做」的决定，仍应由主人拍板；自动建任务越过拍板门。
- 一个房间绑定一支团队足够；若需多队，另立绑定表，不改本要求。
