# 任务：facet-infra-observability

- [x] 1.1 六层聚合快照后端 + 统一 capability registry（infra-routes/capability-registry/cloud-provider/dashboard/toolkit）
  - 验证：`node --test facet/cloud-provider.test.mjs facet/capability-registry.test.mjs facet/dashboard-routes.test.mjs facet/toolkit-routes.test.mjs facet/infra-routes.test.mjs` → 30 pass / 0 fail；`node --check facet/index.js` 已随 main 合入
- [x] 1.2 `#/infra` 前端（六层卡、详情、三模式、Agent 视角、PackAssemblyCard、四语导航）
  - 实现已入 main `fa181c0a44`；本工作树缺 `facet/web/node_modules/.bin/vite`，web build 归 BLOCKED(needs-environment)
- [ ] 1.3 本地 3220 E2E（infra-view / infra-capabilities / shell-nav / overview-api）
  - **BLOCKED(needs-environment)**：当前 3220 由其他 worktree 占用且未配置知库 HTTP 面（`knowledge_api_not_configured` 诚实降级），`test-infra-view.mjs` 页面数断言为 "—"、`test-infra-capabilities.mjs` 文案断言依赖新版 bundle；需用本树重启 3220 并配置 `FACET_KNOWLEDGE_URL` 后复跑。
