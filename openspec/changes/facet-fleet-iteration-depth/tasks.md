# Tasks

## 1. 数据层：ref 持久化 + 合并写

- [x] 1.1 `facet/fleets-db.js` 幂等加 `fleet_members.ref TEXT` 与 `fleet_members.source_removed INTEGER DEFAULT 0`（`PRAGMA table_info` 判缺后 `ALTER`）；`createMember`/`toMember` 读写这两列（camelCase `ref`/`sourceRemoved`）。
- [x] 1.2 纯函数 `mergeStructure({ oldMembers, oldEdges, newMembers, newEdges })` → `{ members, edges, diff }`：按 ref 对齐，命中保留主人 cadence/kpiSlots/harness/title 并标 kept-edits、未命中标 added、old 未引用标 sourceRemoved、边按 (kind,from,to) 对齐；单测覆盖四态。
- [x] 1.3 `facet/fleets-db.js` 新增 `mergeStructure(fleetId, { members, edges, sourcePackVersion })` 事务写（更新命中行/插新增/标 sourceRemoved/对齐边/更新版本），保留舰队 id/state/slug；保留 `replaceStructure` 供 `reset:true`。
- [x] 1.4 `listFleetsBySourcePack({ ownerEmail, packId })`（多支）供反查；单测。

## 2. 路由：dry-run + 合并重建 + 反查

- [x] 2.1 `POST /api/fleets/from-pack {rebuild:true, dryRun:true}` → 计算 `mergeStructure` diff，不写库，返回 `{preview:diff, staleSource}`。
- [x] 2.2 `{rebuild:true}`（无 dryRun）→ `db.mergeStructure` 落库，返回 `{rebuilt:true, diff, staleSource}`；`{rebuild:true, reset:true}` → 旧 `replaceStructure`（完整重置，保留能力）。
- [x] 2.3 `GET /api/fleets/by-source?packId=…`（当前 owner 过滤）返回该 pack 落过的舰队摘要（id/name/state/sourcePackVersion）。
- [x] 2.4 单测：主人改乙岗 cadence → 重铸加丙删丁 → dry-run diff `{added:[丙],removed:[丁],keptEdits:[乙]}` 且库未变；确认写 → 乙 cadence 保留、丙出现、丁 sourceRemoved、id/state/slug 不变；`reset:true` → 结构完全为新版。

## 3. 前端：diff 预览 + 已从源移除 + 文档反查

- [x] 3.1 `facet/web/src/FleetsView.tsx` 重建按钮改为先调 `dryRun:true`，把 `{added,removed,keptEdits}`（渲染为岗位标题）显示在确认对话框，确认后才真写。
- [x] 3.2 岗位行对 `sourceRemoved` 显示「已从源移除」徽标（保留可编辑）。
- [x] 3.3 `web/src/pages/AgentStudioPage.tsx` 已铸造文档打开时用 `castPackId` 调 `GET /api/fleets/by-source`，显示「已部署到 N 支舰队」+ 跳转（0 支→「尚未部署」；跨宿主查不到→「无法查询部署情况」，不伪造 0）。

## 4. 验收（真数据 + 真浏览器）

- [ ] 4.1 真机：团队 v1 落地 → 主人改乙岗 cadence(≠新版) → 改文档重铸 v2(加丙岗、删丁岗) → 点重建 → 先看 dry-run 摘要（added 丙 / removed 丁 / kept 乙）→ 确认 → 乙 cadence 仍是主人值、丙新增、丁「已从源移除」、id/state/slug 不变。
- [ ] 4.2 真机：文档面「已部署到 1 支队」+ 跳转到该队；未部署的文档显示「尚未部署」。
- [ ] 4.3 真机：`reset:true` 仍能把结构完全对齐到新版（高级选项可用）。
- [ ] 4.4 负例：旧舰队（成员无 ref）合并时不误删——保留旧行、仅追加新增。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-iteration-depth`（先 sync delta 到 `openspec/specs/facet-fleet-plane`）。