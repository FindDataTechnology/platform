# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `f5cf70fd8d` 已含岗位目录读改权限声明与运行时强制执行实现（`lib/rbac-directory.js` 的 `DIR_MODES`/`dirPolicy`/`evaluateDirAccess`/`permissionSurfaceStatus`；`lib/rbac-acp-gate.js` 的 `createAcpChatRbac`；`facet/acp-chat.js` 的 `#fsGate`/`resolveWorkspacePath` 符号链接解析/`snapshot().rbac`；`lib/rbac-surface-alarm.js` 的 `aggregateSurface`），本包不重复实现
- [x] 1.2 修复 `scripts/test-rbac-local-directory.mjs` A1 决策记录选择：`POST /api/rbac/dir-check` 收编后同一笔 deny 同时存在 `channel=acp-fs` 与 `channel=dir-check` 两条记录，按 channel 分别取数并分别断言 `policyId=role-a-ro` 与 `reason` 匹配「role-a-ro 仅允许 read，不含 update」，等待条件收紧为 `rows>=5` 且 ACP deny 记录在位
- [x] 1.3 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-local-directory` 登记 `links.changes: [agent-rbac-local-directory-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 60 → 61 并追加 history v61
- [x] 1.4 新增 `openspec/changes/agent-rbac-local-directory-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3 三条场景，判据命令为 `node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs`
- [x] 1.5 新增 `specs/agent-rbac-local-directory/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-local-directory/spec.md`
- [x] 1.6 补全 `docs/tide/sprints/sprint-1798501511565/pkt-013-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs` → `tests 11 / pass 11 / fail 0 / skipped 0`
- [x] 2.2 相关回归 `node --test test/rbac-acp-gate.test.mjs test/rbac-surface-alarm.test.mjs test/rbac-single-decision-point.test.mjs`（如存在）与 `node --test facet/acp-chat.test.mjs`
- [x] 2.3 真 PostgreSQL 临时 schema（跑完 DROP）+ 真 Express loopback HTTP + 真 ACP 子进程探针 `node scripts/test-rbac-local-directory.mjs --all` → `PASS A1` / `PASS A2` / `PASS A3`，末行 `RBAC_LOCAL_DIRECTORY_ACCEPTANCE 3/3 passed`（退出码 0）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-local-directory-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-local-directory-evidence --strict`、`openspec validate agent-rbac-local-directory --type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change agent-rbac-local-directory-evidence` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-local-directory/spec.md` 已与 `openspec/specs/agent-rbac-local-directory/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `express`/`pg` 依赖）；无配置时按设计具名 `BLOCKED(needs-environment)` 非零退出，不静默跳过。