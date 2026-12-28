# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-wanxing-enforce` 登记 `links.changes: [agent-rbac-wanxing-enforce]`（status 保持 ready），追加 history v44
- [x] 1.2 新增 `acceptance.yaml` 覆盖 A1 场景，并新增 `specs/rbac-wanxing/spec.md` 与合并 spec `openspec/specs/rbac-wanxing/spec.md`
- [x] 1.3 保持 `test/rbac-wanxing-enforce.test.mjs` 的清单/模板/验收脚本契约断言并复跑

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-wanxing-enforce.test.mjs`，3/3 pass
- [x] 2.2 复跑 `node scripts/rbac-onboarding.mjs check --service wanxing` → `RBAC_ONBOARDING_CHECK OK services=1 actions=86 errors=0 warnings=1`（`wanxing [external/enforce] roles=7 scan=off`，无本地 `fd-wanxing` 扫描仓时告警不阻断）
- [x] 2.3 真实上游复跑 `node scripts/rbac-wanxing-acceptance.mjs` → `WANXING_ENFORCE_ACCEPTANCE 11/11 passed`（控制台写落库 `BLOCKED(needs-environment)`，待 Logto 环境）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-wanxing-enforce`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` 与 `openspec validate agent-rbac-wanxing-enforce --strict`

## Workflow follow-up

- 归档时同步合并 `specs/rbac-wanxing/spec.md` 到 `openspec/specs/rbac-wanxing/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 在配置好 Logto 部署者身份（`WANXING_LOGTO_ENDPOINT/APP_ID/ALLOWLIST`）的环境补一条控制台写真实落库实证，替换当前 `BLOCKED(needs-environment)` 边界。