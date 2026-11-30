# Proposal

## Why

谦面的「管理」现在只能**改现成岗位的三个字段**（cadence / kpiSlots / harness，且是 JSON 文本框）。owner 想让团队多一个岗、删一个岗、改岗位名、调顺序、换 parent——全做不到，只能回 studio 改文档重铸，绕一大圈。`facet-fleet-plane` 契约明写谦面的舰队能力「覆盖组织面：舰队的声明与编辑、**岗位与节奏**、启停状态、模型与预算声明」——**编队（增删改名调序）本就在契约范围内，只是没做**。这不是边界问题，是缺口。

同时它和刚上产的 `merge` 咬合出一个真问题：owner 在谦面手动加的岗如果带上 ref，重铸时 merge 会把它当作「源已移除」误标——因为 merge 只按 ref 对齐、不区分「源来的」和「owner 加的」。

把「改字段」升级成「编队」，是"在同一个域里管"的应有之义，也是这条产品线"管理"深度的最后一块。

## What Changes

- **岗位编队**：owner 可新增岗位、删除岗位、改岗位名、调整顺序、设 parent（树）。复用以 `fleet_members` 现有列 + `updateMember` 已支持的 `title/parentId`；补 `POST /api/fleets/:id/members` 与 `DELETE /api/fleets/:id/members/:mid`，UI 在成员卡提供增删改名调序。
- **编排边编辑**：owner 可增删 **handoff / dispatch** 两类边（facet 边表 `kind/from/to` 能表达）。其余 `trigger/fanout/event`（需 cron/targets/外部源，属执行配置）**如实降级**：UI 不提供编辑并说明「需在平台编排」，不硬塞。
- **来源区分（worker origin）**：`fleet_members` 幂等加 `origin TEXT DEFAULT 'source'`（`source` | `owner`）。owner 手动加的岗标 `owner`；`merge` 对齐时 **owner 岗永不被判为 `sourceRemoved`、永不被重铸删除**——它们是主人的实例本地编队，不属于源模板。旧行默认 `source`，不误判。
- **实例本地语义写清**：谦面编的队是**该舰队实例的本地编队**，MUST NOT 反写 studio 源文档（文档是模板，实例是它的一个投影 + 本地改动）。重铸只动源岗（`origin=source`），owner 岗独立存在。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 「谦面只组织，不执行」的组织面范围**充实为可编队**——新增「岗位 SHALL 可增删改名调序设 parent、编排边 SHALL 可增删（限 facet 能表达的类，其余如实降级）」；「重建按岗位对齐合并」补「owner 手动岗位（origin=owner）SHALL 在合并中永久保留、MUST NOT 被标源移除或删除」。

## Impact

- **代码**：`facet/fleets-db.js`（`fleet_members` 加 `origin` 列 + 读写；确认 `createMember`/`createEdge`/`updateMember` 够用，补 `deleteMember`/`deleteEdge`；`mergeStructure` 认 `origin`——owner 岗不计入 `removed`、保留不动）；`facet/fleets-routes.js`（`POST/DELETE /members`、`POST/DELETE /edges`；校验 kind 属于 facet 可表达集、from/to 指向现存成员；复用现有 `ownFleet` 权限闸与 `state` 值）；`facet/web/src/FleetsView.tsx`（成员卡增「+ 新增岗位」「删除」「改名」「上/下移」「设 parent」；边卡增「+ 添加边」「删除」，unsupported kind 说明降级）。
- **复用**：`server/fleet-orchestration.js::EDGE_KINDS`（判断哪几种可表达、哪几种降级）；`updateMember` 已支持 `title/parentId`；成员/边写入形状沿用 `buildStructure`/`createMember`/`createEdge`。
- **数据**：`facet/fleets.db` 幂等加列，无迁移脚本；旧行 `origin=source`。
- **不做**（非目标）：不反写 studio 文档；不做 trigger/fanout/event 边编辑（如实降级）；不碰跨域决策同步（G2）；不做结构化 cadence 编辑器（JSON 文本框保留）。
- **验收（真数据 + 真浏览器）**：owner 在谦面新增一个岗（origin=owner）、改另一个岗名、删除源中存在的某岗（该岗 origin=source，删后真没了）、设树 parent；加一条 handoff 边、删一条；随后重铸源 v2（不含 owner 岗、且删掉另一源岗）→ merge → **owner 新增的岗仍在且未被标「已从源移除」**、源删的那岗按既有规则标废弃、owner 改的名/新增岗不被重铸覆盖；尝试加一条 trigger 边被如实拒绝并提示去平台。
