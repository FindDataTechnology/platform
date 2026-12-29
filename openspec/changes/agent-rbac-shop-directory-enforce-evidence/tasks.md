# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-shop-directory-enforce` 登记 `links.changes: [agent-rbac-shop-directory-enforce-evidence]`（status 保持 ready），蓝图 version 61 → 62 并追加 history v62
- [x] 1.2 新增 `openspec/changes/agent-rbac-shop-directory-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3 三条场景（A1/A2 绑定 `node --test test/rbac-shop-directory-enforce.test.mjs`，A3 追加 `node scripts/rbac-onboarding.mjs check --service shop-directory`）
- [x] 1.3 新增 `specs/rbac-shop-directory/spec.md` 规格增量并同步 `openspec/specs/rbac-shop-directory/spec.md`
- [x] 1.4 `test/rbac-shop-directory-enforce.test.mjs` 加固 A3 判据作用域（按 `shop-directory.json` 自身 error/warning 归属，不被其它服务上游漂移连坐）并补单服务 check 断言
- [x] 1.5 复核既有 `scripts/rbac-shop-directory-acceptance.mjs`、`test/rbac-shop-directory-enforce.test.mjs` 与 `rbac/services/shop-directory.json` 在收口基线上未漂移
- [x] 1.6 `docs/rbac-service-onboarding.md` §6.4 补充 2026-12-29 复跑实测口径与故事证据载体说明
- [x] 1.7 补全 `docs/tide/sprints/sprint-1798501511565/pkt-016-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-shop-directory-acceptance.mjs` → `SHOP_DIRECTORY_ENFORCE_ACCEPTANCE 14/14 passed`（真实 fd-shop-directory 8103 + Facet 3182 + rbac-proxy 3194，shadow → enforce，10 条核心策略落库、viewer POST 403 且目录不变、operator POST 200 且真实新增、无凭证 401、RBAC 放行但缺业务写令牌上游仍 403 WRITE_DENIED、撤销即拒/恢复即放行；结束 schema 已 drop、三端口无残留监听）
- [x] 2.2 复跑 `node --test test/rbac-shop-directory-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`（默认布局与 `FD_REPOS_ROOT=/Users/chengsishi/finddata` 均通过）
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service shop-directory --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=4 errors=0 warnings=0`（`scan=4/4 routes`）；全量 check（`--repos-root /Users/chengsishi/finddata`）exit 1 → `services=22 actions=2236 errors=1 warnings=2`（22 份清单全部 enforce 含 shop-directory，shop-directory 行零 error 零 warning，唯一 error 为无关的 knowledge.json 上游新增路由漂移，warnings 为 facet-host 内部扫描提示与 zhiyantai-internal 扫描仓缺失；默认无真实上游仓布局下 ok=true errors=0）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-shop-directory-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-shop-directory-enforce-evidence --strict`、`openspec validate rbac-shop-directory --type spec --strict` 与 `node scripts/tide-blueprint.mjs list --json --product agent-rbac`（changes 已识别该 change，scenarioCoverage total=3/declared=3，verdict=ready 未手改）

## Workflow follow-up

- 归档时把 `specs/rbac-shop-directory/spec.md` 合并进 `openspec/specs/rbac-shop-directory/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-shop-directory` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules`（本工作树软链主仓 `node_modules`，gitignored 不入库）、带 fastapi+uvicorn 的 Python（本机用 sibling `fd-juchuang/server/.venv`）与本地 PostgreSQL 5432；CI 缺该环境时 `scripts/rbac-shop-directory-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。
- 全量 onboarding check 的唯一 error 来自 `rbac/services/knowledge.json` 漏声明 `fd-knowledge` 新增 `DELETE /api/knowledge/pages/{id}/artifacts/:sha256`，应由 `us-rbac-knowledge-enforce` 后续收口同步清单，不属本故事。
