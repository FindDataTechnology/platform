---
lane: fix
stories:
  - us-rbac-erp-enforce-pilot
---

# Change: agent-rbac-erp-enforce-evidence

## Why

`us-rbac-erp-enforce-pilot` 的核心实现与真实试点已落地在 `rbac/services/erp.json`、`lib/rbac-business-proxy.js` 与 `scripts/rbac-onboarding.mjs`（154 条动作清单 / 400 条核心角色策略 / 代理裁决头回传与过滤），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描持续把它列为 story gap，三条验收场景（A1 shadow / A2 enforce / A3 裁决头与 onboarding 检查）没有可复跑的一键证据载体。

同时此前试点只在工单记录里留过手工实测口径，仓库内缺少独立可复跑的 ERP 真跑验收脚本与锁定清单/策略模板/裁决头保护的契约测试：`scripts/rbac-erp-acceptance.mjs` 与 `test/rbac-erp-enforce.test.mjs` 均不存在。

本 change 只补故事证据载体、可复跑真实验收脚本与契约测试，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-erp-enforce-pilot` — ERP 首个真实领域完成 shadow → enforce 闭环（r-owner / r-builder / r-agent）。

## What Changes

1. 新增 `scripts/rbac-erp-acceptance.mjs`：真起本机 `fd-erp-vertical-api`（默认 8141；租户 `pilot_tenant`、逻辑库 `erp_rbac_pilot` / schema `tenant_pilot_tenant`）、独立 Facet 裁决点（3178，策略面落共享 tide 库）与 rbac-proxy（3213，`rbac/services/erp.json` 清单），先 `--mode shadow` 再把 400 条核心策略切 enforce 并按清单重启代理，覆盖 A1/A2/A3 共 15 项检查（shadow 读 allow / viewer 写转发上游 verdict=deny mode=shadow / operator 写 allow 真实落库 / `rbac_decisions` 有 `channel=business-api:erp` 记录 / enforce 400 条落库 / 未授权写 403 `RBAC_DENIED` 且业务数据不变 / operator 写 200 落库 / 无凭证 401 / 清单外写 403 `RBAC_ROUTE_UNMAPPED` / 撤销即拒 403 与恢复即放行 200 / 入口 `x-rbac-verdict/mode/principal/resource` 头 / `rbac-onboarding check --service erp` → `actions=154 errors=0 warnings=0` `scan=154/154`）。缺真实上游仓库、node_modules 或逻辑库不可用时输出 `BLOCKED(needs-environment)` 并退出 2。
2. 新增 `test/rbac-erp-enforce.test.mjs`：锁定 `rbac/services/erp.json`（enforce/154 动作/7 角色/viewer 92 只读、operator 与 admin `*`、se/leads 读写路由定义）、核心 400 条策略模板（viewer 92 / operator 154 / admin 154 可直接落库，保留 sales 27 / procurement 18 / warehouse 12 / finance 69 业务角色模板）、验收脚本端口与 15 项检查；另起真 HTTP 伪 Facet + 伪上游回归 A3「上游返回同名 `x-rbac-*` 头不得覆盖本次裁决」。
3. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定 `node --test test/rbac-erp-enforce.test.mjs`（A1/A2）与 `node --test test/rbac-erp-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service erp`（A3），声明覆盖 `us-rbac-erp-enforce-pilot.A1/A2/A3`。
4. 新增 `specs/rbac-erp/spec.md` 规格增量并同步 `openspec/specs/rbac-erp/spec.md`。
5. `product-blueprints/agent-rbac.yaml`：为 `us-rbac-erp-enforce-pilot` 登记 `links.changes: [agent-rbac-erp-enforce-evidence]`（`status: ready` 保持不改），追加 history v46。
6. `docs/rbac-service-onboarding.md` §6.2 补充复跑命令与 2026-12-28 实测结果（`ERP_ENFORCE_ACCEPTANCE 15/15 passed`）。

## 判据口径

- `node scripts/rbac-erp-acceptance.mjs` → `ERP_ENFORCE_ACCEPTANCE 15/15 passed`（本机真起 fd-erp-vertical-api 8141 + Facet 3178 + rbac-proxy 3213，真实逻辑库 `erp_rbac_pilot` 迁移 24 条，shadow→enforce 全链路）。
- `node --test test/rbac-erp-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service erp --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0`，`scan=154/154`。
- `rbac/services/erp.json` 保持 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true`（基线已生效，本轮不改清单）。

## Non-goals

- 不改 `rbac/services/erp.json`、`lib/rbac-business-proxy.js`、`scripts/rbac-proxy.mjs`、`scripts/rbac-onboarding.mjs` 的运行时行为；
- 不改 `fd-erp-vertical-api` 上游代码，不在本轮重新发布生产；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，verified 由 Tide gate/verdict 按证据判定）；
- 不改历史归档 change。

## Impact

- 脚本：`scripts/rbac-erp-acceptance.mjs`（新增）。
- 测试：`test/rbac-erp-enforce.test.mjs`（新增）。
- 文档/规格：`openspec/changes/agent-rbac-erp-enforce-evidence/*`、`openspec/specs/rbac-erp/spec.md`、`product-blueprints/agent-rbac.yaml`（links + history v46）、`docs/rbac-service-onboarding.md`（§6.2 复跑与实测）。