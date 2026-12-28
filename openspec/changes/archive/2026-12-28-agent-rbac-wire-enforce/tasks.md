# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-wire-enforce` 登记 `links.changes: [agent-rbac-wire-enforce]`（status 保持 ready），追加 history v45
- [x] 1.2 新增 `acceptance.yaml` 覆盖 A1 场景，并新增 `specs/rbac-wire/spec.md` 与合并 spec `openspec/specs/rbac-wire/spec.md`
- [x] 1.3 保持 `test/rbac-wire-enforce.test.mjs` 的清单/模板/验收脚本契约断言并复跑

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-wire-enforce.test.mjs`，3/3 pass
- [x] 2.2 复跑 `node scripts/rbac-onboarding.mjs check --service wire` → `RBAC_ONBOARDING_CHECK OK services=1 actions=285 errors=0 warnings=1`（`wire [external/enforce] roles=8 scan=off`，无本地 `fd-wire` 扫描仓时告警不阻断）；带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0 scan=285/285 routes`
- [x] 2.3 真实上游复跑 `node scripts/rbac-wire-acceptance.mjs` → `WIRE_ENFORCE_ACCEPTANCE 12/12 passed`（含 shadow → enforce、670 条策略落库、viewer 403 且 `contact_messages` 无 `ENF-BLK`、operator 202 落 `ENF-OK`、无凭证 401、撤销即拒/恢复即放行）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-wire-enforce`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` 与 `openspec validate agent-rbac-wire-enforce --strict`

## Workflow follow-up

- 归档时同步合并 `specs/rbac-wire/spec.md` 到 `openspec/specs/rbac-wire/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 后续若本机配置管理员登录令牌，可补 `/internal/admin/*` 双闸与管理员写路由实证。