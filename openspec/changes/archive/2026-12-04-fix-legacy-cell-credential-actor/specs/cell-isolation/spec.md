## ADDED Requirements

### Requirement: 遗留共享凭据不得代任意身份写角色

在 `CELL_CREDENTIAL_LEGACY=1` 的灰开关下，写角色的内部路由 SHALL 仍然只接受能命名调用方身份的 per-cell 凭据；
共享 master MUST NOT 被接受为写角色凭据，目标身份 MUST NOT 从请求体的 `email` 推导。
调用方无法给出 per-cell 凭据时，路由 SHALL 显式拒绝（fail-closed），MUST NOT 回落到请求体身份。

#### Scenario: 共享 master + body.email 冒充他人

- **WHEN** 调用方带着 `CELL_CREDENTIAL_LEGACY=1` 下其它内部门仍接受的共享 master，向角色写入接口提交 `{"email":"victim@corp.com","roles":["finance"]}`
- **THEN** 接口 SHALL 返回 401
- **AND** 受害者的角色在写入前后 SHALL 保持一致

#### Scenario: 灰开关不误伤正常 cell→gateway 调用

- **WHEN** 一个 cell 持有自己的 per-cell 凭据，在 `CELL_CREDENTIAL_LEGACY=1` 下提交 `{"roles":["legal"]}`
- **THEN** 写入 SHALL 生效
- **AND** 该 cell 发起角色写入时 MUST NOT 把身份放进请求体；缺少 `CELL_ID` 时 SHALL 在本地失败而不是发送 `body.email`
