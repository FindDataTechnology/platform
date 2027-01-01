# Design

## D0 · 生态对照与选型（详见 `docs/ops-capability-architecture.md`）

成熟度按 L0 人肉 → L1 有事实 → L2 有判定 → L3 有诊断 → L4 受控动作 → L5 自动闭环。本 change 做 L1/L2 并把 L3/L4 起步，L5 只写形状不实现。

选型结论（四层，均为"借形状不装服务"）：

| 层 | 代表 | 结论 |
|---|---|---|
| 机器身份 | Teleport、step-ca、SPIFFE/SPIRE | 采用**短证书 + 一次性 join + 自动轮换**语义（撤销靠停止轮换，不靠 CRL）；不引入 CA 组件，身份按 SPIFFE 命名留替换点 |
| 事实采集 | osquery / Fleet、node-problem-detector | 取 osquery 的**数据模型**（进程/监听端口/磁盘/服务/已装组件），live query 由受控动作承载；**不装 Fleet 服务器**（它是 MDM 级 web 平台）。k8s 节点问题沿用 NPD 的 Event/Condition 语义，收进同一账本 |
| 诊断推理 | HolmesGPT、K8sGPT、kagent、SDO | **均不部署**（与自有 ability 内核/会话/rbac 重复，且各带一个服务面）。吸收三点：只读默认+写路径单列（HolmesGPT）、变更由确定性代码生成并预演校验而模型只给意图（K8sGPT）、事故沉淀为 playbook + 非 LLM detector（SDO） |
| 执行编排 | StackStorm、Ansible/Salt、Temporal | 采用**有状态工作流**语义（requested→approved→dispatched→accepted→result/failed/expired，幂等键、超时、补偿），落在自有 PG 账本；不引入 RabbitMQ/MongoDB/Ansible/Temporal |

评测借 AIOpsLab 的四类任务（检测/定位/根因/缓解）当运维岗的 rubric，用真机小规模注入做回归。

## D1 · 没有网页：运维面不出公网，人的入口是会话

运维事实（节点、拓扑、账单、每台机器在发生什么）属于内部信息。把它渲染成一个公网域名下的页面，**信息面本身就成了暴露面**——登录门只决定"谁能看"，不改变"这些东西被组织成一个可枚举站点"这件事。原始提案自己写的第一条约束就是 `zero customer-visible surface`，现在的形态已经越过了它。

所以本 change 的硬约束是：

- 平台上**不存在**面向运维的公网页面（无 Caddy 站点、无 NodePort、无对外域名）。
- 人要看，是**问运维岗**：会话里给出结论与结构化表格；要留档就出文档。会话天然带身份与记录，比一个共享 token 的页面更可控。
- agent 要看，走同一组能力（`ops.*` op）。
- 能力本身仍可由内网/控制面调用，但它不再是"一打开就能看到整片集群"的东西。

## D2 · 信任模型：每台机器一个身份，而不是一个共享 token

现状是所有人/所有读者共用一个 `OPS_CONSOLE_TOKEN`：撤销一次等于打断所有读者，且读的人是谁不可知。改成按主机发身份：

| 维度 | 现状 | 本 change |
|---|---|---|
| 凭据 | 一个长期 bearer token | 每台机器一张短期证书（默认 24h，自动轮换），首次用一次性 join token 换取 |
| 存放 | 服务端 Secret 里的明文 token | 私钥本地生成、不出机（0600）；平台只存公钥、证书序列与 scope |
| 撤销 | 换 token = 全体失效 | 撤销单台机器的登记，其下一次轮换即失败（不依赖 CRL 分发、不缓存） |
| 归因 | 不知道是谁读的/报的 | 每次请求可追到 `nodeId` + 凭据用途 |
| 用途 | 读写混用 | scope 分离：`report`（上报）/ `diagnose`（取诊断）/ `action`（执行动作） |

签发与轮换口径（对齐 SPIFFE/step-ca 语义，但不引入它们的组件）：

1. **join**：运维岗为机器签发一次性 join token（用完即废、有过期时间），机器用它换取首次证书，同时登记 `nodeId`、平台、主机指纹与 scope。
2. **短证书**：平台内 CA 签发 24h 证书（私钥在机器本地生成，CSR 上行，私钥不出机）；到期前自动轮换，轮换是常规路径而非异常路径。
3. **请求**：每次上报/动作请求用当前证书签名，附时间戳与 nonce；服务端验链、验序列、按时间窗与 nonce 防重放。
4. **撤销**：撤登记即生效——该机器的下一次轮换失败、当前证书到期作废；需要立即断流时可加短期拒绝名单（内存 + PG，撤销即失效，不缓存）。
5. **命名**：`spiffe://finddata/node/<nodeId>`，将来换签发方（step-ca/SPIRE）时只改签发实现，不动协议与账本。

## D3 · 节点代理：复用现有出站通道，不重造传输

Windows 节点（win-admin / win-xinru2 / win-xinru3）与 mac 节点已经在往 `fleet.work_nodes` 打心跳（`staleAfterMs` 180s），走的是出站通道 —— 这条路已经通了，代理就在它上面扩：

- **心跳**：保持现状语义（在线/静默），不动 `staleAfterMs`。
- **事件上报**：结构化的"发生了什么"，append-only 入账本（见 D4）。
- **受控动作执行**：代理从通道取到动作指令 → 白名单校验 → 执行 → 回执（见 D5）。

采集面最小化：本机状态、服务、端口、磁盘、日志尾部；不抓环境变量、不抓凭据、不抓用户目录内容。需要 root 的动作走单独授权，默认代理以普通用户运行。

## D4 · 心跳与事件分工：一个是"在不在"，一个是"经历了什么"

`fleet.work_nodes` 只有 `heartbeat_at` —— 它答不了「这台机器 12 小时没心跳，是不是在装东西/蓝屏/被关机」。事件账本补这一半：

```
fleet.node_events(node_id, at, kind, payload)
  kind ∈ { agent.start, agent.stop, heartbeat.gap, service.state,
           disk.pressure, login, component.install, action.request,
           action.result, credential.rotate, credential.revoke }
```

- append-only，按 `node_id + at` 索引，保留窗口可配置（默认 30 天）。
- 回放查询：`ops.nodeEvents(nodeId, since, until, kinds[])`，按时间正序返回。
- **判定只从事件与心跳读，不从快照反推**：一个"看不见"的窗口必须是 `unknown`，不能因为没读到事件就当作健康。

## D5 · 受控动作：白名单 + 审批门 + 幂等 + 回执

动作天然危险，所以首版只开三个，且每个都必须过门：

| 动作 | 语义 | 门 |
|---|---|---|
| `ops.installComponent` | 在机器上安装采集/诊断组件（如日志尾部采集、诊断包工具） | `ops.act` + 审批 + 幂等键 |
| `ops.runDiagnostic` | 采集一份诊断包（进程树、磁盘、最近日志尾部、服务状态） | `ops.act` + 审批 |
| `ops.restartService` | 重启一个**已登记**的服务 | `ops.act` + 审批 + 幂等键 |

统一要求：

- **幂等**：每次动作带 `actionId`（客户端生成），重复提交返回同一回执，不重复执行。
- **超时与回执**：代理取到指令后必须回 `accepted → result|failed`（含退出码与摘要），超时未回执标 `expired` 并留事件——**静默失败是最坏结果**。
- **白名单外一律拒**：不在表里的动作名直接拒绝，拒绝本身写 `action.request(denied)` 事件。
- **不留人手按钮**：动作只能经运维岗 agent + 审批发起，不提供"点一下执行"的界面，也没有可被脚本暴力调用的匿名端点。

## D6 · 凭据卫生

- 仓库不放任何真实凭据（沿用原始提案的既有约束）。
- 机器敏感材料（SSH 材料、平台内服务 token）走 `credential-refs` 引用加密存储，**不写成矩阵散落在看板/配置里**。
- 本次退役要清掉的是：`ops-console-secrets` 的 Logto 字段与 `OPS_CONSOLE_TOKEN`、自建 HMAC session 相关代码。清理后仓库里不应再有第二处自建登录实现。

## D7 · 迁移路径与回滚

1. **账本先行**：建 `node_identities` / `node_events`，先只接 `report` scope（代理上报事件，不做动作）。
2. **能力上线**：`ops.*` 读面可用，运维岗在会话里能答「在不在 / 发生了什么」。
3. **退役旧面**：`ops-console` 整份清单下线、Caddy 站点删除、SA 与 Secret 清理。**不设 302**——没有网页可去，旧书签如实 404，`docs/` 说明入口改为会话。
4. **动作开闸**：先只开 `runDiagnostic`（只读、风险最低），验证审批/幂等/回执链路后再开 `installComponent` 与 `restartService`。
5. **回滚**：①②步可独立回滚（账本只增不改，能力下线即可）；③步之后回滚不需要旧代码——旧面已无消费者。

## D8 · 明确不做

- **不做堡垒机**：不代理任意 SSH，不接管人类登录机器的通道。
- **不引入 Prometheus/Grafana**：事件账本 + 心跳够答"发生了什么"，不新增常驻采集器（集群配额贴着天花板的既有判断不变）。
- **不做客户侧运维门户**：客户侧观测走各自 pack 的 `solution-ops/v1` 上游，与本能力是两件事。
- **不把读面渲染成站点**：一旦需要"给人看"，就出会话结论或文档，不重启网页形态。
