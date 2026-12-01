# Tasks

## 1. 设计（不依赖产品决定）

- [x] 1.1 托管卷路由与 `POST /api/projects` 的差别写清（用户不传名、拿不到绝对路径、`WORKSPACE_ROOT` 缺省 501 回滚）。
- [x] 1.2 认领协议明确复用 `fd-workspace-mcp`（claim/renew/release/到期夺取），服务端不实现第二套。
- [x] 1.3 身份与计量接线点写明：`agent-principal-plane` 取 principal，claim 成功写一条计量事件。
- [x] 1.4 把「自助注册 vs 只读演示」这一外部决定显式记录（proposal「明确的外部依赖」段），并说明它只影响准入中间件。

## 2. 实现（阻塞于产品决定）

- [x] 2.1 产品决定落地：**自助注册**（2026-12-01 定，owner=租户、租户隔离；「只读演示」否决）。已写进 proposal「产品决定」段、消解 design Open Questions（无演示 workspace）。准入中间件按自助注册实现（2.4）。
- [ ] 2.2 `POST /api/workspaces/hosted`：创建托管目录 + 入账；`WORKSPACE_ROOT` 未设返回 501。验证：单测覆盖创建、重入幂等、未配置回滚。
- [ ] 2.3 认领端点转发到工作区根租约实现并回填 principal 与计量键。验证：两个 agent 同 unit 并发 claim，一成一败（`reason:"claimed"`）。
- [ ] 2.4 准入中间件按产品决定实现（自助注册=租户权限；只读演示=演示账号可写、其余只读）。
- [ ] 2.5 真跑一次托管工作区多 agent 认领，计量有对应记录（与 `collab-dev-workspace` 4.2 同一验收）。
