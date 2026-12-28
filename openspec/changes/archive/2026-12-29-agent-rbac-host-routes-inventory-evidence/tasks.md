# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `openspec/changes/agent-rbac-host-routes-inventory-evidence/acceptance.yaml`，以 `command-succeeds` 绑定蓝图 A1 到 `node scripts/rbac-host-inventory.mjs && node --test test/rbac-host-inventory.test.mjs`
- [x] 1.2 新增 `specs/rbac-host-routes/spec.md` 规格增量并同步 `openspec/specs/rbac-host-routes/spec.md`（只读盘点基线口径 + A1 实测快照）
- [x] 1.3 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-host-routes-inventory` 登记 `links.changes: [agent-rbac-host-routes-inventory-evidence]`（`status: ready` 保持不改），A1 `then` 同步为当前实测口径（961/484/477/469/8；acp-chat 28 写、packs 1 写全映射；原 711/331/380/25/355 为 2026-12-25 快照），version 51 → 52，updated 2026-12-29，追加 history v52
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-001-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/rbac-host-inventory.mjs` → `HOST_INVENTORY total=961 reads=484 writes=477 mappedWrites=469 unmappedWrites=8`（未映射仅 `/api/rbac` 控制面 8 条）
- [x] 2.2 `node scripts/rbac-host-inventory.mjs --service /api/acp-chat` → `HOST_INVENTORY total=45 reads=17 writes=28 mappedWrites=28 unmappedWrites=0`；`--service /api/packs` → `HOST_INVENTORY total=2 reads=1 writes=1 mappedWrites=1 unmappedWrites=0`
- [x] 2.3 `node --test test/rbac-host-inventory.test.mjs` → `tests 5 / pass 5 / fail 0 / skipped 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-host-routes-inventory-evidence` → 1 scenario declaration valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-host-routes-inventory-evidence --strict` 与 `git diff --check` 全部通过
- [x] 2.6 实时缺口扫描确认 `us-rbac-host-routes-inventory` 不再命中（links.changes 指向本 change）

## Workflow follow-up

- 归档时把 `specs/rbac-host-routes/spec.md` 合并进 `openspec/specs/rbac-host-routes/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 其他工作包新增/修改 `facet/` 或 `server/` 路由后，重跑 `node scripts/rbac-host-inventory.mjs` 同步 A1 实测计数（契约测试锁定输出自洽与关键服务全映射，不硬编码历史总数）。