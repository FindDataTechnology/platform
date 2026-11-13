## MODIFIED Requirements

### Requirement: 应答人受归属校验

系统 SHALL 只接受该请求归属用户的应答。公开分享会话与匿名访问 MUST NOT 具备应答能力，SHALL 返回结构化拒绝。当团队/岗位策略限定应答人时，系统 SHALL 按该限定拒绝非授权应答者。

请求归属 SHALL 由调用方所在的 harness 通道给出，且**不得由调用方自述**：dsh 侧由 per-user profile 注入会话归属；ACP 等 runner-carried 通道 SHALL 取该 agent 部署 descriptor 记录的部署者身份（`deployerEmail`），部署级 `INPUT_REQUEST_OWNER_EMAIL` 仅作兜底；两者皆空时系统 SHALL NOT 向该 agent 提供该工具（宁可不给工具，也不落一行无人能答的记录）。

#### Scenario: 分享会话不能代我拍板

- **WHEN** 匿名访客通过公开分享链接打开一个含待答卡的会话并尝试提交
- **THEN** 提交被拒绝并返回无权应答的结构化错误
- **AND** 请求仍停留在待答状态

#### Scenario: ACP agent 的请求归属其部署者

- **WHEN** 一个由 A 部署、harness 为 ACP 的 agent 调用 `request_input`
- **THEN** 落库的归属用户是 A，且只有 A 能应答；同一 runner 上由 B 部署的另一个 ACP agent 提出的请求归属 B
- **AND** 该归属不读取请求体里的任何身份字段

#### Scenario: 无归属来源时不给工具

- **WHEN** 一个 ACP agent 的 descriptor 没有部署者身份，且部署环境也未配 `INPUT_REQUEST_OWNER_EMAIL`
- **THEN** 该 agent 的工具面里没有 `request_input`，请求不会以空归属落库
