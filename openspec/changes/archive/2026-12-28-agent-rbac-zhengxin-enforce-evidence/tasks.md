# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-zhengxin-enforce` 登记 `links.changes: [agent-rbac-zhengxin-enforce-evidence]`（status 保持 ready），蓝图 version 50 → 51 并追加 history v51
- [x] 1.2 新增 `openspec/changes/agent-rbac-zhengxin-enforce-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2/A3 三条场景（A1/A2 绑定 `node --test test/rbac-zhengxin-enforce.test.mjs`，A3 追加 `node scripts/rbac-onboarding.mjs check --service zhengxin`）
- [x] 1.3 新增 `specs/rbac-zhengxin/spec.md` 规格增量并同步 `openspec/specs/rbac-zhengxin/spec.md`
- [x] 1.4 复核既有 `scripts/rbac-zhengxin-acceptance.mjs`、`test/rbac-zhengxin-enforce.test.mjs` 与 `rbac/services/zhengxin.json` 在收口基线上未漂移
- [x] 1.5 `docs/rbac-service-onboarding.md` §6.7 补充故事证据载体说明
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261228-131411/pkt-015-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-zhengxin-acceptance.mjs` → `ZHENGXIN_ENFORCE_ACCEPTANCE 13/13 passed`（真实 fd-zhengxin 8106 + Facet 3182 + rbac-proxy 3197，shadow → enforce，48 条核心策略落库、viewer PUT 403 且偏好不变、operator PUT 200 且偏好更新、无凭证 401、撤销即拒/恢复即放行、RBAC 放行但缺业务 Bearer 上游仍 401；结束 schema 已 drop、三端口无残留监听）
- [x] 2.2 复跑 `node --test test/rbac-zhengxin-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service zhengxin --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=20 errors=0 warnings=0`（`scan=20/20 routes`）；全量 check → `services=22 actions=2179 errors=0 warnings=2`（warn 为无关的 facet-host 内部扫描提示与 zhiyantai 扫描仓缺失），22 份清单全部 enforce 含 zhengxin
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-zhengxin-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` 与 `openspec validate agent-rbac-zhengxin-enforce-evidence --strict`

## Workflow follow-up

- 归档时同步合并 `specs/rbac-zhengxin/spec.md` 到 `openspec/specs/rbac-zhengxin/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-zhengxin` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules`（本工作树软链主仓 `node_modules`，gitignored 不入库）与本地 PostgreSQL 5432；CI 缺该环境时 `scripts/rbac-zhengxin-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。