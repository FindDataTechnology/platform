# Design

## D1 · 位置：平台内建 board，不是 pack，不是独立服务

三条路都成立，选内建 board：

| 方案 | 判据 | 结论 |
|---|---|---|
| 独立控制台（现状） | 身份第二套、代码不在 CI、能力边界宽 | 退役 |
| 可安装 pack（`dashboards[]` 自带资产） | 运维是平台自身的存在前提，不是可选择的商品；装一个 pack 才能知道集群是否健康，顺序颠倒 | 非目标，留形态 |
| **平台内建 board（`builtin:ops`）** | 与 12 条既有 builtin/layer 看板同形：widget 绑 ability op，随平台发布，受 RBAC | **采用** |

运维 board 回答的是「这个平台此刻能不能干活」，它必须先于任何 pack 存在。对外分发（客户自建运维台）时，同样的 op 表可以整体抽成 pack——那是分发阶段的事，不在这里预支。

## D2 · 采集与呈现分离：collector 无登录面

`platform` Pod 是 `dnsPolicy: Default`（注释已写明：集群 CoreDNS 对外名返回陈旧 A 记录，所以钉死直连上游），它拿不到 `kubernetes.default.svc`。不改它的网络形状，而是把职责切开：

- **collector（现有 ops-console Deployment 瘦身）**：只做只读采集——k8s API（nodes / 本 ns deployments、pods、events、cronjobs / argocd application）→ 一份带 `sampledAt` 的结构化快照 → 内网 `GET /snapshot.json`（ClusterIP only，NodePort 撤掉）。**没有页面、没有登录、没有 token、没有公网入口。**
- **ability（platform 内）**：消费快照 + 读 PG 账本 + 读 observer board，产出 op 结果与判定。审计与身份只在这里发生。
- 采集失败时快照带 `__error` 与 `lastOkAt`，ability 把源标 stale——**一条读不到的源必须让判定变黄，不能让整页消失，也不能画 0**（这是旧板的正确遗产，保留）。

这个切法还顺手解决了「权限比需求宽」：collector 的 SA 只需要 `nodes` 读 + 本 ns 的 deployments/pods/events/cronjobs 读 + argocd application 读，不再需要任何下游 token（relay/billing 由 platform 自己读，它本来就有）。

## D3 · op 清单与数据源（每个都指到真源）

| op | 数据源 | 关键字段 | 现状实测值（2026-01-02） |
|---|---|---|---|
| `ops.nodes` | collector 快照 ← k8s `/api/v1/nodes` + metrics-server | `name, ready, memUsageRatio, pressure, allocatable` | 8 节点全 Ready；24h evict/OOM 1 |
| `ops.workloads` | collector 快照 ← deployments/pods + argocd app | `replicasReady/replicas, imageTag, probe{ok,ms}, gitops{sync,health}` | platform 1/1 probe ok；platform-demo 0/0 probe FAIL |
| `ops.cronjobs` | collector 快照 ← `batch/v1` cronjobs | `name, schedule, suspend, lastSuccessAt, ageHours, stale` | registry-credential-renewal 50h、fd-info-ship-spool 77h（阈 26h/3h） |
| `ops.workNodes` | PG `facet_work`.`fleet.work_nodes`（role `fleetwork`） | `nodeId, ageSeconds, state(online/silent), harness, spaces, capabilities, staleAfterMs` | 7 台：1 online（mac-steward-duty 2s）、6 silent 8–12h |
| `ops.agents` | wanxing observer `GET /api/fleet/v1/board` 投影 | `states{}, runners{children,queued,budget}, turns, errors, wake p50/p95, ingestLag` | 128 agent（serving 1/resident 3/unknown 124），1810 turns / 950 errors |
| `ops.billing` | platform 自身 `/api/ops/pack-usage` + billing board | `balances[], weeklyActivePacks, keyRefs` | 板子既有字段 |
| `ops.verdict` | 以上聚合 | `level(ok/degraded/incident), items[{id,level,evidence,action}], staleSources[]` | — |

`ops.workNodes` 是本 change 补上的**新读数**：它此前只存在于账本里，没有任何面展示。判定规则直接取账本自带的 `staleAfterMs`（180s），不另立阈值——账本说什么算掉线，看板就说什么算掉线。

## D4 · 判定要能叫醒人（`ops.verdict`）

聚合规则沿用「红压黄压绿」，并且**未知不等于健康**：

- `incident`（红）：任一工作负载 `ready=0`、任一 probe 明确 FAIL、任一 CronJob 超龄且非 suspend（suspend 按超龄算：日更备份被关掉是主动的数据暴露）、`workNodes` 全部 silent（池内全离线 = 派不了活）。
- `degraded`（黄）：源 stale、`workNodes` 部分 silent、agent 错误率超阈、24h 有 evict/OOM、ArgoCD 非 Synced。
- `ok`：以上皆无 **且** 所有源都在新鲜窗口内。

每条 item 带 `evidence`（数值 + 采样时间 + 来源 id）与 `action`（一句话建议动作，如「重启 platform-demo 或从 prod 清单摘除」「检查 win-xinru2 的心跳进程」）。运维岗 agent 拿到的不是一堆数字，而是「现在该做什么」；人打开 board 看到的是同一份。

## D5 · 权限与归因

- **读面**：`/api/ability-ops/facet-ops-board/<op>` 走平台会话；新 action `ops.read` 进 `lib/rbac-resource-catalog.js`，默认给运维组，其它组 deny。未知 `ops.*` action 继续 fail-closed（不新造裁决路径，复用 `lib/rbac-decision.js`）。
- **agent 面**：同一能力经 `rbac-mcp-adapter` 投影成 MCP 工具，agent 的调用与人的浏览产生同一族审计记录（谁、何时、读了哪个 op、什么判定）。删除 `OPS_CONSOLE_TOKEN` 之后，「谁读的」第一次成为可回答的问题。
- **collector 面**：ClusterIP only、无鉴权是**有意为之**——它不含数据判定、只有原始快照，且只在集群内可达；它不对外，也没有第二个消费者。

## D6 · 迁移顺序与回滚

1. **只读双跑**：collector 瘦身（保留旧页面直到第 3 步）；ability + `builtin:ops` 上线；用判据脚本把新旧两侧同刻读数逐项对齐。
2. **切换入口**：`paas-admin` 域名 302 到 platform 的运维 board；观察一个采样周期。
3. **退役**：删 Caddy 站点块、NodePort、ConfigMap 页面代码、Logto 专应用与 token 字段；SA 收窄。
4. **回滚**：任一步失败只回滚 1→2 步的入口（Caddy 块在 git 里，一条 apply；collector 的旧页面在第 3 步之前都还在）。第 3 步之后的回滚不需要旧代码——board 已是唯一面。

## D7 · 明确不做的三件事

- **不合并写面**。facet-ops-mcp / wanxing-ops-mcp / wire-ops-mcp 是各产品线的操作面（发布、启停、登记），它们的鉴权与审计对象不同。运维 board 只统一「看」，不越界到「动」。
- **不引入 Prometheus/Grafana**。集群配额贴着天花板的既有判断不变；本 board 用「轮询 → 快照 → 只读信封」的既有纪律，不新增常驻采集器。
- **不把 ERP / search-relay 业务指标搬进来**。它们各有 ops 上游（`solution-ops/v1`），属领域 pack 的看板（见经验 `facet-domain-dashboard-pack-owned-ops-upstream`）。本 board 只到平台基础设施层，需要时以链到对应 pack 看板的方式呈现。
