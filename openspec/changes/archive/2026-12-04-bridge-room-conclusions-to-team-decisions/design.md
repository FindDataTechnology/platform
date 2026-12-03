# Design

## Context

`zhiyu-promote.js` 已给出「房间结论 → 知识草稿」的成熟形状：一次显式动作、按 `sourceOf(roomId, seq)` 幂等、不自动捕获房间流量。本变更复制同一形状，落点改为舰队决策账。

## Decisions

### D1 落决策项，不落任务

会议室产出的是「做不做/怎么做」的决定，仍应由团队主人拍板。直接建 task 会越过 `owner` 拍板门，违背蓝图的「主人闸」。因此产出一条 **pending decision item**，走既有 approve/reject。

### D2 复用舰队决策的写入面

`server/fleet-decisions.js` + `/api/fleets/:id/decisions/*` 是唯一写源与校验。房间侧只调用它，不自己写表；来源信息（room id、seq、participants）随决策项 metadata 落地。

### D3 幂等键 = 房间来源

`zhiyu:<roomId>/<seq>` 作为幂等键：同一结论重复晋升返回既有决策项，不产生第二条。与 `promoteRoomConclusion` 的 `bySource(resource)` 同法。

### D4 绑定是可空列，未绑定即拒

`zy_rooms` 增 `fleet_id TEXT`（可空，迁移安全）。只有 `fleet_id` 非空且与目标一致时才允许晋升；未绑定或跨队返回 403/409 并说明，不静默丢弃。

### D5 双向溯源

决策项 metadata 记录 `{source:"zhiyu", roomId, seq, participants}`；房间侧记录 `promotedDecisionId`（可多）。两端都能回答「这条决定从哪来/这条结论去了哪」。

## Risks / Trade-offs

- **未授权晋升**：只允许房间所有者或该队主人；实现须复用既有授权判定，不新造。
- **会议噪声**：不做自动捕获，只有人工显式晋升，避免把闲聊变成决策。
- **重复决策**：幂等键必须包含 roomId+seq，换房间同名不冲突。

## Test Plan

- 晋升一次 → 舰队决策账出现一条 pending 项，带房间来源；主人 approve 后状态流转正常。
- 重复晋升同一条 → 返回既有项，数量不变。
- 未绑定房间 / 跨队目标 → 拒绝并点名。
- 非授权用户 → 拒绝。
