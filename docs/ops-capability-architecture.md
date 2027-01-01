# 运维能力的整体构造（Tide 运维岗 + 机器运维能力）

> 口径：平台不提供任何面向运维的公网页面。运维是一个岗位（Tide ops desk）+ 一组面向机器的能力（`ops.*`），人的入口是会话，机器的入口是签名通道。
> 本文件是 `openspec/changes/establish-tide-ops-capability/` 的架构背景，选型结论直接约束该 change 的 design/tasks。

## 1. 先把"自动化运维"分级，才能判断我们在哪一级

自动化不是一个开关，是一条阶梯。每一级都要求上一级的事实可用；跳级做自动化就是在猜。

| 级别 | 能力 | 判据（可验证） | 我们的现状 |
|---|---|---|---|
| L0 | 人肉 SSH 排查 | 靠人记、靠 shell 历史 | **现状**（诊断发生在人的终端里） |
| L1 | 有事实：机器在不在、经历了什么 | 心跳 + append-only 事件可回放 | 只有心跳（`fleet.work_nodes` 7 台里 6 台静默 8–12h 可见，但不知道期间发生什么） |
| L2 | 有判定：能不能自动说"哪里不对" | 判定带 evidence + 区分 `unknown` 与 `ok` | 无（判断散在人脑） |
| L3 | 有诊断：给出根因假设与下一步 | 结论可追到证据链；答不出时敢说"不知道" | 无（agent 每次从零推理） |
| L4 | 有受控动作：能改 | 白名单 + 审批 + 幂等 + 回执 + 回滚 | 无（`ops-console` 明确只读） |
| L5 | 自动闭环：复发故障自动修 | detector 常驻且**不烧 token**，只有新故障唤醒 LLM | 无 |

本 change 的目标是 **L1 + L2 + L3 起步 + L4 分级开闸**，L5 作为下一阶段的形状被写进设计（见 §4）。

## 2. 生态地图：四层，各有成熟答案

把开源生态按"解决运维的哪一段"摆开，会发现成熟度极不均匀：**采集和身份已经标准化，诊断在快速收敛，自动化闭环仍处于论文/早期产品阶段**。

| 层 | 要解决的问题 | 代表项目 | 形态 |
|---|---|---|---|
| A 机器身份与凭据 | 谁在报、能不能撤、凭据放哪 | SPIFFE/SPIRE、step-ca、Teleport | 短证书 + 自动轮换 + 审计 |
| B 事实采集 | 机器此刻是什么状态、发生过什么 | osquery / Fleet、node-problem-detector | 结构化表 + 事件流 |
| C 诊断推理 | 根因是什么、下一步做什么 | HolmesGPT、K8sGPT、kagent、SDO（论文） | agentic loop / 固定 analyzer / detector+playbook |
| D 执行与编排 | 怎么安全地改、改完怎么确认 | StackStorm、Ansible/Salt、Temporal | 事件驱动 workflow + 幂等 + 审批 |

### A. 机器身份：行业共识是"短证书"，不是"长期密钥"

- **Teleport** 的立场很直接：消除长期密钥，用短生命周期证书，"证书会自动过期，因此不需要撤销"；每个 server 有自己的身份，双方互验；所有访问（人 + 机器 + AI agent + MCP）都归到同一条身份与审计线。
- **step-ca** 提供私 CA + ACME + SSH 证书，支持 Postgres 后端、短证书自动轮换，明确建议"host 证书寿命一个月以内、默认 24h"。
- **SPIFFE/SPIRE** 解决的是"凭什么第一次就信你"：node attestor（云实例身份、k8s SA token、一次性 join token、X.509）；它只做认证不做授权，授权要另外一层。

对我们的直接后果（**修正上一版设计**）：上一版提"每台机器一对长期 Ed25519 密钥"，撤销靠撤销指纹——这能归因，但资产还是长期密钥。改为**短证书模型**：

1. 首次注册用**一次性 join token**（SPIRE 语义：用完即废），换取机器身份登记；
2. 平台内 CA 签发 **24h 短证书**，代理自动轮换，私钥本地生成不出机；
3. 撤销 = 撤登记（下一次轮换失败），无需 CRL 分发；
4. 身份命名对齐 SPIFFE（`spiffe://finddata/node/<nodeId>`），未来要接 step-ca/SPIRE 时是换签发方，不是改协议。

不引入 step-ca/SPIRE 作为首版组件（多一套 CA 运维面，且我们节点多在客户内网/NAT 后、无云 attestation 可用），但**语义与接口按它们对齐**。

### B. 事实采集：osquery 的数据模型是标准，Fleet 的管理面不是

- **osquery**：把 OS 状态暴露成 SQL 表（`processes` / `listening_ports` / `disk_encryption` / `programs` / `chrome_extensions`…），还有 `*_events` 表承载历史；`osqueryd` + schedule 就是持续遥测。跨 Windows/macOS/Linux 同一套查询。
- **Fleet（fleetdm）** 是它的管理面：enroll、live query、策略、报表。功能强，但它是**又一个 web 平台 + MySQL + Redis + 前端**——与"不要运维网站"直接冲突，且重。
- **node-problem-detector**：把节点问题变成 k8s `Event`（临时）与 `NodeCondition`（永久），并留出 remedy 生态（Node Health Check + poison-pill 等）。它只覆盖 k8s 节点。

我们的取舍：**取 osquery 的数据模型，不取它的服务器**。代理采集面按 osquery 表对齐（进程、监听端口、磁盘、服务、登录用户、已装组件），"live query"由受控动作 `runDiagnostic` 承载而不是常开一个查询入口。k8s 侧节点问题继续用 NPD 语义（Event/Condition），由同一账本收。

### C. 诊断推理：三种形态，我们只该借形状不该装服务

| 项目 | 形态 | 实测/现状 | 对我们的意义 |
|---|---|---|---|
| **HolmesGPT**（CNCF sandbox，Apache-2.0） | agentic loop，自己决定查什么，60+ toolset，MCP client；默认只读、尊重 RBAC；operator mode 后台 7×24 巡检；写路径（Kubernetes Remediation）每个变更动作都要人工批准 | 19 个注入故障 ×2 轮，判定 31/38 正确，中位 45s | **形状是对的**：只读默认 + 写路径单独授能 + 审批。但它是 Python 服务 + 需要一堆观测/云凭据接入，装进来就多一个"面"和一批凭据 |
| **K8sGPT**（CNCF，Apache-2.0） | 固定 analyzer 扫描 + LLM 解释；operator 有 alpha 级自动修复，但"LLM 从不获得写权限"，operator 自己重取对象、算语义 patch、只允许一个镜像路径、先 dry-run | 6/19 故障上仍报 "No problems detected" | **授权模型值得抄**：模型只产出"意图/建议"，真正的变更由确定性代码生成并在 API 层 dry-run 校验 |
| **kagent**（CNCF） | K8s 原生声明式 Agent（AgentTemplate + Harness + MCP + HITL 审批 + 会话快照/恢复 + 凭据在出口注入不进 agent） | 1.0 已发布 | **架构上与我们重复**：我们已有自己的 ability 内核、会话与 rbac。装它是第二套 agent 平台 |
| **SDO**（论文，开源） | detector → binding → playbook：事故解决后把诊断与处置写成**可执行代码**（playbook）+ 非 LLM 的检索 detector；controller 无 LLM 常驻跑 detector，命中且病因确认才自动修，只有新问题才唤醒 LLM | 复发故障常以 0 token 修完，多故障场景漏修少 10× | **这是我们 L5 的正确形状**：token 成本与"新事故发生数"成正比，而不是与运行时长相乘 |

结论：**不部署 HolmesGPT / K8sGPT / kagent 任何一个**，把三件事吸收进我们自己的运维岗：

1. 只读默认，写路径单列（HolmesGPT）；
2. 变更由确定性代码生成 + 预演校验，模型只给意图（K8sGPT）；
3. 事故解决后把过程沉淀成 playbook 代码 + 非 LLM detector（SDO）——而这恰好是我们 `experience/` 体系已经在做的事，只是还没有"可执行的 detector"这一半。

### D. 执行与编排：要的是 workflow 语义，不是那套中间件

- **StackStorm**（Apache-2.0，Linux Foundation，v3.9.0 Jan 2026）：sensor → trigger → rule → action/workflow，execution 有完整输入输出与日志，packs 以 Git 形态管理。它是"事件驱动自动化"最完整的开源实现。代价：RabbitMQ + MongoDB + Python 微服务 + 2016 年的 st2web，动作在 runner 上无沙箱，RBAC 来自已退役的商业版。
- **Ansible/Salt**：幂等收敛的事实标准。但 Windows 侧要靠 WinRM/PowerShell 远程，而我们已有常驻代理 + 出站通道，再加一层远程执行是重复建设。
- **Temporal**：工作流持久化、重试、补偿的工业答案；但为一个十几台机器的动作面引入 Temporal 集群属于过度配置。

我们的取舍：**动作 = 有状态的工作流记录**（PG 表即可，量级是每天几十条）：`requested → approved → dispatched → accepted → result | failed | expired`，每步留事件，支持幂等键与超时，失败给补偿/回滚。语义对齐 Temporal/StackStorm，实现用我们自己的账本，不引中间件。**收敛（desired state）复用既有 `fleet` 的 git delivery 与租约**，不引 Ansible。

### E. 评测：运维岗本身也要被评测

- **AIOpsLab**（MIT，MLSys'25）：能部署微服务测试床、注入故障、生成负载、导出遥测，并通过 Agent-Cloud Interface 统一对 agent 给问题、收动作、打分；任务分四类：**检测 / 定位 / 根因诊断 / 缓解**。
- 衍生：**DSTBench**（性能类故障：retry storm、cache stampede、灰网）、**SREGym**、**SDOBench**（跨组件、多故障、升级场景）。

对我们的意义不是"部署这套"，而是**拿它的任务分类当 rubric**：运维岗的四项能力分别可评（能不能发现、能不能定位到机器、能不能给出根因、能不能安全缓解），并能用真机小规模注入（停一个服务、塞满磁盘、断网、额度耗尽）做回归。这与我们"ability 必须可评测、可版本化"的原则一致——运维岗不是一个 prompt，是一个有 rubric 的岗位。

## 3. 我们的整体构造

```
                     人（会话）/ agent（能力调用）
                              │
                    ┌─────────▼──────────┐
                    │  Tide ops desk      │  L3 诊断：根因假设 + 证据链 + 下一步
                    │  (岗位，非页面)      │     答不出就说"窗口内无事件"
                    └─────────┬──────────┘
                              │ 只能经 ability 取数/发起动作
        ┌─────────────────────┼──────────────────────┐
        │                     │                      │
┌───────▼────────┐  ┌─────────▼─────────┐  ┌─────────▼──────────┐
│ ops.* 读面      │  │ ops.act 写面       │  │ playbook + detector │
│ nodes/workNodes │  │ 白名单 + 审批门     │  │ 事故沉淀为可执行代码 │
│ nodeEvents      │  │ 幂等 + 回执 + 超时   │  │ 非 LLM 常驻          │
│ verdict(L1/L2)  │  │ 失败补偿/回滚        │  │ (L5 的形状)          │
└───────┬────────┘  └─────────┬─────────┘  └─────────┬──────────┘
        │                     │                      │
        └──────────┬──────────┴──────────┬───────────┘
                   │                     │
        ┌──────────▼─────────┐  ┌────────▼──────────────┐
        │ 事件账本 (append-only)│  │ 机器身份 (短证书/轮换) │
        │ fleet.node_events   │  │ 一次性 join → 24h     │
        │ 心跳只答"在不在"     │  │ 撤销=撤登记            │
        └──────────┬─────────┘  └────────┬──────────────┘
                   │ 出站通道（复用 fleet work 心跳路径）
        ┌──────────▼──────────────────────▼──────────┐
        │ 节点代理（Windows / macOS / Linux）          │
        │ 采集面按 osquery 表对齐；动作白名单执行；回执  │
        └──────────┬──────────────────────┬──────────┘
                   │                      │
        ┌──────────▼─────────┐  ┌─────────▼──────────┐
        │ 机器（win/mac 工作站）│  │ k8s 节点（cheap 集群）│
        └────────────────────┘  └────────────────────┘
```

四条硬规则：

1. **心跳与事件语义分离**：心跳答"在不在"，事件答"经历了什么"；没有事件不等于没问题，必须 `unknown`。
2. **身份短命**：没有任何长期机器密钥；撤销靠停止轮换而不是分发 CRL。
3. **动作必须有回执**：静默失败是最坏结果，超时标 `expired` 并进判定。
4. **经验要能变成代码**：事故解决后不只是写文档，要产出可复跑的 playbook + detector（SDO 形状）。

## 4. L5 的形状（下一阶段，不在本 change 实现）

```
事件账本 ──► detector（无 LLM，常驻，判"这类故障又来了"）
                │ 命中
                ▼
          binding（从实时状态取参：哪台机、哪个服务、哪个版本）
                │
                ▼
          playbook（可执行代码：先核病因，再执行，再验证恢复）
                │ 病因不符 / 无匹配 playbook
                ▼
          ops desk（LLM 介入，只在需要判断时花 token）
                │ 解决后
                ▼
          沉淀：新/修订 playbook + detector（版本化，进 Git）
```

要点：**token 成本与"新事故数"成正比，不与"运行时长"成正比**。这也是我们把"运维经验"放在 `experience/` 但必须补上"可执行"这一半的原因。

## 5. 明确不做的（与选型同源）

- 不做运维网页/看板（见 proposal 与 design D1）。
- 不装 Fleet 服务器、不做 MDM（取 osquery 数据模型即可）。
- 不装 HolmesGPT / K8sGPT operator / kagent（与我们内核重复，且各带一个服务面）。
- 不装 StackStorm / Temporal / Ansible（语义对齐，实现走自有账本）。
- 不做 SSH 堡垒机（人访问机器是另一条线，本能力只管"机器向平台报告"与"平台向机器下动作"）。
- 不引入 Prometheus 全家桶（集群配额贴顶；事件 + 心跳够答"发生了什么"，指标只在需要时由诊断包现采）。

## 6. 路线与判据

| 阶段 | 内容 | 判据 |
|---|---|---|
| P1 事实 | 短证书身份 + join token + 事件账本 + 代理双端上报 | 撤销后下一次上报即失败；`win-xinru2` 静默窗口能被事件回放解释 |
| P2 判定 | `ops.nodes` / `ops.nodeEvents` / `ops.verdict` | 账本不可读时判定必须是 `unknown`，不是 `ok` 或 0 |
| P3 诊断 | ops desk 在会话里答"为什么掉线/最近装了什么"，带证据链 | 答案与账本逐条对齐；无据时明确说无事件 |
| P4 动作 | `runDiagnostic` 先开，再开 `installComponent` / `restartService` | 请求→审批→下发→回执全链路留痕；重复 `actionId` 不重复执行 |
| P5 退役 | ops-console 清单/Caddy 站点/NodePort/自建 OIDC 全清 | 仓库内无第二处自建登录；旧域名不指向运维服务 |
| P6 闭环（后续） | detector + playbook | 一类复发故障可 0 token 自动修复并事后验证 |

## 7. 参考

- Teleport：短证书替代长期密钥、机器与人的统一身份与审计（github.com/gravitational/teleport）
- step-ca：私 CA / ACME / 短证书与自动轮换，Postgres 后端（github.com/smallstep/certificates）
- SPIFFE/SPIRE：node attestation 与一次性 join token 语义（spiffe.io）
- osquery：OS 状态即 SQL 表、`*_events` 历史表（osquery.readthedocs.io）；Fleet 为其管理面（github.com/fleetdm/fleet）
- node-problem-detector：节点问题 → Event / NodeCondition，及 remedy 生态（github.com/kubernetes/node-problem-detector）
- HolmesGPT：CNCF sandbox，agentic 调查、只读默认、写路径需人工批准（github.com/HolmesGPT/holmesgpt）
- K8sGPT operator：LLM 无写权、operator 自算语义 patch + dry-run 的修复授权模型（github.com/k8sgpt-ai/k8sgpt-operator）
- kagent：声明式 Agent/Harness/MCP/HITL（github.com/kagent-dev/kagent）
- SDO：detector → binding → playbook，非 LLM 常驻、按需唤醒（arxiv.org/pdf/2610.14547v3）
- StackStorm：sensor → trigger → rule → action/workflow，execution 留痕（github.com/Stackstorm/st2）
- AIOpsLab：检测/定位/根因/缓解四类任务与 ACI 评测接口（github.com/microsoft/aiopslab）

## 8. 怎么跑（本 change 已实现部分）

```bash
# 1) 运维岗签发一次性 join token（只返回一次，库里只存 hash）
node scripts/ops-cli.mjs identities                       # 看已登记机器
# 服务端：POST /api/ops/join {nodeId, scopes}

# 2) 机器上首注册（私钥本地生成、0600，换来 24h 短凭据）
node scripts/ops-agent.mjs enroll --url http://<platform> --token jt_xxx
node scripts/ops-agent.mjs status                          # 看持有者指纹与到期时间

# 3) 上报（心跳 + 磁盘压力 + 服务状态），到期前自动轮换
node scripts/ops-agent.mjs once --url http://<platform>
node scripts/ops-agent.mjs loop --url http://<platform> --interval 30000

# 4) 人/agent 侧直接问机器（不经任何网页）
node scripts/ops-cli.mjs verdict
node scripts/ops-cli.mjs nodes
node scripts/ops-cli.mjs events --node win-xinru3 --since 24h
node scripts/ops-cli.mjs identities

# 5) 下发受控动作 → 机器在下次上报时领活并回执（首版白名单只有只读 runDiagnostic）
#    服务端：POST /api/ops/act {nodeId, action, args}       ← 人/运维岗，机器不能自己派活
#    机器侧：report 的响应里直接带 pendingActions，代理执行后 POST /api/ops/act-result 自证
node scripts/ops-cli.mjs actions            # 看白名单（每项标明是否改机器）
node scripts/ops-cli.mjs requests           # 看下发/回执账本

# 6) 端到端验收（真 PG + 真代理进程；含"下发→执行→回执"闭环；撤销后上报必须 403）
node scripts/ops-e2e.mjs            # 用 PG（facet_work / fleet schema）
node scripts/ops-e2e.mjs --sqlite   # 无 PG 时的本地演练

# 7) Windows 节点（只出站，计划任务每分钟跑一次 once）
#    .\scripts\ops-agent-windows.ps1 -Url http://<platform> -JoinToken jt_xxx
```

环境变量：

| 变量 | 作用 | 默认 |
|---|---|---|
| `OPS_LEDGER_PG_URL` | 账本库连接（与 `work_nodes` 同库同 schema） | `FACET_WORK_STORE_URL` → `postgres://fleetwork@127.0.0.1:5432/facet_work` |
| `OPS_LEDGER_SCHEMA` | 账本 schema | `fleet` |
| `FACET_HOME` | 代理本地状态根（私钥与凭据） | `$HOME` |
| `OPS_CA_PRIVATE_KEY_PEM` / `OPS_CA_KEY_ID` | 用 KMS/外部托管的 CA 私钥覆盖库里那把（多实例或轮换时用） | 无；否则首启生成一行 `ops_ca` 并复用 |
| `OPS_SERVICE_NAMES` | 代理探哪些服务的存活（逗号分隔，按名字匹配） | POSIX `facet-service,postgres`；Windows `node,postgres` |

装配（生产）：`registerOpsRoutes(app, { service, authorize })`，`authorize({req, action})` 接平台 RBAC——
`ops.join` / `ops.act` 为写面，`ops.view` 为读面；未接线时 fail-closed（503）。
`ops.*` 的 ability 投影已接 `facet/index.js` 的 `registerAbilityOpsRoutes`（与 12 条平台看板同一 envelope）。

### 8.1 三件"不做就会出假象"的机制

1. **CA 必须跨重启稳定**。进程重启换 CA，所有已签发凭据同时验签失败，表现出来是"机器集体掉线"。
   所以 CA 落 `ops_ca` 一张单行表：先读，没有才生成，插入用 `ON CONFLICT DO NOTHING` 后再读一次，
   并发启动以库里那行为准。环境变量可作为覆盖（KMS 托管场景）。
2. **心跳缺口要有机制去记，而不是等人问**。`facet/index.js` 起一个 60s 的 `setInterval`（`unref`），
   扫 `work_nodes` 的静默节点，按 `gapKey = nodeId:lastHeartbeatAt` 幂等写 `heartbeat.gap`——
   同一段静默只记一条，恢复后再掉才是新缺口。这样"三天前就断了"不会变成"刚才才发现"。
3. **动作只有一个入口**。下发走 `POST /api/ops/act`，取活塞在 report 的响应里（不另开轮询面），
   回执走 `POST /api/ops/act-result` 并用 bodyHash 覆盖 `nodeId/actionId/state/result` 自证；
   超时由巡检扫成 `expired` 并留 warn。首版白名单只开只读的 `runDiagnostic`——
   改机器（`installComponent`/`restartService`）要等审批门与幂等在真机跑顺再开。
