## ADDED Requirements

### Requirement: User message renders optimistically before the server echo

发送一条消息时，界面 SHALL 立即本地渲染用户气泡，并显示「正在唤醒工作区…（已等待 N 秒）」类反馈，不等待服务器 `user` 回声。服务器回声到达后 MUST 按内容或序号对齐替换本地乐观项，不得产生重复气泡；回声仍是权威（整替本地项，不做字段级 merge）。

#### Scenario: 发送即见气泡
- **WHEN** 用户在冷态 cell 上点发送
- **THEN** 用户气泡与唤醒中反馈立即出现，不等服务器回声

#### Scenario: 回声到达不重复
- **WHEN** 服务器 `user` 回声随后到达（同内容、可能乱序）
- **THEN** 本地乐观项被回声整替，气泡数量不变、不出现第二条同样的消息

#### Scenario: 回声缺失时乐观项不悬挂为成功
- **WHEN** 连接中断，回声始终未到
- **THEN** 乐观项保留并标注「发送中/失败」，而不是伪装为已送达

### Requirement: Composer queues sends while the connection is not ready

连接未就绪时发送 SHALL NOT 被静默吞掉；消息进入本地待发队列，连接建立后自动发出，并处理过期与失败。

#### Scenario: 断连时发送进队列
- **WHEN** WebSocket 尚未就绪，用户点发送
- **THEN** 消息进入待发队列，界面可见其待发状态

#### Scenario: 连上后自动发出
- **WHEN** 连接随后就绪
- **THEN** 队列中的消息按序自动发出，用户无需重新点击
