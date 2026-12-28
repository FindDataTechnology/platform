# Tasks

## 1. 故事证据载体

- [x] 1.1 重跑 `node scripts/rbac-host-wire-gen.mjs` 重生成 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（补入 `/api/agent/monitoring/events` 与 6 条 `/api/marketing` 写路由，886 → 904 动作；`--check` 恢复通过；未映射写路由只剩 `/api/rbac` 控制面 8 条）
- [x] 1.2 `test/rbac-host-inventory.test.mjs` 新增展开能力契约测试（默认挂载 `mount = "/api/demo"`、同文件常量 `${RELAY_PREFIX}`、for-of `["accept", "ignore"]` 模板路由）
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定蓝图 A1 的 inventory + wire-gen `--check` + onboarding check + RBAC 测试套件命令链，声明覆盖 `us-rbac-host-routes-catalog.A1`
- [x] 1.4 新增 `specs/rbac-host-routes/spec.md` 规格增量并同步 `openspec/specs/rbac-host-routes/spec.md`
- [x] 1.5 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-host-routes-catalog` 登记 `links.changes: [agent-rbac-host-routes-catalog-evidence]`，同步 A1 实测快照并追加 history v43（`status: ready` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/rbac-host-inventory.mjs` → `HOST_INVENTORY total=959 reads=484 writes=475 mappedWrites=467 unmappedWrites=8`（未映射仅 `/api/rbac` 控制面）
- [x] 2.2 `node scripts/rbac-host-wire-gen.mjs --check` → `HOST_WIRE_CHECK OK HOST_WIRE actions=904 writes=436 reads=468`
- [x] 2.3 `node scripts/rbac-onboarding.mjs check --service facet-host` → `RBAC_ONBOARDING_CHECK OK services=1 actions=904 errors=0 warnings=0`
- [x] 2.4 `node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-*.test.mjs test/team-rbac-build.test.mjs` → `tests 129 / pass 128 / fail 0 / skipped 1`
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs agent-rbac-host-routes-catalog-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-host-routes-catalog-evidence --strict` 全部通过

## Workflow follow-up

- 归档时把 `specs/rbac-host-routes/spec.md` 合并进 `openspec/specs/rbac-host-routes/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 其他工作包新增/修改 `facet/` 或 `server/` 路由后，按约定重跑 `node scripts/rbac-host-wire-gen.mjs` 并同步 A1 实测计数。