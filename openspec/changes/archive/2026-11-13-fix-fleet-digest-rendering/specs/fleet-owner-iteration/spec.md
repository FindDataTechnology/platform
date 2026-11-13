## MODIFIED Requirements

### Requirement: 报数日报/周报订阅

主人 SHALL 可按集群订阅报数 digest（日报或周报档），周期产出经既有账内 unread 提示通道送达，可退订；digest 内容为本周期各岗位报数摘要与未决拍板计数，如实呈现未报岗位（missing 不补空）。未订阅不投递；订阅关系与投递记录可查。

- 槽位值 SHALL 取自报数指标的值语义（`{value, delta}` 取 `value`），SHALL NOT 把指标对象直接字符串化（`[object Object]` 即不满足本要求）。
- `delta` SHALL 仅在短句（≤16 字）时以括号附于主值之后；长句 delta SHALL NOT 进 digest（留在报数车道）。
- 非标量（数组等）SHALL 有确定性呈现，且与标量同样受长度上限约束。
- 投递会话的标题 SHALL 为内容首行（`集群日报 · <集群名>`），且 SHALL 仅在会话新建时写入——主人手动改过的标题 SHALL NOT 被后续周期覆盖。

#### Scenario: 日报按档送达

- **WHEN** 主人订阅了某集群日报且当日报数周期已过
- **THEN** 账内出现该集群 digest unread 提示，内容含已报槽位摘要与未报岗位名单

#### Scenario: 退订即止

- **WHEN** 主人退订某集群日报
- **THEN** 后续周期不再产生该 digest，历史投递记录仍在可查

#### Scenario: 槽位呈现指标的值而不是对象

- **WHEN** 某岗位最近报数为 `{"anomalies_found":{"value":92,"delta":"去重异常源 92"}}`
- **THEN** digest 该槽位呈现 `92`（长 delta 不展开），SHALL NOT 出现 `[object Object]`

#### Scenario: 投递会话按内容首行命名

- **WHEN** 某集群的日报首次投递
- **THEN** 该会话标题为 `集群日报 · <集群名>`，而不是 `New chat`
- **AND** 次日的同一订阅追加到同一会话，不重写标题
