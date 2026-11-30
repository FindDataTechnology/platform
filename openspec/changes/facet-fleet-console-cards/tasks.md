# Tasks

## 1. 视图模型 + 类型：徽标数据

- [x] 1.1 `facet/fleets-routes.js` `buildFleetConsoleView` 成员投影补 `origin: m.origin ?? "source"`、`sourceRemoved: !!m.sourceRemoved`。
- [x] 1.2 `web/src/components/console/console-types.ts` `ConsoleMemberRow` 加 `origin?: string; sourceRemoved?: boolean`。

## 2. 共享 ConsoleBody：渲染槽 + 只读徽标

- [x] 2.1（实现改为过滤法，D1）ConsoleBody 不加槽、保持原样；谦面在调用处把 team/orchestration block 从视图过滤掉，由富版卡唯一渲染。壹座 全量不变。
- [x] 2.2 `TeamBlock` 默认渲染在 title 旁显示「本地 / 已从源移除」徽标（读 member.origin/sourceRemoved）；纯增展示。

## 3. 谦面 FleetsView：富版 block 取代旁挂卡

- [x] 3.1 FleetsView 既有富版成员卡/边卡（带徽标+编辑/删除/新增/加边，调既有 handler）保留为唯一渲染；ConsoleBody 调用处过滤掉 team/orchestration block（D1），消除重复。可写守卫 `origin!=platform` 沿用。
- [x] 3.2（改：不删卡，改过滤 ConsoleBody）富版卡保留为唯一渲染；重复来源是 ConsoleBody 的 team/orchestration，已在 3.1 过滤掉。
- [x] 3.3 保留既有 state/handler；确认无未用变量（tsc 干净）。

## 4. 验收（真数据 + 真浏览器）

- [ ] 4.1 真机：谦面详情页岗位**只出现一次**、该处带徽标 + 编辑/删除/新增；边只出现一次且可增/删；增删改名/边增删实测生效。
- [ ] 4.2 真机：owner 本地岗显示「本地」徽标、源删岗显示「已从源移除」——都在那一份里。
- [ ] 4.3 真机：壹座 cockpit（或只读镜像）同一团队只读、含同样徽标、无编辑槽。
- [ ] 4.4 负例：`origin=platform` 镜像舰队在谦面只读（无编辑槽）但徽标正常。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-console-cards`（先 sync delta 到 `openspec/specs/facet-fleet-plane`）。