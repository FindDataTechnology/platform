# Tasks: agent-rbac-knowledge-enforce-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-knowledge-enforce` 登记 `links.changes: [agent-rbac-knowledge-enforce-evidence]`（status 保持 ready），蓝图 version 65 → 66 并追加 history v66
- [x] 1.2 新增 `openspec/changes/agent-rbac-knowledge-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3（A1/A2 绑定 `node --test test/rbac-knowledge-enforce.test.mjs`，A3 绑定 `node --test test/rbac-knowledge-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service knowledge`）
- [x] 1.3 新增 `specs/rbac-knowledge/spec.md` 规格增量并同步 `openspec/specs/rbac-knowledge/spec.md`
- [x] 1.4 复核既有 `scripts/rbac-knowledge-acceptance.mjs`、`test/rbac-knowledge-enforce.test.mjs` 与 `rbac/services/knowledge.json` 在收口基线上未漂移
- [x] 1.4b 加固 `scripts/rbac-knowledge-acceptance.mjs` 的 `callProxy`：转发前瞬时 503 `RBAC_UNAVAILABLE`（无 `x-rbac-verdict`）20×250ms 有限重试，真实 403 `RBAC_DENIED` 不重试；`test/rbac-knowledge-enforce.test.mjs` 补对应断言
- [x] 1.5 `docs/rbac-service-onboarding.md` §6.5 补充 2026-12-29 复跑实测与故事证据载体说明
- [x] 1.6 补全 `docs/tide/sprints/sprint-1798513213040/pkt-033-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-knowledge-acceptance.mjs` → `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`（真实 fd-knowledge 8104 + Facet 3168 + rbac-proxy 3195，122 条核心策略落库，shadow → enforce，shadow viewer GET 200 allow/`conceptCount=0`、viewer POST 201 `verdict=deny`/`mode=shadow`、operator POST 201 allow 且 pages=2；enforce viewer GET 200 allow/`conceptCount=2`、viewer POST 403 `RBAC_DENIED` 且仍 2 页、operator POST 201 且 3 页、无凭证 401、撤销即拒 403、恢复同 ID 200 allow；结束隔离 schema 已 drop 且三端口已释放）
- [x] 2.2 复跑 `node --test test/rbac-knowledge-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service knowledge --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=52 errors=0 warnings=0`（`knowledge [external/enforce] actions=52 roles=7 scan=52/52 routes`）；默认布局 `check --service knowledge` → `warnings=1`（scan=off）仍 OK；全量 check 带真实仓 `services=22 actions=2266 errors=0`
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-knowledge-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-knowledge-enforce-evidence --strict`、`openspec validate rbac-knowledge --type spec --strict` 与 `git diff --check`、`biome check`（changes 已识别该 change，scenarioCoverage total=3/declared=3，verdict=ready 未手改）

## Workflow follow-up

- 归档时把 `specs/rbac-knowledge/spec.md` 合并进 `openspec/specs/rbac-knowledge/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-knowledge` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules`（本工作树软链共享依赖，gitignored 不入库）与本地 PostgreSQL 5432；缺该环境时 `scripts/rbac-knowledge-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。