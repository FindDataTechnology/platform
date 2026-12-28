# Tasks

## 1. 故事证据载体

- [x] 1.1 `test/rbac-research-upstream.test.mjs` 新增 research 清单 enforce + 四业务角色动作隔离契约测试
- [x] 1.2 `test/rbac-research-upstream.test.mjs` 新增本地整套运行栈 research 上游接线 + `verifyResearchRoles()` 9 项探针契约测试
- [x] 1.3 新增 `openspec/changes/agent-rbac-research-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 把 `us-rbac-research-enforce.A1` 绑定到 `node --test test/rbac-research-upstream.test.mjs && node scripts/rbac-onboarding.mjs check --service research`
- [x] 1.4 新增 `specs/rbac-research/spec.md` 规格增量并同步 `openspec/specs/rbac-research/spec.md`
- [x] 1.5 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-research-enforce` 登记 `links.changes: [agent-rbac-research-enforce-evidence]`（`status: ready` 保持不改），A1 `then` 同步为当前实测口径 `LOCAL_STACK_VERIFY 20/20 passed`，version 53 → 54，追加 history v54
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-032154/pkt-094-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-research-upstream.test.mjs` → `tests 3 / pass 3 / fail 0`
- [x] 2.2 `FD_REPOS_ROOT=${FD_REPOS_ROOT:-$HOME/finddata} node scripts/rbac-local-stack.mjs up` → `LOCAL_STACK_VERIFY 20/20 passed`；`RESEARCH_ROLE_SEPARATION 9/9 passed`（research viewer 读 200 allow、viewer 建告警 403、alert_operator 订阅 201/取消 200/建看板 403、dashboard_editor 建看板 201/改看板 200/建告警 403、analyst 取数 200）
- [x] 2.3 `node scripts/rbac-onboarding.mjs check --service research` → `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0 warnings=0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-research-enforce-evidence` → 1 scenario declaration valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-research-enforce-evidence --strict` 与 `git diff --check` 全部通过

## Workflow follow-up

- 归档时把 `specs/rbac-research/spec.md` 合并进 `openspec/specs/rbac-research/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 后续若 research 上游扩展端点或角色，同步更新 `rbac/services/research.json`、`scripts/rbac-research-upstream.mjs`、`scripts/rbac-local-stack.mjs` 的 `verifyResearchRoles()` 与本契约测试。