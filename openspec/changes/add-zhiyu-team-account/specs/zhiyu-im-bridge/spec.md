## MODIFIED Requirements

### Requirement: bot↔房间绑定管理

cell 侧 bots 行 SHALL 可额外携带一个 `zhiRoomId`（空 = 行为与绑定出现前逐字节一致）。
绑定由 bot owner 的管理 REST 操作：`PUT/DELETE /api/zhiyu-im-bridge/bots/:botId/room`。非法目标（房间不存在、非本人 bot、非本人房间）SHALL 同形拒绝（404），不泄露存在性。

绑定状态查询 SHALL 同时返回该绑定**当前是否可解析**（绑定房间是否存在）。房间在绑定之后不复存在时（例如被直接删库删除），这条绑定 SHALL 被如实标注为「已失效」，MUST NOT 继续以正常绑定呈现；管理面 SHALL 提供解绑与重新绑定两条出路。

因悬空绑定而发生的入流降级 SHALL NOT 无声：降级 SHALL 留下带稳定标记的结构化日志（可按标记检索/告警），且 SHALL 与管理面上的失效标注指向同一事实。

bots 行 SHALL 另可携带 `zhiAccountId`（团队号，见 `zhiyu-team-account`），与 `zhiRoomId` 互斥：
两者同时存在为非法写入（SHALL 以可读原因拒绝，既有绑定不变）。绑号时群消息 SHALL 经该号解析
target 后落地（`room` 目标落该房；`fleet` 目标由团队前台分诊开房），可解析性判定、失效标注与
降级日志 SHALL 与绑房时同形。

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

#### Scenario: 绑号后群消息由前台分诊

- **WHEN** 一个绑了团队号的 bot 收到一条群消息
- **THEN** 消息经该号的 target 解析落地，访客按既有规则铸 guest 席，回答以既有反输规则回群

#### Scenario: 同时绑房与绑号被拒

- **WHEN** bot owner 在一次写入里同时给出 `zhiRoomId` 与 `zhiAccountId`
- **THEN** 写入被拒并给出可读原因，原绑定保持不变
