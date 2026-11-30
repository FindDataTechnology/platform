# Proposal

## Why

谦面铸造即成队（`facet-fleet-from-cast`）把「文档 → pack → 舰队」接通了，但**版本漂移没处理**，留下一个静默骗人的缺陷：

同一份团队文档再铸造时，会往**同一个 `castPackId` 追加新版本**（`publish({packId: castPackId})` → v2、v3…）。而 `POST /api/fleets/from-pack` 的幂等键是 `(owner, packId)` 且**忽略 version** —— 一旦该 owner 对同一个 pack 落过舰队，之后改文档、重铸多少版，「部署团队」都只会 `getFleetBySourcePack` 命中最初那支舰队并返回 `deduped:true`，**不更新、不报错**。结果是：创作者改了编制、重铸了新版，以为上线了，实际运行的（组织面里的）还是 v1 的结构。

同时，「造出来的队来自哪份文档、哪个版本」在谦面**没有任何呈现**：`source_pack_id` 已落库、已随 `toFleet` 进 API，但前端 `FleetSummary` 类型丢掉它、`FleetsView` 不渲染，「在创作台打开源头」的回链不存在。创作者造完队就断了回源的路。

这两件事是同一个根：「舰队与它的源 pack 版本」这条关系没被完整表达——既不能检测陈旧，也不能回到源头。

## What Changes

- **记住来源版本**：`fleets` 幂等新增 `source_pack_version` 列（与既有 `source_pack_id` 并列），落库时写入铸造版本；既有行读为 null。
- **诚实检测漂移**：`from-pack` 幂等命中时，比较舰队记录的版本与 pack 当前最新版本；`latest > fleet` 时**不再假 dedup**，返回 `{ deduped: true, staleSource: { fleetPackVersion, latestPackVersion } }`，明示「源有新版本未应用」。
- **主人显式二选一**：前端在「进入团队管理」落地或舰队详情上，当检测到 `staleSource` 时给出**显式**选择：(a) 保留我在谦面的修改（默认，不动舰队）；(b) 按新版重建结构（`from-pack` 带 `rebuild:true`，确认后 destructively 用新版编制替换成员/边，保留舰队 id、状态、分享 slug）。MUST NOT 静默覆盖主人编辑，MUST NOT 静默忽略漂移。
- **回链**：舰队详情显示「来源：pack `<id>` v`N`」芯片，并提供「在创作台打开」深链（`#/studio?doc=<blueprintId>` 或按 pack 反查）——来源文档可据此回去改、重铸。
- **诚实边界**：`from-pack` 在 `fleet.source_pack_version` 为 null（旧行）时按「未知版本」处理，检测不假定相等也不假定陈旧。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 新增「舰队 SHALL 记录其源 pack 版本并检测漂移，漂移 SHALL 显式呈现而非静默 dedup」；强化「造完之后在同一个域里管」——管理面 SHALL 呈现来源 pack + 版本并提供回源在创作台打开的路径，且重建结构 SHALL 是主人显式的破坏性选择。

## Impact

- **代码**：`facet/fleets-db.js`（加 `source_pack_version` 列 + 读写 + 幂等查询带版本）、`facet/fleets-routes.js`（`from-pack` 漂移检测 + `rebuild` 分支）、`facet/web/src/FleetsView.tsx`（`FleetSummary` 补 `sourcePackId`/`sourcePackVersion`、staleSource 提示与二选一、来源芯片与回源深链）、`facet/web/src/StudioView.tsx`（落地时把 `staleSource` 如实呈现给主人）。
- **数据**：`FACET_DATA_ROOT/fleets.db`（幂等 `ALTER TABLE ADD COLUMN`，无迁移脚本；旧行为 null = 未知版本）。
- **复用**：`getFleetBySourcePack` 扩为可选 `{ version, latest }` 比对；不做新表、不抄壹座迭代引擎。
- **不做**（非目标）：不把壹座的 iteration/propose/decision→recast→publish 引擎搬进谦面（违「只管不跑」）；不做结构化 cadence/kpiSlots 编辑器；不改壹座 cockpit。
- **验收**：造队 → 改文档 → 重铸 v2 → 再「部署团队」：MUST 返回 `staleSource` 且舰队结构仍为旧版（未静默覆盖）；选「按新版重建」后结构变为 v2、舰队 id/状态/slug 不变；来源芯片显示 `v2` 且「在创作台打开」落到正确文档；旧行（无版本）不误判。
