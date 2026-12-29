---
lane: fix
stories:
  - us-rbac-erp-verticals-enforce
---

# Change: agent-rbac-erp-verticals-enforce-evidence

## Why

`us-rbac-erp-verticals-enforce`（农业/餐饮/酒店三垂直领域复用 ERP 机制批量切 enforce）的实现与真跑判据已经落在当前基线：

- `rbac/services/agriculture.json` / `rbac/services/restaurant.json` / `rbac/services/hotel.json`：三份独立服务清单（18 / 24 / 5 动作）共用同一真实上游 `fd-erp-vertical-api`（`upstream.baseUrlEnv=ERP_VERTICAL_API_URL`），均 `mode/rollout.stage=enforce` + `identity.require=true` + `guard.unmatched=deny`，viewer 只读、operator 读写、admin `["*"]`，并保留业务角色（农业 field_operator 11 / master_data_clerk 5 / farm_manager 15；餐饮 cashier 13 / kitchen_lead 9 / scheduler 12 / store_manager 24；酒店 front_desk 4 / night_auditor 3 / revenue_manager 3）；
- `scripts/rbac-onboarding.mjs plan --service <agriculture|restaurant|hotel> --json`：产出 46 / 59 / 12 共 117 条 viewer/operator/admin 核心角色策略模板，全部可直接 `POST /api/rbac/policies`（viewer 不含写策略模板）；
- `scripts/rbac-erp-verticals-acceptance.mjs`：真起真实上游 `fd-erp-vertical-api`（8150，逻辑库 `erp_rbac_pilot` 隔离租户 `erp_verticals_rbac`）+ 独立 Facet 裁决点（3184，tide 库隔离 schema `erp_verticals_acceptance`）+ `rbac-proxy --fleet`（agriculture 3219 / restaurant 3220 / hotel 3221），先 `--mode shadow` 再按清单切 enforce，覆盖 22 项检查（A1 shadow / A2 enforce + 撤销恢复 / A3 onboarding 盘点）；
- `test/rbac-erp-verticals-enforce.test.mjs`：锁定三份清单、117 条核心策略模板、验收脚本端口/检查项/证据串与 onboarding check。

但蓝图故事 `us-rbac-erp-verticals-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，三条验收场景（A1 shadow 观察到审计通道 / A2 enforce 与撤销即时生效 / A3 onboarding 全量盘点）没有声明到任何可判的 change 上，实时缺口扫描（no-carrier 判定）持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的清单/代理/裁决行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-erp-verticals-enforce` — 作为 r-owner，我希望用同一份 fleet 代理、同一套服务清单与角色模板，把共用真实 ERP 上游的三个垂直面一次走完 shadow → enforce，并逐服务验证授权读、未授权写、授权写与撤销即时生效，以便证明 RBAC 接入不是 ERP 特例，而是可重复复制到其他领域的机制。

## What Changes

1. 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 声明 `us-rbac-erp-verticals-enforce` 的 A1 / A2 / A3：A1、A2 判据为自包含契约测试 `node --test test/rbac-erp-verticals-enforce.test.mjs`；A3 判据为同测试 + `node scripts/rbac-onboarding.mjs check --service agriculture`、`restaurant`、`hotel` 三条单服务盘点。
2. 新增 `specs/rbac-erp-verticals/spec.md` 规格增量并同步 `openspec/specs/rbac-erp-verticals/spec.md`，锁住三份垂直清单 enforce 契约、117 条核心角色策略模板、真跑验收脚本 22 项检查口径与 onboarding check 判据。
3. 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-erp-verticals-enforce` 故事上登记 `links.changes: [agent-rbac-erp-verticals-enforce-evidence]`（`status: ready` 保持不变），蓝图 `version: 66 → 67` 并追加 `history` v67。
4. 更新 `docs/rbac-service-onboarding.md` §6.3：记录 2026-12-29 复跑实测（`ERP_VERTICALS_ACCEPTANCE 22/22 passed`、契约测试 4/4、全量 check `services=22 actions=2266 errors=0 warnings=2` 与 2 条环境性告警）并补故事证据载体指针。

## 判据口径

- A1（shadow）：`node scripts/rbac-erp-verticals-acceptance.mjs` 中三份清单的 117 条核心角色策略以 `shadow` 档落库（agriculture 46 / restaurant 59 / hotel 12）；三服务 viewer 授权读 `200 allow`；viewer 未授权写被转发上游 `200` 且 `x-rbac-verdict=deny`、`x-rbac-mode=shadow` 并真实落库；operator 写 `200 allow` 且落库；三服务各自有 `business-api:<service>` 审计通道（allow + deny 均落记录）。
- A2（enforce）：三份清单 `mode` / `rollout.stage=enforce`、`identity.require=true` 并重启 fleet 代理、117 条核心策略切 enforce；三服务 viewer 授权读均 `200 allow`；viewer 未授权写均 `403 RBAC_DENIED` 且再读业务数据不变（农业/餐饮查隔离 jsonl、酒店再读房态值）；operator 写均 `200 allow` 且落库；逐服务撤销 viewer 读策略下一请求 `403`、恢复同 ID 下一请求 `200 allow`；无凭证读均 `401`。
- A3（onboarding）：`node scripts/rbac-onboarding.mjs check --service agriculture|restaurant|hotel --repos-root <repos-root>` → `services=1 actions=18/24/5 errors=0 warnings=0`、`scan=18/18 · 24/24 · 5/5`；全量 check `errors=0`、`services>=20`、`actions>=1016` 且 enforce 至少含 `erp/agriculture/restaurant/hotel`（蓝图成文时 20 份 / 1016 动作 / 0 告警；2026-12-29 实测 `services=22 actions=2266 errors=0 warnings=2`，2 条为环境性告警：`facet-host` 内部系统未配 scan、本机缺 `zhiyantai-internal` 扫描仓）。
- 契约测试：`node --test test/rbac-erp-verticals-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`。

## Non-goals

- 不改 `rbac/services/agriculture.json`、`restaurant.json`、`hotel.json` 三份清单（基线已 enforce）；
- 不改 `scripts/rbac-erp-verticals-acceptance.mjs`、`test/rbac-erp-verticals-enforce.test.mjs` 与 `lib/` / `facet/` / `scripts/rbac-proxy.mjs` 的运行时行为；
- 不改 `fd-erp-vertical-api` 上游代码，不在本轮重新发布生产；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，verified 由 Tide gate/verdict 按证据判定）；
- 不改历史归档 change。

## Impact

- 规格/证据：`openspec/changes/agent-rbac-erp-verticals-enforce-evidence/*`、`openspec/specs/rbac-erp-verticals/spec.md`。
- 蓝图：`product-blueprints/agent-rbac.yaml`（links + version 67 + history v67）。
- 文档：`docs/rbac-service-onboarding.md`（§6.3 复跑与故事证据载体）。
- 变更摘要：`docs/tide/sprints/sprint-1798513213040/pkt-031-change-summary/instance.json`。