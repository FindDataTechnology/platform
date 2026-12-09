# Proposal

## Why

Tide 的验证岗、实施岗、以及任何控制器都需要"真跑一个浏览器"——登录、点击、看渲染、截图取证——作为高质量判据（今天 gate 的 ci/http 探针只能看静态端点回没回 200，验不了"真身份点进去对不对"）。同时这条能力必须**线上公共运转**：跑在我们的 Linux k3s 上、7×24、多任务并发、登录态可复用。现有的 `browser-use` / `browser-lane-service` 是**cell 内的 agent 工具车道**（身份=cell 的 peer 进程、跟着回合、只服务 agent 当工具用），不是"身份化、可被 tide/外部调用、可池化复用"的执行资源。所以需要一条新的**谦面浏览器能力域**，并且为将来加更多浏览器/桌面/手机留出统一接缝。

调研结论（一手核实，2026-12-09）：现成方案成熟，不自造浏览器基建。**只用一个：Steel。**
- **Steel（steel-browser，steel.dev）**：Apache 2.0、Docker 一条命令自托管；**全平台同构**（Linux 集群 + Windows/macOS 桌面节点都跑 `npm install` + 宿主 Chrome）；session/context 复用（登录态跨请求保持）、CDP（可租借自己驱动）、内置截图/PDF/markdown、反检测 + 代理、**可交互实时视图**（鼠标/键盘/URL/切 tab 回传，人能接管过验证码/2FA，同会话续跑）、可导入宿主机 Chrome profile 复用既有登录态；活跃（8080★，当日仍在 push）。**唯一主力 provider。**
- **云端 SaaS（Browserbase/Browserless 等）**：同形态托管版，留作可插拔的可选第三档（不想自托管时用）。
- **不用 ego lite**：它唯一的独有价值"真人接管 + 复用用户日常 Chrome profile"，Steel 的可交互实时视图 + profile 导入已覆盖，多引入一个 provider 不值。

## What Changes

- **新增谦面浏览器能力域 broker**：`resolveUser` 身份化（复用 `facet/session-routes.js` / `facet/mobile-dispatch-routes.js` 的既有 auth 缝），对外提供两种调用形态：
  - **A 判据型**：给一段固定步骤脚本 → 返回 `{pass|fail, 截图/证据}`，可直接作 tide gate 的 acceptance kind。
  - **B 租借型**：`acquire(provider?, owner)` → 返回会话句柄（CDP endpoint / Steel sessionId），调用方自己用 playwright/puppeteer 驱动。
- **provider 两档，用户/调用方可选**：
  - `steel`（自托管，**默认**）——集群内 Docker 服务（Linux），或桌面节点跑同一镜像 + 宿主 Chrome（Win/Mac）；session/context 复用登录态；遇验证码/2FA 交 owner 经可交互实时视图接管；
  - `cdp-cloud`（可插拔）——外部 CDP 端点（Browserbase/Browserless/自建）。
- **登录态复用**：以身份（ownerEmail）为键持久化 Steel context，首次登录后可跨任务复用；登录过期按 provider 能力如实降级（报 `unavailable: context_expired`），不假成功；需真人介入的步骤交 owner 经可交互实时视图在同一会话续跑。
- **tide gate 接线**：gate 的 acceptance 增加一类"浏览器步骤"判据，经本域 A 形态执行；`buildAcceptanceProbe` 增加对应 kind。
- **部署**：Steel 作为一个服务进 `fd-infra-deploy`（独立 pod/Docker，NodePort 或集群内 service），凭据/隔离/配额沿用既有 Pod 级命名空间与 secret 模式。

**不与现有浏览器车道重叠**：`browser-use`/`browser-lane-service` 继续服务 cell 内 agent 工具场景；本域是**身份化的外部可调执行资源**，二者共存、不互替。若将来收敛，再单独提 change。

## Capabilities

### New Capabilities
- `browser-capability-domain`: 谦面身份化的浏览器执行资源域——按 owner 解析 provider（steel/cdp-cloud），A（判据：步骤→pass/fail+证据）与 B（租借：句柄→自驱动）两种形态，登录态 context 复用与跨 owner 隔离，作为 tide gate 与外部控制器的浏览器判据/执行面。
- `browser-provider-steel`: Steel 自托管 provider 的部署与接线契约——容器化到 k3s、session/context API 适配到本域 broker、可交互实时视图真人接管、健康与配额。

### Modified Capabilities
- `task-flow`（若在 specs/ 下存在 acceptance kind 词表）: 新增 `browser-steps` acceptance kind——给步骤脚本，经浏览器域 A 形态执行判 pass/fail。

## Impact

- 新增：`facet/browser-domain/`（broker + provider 适配）、`server/browser-steps-probe.js`（tide gate acceptance kind）、`fd-infra-deploy/all-services/steel/`（部署）。
- 修改：`server/tide-gate-probes.js` / `server/tide-acceptance-probe.js`（接 acceptance kind）、`task-flow.js`（若 kind 词表在此）。
- 依赖：Steel（Apache 2.0，自托管 docker 镜像）。
- 运维：Steel pod 的内存/并发、反检测指纹调优、登录态过期轮换、可交互实时视图入口的 owner 鉴权。全部写进 design 的运维/安全边界。
