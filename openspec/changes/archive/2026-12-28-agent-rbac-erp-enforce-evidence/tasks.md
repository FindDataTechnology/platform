# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/rbac-erp-acceptance.mjs`：真起 fd-erp-vertical-api（8141，逻辑库 `erp_rbac_pilot`）+ Facet（3178）+ rbac-proxy（3213），覆盖 A1 shadow / A2 enforce（含撤销即拒、恢复即放行、无凭证 401、清单外写 403）/ A3 裁决头与 onboarding check 共 15 项检查
- [x] 1.2 新增 `test/rbac-erp-enforce.test.mjs`：锁定 erp 清单 enforce/154 动作/7 角色、400 条核心策略模板（92/154/154，保留业务角色 27/18/12/69）、验收脚本检查项，并以真 HTTP 伪上游回归 A3 同名 `x-rbac-*` 头不覆盖
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定契约测试与 onboarding check，声明覆盖 `us-rbac-erp-enforce-pilot.A1/A2/A3`
- [x] 1.4 新增 `specs/rbac-erp/spec.md` 规格增量并同步 `openspec/specs/rbac-erp/spec.md`
- [x] 1.5 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-erp-enforce-pilot` 登记 `links.changes: [agent-rbac-erp-enforce-evidence]` 并追加 history v46（`status: ready` 保持不变）
- [x] 1.6 `docs/rbac-service-onboarding.md` §6.2 补充复跑命令与 2026-12-28 实测结果

## 2. 验证

- [x] 2.1 `node scripts/rbac-erp-acceptance.mjs` → `ERP_ENFORCE_ACCEPTANCE 15/15 passed`（真实上游 + 真实 Facet + 真实逻辑库，shadow→enforce）
- [x] 2.2 `node --test test/rbac-erp-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`
- [x] 2.3 `node scripts/rbac-onboarding.mjs check --service erp --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0`（`scan=154/154`）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-erp-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-erp-enforce-evidence --strict`、`git diff --check` 全部通过

## Workflow follow-up

- 归档时把 `specs/rbac-erp/spec.md` 合并进 `openspec/specs/rbac-erp/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-erp-vertical-api` 仓与 `erp_rbac_pilot` 逻辑库；CI 无该环境时 `scripts/rbac-erp-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。