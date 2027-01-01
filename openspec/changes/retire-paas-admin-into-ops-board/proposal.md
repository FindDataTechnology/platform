---
lane: deep
stories:
  - us-ops-one-ability-for-man-and-agent
  - us-ops-honest-degradation
  - us-ops-worknodes-visible-and-count-in-verdict
  - us-ops-no-second-identity
---

# Change: retire-paas-admin-into-ops-board

## Why

平台的运维读数现在挂在**一个旁路控制台**上：`fd-infra-deploy/all-services/prod/ops-console.yaml` —— 一个单文件 Node 服务（`index.js` 以 ConfigMap 形式挂进 Pod），配自己的 Logto 应用、自签 HMAC session cookie、长期 bearer token、cluster-wide `nodes` 读权限，走独立公网域名 `paas-admin.finddatatech.cloud`。

它能在故障时渲染（源挂了显示 stale 而不是白屏，这一点是对的），但**形态**和平台的既有范式相反：

- **身份是第二套**。它自己跑 OIDC 授权码交换、自己签 session cookie、自己维护邮箱/组织白名单。平台已经有会话、组织门与 RBAC 裁决点（`lib/rbac-decision.js`：deny 优先、未知 action fail-closed、策略不缓存以支持撤销即时生效），这里却要另立一套，撤销不同步——把某人移出组织后，旧 cookie 还能读 24 小时。
- **token 模式没有归因**。`OPS_CONSOLE_TOKEN` 是一个长期有效的 bearer；持有它读看板，平台不知道是谁、读了多少、读走了什么。这与「裁决可追溯」直接冲突。
- **能力边界比需求宽**。板子只需要节点的 Ready / 内存 / pressure，却绑定了整个 `nodes` 资源读权限，并顺手把 relay token、billing token、workspace 读权限全塞进同一个进程。
- **代码不在评审与 CI 的路径上**。`index.js` 是 ConfigMap 里的字符串，改一行等于 `kubectl apply`——版本化、评审、回滚全部绕开。
- **读数没有成为能力**。想看「机器还在不在」的 agent 拿不到这份数据，只能各自再写抓取（facet-ops-mcp / wanxing-ops-mcp / wire-ops-mcp 各一条线）。这正是「各产品线分别实现」的形态，与本项目「单一内核」的原则冲突。

平台自己已经有过一次正确答案：`facet/web/public/observability.html` 那张自带控制台页被**物理下线**，13 个区块改由 `<Workbench>` widget 渲染，widget 只能通过 ability op（`facet-runtime-observability` / `obs.*`）取数，不复制查询逻辑、不另造数字（`lib/observability-ops.js`、`lib/platform-board-spec.js`、`lib/board-ops.js`，已上线）。运维看板该走同一条路，而不是继续做第 13 种。

同时，这块板子上的结论没有形成动作闭环，实测（2026-01-02）：`facet.finddatatech.cloud` 502、`platform-demo` pods 0/0 + probe FAIL、`registry-credential-renewal` 停更 50h、`fd-info-ship-spool` 停更 77h、`fleet.work_nodes` 7 台里 6 台静默 8–12h。板子看见了，但没有任何人/agent 被这条结论叫醒——因为结论只活在一个要人主动打开的公网网页上。

## Stories

- `us-ops-one-ability-for-man-and-agent`：运维人员在 board 上看到的判定，与运维岗 agent 经 MCP 读到的判定是同一份（同刻 `level` 与 `items[]` 逐项一致，差异只允许采样时间戳）——「AI 看得到」不再是另写一套抓取的副产品。
- `us-ops-honest-degradation`：采集器或上游断开时，对应 widget 显示错误态与原因、判定降为 `degraded`，页面其余节照常渲染；可读但零行返回 `empty`，绝不画 0。
- `us-ops-worknodes-visible-and-count-in-verdict`：`fleet.work_nodes` 里每台节点的 online/silent 与心跳龄可见，并按账本自带 `staleAfterMs` 计入判定；池内全离线判 `incident` 并给出排查动作（2026-01-02 真实状态：7 台里 6 台静默 8–12h，此前无处可见）。
- `us-ops-no-second-identity`：读面只走平台会话与 `ops.read` 裁决，撤销即时生效、每次读取有身份留痕；平台不再为运维保留第二套 OIDC 应用、自签 cookie 或长期 bearer token。

## Benchmark

- **frontier**：云厂商控制台与 k8s 生态的标准形态——观测数据由稳定的指标/状态层提供，权限裁决到「人」或「服务身份」，每次读取可审计；Grafana 之类的展示层不自己持有集群凭据。平台侧已有先例：`observability.html` 物理下线后逐节迁到 ability op + `<Workbench>` widget（`lib/observability-ops.js` / `lib/platform-board-spec.js`，已上线）。
- **gap**：本仓现状是一个单文件 Node 服务 + 自建 OIDC/HMAC session + 长期 bearer token + 全网 `nodes` 读权限 + ConfigMap 里的代码，agent 拿不到同一份读数。
- **lead_criterion**：同一 ability 被人与 agent 共用且判定逐项一致；撤销即时生效；采集器无登录面、无公网入口；board 的节点/CronJob/工作节点读数与 `kubectl`、`psql` 直读值逐项对齐（不允许 fixture 通过）。
- **milestone**：属于「统一观测与运维面收编」这一战役的收官一步——把平台最后一处旁路控制台并入能力层与内建 board。

## What Changes

- **运维读数变成 ability op**：新增能力 `facet-ops-board`，op 前缀 `ops.*`（`ops.nodes` / `ops.workloads` / `ops.cronjobs` / `ops.workNodes` / `ops.agents` / `ops.billing` / `ops.verdict`）。全部只读，返回与其它 board op 同一套 read envelope：有数据 `{data, sources}`；源不可读 `{ok:false, reason}`；可读但零行 `{empty:true, reason}`——**失败绝不画 0**。
- **采集与呈现分离**：k8s 读数由现有 ops-console 进程降级为**无登录面采集器**（只出带采样时间的结构化快照，无页面、无 token、无公网入口）；判定与渲染在 platform 侧。platform pod 是 `dnsPolicy: Default`，不为了这块板子去改它的网络形状。
- **看板成为平台内建 board**：`lib/platform-board-spec.js` 的 `BOARD_WIDGETS` 增第 13 条 `builtin:ops`（运维岗），每节一个 widget，绑定上面的 op；数据全走 `/api/ability-ops/facet-ops-board/<op>`，由 `<Workbench>` 渲染。运维是平台自身的存在前提，所以是内建 board 而不是可安装 pack；对外分发时再抽 pack（非目标）。
- **权限回到一处**：读面走平台会话 + RBAC（新 action `ops.read`，deny 优先、未知 fail-closed）；agent 面走同一能力的 MCP 投影（`rbac-mcp-adapter`），人看的和 agent 读的是同一份判定。删除 `OPS_CONSOLE_TOKEN`、自建 OIDC 应用与自签 cookie。
- **判定要能叫醒人**：`ops.verdict` 返回红/黄/绿 + 项级证据 + 建议动作；`work_nodes` 的静默节点与停更的 CronJob 计入判定，并从「要人记得打开网页」变成运维岗 agent 的待办来源。
- **退役旧面**：撤 Caddy 的 `paas-admin` 站点、撤 NodePort 与 ConfigMap 代码、撤 Logto 专应用与 token Secret、把 k8s 读权限收窄到采集器实际需要的最小集。

## Capabilities

### New Capabilities

- `ops-capability-board`: 平台运维读数作为一组只读 ability op（`facet-ops-board` / `ops.*`）+ 一条内建 board（`builtin:ops`）的契约：数据源真实性、read envelope 降级语义、判定聚合与建议动作、权限与归因入口、以及「采集器无登录面」的边界。

### Modified Capabilities

- `pack-native-dashboards`（相邻能力，不改其规范）：本 change 不动 pack 自带 dashboard 的资产指针形态，只说明运维 board 走内建 board 而非 pack；两者仍是并列的两个面。
- `agent-rbac`：资源目录新增 `ops.*` 只读 action 与 `ops.view` 组门；未知 `ops.*` action 仍 fail-closed。

## Impact

- **新/改代码**：`lib/platform-board-spec.js`（新增 `builtin:ops` 的 widget 表）、新增 `lib/infra-ops.js`（op 实现，沿用 `lib/board-ops.js` 的 envelope 与源不可读纪律）、`server/routes/ability-ops.js`（注册新能力）、`lib/rbac-resource-catalog.js`（`ops.read`）、`facet/web` 的 board 导航（第 13 条，五语言标题）。
- **采集器**：`fd-infra-deploy/all-services/prod/ops-console.yaml` 改为 collector-only（去 Caddy 站点、去 NodePort 公网、去 OIDC/TOKEN、去页面渲染，只留 `/snapshot.json` 内网读 + `/healthz`），SA 权限收窄。
- **退役**：Caddyfile 的 `paas-admin` 站点块、`ops-console-secrets` 的 Logto/token 字段、`ops-console-code` ConfigMap 里的整份页面代码。
- **数据**：无迁移。`fleet.work_nodes` 读现有 `facet_work` 库（role `fleetwork`），不新建库表。
- **兼容**：旧域名退役期间保留 302 到 platform 运维 board，避免书签立刻 404。
- **依赖**：无新增 npm 依赖。

## Assumptions / Non-Goals

- **非目标**：不做写操作（重启 Pod、改期望态、提 job）——写面仍归各产品线 MCP（facet-ops-mcp / wanxing-ops-mcp / wire-ops-mcp），本 change 只统一**读**面；不引入 Prometheus/Grafana（集群配额贴着天花板的既有判断不变）；不做「打包成可安装的运维 pack」——那是分发阶段的事，形态留好即可；不改 ERP / search-relay 的业务指标归属（它们是各自的 ops 上游，本 board 只做平台基础设施层）。
- **前提**：`/api/ability-ops/<ability>/<op>` 的 read envelope 与 `<Workbench>` widget 渲染是既有能力；采集器进程继续由现有 Deployment 承载，只是瘦身。
- **验收前提**：判据必须跑在真实集群与真实账本上——节点数、CronJob 停更时数、work_nodes 静默数要与 `kubectl` 与 `psql` 直接读出的值逐项对齐，不接受「本地 fixture 通过」。
