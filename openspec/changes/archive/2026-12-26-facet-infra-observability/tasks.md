# 任务：facet-infra-observability

- [x] 1.1 六层聚合快照后端 + 统一 capability registry（infra-routes/capability-registry/cloud-provider/dashboard/toolkit）
  - 验证：`node --test facet/cloud-provider.test.mjs facet/capability-registry.test.mjs facet/dashboard-routes.test.mjs facet/toolkit-routes.test.mjs facet/infra-routes.test.mjs` → 30 pass / 0 fail；`node --check facet/index.js` 已随 main 合入
- [x] 1.2 `#/infra` 前端（六层卡、详情、三模式、Agent 视角、PackAssemblyCard、四语导航）
  - 实现已入 main `fa181c0a44`；本工作树补 node_modules 软链后 `npm --prefix facet/web run build` 成功（✓ built in 32.10s，locale 检查通过），详见 notes/2026-12-26-e2e-3221.md
- [x] 1.3 本地 E2E（infra-view / infra-capabilities）
  - 在独立 3221 实例（本工作树 dist + 3212 知库 fixture + 隔离 RBAC 测试库）跑通：
    - `node /tmp/facet-local-stack/e2e-3221/test-infra-view.mjs` → `PASS — infra view E2E all steps green`，rc=0
    - `node /tmp/facet-local-stack/e2e-3221/test-infra-capabilities.mjs` → `PASS — capability registry views E2E all steps green`，rc=0
  - 证据见 notes/2026-12-26-e2e-3221.md
