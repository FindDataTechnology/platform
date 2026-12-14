# Tasks

## 1. 设计（不依赖产品决定）

- [x] 1.1 托管卷路由与 `POST /api/projects` 的差别写清（用户不传名、拿不到绝对路径、`WORKSPACE_ROOT` 缺省 501 回滚）。
- [x] 1.2 认领协议明确复用 `fd-workspace-mcp`（claim/renew/release/到期夺取），服务端不实现第二套。
- [x] 1.3 身份与计量接线点写明：`agent-principal-plane` 取 principal，claim 成功写一条计量事件。
- [x] 1.4 把「自助注册 vs 只读演示」这一外部决定显式记录（proposal「明确的外部依赖」段），并说明它只影响准入中间件。

## 2. 实现（阻塞于产品决定）

- [x] 2.1 产品决定落地：**自助注册**（2026-12-01 定，owner=租户、租户隔离；「只读演示」否决）。已写进 proposal「产品决定」段、消解 design Open Questions（无演示 workspace）。准入中间件按自助注册实现（2.4）。
- [x] 2.2 `POST /api/workspaces/hosted`：创建托管目录 + 入账；`WORKSPACE_ROOT` 未设返回 501。验证：单测覆盖创建、重入幂等、未配置回滚。——**已落**（`server/routes/hosted-workspace.js` + `test/hosted-workspace.test.mjs`）：目录 id 确定性（同owner同id/同handle，幂等）、不返绝对路径、未配置 501 不建目录、遍历段 400 拒绝；5+2 单例全绿。
- [x] 2.3 认领端点转发到工作区根租约实现并回填 principal 与计量键。验证：两个 agent 同 unit 并发 claim，一成一败（`reason:"claimed"`）。——**已落**：`claim/renew/release/status` 转发 `WORKSPACE_SERVICE_URL`（同 runner 的 `shared-workspace-claim.js` 契约），host 判定原样透传（200/409 reason:claimed），服务不可达→502 绝不报 ok。单测用假 host 验一成一败 + release 后可认领 + 未配置 501。**计量已接**：claim 成功发一条 `lease.claimed`（payload 带 unit/holder/tenant/principal），release 成功发 `lease.expired`，走萬星既有 fleet ingest（`FLEET_INGEST_URL/ingest`，observer 已注册 `lease.*` kind，无新计费表）；未配置/不可达时降级不发、绝不影响认领判定。单测覆盖：claim 恰好一条且带 principal、409 不发、release 发 expired、ingest 关闭/不可达仍 200。
- [x] 2.4 准入中间件按产品决定实现（自助注册=租户权限；只读演示=演示账号可写、其余只读）。——**已落（自助注册）**：create/claim/status 均校验 `principalOf(req)` 与 tenant 相等，非 admin 跨租户 403；auth off（dev）无 principal 时放行（同全站 graceful-degrade）。单测覆盖非 admin 自租户 200/跨租户 403/admin 跨租户 200。
- [x] 2.5 真跑一次托管工作区多 agent 认领，计量有对应记录（与 `collab-dev-workspace` 4.2 同一验收）。——**已验（2026-12-02，真身份打公网路由 + 真 host）**。部署面：`fd-workspace-service` 镜像 `finddata/fd-workspace-service:sha-c12790e`（hkccr→ccr amd64），作为 platform pod 第三容器侧车，挂同一 `/data`（hostPath `/opt/platform`），`--tenants /data/workspaces/tenant`、`runAsUser 1000`（与 platform 的 node 用户一致）；platform 设 `WORKSPACE_ROOT=/data/workspaces`、`WORKSPACE_SERVICE_URL=http://127.0.0.1:15730`、`WORKSPACE_SERVICE_TOKEN`（secret `workspace-service-secret`，tenant `*` token）。platform 镜像 `sha-ee61d6d`（源 paas e91732698）——pod 内 `grep -c emitLease` = 3。认领实测（登录态 aloadtree@gmail.com 走 `platform.finddatatech.cloud`）：`POST /api/workspaces/hosted {ownerKind:tenant, ownerId:aloadtree@gmail.com}` → 200 `ws_bcf6f803b08d246e7288d05e`，只返 id+handle 不返路径；claim(agentA) → 200 acquired；同 unit claim(agentB) → 409 `reason:"claimed"`；status → running；release → 200；再 claim(agentB) → 200 acquired。认领目录 `/data/workspaces/tenant/aloadtree@gmail.com/.claims/e2e-1796191290260` 与 create 目录同一棵（service c12790e 修了 URL-decode）。计量：萬星 `fleet-observer` 的 `events` 表该 unit 三行——`lease.claimed`(agentA) / `lease.expired`(agentA) / `lease.claimed`(agentB)，source=`platform:hosted-workspace`、agent=`workspace:aloadtree@gmail.com`、payload 带 principal=`aloadtree@gmail.com`；409 不落行（拒绝不入账）。另修两处真机缺陷：侧车 root 建租户目录致 create EACCES（runAsUser 1000）；service 未 unquote 路径段致 claim 落到 `aloadtree%40gmail.com`（c12790e unquote）。