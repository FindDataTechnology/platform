# Change: ability-channel-governance

## Why

发布通道与挂载面已经有 stable 切换和单 mount 刷新，但管理面只覆盖 stable、mount 列表不能按消费方筛选/分页，也看不出哪些常驻会话仍停在旧版本。要做“客户无感升级”，运营者需要能管理 canary/自定义通道、定位落后消费方并批量刷新。

## What Changes

1. `lib/ability-store.js`：
   - `mapMountSummary` 增加 `stale`（boolean）与 `staleAbilities`（`[{ id, mountedVersion, currentStableVersion }]`），按挂载快照中的版本与该 ability 当前 stable 指针比较；stable 缺失/不存在时不算 stale。
   - `listMounts` 支持 `abilityId`、`agentId`、`mode`、`version`（匹配某个挂载 ability 版本）、`limit`、`offset`；保持返回数组（向后兼容）；新增 `countMounts(filters)`。
   - 新增 `refreshMounts({ abilityId = null, agentId = null, dryRun = false, limit = 500 } = {})`：遍历筛选后的 mount，dryRun 只计算是否会变更（不写 mount/event）；非 dryRun 复用 refreshMount 语义并逐项捕获失败，返回 `{ total, changed, unchanged, retained, failed, results }`。
   - `getMount` 的摘要同样带 stale 字段（若易实现可复用 helper；至少列表返回）。
2. `facet/ability-routes.js`：
   - `GET /api/abilities/mounts` 接受 `abilityId/agentId/mode/version/limit/offset`，返回 `{ ok, count, total, limit, offset, hasMore, mounts }`（`count` 为本次返回数，`total` 为过滤后总数；兼容现有只读 `mounts` 的调用方）。
   - 新增 `POST /api/abilities/mounts/refresh`（creators/platform/admin 鉴权，沿用 canPublish），body `{ abilityId?, agentId?, dryRun? }`，返回 store 的汇总；补路由测试。
3. 前端：`web/src/lib/abilities-client.ts` 把 `listVersionedAbilityMounts` 扩展为支持过滤参数并保留旧调用方式，响应类型加入 `stale/staleAbilities`；`setVersionedAbilityChannel` 泛化为接受 `channel` 参数（默认 stable 兼容旧调用），新增 `refreshVersionedAbilityMounts`。`AbilityCatalogView.tsx` 显示 stale 徽标、过期版本提示与批量刷新按钮；管理控件支持 stable 与 canary（以及自定义通道名）切换；5 个 locale 补文案。
4. 文档 `docs/ability-layer.md` 更新 mounts 查询、批量刷新与通道管理语义；补 store/routes 测试与前端客户端测试。

## Non-goals

- 不自动升级客户挂载、不自动改任何通道指针；
- 不新增 per-mount 单独覆盖通道的持久化模型（仍由 refs/channel 决定）。

## Impact

- `lib/ability-store.js`、`lib/ability-store.test.js`、`facet/ability-routes.js`、`facet/ability-routes.test.mjs`
- `web/src/lib/abilities-client.ts`、`web/src/components/domain/AbilityCatalogView.tsx`、`web/src/locales/*/common.json`
- `docs/ability-layer.md`