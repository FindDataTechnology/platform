# Delta for rbac-knowledge

## Purpose

锁定 `knowledge`（`fd-knowledge`，Node/Express + 零依赖 `node:sqlite`）知识库 API 的 RBAC 代理 enforce 契约：`rbac/services/knowledge.json` 保持 enforce + 可信身份 + 52 动作（Express 正则参数 `:id(*)` 规范为 `{id}`），viewer 23 / operator 47 / admin 52 共 122 条核心策略模板可直接落库并保留 4 个业务角色模板，`scripts/rbac-knowledge-acceptance.mjs` 真起真实上游（8104）+ 独立 Facet 裁决点（3168，隔离 schema）+ `rbac-proxy`（3195）复跑 shadow → enforce → 撤销/恢复全链路，`test/rbac-knowledge-enforce.test.mjs` 锁定清单、策略模板与 onboarding 检查。

## ADDED Requirements

### Requirement: knowledge 清单 enforce 与核心角色策略模板
`rbac/services/knowledge.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: knowledge`、`guard.unmatched: deny`，覆盖 52 条动作并保留 viewer/operator/admin 核心角色与 4 个业务角色；`rbac-onboarding plan --service knowledge --json` MUST 产出 viewer 23 / operator 47 / admin 52 共 122 条可直接落库的核心策略模板（全部通过 `validatePolicy`），viewer 不含 `post-api-knowledge-pages`，operator 含 `get-api-knowledge-health` 与 `post-api-knowledge-pages`。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 独立真实进程 `fd-knowledge`（8104，Node/Express + 零依赖 `node:sqlite`，空知识包隔离数据目录）与 `rbac-proxy`（3195）
- **WHEN** 运行 `node scripts/rbac-knowledge-acceptance.mjs`（先写入团队授权 `knowledge-acceptance` 与 viewer 23 / operator 47 / admin 52 共 122 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** shadow viewer `GET /api/knowledge/health` 200 allow（`conceptCount=0`）；viewer `POST /api/knowledge/pages` 转发上游且 201 + `x-rbac-verdict=deny`、`x-rbac-mode=shadow`（落 `shadow-blocked-know`）；operator `POST` 201 allow（`shadow-allowed-know`），再读 `pages` 共 2 页含两条影子页；清单保留 knowledge_editor 39 / reviewer 26 / feed_operator 31 / publisher 29 业务角色模板

### Requirement: knowledge 真跑验收脚本与 enforce 闭环
`scripts/rbac-knowledge-acceptance.mjs` MUST 真起真实仓库 `fd-knowledge`（8104）+ 独立 Facet 裁决点（3168，tide 库隔离 schema `knowledge_acceptance`，结束 drop）+ `rbac-proxy`（3195），把 122 条核心策略切 enforce 并复跑 shadow → enforce → 撤销/恢复全链路，输出 `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`；缺真实上游、工作树 `node_modules` 或本地 PostgreSQL 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/knowledge.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，122 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证与撤销恢复
- **THEN** viewer `GET /api/knowledge/health` 200 allow（`conceptCount=2`）；viewer `POST /api/knowledge/pages` 403 `RBAC_DENIED` 且再读 `pages` 仍 2 页、无 `enforce-blocked-know`；operator `POST` 201 `enforce-allowed-know` 且再读 3 页；无 RBAC 凭证 `GET` 401 `RBAC_IDENTITY_INVALID`；撤销 `knowledge-viewer-get-api-knowledge-health` 后下一 GET 403、恢复同 ID 后下一 GET 200 allow

### Requirement: knowledge 契约测试与 onboarding 检查
`test/rbac-knowledge-enforce.test.mjs` MUST 锁定 knowledge 清单 enforce / 52 动作 / 7 角色、122 条核心策略模板可通过 `validatePolicy`、验收脚本 8104/3168/3195 端口与 13 项检查证据串，并校验 `rbac-onboarding check` 单服务 `actions=52 errors=0`、全量清单 `services>=20` / `errors=[]` / enforce 覆盖 ≥6 含 `knowledge`；带真实上游仓时 knowledge 行 MUST `scan=52/52 routes` 且零 warning。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-knowledge-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-knowledge-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service knowledge`
- **THEN** 契约测试 4/4 通过（单服务 `check --service knowledge --repos-root $HOME/finddata` 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=52 errors=0 warnings=0`、`knowledge [external/enforce] actions=52 roles=7 scan=52/52 routes`；默认布局 scan=off warn 时仍 OK；全量 check `ok=true`、`errors=[]`、`services>=20`、22 份清单全部 enforce 含 knowledge，`totalActions=2266` 为当前实测，蓝图 A3 的 20/1016 为 2026-12-25 快照）