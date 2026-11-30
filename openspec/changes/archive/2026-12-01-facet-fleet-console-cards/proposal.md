# Proposal

## Why

谦面 `#/fleets` 详情页把**同一批岗位渲染了两次、编排边渲染了两次，且两处信息不一致**：

- 共享 `ConsoleBody`（壹座 cockpit 也用）渲染「岗位」卡（只读、显示 `空缺`、**无**「本地 / 已从源移除」徽标）和「结构」卡（只读边）。
- 我前几刀在旁边又搭了一份 `facet-fleet-members` 成员卡（带编辑/徽标）和 `facet-fleet-edges` 边卡。

结果：甲岗/乙岗在页面出现两次（一个带编辑一个不带），结构 edge 出现两次，徽标只在一处。这是**叠加式改 UI 留下的结构债**——本该把编队/边编辑/徽标长在共享 ConsoleBody 的那一份上，而不是旁挂第二套。同时 1座 cockpit 因共享 TeamBlock 不读 `origin/sourceRemoved`，也看不到「本地/已移除」——与 spec「两个宿主的舰队呈现不分叉」相悖。

收敛到一份渲染，比继续加新面更实在。

## What Changes

- **共享 ConsoleBody 加 per-block 渲染槽**：`ConsoleBody({ view, renderBlock? })`——宿主可为某类 block（`team` / `orchestration`）提供富版渲染器，其余走默认。壹座 不传 → 行为不变（只读）；谦面 传入带编辑/徽标的富版。
- **console 视图模型补徽标数据**：`buildFleetConsoleView` 的成员投影补 `origin` / `sourceRemoved`；`ConsoleMemberRow` 类型加这两个（可选）字段。补后**默认 TeamBlock 也能显示「本地 / 已从源移除」徽标**——壹座 cockpit 只读视图同构受益。
- **谦面 FleetsView 删掉旁挂的成员卡/边卡**：把「编辑/删除/新增岗位、加边/删边、徽标」搬进传给 ConsoleBody 的富版 TeamBlock/OrchestrationBlock。功能不丢，位置收敛。
- **诚实口径**：富版 block 仅在可写（`origin!=platform`）时挂编辑槽；只读镜像/壹座 仍是只读。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 「两个宿主的舰队呈现不分叉」强化——团队/结构 SHALL 由同一渲染实现呈现一次（非宿主各搭一套），「本地 / 已从源移除」徽标 SHALL 在两宿主都可见；宿主差异只允许在「是否可编辑」（写槽），不允许在「渲染几份」。

## Impact

- **代码**：`web/src/components/console/ConsoleBody.tsx`（`ConsoleBody` 加 `renderBlock` 槽；`TeamBlock` 读 origin/sourceRemoved 显示徽标——默认只读也带徽标）；`web/src/components/console/console-types.ts`（`ConsoleMemberRow` 加 `origin?`/`sourceRemoved?`）；`facet/fleets-routes.js`（`buildFleetConsoleView` 成员投影带 origin/sourceRemoved）；`facet/web/src/FleetsView.tsx`（删旁挂成员卡/边卡；向 ConsoleBody 传富版 renderBlock 复用既有 addMember/deleteMember/patchMember/addEdge/deleteEdge）。
- **不做**（非目标）：不改 ConsoleBody 的只读默认行为（壹座 零回归）；不做运行态/workspace UI；不做结构化编辑器。
- **验收（真数据 + 真浏览器）**：谦面详情页岗位**只出现一次**、该处带「本地」徽标（owner 岗）+ 编辑/删除/新增；结构 edge 只出现一次且可增/删；壹座 cockpit（只读）岗位带「已从源移除 / 本地」徽标、无编辑槽；普通源岗两边一致。

## 验收备注

这是"收敛"不是"新增"：判据的核心是「同一批岗/边在页面出现一次」+「两宿主同构、只差写槽」。
