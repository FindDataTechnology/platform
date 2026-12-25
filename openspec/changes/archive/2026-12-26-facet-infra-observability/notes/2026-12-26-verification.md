# 2026-12-26 核验记录

实现已在 gitee/main `fa181c0a44` / `1c1ecf07ee`（facet/infra-routes.js、capability-registry.js、cloud-provider.js、InfraView.tsx、infra-client.ts 等）。
- `node --test facet/cloud-provider.test.mjs facet/capability-registry.test.mjs facet/dashboard-routes.test.mjs facet/toolkit-routes.test.mjs facet/infra-routes.test.mjs` → tests 30 / pass 30 / fail 0
- 本地 3220 `GET /api/infra/overview` → schemaVersion 2，layers `knowledge,memory,rbac,mcp,skills,packs`，`summary.capabilities` 齐全（providers 11 / dashboards 9 / toolkits 9 / agents 9）。
- 当前 3220 是其他 worktree（paas-tide-local-wt）进程且未配置知库 HTTP 面：`test-infra-view.mjs` 失败于 knowledge pages headline="—"（诚实降级）；`test-infra-capabilities.mjs` 失败于旧 bundle 文案。归 BLOCKED(needs-environment)，需本树重启 3220 并配置知库后复跑。
- `npm --prefix facet/web run build`：locale 检查通过，`vite: command not found`（缺本 worktree node_modules）→ BLOCKED(needs-environment)。
