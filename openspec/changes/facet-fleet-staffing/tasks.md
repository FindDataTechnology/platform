# Tasks

## 1. 数据层：origin + 删成员/边 + merge 认 origin

- [x] 1.1 `facet/fleets-db.js` 幂等加 `fleet_members.origin TEXT DEFAULT 'source'`（PRAGMA 判缺后 ALTER）；`createMember`/`toMember` 读写 `origin`（camelCase，旧行默认 'source'）。
- [x] 1.2 `mergeStructure` 认 `origin`：`origin==='owner'` 的 old 岗不进入「源已移除」判定、原样保留（含其 cadence/kpiSlots/harness/title/parent）；引用了 owner 岗的边保留。单测：owner 岗在源删它 ref 时不标 sourceRemoved、不被删。
- [x] 1.3 `facet/fleets-db.js` 补 `deleteMember(id)`（删行）与 `deleteEdge(id)`，并导出。
- [x] 1.4 单测：landLoot 源岗 origin=source；手动 createMember origin=owner；旧行读 origin=source。

## 2. 路由：增删岗 / 增删边 / 降级

- [x] 2.1 `POST /api/fleets/:id/members`（ownFleet 闸）`{title,cadence?,kpiSlots?,harness?,parentId?}` → createMember origin=owner、sortKey=末尾；parentId 必须是本舰队现存岗否则 400。
- [x] 2.2 `DELETE /api/fleets/:id/members/:mid` → 删岗 row + 级联删 from/to 引它的边；`origin=platform` 走 409。
- [x] 2.3 `POST /api/fleets/:id/edges` `{kind,from,to}`：kind∈{handoff,dispatch}、from/to 为现存 member id；否则 400 指名；`kind∈{trigger,fanout,event}` → 400「此类需在平台配置」。
- [x] 2.4 `DELETE /api/fleets/:id/edges/:eid` → 删边。
- [x] 2.5 单测：增岗落库 origin=owner 且 401/409 口径；删岗连带删边、无悬空；加 handoff 成功、加 trigger 400、端点不存在 400。

## 3. 前端：成员卡编队 + 边卡可编

- [x] 3.1 `facet/web/src/FleetsView.tsx` 成员卡：「+ 新增岗位」（标题输入→POST）；`origin=owner` 岗显「本地」徽标。
- [x] 3.2 成员行编辑扩含 title 输入 + parent 选择器；「上移/下移」（换 sortKey PATCH）；「删除」（confirm→DELETE）。
- [x] 3.3 边卡：从只读升可编——「+ 添加边」（kind∈handoff/dispatch + from/to 现存岗→POST）、每条「删除」；脚注「trigger/fanout/event 需在平台配置」。

## 4. 验收（真数据 + 真浏览器）

- [ ] 4.1 真机：owner 新增一岗（本地徽标）→ 重铸源 v2（不含该岗、删掉源里另一岗）→ merge → owner 岗仍在且未标「已从源移除」；源删的那岗按规则标废弃。
- [ ] 4.2 真机：owner 改一源岗名 → 重铸同名源岗 → merge → 保留 owner 改的名（既有 kept-edits 行为）。
- [ ] 4.3 真机：加一条 handoff 边可见、删一条边消失；尝试加 trigger 边被如实拒绝并提示去平台；删一个被边引用的岗 → 边一并消失。
- [ ] 4.4 真机：`origin=platform` 导入舰队增删岗/边被 409 拒绝并说明。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-staffing`（先 sync delta 到 `openspec/specs/facet-fleet-plane`）。