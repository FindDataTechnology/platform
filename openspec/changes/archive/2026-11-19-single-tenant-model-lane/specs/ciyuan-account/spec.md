# ciyuan-account

## MODIFIED Requirements

### Requirement: Model-lane override 按部署归属判定

模型车道的覆盖判据 SHALL 是**部署归属**（本实例属于一个客户还是多个），MUST NOT 由
宿主进程形态（是否 per-user cell）反推——同一进程形态在两种产品里含义不同：桌面版是
共享（安装方不该被覆盖），私有化交付是单租户（一客户一实例，不存在替他人计费）。

- 托管 cell 形态（每 cell 单一身份）：保持现行为——已绑定的词元 key 覆盖该 cell 凭据
  存储中词元 provider 的 env ref（`LLM_PROVIDER_KEY_FINDDATA`），下一次模型请求即以
  用户 key 计费，无需重启 dsh。
- **显式声明为单租户的部署**（`SINGLE_TENANT=1`）：SHALL 同样允许覆盖，因为该实例只有
  一个客户。归属身份解析顺序：`CELL_USER_EMAIL` → 绑定时使用的平台身份 → 部署级占位
  `owner@local`（与 `AUTH_MODE=none` 下建团队时 `ownerEmail` 的既有约定一致）。
- 未声明为单租户的单进程部署（含桌面版与多用户共享单进程）：SHALL NOT 覆盖共享凭据
  文件，且卡面 SHALL 如实说明该形态下账号仅用于运维工具。

判定缺失或无法判定时 MUST 走「不覆盖」一侧：判反的代价不对称——该生效没生效是可解释、
可修复的；不该生效却生效会让一套共享部署里的所有人悄悄替某个人计费。

#### Scenario: bound key takes effect on the next request

- **WHEN** 用户在托管 cell 内完成绑定
- **THEN** cell 凭据文件中 `LLM_PROVIDER_KEY_FINDDATA` 变为该用户的 key，且下一次模型请求用它计费，dsh 进程不重启

#### Scenario: disconnect falls back to the deployment seed

- **WHEN** 已绑定用户断开词元账号
- **THEN** 凭据重写移除覆盖，`LLM_PROVIDER_KEY_FINDDATA` 回落部署 key，模型车道继续可用

#### Scenario: single-process deployments never override

- **WHEN** 部署形态为单进程且**未**声明为单租户
- **THEN** 绑定不改动共享凭据文件，卡面明示模型车道仍走部署 key

#### Scenario: 单租户部署（机房版）允许覆盖

- **WHEN** 部署显式声明 `SINGLE_TENANT=1`（一客户一实例），客户完成词元账号绑定
- **THEN** 凭据覆盖 SHALL 生效，下一次模型请求记在客户自己的词元账号上
- **THEN** 卡面 SHALL 显示「模型车道按你的词元额度计费」，MUST NOT 显示「仅用于运维工具」

#### Scenario: 单租户下词元不可达时不静默回落

- **WHEN** 单租户部署中客户已绑定词元 key，而词元不可达或该 key 失效
- **THEN** 模型车道 SHALL 如实报「词元不可达 / 凭证失效」，对话不可用
- **THEN** MUST NOT 静默回落到部署级 key——在机房版里那等于把计费方悄悄换成我方
  （托管 cell 形态仍可按既有语义回落；两种形态的正确行为本就不同，判据随形态分叉）

#### Scenario: 共享形态仍然绝不覆盖

- **WHEN** 部署既非 cell 也未声明为单租户
- **THEN** 绑定 MUST NOT 改动共享凭据文件
- **THEN** 缺省行为落在「不覆盖」一侧，且 MUST NOT 被视为配置错误而拒绝启动

## ADDED Requirements

### Requirement: 单租户归属必须显式声明

私有化交付（一客户一实例）SHALL 通过显式配置声明其归属，MUST NOT 由进程形态、
`AUTH_MODE`、或行业线的租户标识（如 `ERP_TENANT_ID`）推断——那些表达的是别的事情，
拿来当归属判据会让不同产品形态互相污染。

#### Scenario: 声明缺失即按共享处理

- **WHEN** 部署没有单租户声明
- **THEN** 系统 SHALL 按共享形态运行（不覆盖共享凭据文件）
- **THEN** 这 MUST NOT 被视为配置错误而拒绝启动——缺省行为是安全的那一侧
