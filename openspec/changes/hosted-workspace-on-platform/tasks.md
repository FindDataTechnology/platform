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
- [ ] 2.5 真跑一次托管工作区多 agent 认领，计量有对应记录（与 `collab-dev-workspace` 4.2 同一验收）。——**计量代码已落（2026-12-02，走 `FLEET_INGEST_URL` 发 `lease.claimed`/`lease.expired`），但真 cell 记账仍未取证**。既有进度：路由已上产(2026-12-01)、认领接线对真 host 已验；代码随 `sha-8b66565`（base dcb983699）滚到 cheap fd-prod `platform` pod，pod 内 `/app/server/routes/hosted-workspace.js` 在位、`ORDER BY joined_at, rowid` 修复在位；公网 `POST platform.finddatatech.cloud/api/workspaces/hosted` → 401（路由live、auth门，非404）。本地起真实 `fd-workspace-service` 端到端跑通 create/claim-成/claim-409/status/release-再认领。**仍缺**：prod `WORKSPACE_ROOT` / `WORKSPACE_SERVICE_URL` / `FLEET_INGEST_URL`+`FLEET_INGEST_TOKEN` 均未配（pod `printenv` 空），故真 cell 多 agent 认领与萬星计费行仍未取证；待配 env + 部署 host 后补。