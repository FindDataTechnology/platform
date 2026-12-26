---
lane: fix
stories:
  - us-rbac-business-api
  - us-rbac-business-roles-all-domains
  - us-rbac-crud-generation
  - us-rbac-erp-business-roles
---

# Change: agent-rbac-business-evidence

## Why

四条 RBAC 业务接入故事已经落地在归档实现与契约测试中：传统业务 API 动作级裁决（`lib/rbac-business-api.js` / `test/rbac-business-api.test.mjs`）、全领域真实业务角色清单（`test/rbac-business-roles.test.mjs`）、AI 生成 CRUD 内嵌统一裁决（`lib/rbac-crud-gen.js` / `test/rbac-crud-gen.test.mjs`）以及 ERP 业务角色越面隔离（`rbac/services/erp.json` / `scripts/rbac-local-stack.mjs`）。

但它们都缺少 `links.changes` 载体 change 与 `acceptance.yaml` 场景声明，Goal Loop 持续把它们列为 story gap。本 change 一次性补齐四条故事的可追溯载体与可复跑验收契约，不改动已经生效的 RBAC 行为。

## Stories

- `us-rbac-business-api` — 传统业务代码接入统一裁决
- `us-rbac-business-roles-all-domains` — 全领域服务清单补齐真实业务角色
- `us-rbac-crud-generation` — AI 团队从规格生成 CRUD，生来接入统一裁决
- `us-rbac-erp-business-roles` — ERP 真实业务角色按面收窄并本地实证

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 为上述四条故事登记 `links.changes: [agent-rbac-business-evidence]`，同步验收口径到当前 22 份清单 / 20 个本地栈服务与可复跑命令，并追加蓝图 history。
- 新增 `acceptance.yaml`，逐场景绑定真实测试与 onboarding 命令，覆盖 4 条故事共 6 个 Given/When/Then 场景。
- 加强 `test/rbac-local-stack.test.mjs`：锁定 `verifyErpRoles()` 的六项业务角色越面检查。
- 新增 `specs/rbac-business-contracts/spec.md` 规格增量，锁住四类业务接入契约；归档后 Goal Loop 不再重复生成这些故事缺口。

## Non-goals

- 不改 `lib/rbac-business-api.js`、`lib/rbac-crud-gen.js`、`rbac/services/*.json` 或本地栈运行时行为；
- 不在本轮重新跑 20 服务本地栈或重新发布生产。

## Impact

- 文档：`product-blueprints/agent-rbac.yaml`、`openspec/changes/agent-rbac-business-evidence/*`。
- 测试：`test/rbac-local-stack.test.mjs`（仅增加 ERP 角色隔离契约断言）。