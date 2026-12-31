# rbac-erp Specification

## Purpose

锁定 ERP 首个真实领域（supply-chain.se，154 动作）的 RBAC enforce 闭环契约：`rbac/services/erp.json` 保持 enforce + 可信身份，viewer/operator/admin 核心 400 条策略模板可直接落库，`scripts/rbac-erp-acceptance.mjs` 真起 `fd-erp-vertical-api` + 独立 Facet + `rbac-proxy` 复跑 shadow → enforce → 撤销/恢复全链路，`test/rbac-erp-enforce.test.mjs` 锁定清单、策略模板与入口裁决头保护。

## Requirements

### Requirement: ERP 清单 enforce 与核心角色策略模板
`rbac/services/erp.json` SHALL 保持 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `guard.unmatched=deny`，动作 154 条、角色 7 个；viewer MUST 只读 92 条且含 `get-erp-supply-chain-v1-se-leads`、不含 `post-erp-supply-chain-v1-se-leads`；operator 与 admin SHALL 为 `["*"]`；`rbac-onboarding plan --service erp --json` MUST 产出 viewer/operator/admin 核心 400 条可直接落库策略（viewer 92 / operator 154 / admin 154），并保留 sales 27 / procurement 18 / warehouse 12 / finance 69 业务角色模板。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 本机真实 `fd-erp-vertical-api`（逻辑库 `erp_rbac_pilot` / schema `tenant_pilot_tenant`）与最新 Facet 裁决点
- **WHEN** 运行 `node scripts/rbac-erp-acceptance.mjs`（先写入 400 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer GET `/erp/supply-chain/v1/se/leads` 200 allow；viewer POST 转发上游 200 且响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow`；operator POST 200 allow 且线索真实落库；`rbac_decisions` 有 `channel=business-api:erp` 记录

### Requirement: ERP 真跑验收脚本与 enforce 闭环
`scripts/rbac-erp-acceptance.mjs` MUST 真起 `fd-erp-vertical-api`（8141，逻辑库 `erp_rbac_pilot`）+ 独立 Facet（3178）+ `rbac-proxy`（3213），先 400 条核心策略 `--mode shadow` 跑一轮再把策略与清单切 enforce 并重启，覆盖未授权写 403 `RBAC_DENIED` 且业务数据不变、operator 写 200 落库、撤销读策略即拒与恢复同 ID 即放行、无凭证 401、清单外写 403 `RBAC_ROUTE_UNMAPPED`；缺真实依赖 MUST 输出 `BLOCKED(needs-environment)` 并退出 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/erp.json` 切 `mode/rollout.stage=enforce`、`identity.require=true` 并重启 `rbac-proxy`；400 条核心策略 mode 全切 enforce
- **WHEN** 依次跑授权读、未授权写、撤销与恢复
- **THEN** viewer 读 200 allow；viewer 未授权写 403 `RBAC_DENIED` 且再读业务数据不变；operator 同写 200 allow 且落库；撤销 `erp-viewer-get-erp-supply-chain-v1-se-leads` 后下一请求 403、恢复同 ID 后下一请求 200；无凭证 401、清单外写 403 `RBAC_ROUTE_UNMAPPED`

### Requirement: 入口裁决头保护与 onboarding 检查
真实代理转发 SHALL 把本次 `x-rbac-verdict/mode/principal/resource` 写入口响应头，上游返回的同名头 MUST 被丢弃且不得覆盖本次裁决；`rbac-onboarding check --service erp --repos-root <fd>` MUST 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0`（`scan=154/154`）。

#### Scenario: A3 裁决头与 onboarding 检查
- **GIVEN** 真实代理转发与 onboarding 检查
- **WHEN** 运行 `node --test test/rbac-erp-enforce.test.mjs`（含真 HTTP 伪 Facet + 伪上游同名头覆盖回归）与 `node scripts/rbac-onboarding.mjs check --service erp --repos-root /Users/chengsishi/finddata`
- **THEN** 入口保留本次裁决头（上游伪造的 verdict/mode/principal/resource 不得覆盖）；check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0` 且 `scan=154/154`