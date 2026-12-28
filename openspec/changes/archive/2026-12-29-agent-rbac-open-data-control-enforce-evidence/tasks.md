# Tasks

## 1. 故事证据载体

- [x] 1.1 `scripts/rbac-open-data-acceptance.mjs` 适配岗位继承约束：隔离 schema `open_data_acceptance`、团队授权、策略/凭证带 `teamId`、结束 drop schema
- [x] 1.2 `scripts/rbac-open-data-acceptance.mjs` 撤销/恢复检查改撤 `open-data-control-operator-post-scopes`（operator 仍有 7 条声明使收窄清单生效），恢复后 operator POST 200 落 `enf-restored`
- [x] 1.3 `test/rbac-open-data-enforce.test.mjs` 补充团队约束/隔离 schema/撤销策略契约断言（3 条）
- [x] 1.4 新增 `openspec/changes/agent-rbac-open-data-control-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 把 `us-rbac-open-data-control-enforce.A1` 绑定到 `node --test test/rbac-open-data-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service open-data-control`
- [x] 1.5 新增 `specs/rbac-open-data-control/spec.md` 规格增量并同步 `openspec/specs/rbac-open-data-control/spec.md`
- [x] 1.6 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-open-data-control-enforce` 登记 `links.changes: [agent-rbac-open-data-control-enforce-evidence]`（`status: ready` 保持不改），version 57 → 58，追加 history v58
- [x] 1.7 更新 `docs/rbac-service-onboarding.md` §6.11 复跑说明与 `docs/tide/sprints/sprint-20261229-061321/pkt-050-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-open-data-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`
- [x] 2.2 `node scripts/rbac-open-data-acceptance.mjs` → `OPEN_DATA_ENFORCE_ACCEPTANCE 15/15 passed`（真起 fd-open-data-mcp 8141 + Facet 3175 + rbac-proxy 3210，隔离 schema 结束已 drop）
- [x] 2.3 `node scripts/rbac-onboarding.mjs check --service open-data-control` → `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0 warnings=1`（唯一告警为相邻 fd-open-data-mcp 仓不在位）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-open-data-control-enforce-evidence` → `1 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-open-data-control-enforce-evidence --strict` 与 `git diff --check` 全部通过

## Workflow follow-up

- 归档时把 `specs/rbac-open-data-control/spec.md` 合并进 `openspec/specs/rbac-open-data-control/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 后续若 open-data 清单角色或路由变化，同步更新 `rbac/services/open-data-control.json`、`scripts/rbac-open-data-acceptance.mjs` 与本契约测试。