# Tasks

## 1. 数据层：来源版本

- [x] 1.1 `facet/fleets-db.js` 幂等加 `source_pack_version INTEGER` 列（`PRAGMA table_info` 判缺则 `ALTER TABLE ADD COLUMN`）；`createFleet`/`toFleet` 读写该列（camelCase `sourcePackVersion`，旧行 null）。
- [x] 1.2 `getFleetBySourcePack` 保留原签名；新增纯比较辅助 `staleSourceOf({ fleetPackVersion, latestPackVersion })`，规则：任一方未知→null，latest>fleet→`{fleetPackVersion, latestPackVersion}`，否则 null；单测覆盖未知/相等/落后三态。

## 2. 路由：漂移检测 + 显式重建

- [x] 2.1 `POST /api/fleets/from-pack` 命中既有舰队时：取 `registry.versions(packId)` 最新版本，调 `staleSourceOf`；陈旧则在响应加 `staleSource`（结构不变、仍 `deduped:true`）。不陈旧路径与现状逐字节一致。
- [x] 2.2 新增 `rebuild:true` 分支：命中且 `staleSource` 存在时，用请求 version（缺省取最新）`parseFleetTemplate` 后，事务内替换该舰队的 `fleet_members`/`fleet_edges`、更新 `source_pack_version`；保留 id/state/console_slug。无 staleSource 或未带 rebuild 时不动结构。
- [x] 2.3 前端能拿到的 `toFleet` 已含 `source_pack_id`/`source_pack_version`；确认 `fleetDetail` 透传（已透传 fleet 对象，无需改）。
- [x] 2.4 单测：v1 落队 → 模拟 pack 升 v2 → 不带 rebuild 再落 → 断言 `staleSource{fleetPackVersion:1,latestPackVersion:2}` 且 members/edges 未变；带 `rebuild:true` → members/edges 变为 v2、id/state/slug 不变；旧行（null 版本）→ 不判陈旧。

## 3. 前端：来源芯片 + 回链

- [x] 3.1 `facet/web/src/FleetsView.tsx` 的 `FleetSummary`/`FleetDetailPayload` 类型补 `sourcePackId?`、`sourcePackVersion?`；舰队详情渲染「来源：pack `<id>` v`<N｜未知>`」芯片。
- [x] 3.2 「在创作台打开」动作：按 pack 的 `_casting.blueprintId` 拼 `#/studio?doc=<id>` 深链；反查不到时落 `#/studio` 并如实说明（不伪造深链）。
- [x] 3.3 详情页在进入时带 `staleSource` 标记则显示提示条（「源有新版本 vN 未应用」+ 保留/重建入口）。
- [x] 3.4 `facet/web/src/StudioView.tsx` `enterFleet`：`from-pack` 返回 `staleSource` 时，跳转前弹一次性确认（保留我的修改｜按新版重建），重建走 `rebuild:true` 再跳；不自动跳。

## 4. 验收（真数据，非接口 200）

- [x] 4.1 真机：铸造 v1 → 部署 → 改文档重铸 v2 → 再「部署团队」→ 出现「源有 v2 未应用」二选一；选保留 → 舰队结构与 v1 一致、id/slug 不变。
- [x] 4.2 真机：同上选「按新版重建」→ 成员/编排边变为 v2 编制、id/state/slug 不变；来源芯片显示 v2。
- [x] 4.3 真机：旧舰队（无版本）不被误判为陈旧；来源显示「未知」。
- [x] 4.4 真机：「在创作台打开」从舰队回到该 pack 的来源文档（能改能重铸）。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-source-tracking`（先 sync delta 到 `openspec/specs/facet-fleet-plane`）。