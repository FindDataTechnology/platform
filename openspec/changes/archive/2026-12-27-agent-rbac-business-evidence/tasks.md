# Tasks

## 1. 业务接入故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为四条业务接入故事登记 `links.changes`，同步 22 份清单 / 20 个本地栈服务口径与验收命令，追加 history
- [x] 1.2 新增 `acceptance.yaml` 覆盖 4 条故事 6 个场景，并新增 `specs/rbac-business-contracts/spec.md`
- [x] 1.3 加强 `test/rbac-local-stack.test.mjs`，锁定 `verifyErpRoles()` 六项业务角色越面检查

## 2. 验证

- [x] 2.1 复跑 `test/rbac-business-api.test.mjs`（3/3）、`test/rbac-business-roles.test.mjs`（3/3）、`test/rbac-crud-gen.test.mjs`（2/2）、`test/rbac-local-stack.test.mjs`（5/5）与 `rbac-onboarding check --service erp`（actions=154）
- [x] 2.2 通过 `openspec validate agent-rbac-business-evidence --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict`，归档后 Goal Loop 扫描消除四条故事缺口

## Workflow follow-up

- 归档时把 `specs/rbac-business-contracts/spec.md` 合并进 `openspec/specs/rbac-business-contracts/spec.md`，重新扫描确认 storyGaps 减少 4。
- 后续若需要证明 20 服务完整本地栈运行面，另开环境门任务复跑 `rbac-local-stack up`，不在本证据载体 change 中启动全栈。