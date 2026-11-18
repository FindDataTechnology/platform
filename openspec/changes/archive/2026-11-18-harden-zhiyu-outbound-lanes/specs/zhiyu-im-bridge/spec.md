## MODIFIED Requirements

### Requirement: bot↔房间绑定管理

cell 侧 bots 行 SHALL 可额外携带一个 `zhiRoomId`（空 = 行为与绑定出现前逐字节一致）。
绑定由 bot owner 的管理 REST 操作：`PUT/DELETE /api/zhiyu-im-bridge/bots/:botId/room`。非法目标（房间不存在、非本人 bot、非本人房间）SHALL 同形拒绝（404），不泄露存在性。

绑定状态查询 SHALL 同时返回该绑定**当前是否可解析**（绑定房间是否存在）。房间在绑定之后不复存在时（例如被直接删库删除），这条绑定 SHALL 被如实标注为「已失效」，MUST NOT 继续以正常绑定呈现；管理面 SHALL 提供解绑与重新绑定两条出路。

因悬空绑定而发生的入流降级 SHALL NOT 无声：降级 SHALL 留下带稳定标记的结构化日志（可按标记检索/告警），且 SHALL 与管理面上的失效标注指向同一事实。

#### Scenario: 为 bot 绑定房间

- **WHEN** bot owner PUT 给自己的 bot 一个属于自己的现存房间的 roomId
- **THEN** 绑定落行；该 bot 的下一条群消息走桥径

#### Scenario: 删除绑定即回旧径

- **WHEN** bot owner DELETE 同一绑定
- **THEN** 下一条群消息回到(bot,chat）一 agent 会话的旧径，无变化残留

#### Scenario: 他人 bot 的绑定状态不可见

- **WHEN** 一个用户 GET 一个不属于自己的 bot 的绑定状态
- **THEN** 与不存在同形（404），不泄露绑定或房间存在性

#### Scenario: 房间没了，绑定不再假装正常

- **WHEN** 一个已绑定的房间被删除，bot owner 查看该 bot 的绑定状态
- **THEN** 状态如实标注为失效，并给出解绑/重新绑定的入口

#### Scenario: 悬空绑定的降级可检索

- **WHEN** 一条群消息抵达一个悬空绑定的 bot
- **THEN** 该次降级产生带稳定标记的结构化日志
- **AND** 该日志与绑定状态查询报出的失效事实一致
