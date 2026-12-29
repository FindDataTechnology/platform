# Tasks: agent-rbac-lex-enforce-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-lex-enforce` 登记 `links.changes: [agent-rbac-lex-enforce-evidence]`（status 保持 ready），蓝图 version 63 → 64 并追加 history v64
- [x] 1.2 新增 `openspec/changes/agent-rbac-lex-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1（绑定 `node --test test/rbac-lex-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service lex`）
- [x] 1.3 新增 `specs/rbac-lex/spec.md` 规格增量并同步 `openspec/specs/rbac-lex/spec.md`
- [x] 1.4 复核既有 `scripts/rbac-lex-acceptance.mjs`、`test/rbac-lex-enforce.test.mjs` 与 `rbac/services/lex.json` 在收口基线上未漂移
- [x] 1.5 `docs/rbac-service-onboarding.md` §6.15 补充 2026-12-29 复跑实测与故事证据载体说明
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-095739/pkt-019-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-lex-acceptance.mjs` → `LEX_ENFORCE_ACCEPTANCE 14/14 passed`（真实 fd-lex-api 8145 + Facet 3179 + rbac-proxy 3214，172 条核心策略落库，shadow → enforce，viewer GET 200 / viewer PUT 403 且名称仍 Shadow Operator / operator PUT 200 改名 Enforce OK 并读回 / 无凭证 401 / 仅 RBAC 凭证缺 X-Admin-Token 上游仍 401 / 撤销即拒 403 / 恢复即放行 200；结束隔离 schema 已 drop 且三端口已释放）
- [x] 2.2 复跑 `node --test test/rbac-lex-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service lex --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=68 errors=0 warnings=0`（`lex [external/enforce] actions=68 roles=7 scan=68/68 routes`）；默认布局 `check --service lex` → `warnings=1`（scan=off）仍 OK
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-lex-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-lex-enforce-evidence --strict`、`openspec validate rbac-lex --type spec --strict` 与 `node scripts/tide-blueprint.mjs list --json --product agent-rbac`（changes 已识别该 change，scenarioCoverage total=1/declared=1，verdict=ready 未手改）

## Workflow follow-up

- 归档时把 `specs/rbac-lex/spec.md` 合并进 `openspec/specs/rbac-lex/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-lex` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules`（本工作树软链 baseline release 的 node_modules，gitignored 不入库）与本地 PostgreSQL 5432；CI 缺该环境时 `scripts/rbac-lex-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。