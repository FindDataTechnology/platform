# tide-ops-capability

## Purpose

运维是 Tide 的一个岗位加一组针对机器的能力：每台机器有自己的身份与凭据、有常驻代理上报"发生了什么"、有可回放的事件账本、有经审批的受控动作；人的入口是会话语义，平台上不存在面向运维的公网网页。

## ADDED Requirements

### Requirement: 每台机器一个身份，私钥不出机

机器身份 SHALL 为每台主机签发独立**短期证书**（默认 24h，自动轮换），首次注册 SHALL 经一次性 join token（用完即废、带过期）换取；私钥 MUST 在机器本地生成与保存（0600），平台 MUST NOT 收到、存储或记录私钥。上报与动作请求 SHALL 带证书签名、时间戳与 nonce，由平台验链验序列并按时间窗与 nonce 防重放。撤销 SHALL 通过撤登记实现，其下一次轮换即失败，MUST NOT 依赖 CRL 分发或缓存过期。

#### Scenario: 撤销即时生效
- **WHEN** 某台主机的指纹被撤销
- **THEN** 该主机的下一次请求被拒绝（不等待任何缓存过期），并留下 `credential.revoke` 事件

#### Scenario: 重放被拒
- **WHEN** 同一 nonce 的请求被重发
- **THEN** 第二次请求被拒绝并留痕，不产生任何状态变化

#### Scenario: 私钥不外泄
- **WHEN** 检查服务端任意响应、日志与账本记录
- **THEN** 均不包含任何主机的私钥材料

### Requirement: 心跳答在线，事件答经历了什么

平台 SHALL 维护 append-only 的节点事件账本，按 `nodeId + at` 索引，记录代理与机器上发生的事件（代理起停、心跳缺口、服务状态、磁盘压力、组件安装、动作请求与结果、凭据轮换与撤销）。心跳记录（`fleet.work_nodes`）只用于判定在线/静默，MUST NOT 被当作"无事发生"的证据。

#### Scenario: 回放一台静默机器
- **WHEN** 查询某台已静默 12 小时机器的事件
- **THEN** 返回该窗口内的事件序列（含 `heartbeat.gap` 的起点与最近一条事件），按时间正序，可逐条对齐真实发生

#### Scenario: 窗口外不冒充无事
- **WHEN** 查询时间早于事件保留窗口
- **THEN** 返回明确的"窗口外"结果，MUST NOT 返回空数组让读者以为该期间没有异常

### Requirement: 判定区分"看不见"与"健康"

运维判定 SHALL 返回 `ok` / `degraded` / `incident` / `unknown`，每个判定项带 `evidence` 与建议 `action`。事件账本不可读、数据源缺失或超出保留窗口时 SHALL 判为 `unknown` 或至少 `degraded`，MUST NOT 判为 `ok`。

#### Scenario: 账本不可读
- **WHEN** 事件账本连接失败
- **THEN** 判定结果为 `unknown` 并给出原因，读面返回 `ok:false`，不渲染 0 值

#### Scenario: 池内全离线
- **WHEN** 所有登记机器均静默
- **THEN** 判定为 `incident`，`evidence` 写明"池内全离线、无法派活"，`action` 给出排查起点

### Requirement: 动作受控：白名单、审批、幂等、回执

向机器下发动作 SHALL 仅限白名单（首版：`runDiagnostic`、`installComponent`、`restartService`），且 MUST 经过平台审批门、携带幂等键、要求代理回执（`accepted → result|failed`，超时标 `expired`）。白名单外的动作名 MUST 被拒绝并留事件。平台 MUST NOT 提供绕过审批的动作入口或匿名动作端点。

#### Scenario: 未审批不下发
- **WHEN** 调用方尝试跳过审批直接下发动作
- **THEN** 请求被拒绝（403）并写 `action.request(denied)` 事件，机器上不产生任何执行

#### Scenario: 重复提交不重复执行
- **WHEN** 同一 `actionId` 被提交两次
- **THEN** 第二次返回第一次的回执，机器上只执行一次

#### Scenario: 代理未回执
- **WHEN** 代理在超时内未回执
- **THEN** 该动作标为 `expired` 并留事件，判定面呈现该异常，MUST NOT 静默丢弃

### Requirement: 运维面不出公网，人的入口是会话

平台 MUST NOT 以任何公网页面、公网域名或 NodePort 提供运维读数与判定的浏览面。运维读面 SHALL 仅经平台会话鉴权（`ops.view`）与能力调用提供，且每次读取记录调用方身份与 op 名。退役旧面后，旧域名 MUST NOT 指向任何运维服务。

#### Scenario: 旧书签
- **WHEN** 访问既往的 `paas-admin` 域名
- **THEN** 不解析到任何运维服务（如实不可用），不提供重定向到另一个运维网页

#### Scenario: 会话作答
- **WHEN** 运维岗在会话中询问某台机器的在线与经历
- **THEN** 回答来自 `ops.*` 能力且与事件账本逐条对齐；无据可依时明确回答"窗口内无事件"，MUST NOT 臆测

### Requirement: 凭据卫生

仓库与配置 MUST NOT 包含真实机器凭据或平台凭据明文。机器敏感材料 SHALL 经平台凭据引用（credential refs）加密保存并按需取用；一次性刷出的主机私钥 MUST 只出现一次，且不得进入日志、事件账本或仓库。

#### Scenario: 扫描明文
- **WHEN** 对仓库与部署清单做凭据扫描
- **THEN** 不存在共享长期 bearer token、自建 OIDC 应用密钥或机器私钥明文
