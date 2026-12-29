# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `6d2433108d` 已含条件策略与 MCP 执行面统一强制实现（`lib/rbac-conditions.js`、`lib/rbac-decision.js`、`lib/rbac-mcp-adapter.js`、`server/mcp-satellite-host.js`、`lib/team-rbac.js`、`server/routes/fleets.js`、`lib/rbac-runner-bridge.js`、`agent-runner/fleet-bridge.js`、`scripts/test-rbac-conditions-mcp.mjs`），本包不重复实现
- [x] 1.2 补齐自包含验收测试：`test/rbac-conditions.test.mjs`（facet HTTP 条件策略 400/200/403/撤销即拒）、`test/team-rbac-routes.test.mjs`（模板 conditions 交集 + authorize args/context + 撤销即拒）、`test/rbac-runner-bridge.test.mjs`（`RUNNER_FLEET_RBAC=0` 回滚开关）、`scripts/test-mcp-satellite-host-rbac.mjs`（全部判定 `channel=mcp`）
- [x] 1.3 新增 `openspec/changes/agent-rbac-conditions-mcp-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3/A4 四条场景
- [x] 1.4 新增 `specs/agent-rbac-conditions-mcp/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-conditions-mcp/spec.md`
- [x] 1.5 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-conditions-mcp` 登记 `links.changes: [agent-rbac-conditions-mcp-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 67 → 68 并追加 history v68
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-134919/pkt-007-change-summary/instance.json` 与 `pkt-007-architecture-impact/instance.json`（status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-conditions.test.mjs` → `tests 10 / pass 10 / fail 0 / skipped 0`
- [x] 2.2 `node --test test/rbac-conditions.test.mjs test/team-rbac-routes.test.mjs test/rbac-runner-bridge.test.mjs scripts/test-mcp-satellite-host-rbac.mjs scripts/test-runner-fleet-rbac.mjs` → `tests 21 / pass 21 / fail 0 / skipped 0`
- [x] 2.3 真 PostgreSQL + 真 Express/团队路由 + 真 MCP 卫星 host 探针 `FACET_PG_URI=... node scripts/test-rbac-conditions-mcp.mjs --all` → `RBAC_CONDITIONS_MCP pass (4/4)`（A1–A4 全绿，退出码 0）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-conditions-mcp-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-conditions-mcp-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-conditions-mcp/spec.md` 已与 `openspec/specs/agent-rbac-conditions-mcp/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `pg`/`express`/MCP SDK 依赖）；无配置时按设计具名 FAIL 非零退出，不静默跳过。
