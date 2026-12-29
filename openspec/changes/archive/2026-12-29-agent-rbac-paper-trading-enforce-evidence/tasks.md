# Tasks: agent-rbac-paper-trading-enforce-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-paper-trading-enforce` 登记 `links.changes: [agent-rbac-paper-trading-enforce-evidence]`（status 保持 ready），蓝图 version 62 → 63 并追加 history v63
- [x] 1.2 新增 `openspec/changes/agent-rbac-paper-trading-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1（绑定 `node --test test/rbac-paper-trading-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service paper-trading`）
- [x] 1.3 新增 `specs/rbac-paper-trading/spec.md` 规格增量并同步 `openspec/specs/rbac-paper-trading/spec.md`
- [x] 1.4 复核既有 `scripts/rbac-paper-trading-acceptance.mjs`、`test/rbac-paper-trading-enforce.test.mjs` 与 `rbac/services/paper-trading.json` 在收口基线上未漂移
- [x] 1.5 `docs/rbac-service-onboarding.md` §6.14 补充 2026-12-29 复跑实测与故事证据载体说明
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-095739/pkt-026-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-paper-trading-acceptance.mjs` → `PAPER_TRADING_ENFORCE_ACCEPTANCE 15/15 passed`（真实 fd-paper-trading 8144 + Facet 3178 + rbac-proxy 3213，alembic 迁移 + pilot JWT，102 条核心策略落库，shadow → enforce，viewer GET 200 / viewer POST 403 且列表无 enf-blk / operator POST 201 列表 3 条含 enf-ok / 无凭证 401 / 缺业务 JWT 上游仍 401 / 撤销即拒 403 / 恢复即放行 200；结束隔离 schema 已 drop）
- [x] 2.2 复跑 `node --test test/rbac-paper-trading-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service paper-trading` → `RBAC_ONBOARDING_CHECK OK services=1 actions=43 errors=0 warnings=1`（`paper-trading [external/enforce] actions=43 roles=6 scan=off`）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-paper-trading-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-paper-trading-enforce-evidence --strict`、`openspec validate rbac-paper-trading --type spec --strict` 与 `node scripts/tide-blueprint.mjs list --json --product agent-rbac`（changes 已识别该 change，scenarioCoverage total=1/declared=1，verdict=ready 未手改）

## Workflow follow-up

- 归档时把 `specs/rbac-paper-trading/spec.md` 合并进 `openspec/specs/rbac-paper-trading/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-paper-trading` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules`（本工作树软链主仓 `node_modules`，gitignored 不入库）与本地 PostgreSQL 5432；CI 缺该环境时 `scripts/rbac-paper-trading-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。
