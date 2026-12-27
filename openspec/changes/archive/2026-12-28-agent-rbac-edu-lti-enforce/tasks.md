# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-edu-lti-enforce` 登记 `links.changes: [agent-rbac-edu-lti-enforce]`（status 保持 ready），追加 history v41
- [x] 1.2 新增 `acceptance.yaml` 覆盖 A1 场景，并新增 `specs/rbac-edu-lti/spec.md` 与合并 spec
- [x] 1.3 保持 `test/rbac-edu-lti-enforce.test.mjs` 的清单/模板/验收脚本契约断言并复跑

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-edu-lti-enforce.test.mjs`，3/3 pass
- [x] 2.2 真实上游复跑 `node scripts/rbac-edu-lti-acceptance.mjs` → `EDU_LTI_ENFORCE_ACCEPTANCE 11/11 passed`（真实 IdP `BLOCKED(needs-environment)`）
- [x] 2.3 通过 `openspec validate agent-rbac-edu-lti-enforce --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict`，归档后 Goal Loop 扫描不再出现该故事缺口

## Workflow follow-up

- 归档时同步合并 `specs/rbac-edu-lti/spec.md` 到 `openspec/specs/rbac-edu-lti/spec.md`，并确认 goal-loop 扫描的 storyGaps 减少。