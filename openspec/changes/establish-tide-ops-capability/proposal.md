---
lane: deep
stories:
  - us-machine-identity-per-host
  - us-node-events-replayable
  - us-ops-agent-answers-without-web
  - us-controlled-component-install
---

# Change: establish-tide-ops-capability

## Why

当时的做法有据可查：`openspec/changes/archive/2026-09-29-add-ops-console`。2026-09-26 部署日，Jenkins executor 卡死、Harbor 离线、构建 OOM、dsh crash-loop（`restarts=0` 而 liveness 全绿）全靠 `kubectl`/`ssh`/`curl` 手工诊断；通用看板（Rancher/Headlamp/k9s）被明确排除，因为当天的故障都落在 fd 特有竖链（build → image → GitOps → pod → app probe → relay quota），没有通用工具能拼出来。于是做了一个**内部只读单页 + 轮询快照**：它的原始约束写得很清楚——`Internal-only by decision: zero customer-visible surface`、只读无 exec、repo 不放凭据。

**漂移发生在"长出更多板块"的过程中**：它从一张部署日速查单页，长成带登录门的公网运维门户（`paas-admin.finddatatech.cloud`），板上又叠了 fleet / billing / pack-usage / ERP metrics。于是今天同时存在三个问题：

1. **内部运维事实被做成对外可达的页面**。哪怕有登录门，这也把「集群节点、部署拓扑、账单、节点在线状态」组织成了一个公网可枚举的信息面——原始提案自己的第一条约束就被破了。
2. **它仍然不是能力**。运维岗 agent 拿不到这些读数；想看「机器还在不在」还要各自再写抓取（facet-ops-mcp / wanxing-ops-mcp / wire-ops-mcp 各一条线）。「我看不到，AI 也看不到」描述的就是这个形态。
3. **它只看见"状态"，看不见"发生了什么事"，也不能做任何事**。板子能显示某台机器 12 小时没心跳，但答不出这 12 小时它经历了什么，也没有能力上去装一个能回答这个问题的组件。

运维的本来面貌是：**一个岗位 + 一组针对机器的能力**——知道每台机器是谁、凭什么被信任、此刻在发生什么，并能对它做受控的动作。这不需要一个网站。

## Stories

- `us-machine-identity-per-host`：每台机器有自己的身份与凭据，首次用一次性凭证注册、之后自动轮换，可撤销；私钥不出机；任何一次上报或动作都能追到"哪台机器的哪次凭据使用"。
- `us-node-events-replayable`：机器上的代理把"发生了什么"（服务起停、磁盘、登录、组件安装、指令执行）作为事件 append 进账本，可按机器、按时间回放；心跳只回答"在线"，事件回答"经历了什么"。
- `us-ops-agent-answers-without-web`：运维岗 agent 经会话回答「机器还在不在 / 这台为什么掉线 / 最近装了什么」，读数与判定来自同一组能力；平台上**不存在**一个面向运维的公网网页。
- `us-controlled-component-install`：向机器安装观测/诊断组件（或执行重启、取诊断包）是能力动作，必须带审批门、幂等键、超时与回执；失败如实回滚并留事件；不提供"点一下按钮就执行"的人手入口。

## Benchmark

- **frontier**：成熟基础设施的做法是「每主机身份 + 常驻 agent + 事件账本 + 受控动作」，而不是「一个共享 token 的网页」——各家云的 Systems Manager / SSM、Salt、以及 Fleet 的执行面都是这个形状：凭证按主机发放并可撤销，动作有审批与回执，读面属于控制面 API 而非对公众的门户。
- **gap**：本仓现状是一个共享 bearer token + 自建 OIDC 的公网单页，没有任何机器身份、没有事件账本、没有受控动作；agent 侧读不到。
- **lead_criterion**：① 无任何公网运维网页；② 每台机器的上报与动作可归因到主机凭据，撤销后立即失效；③ 任意一台机器「最近发生了什么」能在一次会话里答出来且与事件账本逐条对齐；④ 组件安装有审批、幂等、回执、可回滚。
- **milestone**：运维能力战役的地基——先把机器身份与事件账本立起来，替掉那套公网页面；受控动作集在下一 milestone 扩展。

## What Changes

- **机器身份（machine identity）**：每台主机一张**短期证书**（默认 24h，自动轮换），首次经一次性 join token 换取；私钥在机器本地生成（0600）不出机，平台只存公钥、证书序列与指纹、用途 scope（`report` / `diagnose` / `action`）。撤销 = 撤登记，其下一次轮换即失败（沿用 `lib/rbac-decision.js` 的"策略不缓存"纪律），不依赖 CRL 分发。命名按 SPIFFE（`spiffe://finddata/node/<nodeId>`），将来换签发方（step-ca/SPIRE）不动协议。
- **节点代理（node agent）**：机器上常驻，出站长连接（不要求入站可达），职责三条：心跳、事件上报、受控动作执行。采集面最小化（本机状态、服务、端口、磁盘、日志尾部），需要 root 的动作单独授权。
- **事件账本（node events）**：append-only，按 `nodeId + at` 索引，保留可回放窗口；心跳与事件分离——心跳答在线，事件答经历。判定与排查都以事件为据，不从快照反推。
- **运维能力（ops ability）**：读面 `ops.nodes` / `ops.nodeEvents` / `ops.workNodes` / `ops.verdict`，写面 `ops.installComponent` / `ops.runDiagnostic` / `ops.restartService`；全部经平台 action gate（审批门）与审计，不提供人直连入口。
- **人的入口是会话，不是网站**：退役 `paas-admin` 与其公网域名、NodePort、自建 OIDC 应用、长期 token；运维岗 agent 在会话里给结论（含结构化表格），需要留档时出文档，不做对外页面。
- **凭据卫生**：仓库不放任何真实凭据；确需存放的机器敏感材料（如 SSH 材料）走平台 `credential-refs` 引用，散落的明文一律视为缺陷。

## Capabilities

### New Capabilities

- `tide-ops-capability`: 运维作为「机器身份 + 节点代理 + 事件账本 + 受控动作 + 会话入口」的整体契约：凭据签发/轮换/撤销与私钥不出机、心跳与事件的分工、动作的审批/幂等/回执/回滚、以及「平台上不存在公网运维网页」这条硬约束。

### Modified Capabilities

- `agent-rbac`：新增 `ops.*` 读/写 action 与 `ops.view` / `ops.act` 组门；未知 `ops.*` action 继续 fail-closed；写 action 额外要求审批门。

## Impact

- **新/改代码**：新增 `lib/node-identity.js`（密钥签发、指纹、scope、撤销）、`lib/node-events.js`（append-only 账本读写与回放）、`lib/ops-ops.js`（读/写 op 实现，复用 `lib/board-ops.js` 的 read envelope）、`server/routes/ops.js`（会话鉴权 + action gate + 审计）；节点代理复用现有 `fleet-git` 与 `win-*` 节点的上报通道，不新起一套进程模型。
- **退役**：`fd-infra-deploy/all-services/prod/ops-console.yaml` 整体下线（含 ConfigMap 代码、NodePort、Logto 专应用、token Secret）；`tools/host/edge/Caddyfile` 删 `paas-admin` 站点；SA 权限取消。
- **数据**：新增 `fleet.node_identities`、`fleet.node_events`（在现有共享 PG 实例内，role/schema 隔离，不新建实例）；`fleet.work_nodes` 保留为"在线视图"，由事件账本补充"经历"。
- **兼容**：旧书签直接 404（**不 302 到网页**——没有网页可去）；`docs/` 留一页说明运维入口改为会话。
- **依赖**：无新增 npm 依赖（Ed25519 用 `node:crypto`）。

## Assumptions / Non-Goals

- **非目标**：不做通用 SSH 跳板/堡垒机；不做 Prometheus/Grafana 采集器（集群配额贴着天花板的既有判断不变）；不把运维能力做成可安装 pack（对外分发时再抽）；不做"给客户看的运维门户"——运维是内部能力，客户侧观测走各自 pack 的 ops 上游（`solution-ops/v1`）。
- **前提**：机器可达性沿用现有 tailnet + 出站通道；Windows 节点（win-admin / win-xinru2 / win-xinru3）与 mac 节点已有心跳上报，代理在这条通道上扩事件与动作，不重造传输。
- **风险**：动作能力天然危险。首版只开三个白名单动作（装采集组件、取诊断包、重启指定服务），每个都必须有审批与回执；未列入白名单的动作一律拒绝，且拒绝也要留事件。
