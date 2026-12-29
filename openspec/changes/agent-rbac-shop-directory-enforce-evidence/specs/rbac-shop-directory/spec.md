# Delta for rbac-shop-directory

## Purpose

锁定商城目录 `fd-shop-directory`（独立仓库、FastAPI + 独立 JSONL 数据文件 + 原有 `SHOP_DIRECTORY_WRITE_TOKEN` 业务写令牌）的 RBAC 代理 enforce 契约：`rbac/services/shop-directory.json` 保持 enforce + 可信身份，viewer 2 / operator 4 / admin 4 共 10 条核心策略模板可直接落库，`scripts/rbac-shop-directory-acceptance.mjs` 真起真实上游 + 独立 Facet + `rbac-proxy` 复跑 shadow → enforce → 撤销/恢复全链路，并验证 RBAC 身份层与业务写令牌层正交，`test/rbac-shop-directory-enforce.test.mjs` 锁定清单、策略模板与 onboarding 检查。

## ADDED Requirements

### Requirement: shop-directory 清单 enforce 与核心角色策略模板
`rbac/services/shop-directory.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: shop-directory`、`guard.unmatched: deny`，覆盖 4 条动作（2 读 2 写）并保留 `viewer/operator/admin` 核心角色与 `merchant` / `directory_moderator` 业务角色；`rbac-onboarding plan --service shop-directory --json` MUST 产出 viewer 2 / operator 4 / admin 4 共 10 条可直接落库的核心策略模板（总模板 17 条），且 viewer 不含写权限、operator 含 `post-directory-shops`。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 独立真实进程 `fd-shop-directory`（8103，隔离 JSONL 数据文件 + 原有 `SHOP_DIRECTORY_WRITE_TOKEN` 业务写令牌）与 `rbac-proxy`（3194）
- **WHEN** 运行 `node scripts/rbac-shop-directory-acceptance.mjs`（先写入团队授权 `shop-directory-acceptance` 与 viewer 2 / operator 4 / admin 4 共 10 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer `GET /directory/shops` 200 allow；无 RBAC 凭证读 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）；viewer 带有效业务写令牌 `POST /directory/shops` 仍转发上游 200 `created` 并落 `shadow-blocked`，响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow`；operator `POST` 200 allow 落 `shadow-allowed`（目录 2 条）

### Requirement: shop-directory 真跑验收脚本与 enforce 闭环
`scripts/rbac-shop-directory-acceptance.mjs` MUST 真起独立仓库 `fd-shop-directory`（8103）+ 独立 Facet 裁决点（3182，策略面落 tide 库隔离 schema `shop_directory_acceptance`，结束 drop）+ `rbac-proxy`（3194），把 10 条核心策略切 enforce 并按清单重启代理，覆盖授权读 200 allow、未授权写 403 `RBAC_DENIED` 且目录不变、operator 写 200 `created` 且目录真实新增、无 RBAC 凭证 401、撤销读策略即拒与恢复同 ID 即放行，以及 RBAC 放行但缺业务写令牌时上游仍 403 `WRITE_DENIED`（两层鉴权正交）；缺真实上游、带 fastapi+uvicorn 的 Python 或工作树 `node_modules` 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/shop-directory.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，10 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证、缺业务写令牌与撤销恢复
- **THEN** viewer GET `/directory/shops` 200 allow（2 条影子登记 `shadow-blocked,shadow-allowed`）；viewer POST 403 `RBAC_DENIED` 且再读目录仍 2 条、无 `enforce-blocked`；operator POST 200 `created` 且再读 3 条含 `enforce-allowed`；无 RBAC 凭证 GET 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）；RBAC 放行但缺业务写令牌上游仍 403 `WRITE_DENIED`；撤销 `shop-directory-viewer-get-directory-shops` 后下一 GET 403、恢复同 ID 后下一 GET 200 allow（3 条）

### Requirement: shop-directory 契约测试与 onboarding 检查
`test/rbac-shop-directory-enforce.test.mjs` MUST 锁定 shop-directory 清单 enforce / 4 动作 / 5 角色、10 条核心策略模板可通过 `validatePolicy`、验收脚本 8103/3182/3194 端口与 14 项检查证据串，并校验 `rbac-onboarding check` 单服务 `actions=4 errors=0`、全量清单 `services>=20` / `totalActions>=1016` / `enforce` 覆盖 ≥5 且含 `erp/agriculture/restaurant/hotel/shop-directory`；带真实上游仓时 shop-directory 行 MUST 满足 `scan=4/4`、`uncoveredWrites=[]`、`staleActions=[]`、`warnings=[]`，其它服务的上游漂移不计入本故事判据。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-shop-directory-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-shop-directory-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service shop-directory`
- **THEN** 契约测试 4/4 通过（默认布局下全量 check `ok=true`、`errors=[]`、`services=22`、`totalActions=2236`、enforce 22/22 含五个服务；带 `--repos-root /Users/chengsishi/finddata` 时 shop-directory 行 `actions=4 roles=5 scan=4/4 routes` 且自身零 error 零 warning）；单服务 check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=4 errors=0`（带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0`、`scan=4/4 routes`）