# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-erp-verticals-enforce` 登记 `links.changes: [agent-rbac-erp-verticals-enforce-evidence]`（status 保持 ready），蓝图 version 66→67 并追加 history v67
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3 三条场景：A1/A2 判据 `node --test test/rbac-erp-verticals-enforce.test.mjs`，A3 判据为同测试 + agriculture/restaurant/hotel 三条 `rbac-onboarding check --service`
- [x] 1.3 新增 `specs/rbac-erp-verticals/spec.md` 规格增量并同步 `openspec/specs/rbac-erp-verticals/spec.md`
- [x] 1.4 更新 `docs/rbac-service-onboarding.md` §6.3：同步 2026-12-29 复跑实测（`ERP_VERTICALS_ACCEPTANCE 22/22 passed`、契约测试 4/4、全量 check `services=22 actions=2266 errors=0 warnings=2`）与故事证据载体指针
- [x] 1.5 补全 `docs/tide/sprints/sprint-1798513213040/pkt-031-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 复跑 `node scripts/rbac-erp-verticals-acceptance.mjs` → `ERP_VERTICALS_ACCEPTANCE 22/22 passed`（真起 fd-erp-vertical-api 8150 + Facet 3184 + rbac-proxy fleet 3219/3220/3221，shadow → enforce）
- [x] 2.2 复跑 `node --test test/rbac-erp-verticals-enforce.test.mjs` → tests 4 / pass 4 / fail 0
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service agriculture|restaurant|hotel --repos-root <repos-root>` → actions=18/24/5 errors=0 warnings=0
- [x] 2.4 复跑 `node scripts/rbac-onboarding.mjs check --repos-root <repos-root>` → `RBAC_ONBOARDING_CHECK OK services=22 actions=2266 errors=0 warnings=2`（2 条环境性告警）且 enforce 含 erp/agriculture/restaurant/hotel
- [x] 2.5 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-erp-verticals-enforce-evidence`
- [x] 2.6 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`
- [x] 2.7 通过 `openspec validate agent-rbac-erp-verticals-enforce-evidence --strict --no-interactive` 与 `openspec validate rbac-erp-verticals --type spec --strict --no-interactive`
- [x] 2.8 通过 `git diff --check`

## Workflow follow-up

- 归档时同步合并 `specs/rbac-erp-verticals/spec.md` 到 `openspec/specs/rbac-erp-verticals/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态（蓝图 status 保持 ready，不手改 verified）。
- 真实上游 / 数据库级验收（`scripts/rbac-erp-verticals-acceptance.mjs`）需本机 fd-erp-vertical-api 兄弟仓 + PostgreSQL 5432 + 工作树 node_modules；故事判据为自包含的契约测试与单服务 check，缺环境时真实复跑会以 `BLOCKED(needs-environment)` 退出 2，不伪造通过。