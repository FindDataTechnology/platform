# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-file-service-enforce` 登记 `links.changes: [agent-rbac-file-service-enforce-evidence]`（status 保持 ready），追加 history v47
- [x] 1.2 新增 `acceptance.yaml` 覆盖 A1/A2/A3 场景（`command-succeeds`），并新增 `specs/rbac-file-service/spec.md` 与合并 spec `openspec/specs/rbac-file-service/spec.md`
- [x] 1.3 复核既有 `scripts/rbac-file-service-acceptance.mjs`、`test/rbac-file-service-enforce.test.mjs` 与 `rbac/services/file-service.json` 在收口基线上未漂移
- [x] 1.4 `docs/rbac-service-onboarding.md` §6.9 补充故事证据载体说明

## 2. 验证

- [x] 2.1 真跑 `node scripts/rbac-file-service-acceptance.mjs` → `FILE_SERVICE_ENFORCE_ACCEPTANCE 13/13 passed`（真实 fd-file-service 8128 + S3 桩 9010 + Facet 3172 + rbac-proxy 3208，shadow → enforce，SQLite `file_assets` 0→1→2→3 行证据、viewer 403 不落库、无凭证 401、撤销即拒/恢复即放行；结束 schema 已 drop、四端口无残留监听）
- [x] 2.2 复跑 `node --test test/rbac-file-service-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`
- [x] 2.3 复跑 `node scripts/rbac-onboarding.mjs check --service file-service --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=10 errors=0 warnings=0`（`scan=10/10 routes`）；全量 check → `services=22 actions=2177 errors=0 warnings=2`（warn 为无关的 facet-host 内部扫描提示与 zhiyantai 扫描仓缺失），22 份清单全部 enforce 含 file-service
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-file-service-enforce-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` 与 `openspec validate agent-rbac-file-service-enforce-evidence --strict`

## Workflow follow-up

- 归档时同步合并 `specs/rbac-file-service/spec.md` 到 `openspec/specs/rbac-file-service/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- 真实全链路复跑依赖本机 `fd-file-service` 仓（`FD_REPOS_ROOT` 可覆盖）、工作树 `node_modules` 与本地 PostgreSQL 5432；CI 缺该环境时 `scripts/rbac-file-service-acceptance.mjs` 必须输出 `BLOCKED(needs-environment)` 并退出 2，不得伪造通过。