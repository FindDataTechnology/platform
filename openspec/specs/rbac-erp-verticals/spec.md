# rbac-erp-verticals Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-erp-verticals-enforce` 的验收口径：农业 / 餐饮 / 酒店三个垂直领域共用同一真实上游 `fd-erp-vertical-api` 与同一份 fleet 代理，却是三份独立服务清单、独立路由前缀与独立审计通道（`business-api:<service>`）；按 `rbac-onboarding plan` 落库 117 条核心角色策略（46 / 59 / 12）走完 shadow → enforce，并逐服务验证授权读、未授权写、授权写、撤销即时生效与 onboarding 全量盘点。作为该故事的规格与执行证据口径。

## Requirements

### Requirement: 三份垂直清单独立、共用同一真实上游 fd-erp-vertical-api 且处于 enforce

`rbac/services/agriculture.json`、`restaurant.json`、`hotel.json` SHALL 分别为独立 `rbac-service/v1` 清单（`domain=erp`、`kind=external`），共用同一真实上游 `fd-erp-vertical-api`（`upstream.baseUrlEnv=ERP_VERTICAL_API_URL`），并保持 `mode/rollout.stage=enforce`、`identity.require=true`、`guard.unmatched=deny`、`scan.repo=fd-erp-vertical-api` 与各自 `scan.files` / `scan.prefix`；动作数 MUST 为 18 / 24 / 5，viewer 只读、operator 读写、admin `["*"]`。

#### Scenario: 三份清单独立且共用真实上游、enforce 与角色隔离

- **GIVEN** `rbac/services/agriculture.json` / `restaurant.json` / `hotel.json`
- **WHEN** 读取三份清单并核对 `mode`、`rollout.stage`、`identity`、`upstream`、`scan`、`actions` 与角色动作集
- **THEN** 三份清单均为 enforce + 可信身份 + 同一真实上游（`identity.audience=<service>`），扫描面为 `fd_erp_vertical_api/<service>_face.py` 且 `scan.prefix=/erp/<service>/v1`，动作数 18 / 24 / 5；viewer 只读（含 `get-erp-agriculture-v1-master-kind` / `get-erp-restaurant-v1-members` / `get-erp-hotel-v1-availability`，不含对应写动作），operator 读写兼备，admin 为 `["*"]`；业务角色动作数逐一相等（农业 field_operator 11 / master_data_clerk 5 / farm_manager 15；餐饮 cashier 13 / kitchen_lead 9 / scheduler 12 / store_manager 24；酒店 front_desk 4 / night_auditor 3 / revenue_manager 3）

### Requirement: plan 产出 117 条核心角色策略模板可直接落库

`rbac-onboarding plan --service <agriculture|restaurant|hotel> --json` SHALL 产出 viewer/operator/admin 核心角色策略模板 46 / 59 / 12 条，合计 MUST 为 117（农业 viewer 10 + operator 18 + admin 18；餐饮 viewer 11 + operator 24 + admin 24；酒店 viewer 2 + operator 5 + admin 5），每条模板 MUST 为 `effect=allow` 且通过 `validatePolicy`（可直接 `POST /api/rbac/policies`）；viewer MUST 不生成写动作策略模板；同时 MUST 保留业务角色模板（农业 11/5/15、餐饮 13/9/12/24、酒店 4/3/3）。

#### Scenario: 117 条核心角色策略模板可落库

- **GIVEN** 三份垂直清单与 `scripts/rbac-onboarding.mjs plan`
- **WHEN** 对 agriculture / restaurant / hotel 分别执行 `plan --service <svc> --json`
- **THEN** 三服务核心角色模板数分别为 46 / 59 / 12（合计 117），按角色拆分与 `validatePolicy` 全部通过，viewer 读策略 ID 存在、写策略 ID 不存在，业务角色模板计数与清单一致

### Requirement: 三垂直面 shadow → enforce 真跑验收与撤销即时生效

`scripts/rbac-erp-verticals-acceptance.mjs` MUST 真起真实上游 `fd-erp-vertical-api`（8150，逻辑库 `erp_rbac_pilot` 内隔离租户 `erp_verticals_rbac` / schema `tenant_erp_verticals_rbac`）、独立 Facet 裁决点（3184，tide 库隔离 schema `erp_verticals_acceptance`）与 `rbac-proxy --fleet`（agriculture 3219 / restaurant 3220 / hotel 3221，三份独立清单同连一个上游），覆盖 22 项检查并输出 `ERP_VERTICALS_ACCEPTANCE 22/22 passed`；缺真实上游/租户 CLI/`node_modules` 时 MUST 输出 `BLOCKED(needs-environment)` 并退出 2。

#### Scenario: A1 shadow 观察与三服务独立审计通道

- **GIVEN** 三份独立清单 agriculture / restaurant / hotel 与同一真实上游 `fd-erp-vertical-api`
- **WHEN** 按 `plan` 写入 117 条核心角色策略并保持 `--mode shadow` 跑 fleet 代理
- **THEN** 三服务 viewer 授权读均 `200 allow`；viewer 未授权写被转发上游 `200` 且带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow` 并真实落库；operator 写 `200 allow` 且真实落库；三服务各自有 `business-api:<service>` 审计通道（allow + deny 均有决策记录）

#### Scenario: A2 enforce 逐服务授权读、未授权写、授权写与撤销恢复

- **GIVEN** 三份清单切 `mode` / `rollout.stage=enforce`、`identity.require=true` 并重启 fleet 代理，117 条核心角色策略切 enforce 档
- **WHEN** 逐服务跑授权读、未授权写、授权写与撤销恢复
- **THEN** 农业/餐饮/酒店授权读均 `200 allow`；viewer 未授权写均 `403 RBAC_DENIED` 且再读业务数据不变（农业/餐饮隔离 jsonl 无被拒记录、酒店房态值不变）；operator 写均 `200 allow` 且落库；逐服务撤销 viewer 读策略下一请求 `403`、恢复同 ID 下一请求 `200 allow`；无凭证读均 `401`

#### Scenario: 验收脚本端口、检查项与证据串锁定

- **GIVEN** `scripts/rbac-erp-verticals-acceptance.mjs` 与契约测试
- **WHEN** 运行 `node --test test/rbac-erp-verticals-enforce.test.mjs`
- **THEN** 锁定默认端口 8150 / 3184 / 3219-3221、22 项检查名与 `SHDW-V-` / `SHDW-OP-` / `ENF-BLK-` / `ENF-OK-` / `RBAC_DENIED` / `x-rbac-verdict` / `x-rbac-mode` / `business-api:` / 隔离 schema 与租户等证据串，且真实扫描仓存在时实跑 onboarding check 全绿

### Requirement: onboarding check 三服务全覆盖且全量盘点 enforce 含四个服务

`rbac-onboarding check --service <agriculture|restaurant|hotel> --repos-root <finddata>` SHALL 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=18/24/5 errors=0 warnings=0` 且 `scan=18/18 · 24/24 · 5/5`；全量 `rbac-onboarding check` MUST `ok=true`、`errors=0`、覆盖服务数 >= 20 且动作数 >= 1016（蓝图成文基线 20 份 / 1016 动作 / 0 告警；2026-12-29 实测 22 份 / 2266 动作 / 2 条环境性告警），且 enforce 服务集合 MUST 至少含 `erp` / `agriculture` / `restaurant` / `hotel`。

#### Scenario: A3 全部清单盘点与四 enforce 服务

- **GIVEN** 全部服务清单与 `scripts/rbac-onboarding.mjs check`
- **WHEN** 逐个跑 agriculture / restaurant / hotel 的 `check --service`，并跑全量 `check --repos-root <repos-root>`（本机 finddata 根目录）
- **THEN** 三服务均为 `actions=18/24/5`、`errors=0`、`warnings=0`、`scan` 全覆盖；全量 `ok=true`、`errors=0`、`services>=20`、`actions>=1016`，enforce 集合含 `erp` / `agriculture` / `restaurant` / `hotel`