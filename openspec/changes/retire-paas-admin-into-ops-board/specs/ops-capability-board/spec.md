# ops-capability-board

## Purpose

平台的运维读数由一组只读 ability op（`facet-ops-board` / `ops.*`）提供，并由一条内建 board（`builtin:ops`）呈现：人与 agent 读同一份判定，采集器无登录面与公网入口，权限裁决与身份归因回到平台单点。

## ADDED Requirements

### Requirement: 运维读数以只读 ability op 提供

平台 SHALL 以能力 `facet-ops-board` 提供 op `ops.nodes`、`ops.workloads`、`ops.cronjobs`、`ops.workNodes`、`ops.agents`、`ops.billing`、`ops.verdict`，全部只读，经 `/api/ability-ops/facet-ops-board/<op>` 供 board 渲染，并经同能力的 MCP 投影供 agent 调用。任何 op MUST NOT 携带写语义（重启、改期望态、触发任务）。

#### Scenario: 人与 agent 读到同一份判定
- **WHEN** 运维人员在 board 上读取 `ops.verdict`，同一时刻 agent 经 MCP 调用同一 op
- **THEN** 两侧返回同一 `level` 与同一 `items[]`（字段与数值逐项一致），差异只允许采样时间戳

#### Scenario: 拒绝写语义
- **WHEN** 调用方请求 `ops.*` 下的写形态（如 `ops.restart`）或不存在的 op 名
- **THEN** 路由返回 404/400 并不产生任何集群状态变更

### Requirement: 每个读数指向真实源，源不可读不得画 0

每个 op SHALL 读一个真实数据源：collector 快照（k8s 只读投影）、`facet_work`.`fleet.work_nodes` 账本、wanxing observer board、platform 自身用量与账单聚合。返回 MUST 使用统一 read envelope：有数据 `{data, sources}`；源不可读 `{ok:false, reason, code}`；可读但零行 `{empty:true, reason}`。

#### Scenario: 采集器不可用
- **WHEN** collector 被 scale 到 0 或其快照带 `__error`
- **THEN** `ops.nodes` 返回 `ok:false`（附原因与 `lastOkAt`），board 对应 widget 显示错误态与原因，页面其余节照常渲染，且 `ops.verdict` 至少降为 `degraded`

#### Scenario: 账本可读但确实没有节点
- **WHEN** `fleet.work_nodes` 查询成功且零行
- **THEN** `ops.workNodes` 返回 `empty:true` 并说明「账本无任何节点」，不得返回 `data: []` 让读者误以为「节点都在但没异常」

### Requirement: 工作节点在线状态以账本自带阈值为准

`ops.workNodes` SHALL 用 `fleet.work_nodes` 行内 `staleAfterMs`（缺省 180000）判定 `online` / `silent`，`ageSeconds` 由行内 `heartbeat_at` 与服务端当前时间算出。看板 MUST NOT 另立一套阈值或从别的信号推断在线。

#### Scenario: 心跳超阈
- **WHEN** 某节点 `now - heartbeat_at > staleAfterMs`
- **THEN** 该节点 `state = "silent"` 并携带 `ageSeconds`，计入 `ops.verdict`

#### Scenario: 池内全离线
- **WHEN** 所有节点均 `silent`
- **THEN** `ops.verdict.level = "incident"`，`evidence` 明确「池内全离线，无法派活」，并给出排查建议动作

### Requirement: 判定可执行，未知不等于健康

`ops.verdict` SHALL 返回 `level`（`ok` / `degraded` / `incident` / `unknown`）与 `items[{id, level, evidence, action}]`。红压黄压绿：工作负载 `ready=0`、probe FAIL、CronJob 超龄（含 suspend）、池内全离线为红；源 stale、部分节点静默、错误率超阈、24h 有 evict/OOM、ArgoCD 非 Synced 为黄。判定自身读不到时 MUST 返回 `unknown` 与原因。

#### Scenario: 判定数据不全
- **WHEN** 半数以上数据源不可读
- **THEN** `level = "unknown"`，`items` 保留可读项并标注缺项，MUST NOT 返回 `ok`

#### Scenario: 停更的定时任务
- **WHEN** 被监视的 CronJob 距 `lastSuccessfulTime` 超过其允许龄（或处于 suspend）
- **THEN** 该 item `level = "incident"`，`evidence` 含停更小时数与阈值，`action` 指向「检查作业本身是否静默停止成功」

### Requirement: 权限单点，归因可查

读面 SHALL 走平台会话与 `ops.read` action 的 RBAC 裁决（deny 优先、未知 action fail-closed），MCP 投影使用同一裁决。每次读取 SHALL 记录调用方身份与 op 名。平台 MUST NOT 为此能力维护第二套身份体系（独立 OIDC 应用、自签会话 cookie、长期 bearer token）。

#### Scenario: 无权限账号
- **WHEN** 非运维组账号打开运维 board
- **THEN** widget 显示无权限状态而非数据，且该次拒绝留痕

#### Scenario: 撤销即时生效
- **WHEN** 某账号被移出运维组
- **THEN** 其下一次读取即被拒绝，不依赖任何缓存过期

### Requirement: 采集器无登录面、无公网入口

承载 k8s 只读采集的进程 SHALL 只输出带 `sampledAt` 的结构化快照（内网 ClusterIP 可达），MUST NOT 渲染页面、MUST NOT 持有登录态、MUST NOT 暴露公网域名或 NodePort。其 ServiceAccount 权限 SHALL 收窄到该快照所需的最小资源集合（nodes 读、本命名空间 deployments/pods/events/cronjobs 读、指定 ArgoCD application 读）。

#### Scenario: 从公网探测采集器
- **WHEN** 外部请求旧 `paas-admin` 域名或采集器的 NodePort
- **THEN** 旧域名 302 到平台运维 board；采集器没有任何公网可达路径

#### Scenario: 采集器凭据缺失
- **WHEN** `OPS_CONSOLE_TOKEN` 与 Logto 相关 env 被撤下
- **THEN** 采集器仍能启动并出快照，启动日志声明 collector 模式
