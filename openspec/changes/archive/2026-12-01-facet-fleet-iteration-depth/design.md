# Design

## Context

- 现状：`facet-fleet-source-tracking` 已上产，`from-pack` 检测漂移、`rebuild:true` 走 `facet/fleets-db.js::replaceStructure`——`DELETE` 全部 `fleet_members`/`fleet_edges` 再插新版。主人改过的 cadence/kpiSlots 在这次重建里整组丢失。
- 舰队行结构：`fleet_members(ref? 见下)`——注意 facet `fleet_members` **没有 ref 列**，只有 `id`（每次重建 `newId("fm")` 生成）、`title`、`parent_id`、`cadence`、`kpi_slots`、`harness`、`sort_key`。模板成员有 `ref`（`parseFleetTemplate` 输出的 `members[].ref`），但落库时 ref 被消耗成新 id、不存 ref。
- 源文档：`web/src/pages/AgentStudioPage.tsx` 持有 `castPackId`；facet 舰队行有 `source_pack_id`，但没有按 packId 反查舰队的 db 方法（只有 `getFleetBySourcePack` 限 owner+pack 返回单个）。
- 可复用：`web/src/components/packs/version-diff.ts` 的「按声明逐项比、不做文本 diff」思路；`server/fleet-template.js::exportFleetToTemplate` 可换算舰队现状为模板形状。
- 契约：`facet-platform`「只管不跑」——本变更不触碰。

## Goals / Non-Goals

**Goals:**
- 重建 = 按 ref 对齐合并，保留主人改动；删除标废弃不静默删。
- 重建前 dry-run 差异预览，确认才写。
- 文档面反查「已部署到 N 支队」+ 跳转（闭环双向）。

**Non-Goals:**
- 不做跨域决策/回合/汇报同步（G2）。
- 不做结构化编辑器。
- 不搬壹座迭代引擎。

## Decisions

### D1. 落库时持久化成员 `ref`（合并对齐的键）

**问题**：合并要按 ref 对齐新旧岗位，但 facet `fleet_members` 不存 ref。没有它，"哪个旧行对应新版哪个岗位"无法判定，只能按 title 猜（脆）。

**决定**：`fleet_members` 幂等加 `ref TEXT` 列；`landFleet`/`buildStructure` 落库时写入模板成员 ref；旧行 ref 为 null（合并时按 null 处理为「无锚点，视为保留」）。备选（否决）：按 title 对齐——重命名即错配。

### D2. 合并算法（纯函数，可单测）

新增纯函数 `mergeStructure({ oldMembers, oldEdges, newTemplate })` → `{ members, edges, diff }`：

- 按 ref 建 old 索引；遍历 new 模板成员：
  - ref 命中 old：保留 old 的 `cadence/kpiSlots/harness/title`（主人的改），采用 new 的 `ref/sortKey`；标 `kept-edits`（若 old 的值与 new 默认不同）。
  - ref 未命中：新增（用 new 的值），标 `added`。
- old 中未被 new 引用的 ref：保留行，标 `sourceRemoved: true`，`removed` 进 diff。
- 边：以 (kind, fromRef, toRef) 为键对齐；两端成员都在（含 sourceRemoved 保留的）则留，否则丢弃；新增落，标 added/removed。
- 输出 diff：`{ added:[ref...], removed:[ref...], keptEdits:[ref...] }`。

纯函数无 db、无 IO，单测覆盖：保留改动、新增、删除标废、边对齐。

### D3. `from-pack` 重建分支：dry-run 与写分离

- `POST /api/fleets/from-pack {packId, rebuild:true, dryRun:true}` → 不动库，返回 `{ preview: diff, staleSource }`。
- `{rebuild:true}`（无 dryRun）→ 用 `mergeStructure` 结果经 `db.mergeStructure(fleetId, {members, edges, sourcePackVersion})` 落库（事务：更新现有行 / 插新增 / 标 sourceRemoved / 对齐边 / 更新 source_pack_version），返回 `{rebuilt:true, diff, staleSource}`。
- 不再用 `replaceStructure`（保留它做测试基线或删除）。

### D4. 「已从源移除」的表达

`fleet_members` 复用现有列还是加列？**加 `source_removed INTEGER DEFAULT 0`**（幂等）。读面把 `sourceRemoved===true` 渲染「已从源移除」徽标，仍计入岗位列表与边对齐。备选（否决）：物理移到归档表——增加复杂度，且主人可能想保留它继续用。

### D5. 文档反查舰队

- `facet/fleets-db.js` 加 `listFleetsBySourcePack({ ownerEmail, packId })`（同 owner + 同 pack，多支）。
- `facet/fleets-routes.js` 加 `GET /api/fleets/by-source?packId=…`（按当前 owner 过滤）返回该 pack 落过的舰队摘要。
- `AgentStudioPage` 在已铸造文档打开时，用 `castPackId` 调该端点，显示「已部署到 N 支舰队」+ 逐个跳转；0 支显示「尚未部署」。facet 宿主经 `@` 别名共享该页，壹座宿主同样可用（端点同域）。

### D6. diff 呈现复用 version-diff 思路

重建确认对话框显示 `added / removed / kept-edits` 三组 ref（渲染为岗位标题），并写明「你在此处对 X 岗的改动将保留」「Y 岗已从源移除但仍保留」。不做文本 diff。

## Risks / Trade-offs

- [旧舰队成员无 ref，合并无法对齐] → 旧行 ref=null 时「保留」处理：不删、不改，仅追加新增岗位；下次落库后回填 ref。接受首次合并偏保守。
- [sourceRemoved 岗位累积] → 主人在 UI 可手动删除该行（既有 member 编辑/删除能力）；不自动清理。
- [重建语义变了，可能有人依赖「完全重置」] → 提供显式「完全重置」可选参数（`reset:true` 走旧 replaceStructure）作为高级选项；默认合并。避免破坏"想从零对齐"的用法。
- [跨宿主（壹座宿主也渲染 AgentStudioPage）调用 facet 端点] → 端点同域（facet/studio.js 已装配）；壹座宿主若走 cross-domain，反查失败时如实显示「无法查询部署情况」而非 0。

## Migration Plan

- 幂等加列：`fleet_members.ref TEXT`、`fleet_members.source_removed INTEGER DEFAULT 0`（`PRAGMA table_info` 判缺后 `ALTER`）。旧行 null/0。
- 回滚：默认合并可加 `reset:true` 退回旧行为；列可空不影响旧读。

## Open Questions

- 无。