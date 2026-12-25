## ADDED Requirements

### Requirement: 待拍板决策与 SLA 升级写入叙事时间线

Work Narrative MUST 接收 attention queue 的决策与升级事件：人工请求创建 `attention_requested`；批准/拒绝/指派写 `attention_approved`/`attention_rejected`/`attention_assigned`（body 含 actor、action、itemId、sourceRef、target、reason 与 agent_messages 引用）；超时升级写 `attention_escalated`（body 含 SLA 分钟、profile@version 与升级对象）。事件 MUST 按 `eventId` 幂等，引用 MUST 含 `attention:<itemId>` 与来源引用，并 MUST 同步到对应智语话题；手工请求叙事 MUST 使用 `work:attention:<itemId>`，其他来源沿用既有叙事 ID（goal/change/fleet/standard）。

#### Scenario: 拍板动作与超时升级写回叙事并可跳转
- **WHEN** 对手工请求或来源项执行批准/拒绝/指派，并对超时项执行升级扫描
- **THEN** 对应叙事时间线可按 eventId 查到唯一事件且含决策 actor/time/reason、agentMessageId 与来源引用；叙事读取模型返回事件与话题同步状态；看板可经 `?narrative=<id>` 打开同一叙事
