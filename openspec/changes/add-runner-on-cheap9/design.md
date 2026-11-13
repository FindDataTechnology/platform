# Design — add-runner-on-cheap9

> 三条都是读代码读出来的，其中两条会改变"这只是配置"的直觉。

## D1 · `carrier:"runner"` 的真实前置：**已部署的 Agent Service + persona 键匹配**

**判断**：把岗位切到 runner 之前，必须先有一个**已部署**的 Agent Service，其 agent 键与岗位 persona 键一致。

**依据**（`openspec/specs/agent-fleet-carrier/spec.md` 与 `agent-runner/registry.js:80-96`）：
定时车道的 persona 回合按解析出的 carrier 路由；`runner` 分支要求「目录含该岗位的 a2a entry」，
且匹配规则是**部署 agent 键对岗位 persona 键**（entry 的 registry path 尾段经 roster 键归一后等于
persona preset；`registry-` 投影前缀 **MUST NOT** 作依据）。不满足则 fail-open 落主链，
回合 detail 带 `carrierFallback=runner-no-entry`。

**推论（必须写进规格，否则会出现"看起来搬了"）**：只把 `carrier` 改成 `runner` 而没部署，
系统**不会报错**——它照常完成回合，只是还在原 cell 上跑。所以验收判据只能是
「回合 detail 的 carrier = remote 且无 carrierFallback」，绝不是"岗位字段已经是 runner 了"。

**反例（已否）**：先改 carrier，再补部署，"反正会自动回退"。
否掉的理由：回退是给**运行期故障**用的安全网，不是给**配置顺序**用的。用它兜配置错误，
等于把「没部署」与「部署挂了」合成同一种可观测形态——两者处置完全不同。

**遗留的真实冲突**：部署要求该 pack 在网关的 packs 里可部署（`metadata.packId`），而内部幕僚团
按 `add-personal-staff-fleet` D7 **不入公开市场**。这条必须在立项时解决：先在**非公开面**
（unlisted / 私有范围）让包可部署，还是放弃 cheap9 这条路线。**这是本 change 的第一个 blocker。**

## D2 · 新分片必须显式把 `AGENT_RUNNER_DEFAULT_ID` 指向既有默认分片

**判断**：cheap9 的容器必须设 `AGENT_RUNNER_FLEET_ID=cheap9` **且** `AGENT_RUNNER_DEFAULT_ID=cheap-1`。

**依据**（`agent-runner/config.js:287,296`）：`fleetRunnerId = AGENT_RUNNER_FLEET_ID || "runner-1"`、
`defaultRunnerId = AGENT_RUNNER_DEFAULT_ID || AGENT_RUNNER_FLEET_ID || "runner-1"`；
而分片过滤是（`registry.js:92`）：

```
(runnerId == null || (a.metadata.runner_id ?? defaultRunnerId ?? runnerId) === runnerId)
```

**只设 fleet id 的后果**：`defaultRunnerId` 退化成 `cheap9` ⇒ 所有**未打标**的部署都解析成 cheap9
⇒ 新分片把全站未打标的 agent 全揽过来。注释里写的"新分片只托管显式 tagged 给它的条目"
**只在显式设了 `AGENT_RUNNER_DEFAULT_ID` 时成立**。

**旁证**：`fd-infra-deploy/all-services/prod/agent-runner-c.yaml` 的注释原文就是
「identity runner-c, fleet default pointed at cheap-1」——现役分片正是这么配的。

**反例（已否）**：不设 default，赌"未打标的本来就没几个"。
否掉的理由：这正是"配置看着对"的形态——它不报错，只是开始多接活；而多接活的后果是
7G 机器上跑起一堆不属于它的 dsh 子进程，最后表现为"cheap9 老是 OOM"而不是"配置错了"。

## D3 · 注册即入选址池：用「故意报小预算」让位，且部署显式点名

**判断**：cheap9 的 runner 报一个**小预算**（`AGENT_RUNNER_RESIDENT_BUDGET_MB` 设 1024–1536，
不是默认 3072），并且幕僚团的部署**显式带 `runnerId: cheap9`**，不依赖自动选址。

**依据**：`gateway/packs.js:1927-1941` —— 部署若不带 `runnerId`，多分片时会用
`scheduler.pickPlacement(board)` 自动选址；而 `gateway/fleet-scheduler.js:72-83` 的选择是
**余量最大的健康分片优先**（`budget_mb_limit - budget_mb` 降序，再比 children 数）。
一个刚上线的空分片余量最大 ⇒ **会被优先选中**，开始承接别人的部署。

**让位做法**：把它的 `budget_mb_limit` 报小，余量自然排在现役分片之后；
同时因为它只为幕僚团服务，容量够一个共宿 pod（`podCost` 160 + 实际 dsh 占用）即可。

**反例（已否）**：注册后不管，等观察。
否掉的理由：本项目对"新机器被自动选中"的教训是——它会以**别人的服务变慢**的形式暴露，
而不是以"我的配置错了"的形式暴露；归因成本远高于一行预算配置。

## D4 · cheap9 上跑裸 docker，与集群解耦

**判断**：不在 cheap9 上装 k3s；用 `docker run` 跑现役同代 runner 镜像，`/data` 挂宿主机目录。

**依据（实测）**：cheap9 = 8C / 7G / 30G（28G 可用）/ Docker 29.9.3 / tailnet `100.64.0.17` /
**非 k8s 节点 / 无公网入口**。现役 `agent-runner-c` 虽然是 Deployment，但它跑的就是
`node agent-runner/index.js` + `/data` 挂载 + `hostNetwork`；换成裸 docker 只是换编排器。

**网络**：只需要被平台网关在 tailnet 内寻址（`base_url` 填 tailnet 地址），
不需要公网入口——企微 webhook 由平台侧收，与这台机器无关。

**反例（已否）**：把 cheap9 并进集群当第四台节点。
否掉的理由：用户已明令禁止 k3s 并网/乱改基建（各机独立 k3s 保持原状）；且为跑一个容器引入节点级
影响面（kubelet、磁盘压力、镜像回收）不成比例。

## D5 · 回滚是三步，不是一步

**判断**：回滚 = ① 岗位 `carrier` 改回 `cell`/`auto`（回合立刻回主链，任务/会话/历史不变）
② 停 cheap9 容器 ③ 部署条目置为停用（**不要**立刻删名册行——留着它，下次再上时不用重建）。

**依据**：`agent-fleet-carrier` 明写「换身体不换会话」：carrier 变更走 reconcile 的原位改写，
task id / 绑定会话 / 执行历史不变。所以回滚是低风险的；真正不可逆的是**部署条目**与**名册行**的语义
（删了下次要重铸端口与凭据）。

**反例（已否）**：出事先删 `agent_runners` 行。
否掉的理由：部署条目里存着 `runner_id` 与端口规划；名册行一删，这些条目就成了悬空引用，
再上线要重新对齐端口段——把一次五分钟的回滚变成一次排障。
