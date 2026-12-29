# Change: ability-v2-closeout

## Why

Ability 层的对象模型、发布通道、生命周期、挂载消费与契约运行时已在 v1 收口，但要真正成为可持续维护的平台资产，还缺五块闭环：写操作没有统一走 RBAC 裁决，运行时权限不能按 agent/pack 持久化授权，契约阻断/成功没有事件与统计可见面，领域导入生成的 pack 引用仍需人工改 manifest，挂载漂移也没有确定性巡检与轻量 CLI 运维面。本次迭代把这五块一次补齐，先本地验证稳定，不部署线上。

## What Changes

1. **统一写鉴权（RBAC）**：新增 `lib/ability-auth.js`（`ABILITY_WRITE_ACTIONS` + `decideAbilityWrite`），`facet/ability-routes.js` 写路由统一 async 鉴权；显式 allow/deny 策略优先，无策略回退 creators/platform/admin 组检查，策略加载失败 fail-closed（`rbac_error`）；补 `lib/rbac-wire.js` 9 条 ability 路由并生成 `rbac/services/ability.json`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`。
2. **授权配置与契约事件可见面**：store 新增 `ability_contract_events`、`ability_grants` 表与 `recordContractEvent/listContractEvents/setGrant/getGrant/listGrants/getGrantedPermissions`，`getStats` 增加 stale/mountEvents/contract/grants 聚合；ACP 与 spawn 运行时统一按「record/card > 持久化 grant > env > none」取 `grantedPermissions` 并记录契约事件；HTTP 新增 `GET/PUT /api/abilities/grants`、`GET /api/abilities/contract-events`；`abilities-client.ts`、`AbilityOpsSummary.tsx`、`AbilityCatalogView.tsx` 与五语言 locale 增加运营指标与授权面板。
3. **领域导入 pack abilityRefs 回写闭环**：`scripts/ability-domain-import.mjs` 新增 `--packs-dir`、`--write-pack-refs`、`packRefPlan`（ready-only）与 `lib/ability-pack-refs.js`（保留既有 ref、原子写回、blocked 不写、dry-run/apply 幂等、找不到 manifest 如实报错）；盘点法律领域（`serious-text`）ready/blocked 清单。
4. **挂载漂移确定性巡检**：新增 `scripts/ability-mount-patrol.mjs`（无 LLM/网络），默认 dry-run 只读报告 stale 与将变化挂载，`--apply` 复用 store 刷新挂载，`--fail-on-anomaly` 退出 2。
5. **轻量 Ability CLI**：`facet/cli/ability-commands.mjs` 在现有 validate/publish/list/show 基础上新增 `channel`、`lifecycle`、`mount list|refresh`。
6. **文档、OpenSpec 与回归**：更新 `docs/ability-layer.md`，补 v2 专项测试并跑目标测试、locale、typecheck（本改动文件无错）、wire `--check`、`git diff --check` 后提交到 `gitee/main`（仅本地/主分支，不部署线上）。

## Non-goals

- 不做 Ability 依赖图、自动回滚、能力市场；
- 不改 `domains.json` 或 market 数据库；本地无对应 pack manifest 时只输出 `pack_manifest_not_found`，不虚构写回；
- 不部署线上、不触碰生产凭据。

## Impact

- 新增：`lib/ability-auth.js`、`lib/ability-pack-refs.js`、`scripts/ability-mount-patrol.mjs`、`rbac/services/ability.json`、`test/ability-mount-patrol.test.mjs`、`test/ability-v2-rbac.test.mjs`
- 修改：`lib/ability-store.js`、`lib/ability-runtime.js`、`facet/ability-routes.js`、`facet/acp-chat.js`、`facet/cli/work-session.mjs`、`facet/cli/ability-commands.mjs`、`lib/rbac-wire.js`、生成产物、前端 client/components/locales、`scripts/ability-domain-import.mjs`、相关测试、`docs/ability-layer.md`
