## 状态：**后置（2026-11-12 用户裁决）**

用户选定「先让团队在平台现有 cell 上跑通，cheap9 后置」。本 change 保留为调研与设计留档，
**不执行**，因为它的 0.1 前置（包可部署）与 `add-personal-staff-fleet` D7（内部团不入市场）今天冲突。

先读这三条再重启本 change：

1. `carrier:"runner"` 的真实前置是**已部署的 Agent Service + persona 键匹配**，不是改字段（D1）。
2. 新分片必须显式 `AGENT_RUNNER_DEFAULT_ID=cheap-1`，否则全揽未打标部署（D2）。
3. 注册即入选址池，空机器会被优先选中；用故意报小预算让位（D3）。

## Why

用户要求团队「常驻 cheap9」。这条要动的是**回合在哪台机器上执行**，而本仓的机制与直觉不同：

- 舰队岗位的执行载体是 `carrier: "cell" | "worker" | "runner"`（`agent-fleet-carrier`）。
- `carrier:"runner"` **不是**"改个字段就搬"：它要求目录里存在一个**已部署的 Agent Service**，
  且该 entry 的 agent 键与该岗位的 persona 键一致（匹配规则在 spec 里逐字写明：拿 `registry-` 前缀的
  catalog id 当依据是错的）。不满足就 **fail-open 落回主链**，只在回合 detail 留一个
  `carrierFallback` 标记。

所以"搬到 cheap9"= 注册一台 runner + 把五个岗位各部署成 Agent Service 并显式点名该 runner +
把舰队 carrier 设为 runner。少了任何一步，**表面上配好了，实际还在原 cell 上跑**——
这正是本项目反复吃过的"声明≠挂载"。

## What Changes

- **注册 cheap9 为一个 runner 分片**：`agent_runners` 一行（`id=cheap9`、`base_url` 走 tailnet、
  `port_base/port_span` 与容器一致），经既有 `runnerUpsert` 的 HTTP 面写入。
- **在 cheap9 上跑裸 docker**（它不是 k8s 节点）：镜像取现役同代，`/data` 挂宿主机目录，
  只需被平台网关在 tailnet 内寻址——**不需要公网入口**。
- **两个必须显式设的分片环境变量**（缺一即出事，见 design D2/D3）：
  `AGENT_RUNNER_FLEET_ID=cheap9`、`AGENT_RUNNER_DEFAULT_ID=cheap-1`；并把
  `AGENT_RUNNER_RESIDENT_BUDGET_MB` 故意报小，让自动选址把它排在最后。
- **五个岗位部署成 Agent Service 并点名 `runnerId: cheap9`**，再把这支舰队的岗位 `carrier` 设为 `runner`。
- **判据钉死**：回合 detail 的 carrier 必须是 `remote`，且不得出现 `carrierFallback`；
  只看"岗位字段是 runner"不算搬成功。

## Non-goals

- 不把平台本体（gateway + cell + Mongo + PG）搬到 cheap9——7G 装不下，且智语/网页/企微需要平台侧入口。
- 不让 cheap9 承接**其它**部署：本 change 的部署显式点名 runnerId，不依赖自动选址。
- 不改 `carrier` 的语义（fail-open 就保留 fail-open；要的是判据能看见它）。
- 不做桌面机位（`desktop-*`）：那是桌面发行版的形态，cheap9 是 Linux 服务器。

## Impact

- 代码：预期零改码——`runnerUpsert`、deploy 的 `runnerId`、`carrier` 解析全部在产；本 change 是配置 + 部署 + 判据。
- 数据：`agent_runners` 加一行；五个 Agent Service 部署；舰队岗位的 `carrier` 列改写。
- 容量：cheap9 = 8C / 7G / 28G 可用；一个同 pack 共宿 pod（`podCost` 160，`maxInflight 1`）绰绰有余。
- 风险：注册新分片会把它加进**自动选址的候选池**（`pickPlacement` 取余量最大的健康分片）——
  见 design D3 的让位做法。
- 回滚：岗位 carrier 改回 `cell`（回合立即回主链，任务/会话/历史不变）+ 停 cheap9 容器 + 名册行留作记录。
