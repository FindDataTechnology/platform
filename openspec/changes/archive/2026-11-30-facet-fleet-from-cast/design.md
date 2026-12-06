# Design

## Context

- 谦面与壹座同镜像双角色（`facet` 角色 / `platform` 角色）。谦面侧舰队存储见 `facet/fleets-db.js`：`fleets / fleet_members / fleet_edges / decision_items` 四表，即平台的**组织子集**；`origin` 是写闸（`platform` 行写 409）。`facet/fleets-routes.js` 已实现 `GET / 、GET /:id 、POST / 、PATCH /:id 、DELETE /:id 、PATCH /:id/members/:memberId 、POST /:id/decisions/:decisionId/answer`。
- `POST /` 已接受 `members[]/edges[]` 并写全三表，但**没有调用方**把已发布 pack 的编制喂进去；`facet/studio.js` 铸造后只 `registry.publish/publishVersion`。
- 共享纯校验器 `server/fleet-template.js::parseFleetTemplate(manifest)` 已存在、无副作用，是 `provisionFleetFromTemplate` 与 `blueprint-trial` 共用的编制闸；产出 members（含 ref/title/cadence/kpiSlots/target/parentRef）与 orchestration edges。
- 边界（`facet-platform` / `facet-fleet-plane` 既有要求）：谦面只管组织、不派发、无执行器；`consoleView` 的 post 恒 `vacant`。
- 本变更**不**触碰 `conversational-build-and-trial`（装完能试）与任何运行时。

## Goals / Non-Goals

**Goals:**
- 把「已发布 team pack 的 fleet 编制」落成本域可管理舰队（`origin:facet`、全 paused、无执行器）。
- 让 `#/studio` 铸造后的「进入团队管理」落到真舰队，管理面覆盖组织动作。
- 复用既有校验器与既有 `POST /` 写路径，不新造第二套编制形状或第二套写入器。

**Non-Goals:**
- 不派发回合、不接执行器、不产生 agent 输出（契约边界不动）。
- 不做「装完能试」（属 `conversational-build-and-trial`）。
- 不做跨域写；不做从平台拉取/镜像舰队（`origin:platform` 仅读）。
- 不改 `fleets.db` schema。

## Decisions

### D1. 新增 `POST /api/fleets/from-pack`，而不是在 studio 铸造回调里直接写 fleets-db

- 走一个 HTTP 组织面路由，输入仅 `{ packId, version? }`，内部 `registry.packRowPublic` → `getVersion` 取 manifest，`parseFleetTemplate` 校验，再走**既有** `POST /` 的落库逻辑（抽成内部函数或复用同三表写）。
- 理由：铸造与应用分离；from-pack 成为唯一"编制→舰队"入口，可被 StudioView 与将来的"从已装包建队"复用；带 owner 身份与幂等闸，不把 fleets-db 写泄漏进 studio.js 的发布路径。
- 备选（否决）：studio.js 铸造成功后直接 `db.createFleet(...)`——把发布路径和组织存储耦合，且绕开路由层的身份/409 形态。

### D2. 复用 `parseFleetTemplate`，不重写解析

- 该函数纯、跨宿主同源（壹座装台器也用），保证「同一份 pack 在两个宿主落出的编制逐字段一致」（既有要求「两个宿主的舰队呈现不分叉」）。
- 目标解析：模板里 `target.presetId` 是**包内** agents 的 id；谦面落库只存声明（title/cadence/kpiSlots/harness），不解析 catalog——因为它**不执行**，target 不需要活解析。`ref → member.id` 的映在落库时建立（与现有 `POST /` 的 `idByRef` 一致），orchestration 的 from/to 用 ref 重写为 member.id。

### D3. 幂等锚：`origin=facet` + 同 owner + 同 pack 且未删除

- `fleets.db` 无处存 `sourcePackId`。两种落法：(a) 复用一个未用的列承载来源包；(b) 幂等按「同名 + 同 owner + origin=facet」近似。
- 决策：**扩一列 `source_pack_id`（nullable）**而非近似。理由：`sourceTemplate` 是既有概念（平台舰队行带 `sourceTemplate.packId`，FleetsView 已在读 `detail.fleet.sourceTemplate?.packId` 处用过类似字段——见 `FleetsView` 对 `sourceTemplate` 的引用），语义对得上；近似匹配（同名）会让"两个不同包同名人"互相误判。列可空、向后兼容，不需要迁移脚本（`CREATE TABLE IF NOT EXISTS` 已建表；新增列用 `ALTER TABLE ... ADD COLUMN` 幂等包裹）。
- 备选（否决）：用 `console_slug` 或名字近似——误判+不可分辨来源。

### D4. StudioView 承接：铸造后按 castPackId 调 from-pack

- 铸造成功横幅已经拿到 `castPackId/castPackVersion`（`StudioView.onCastHere` 的 `cast` state）。「进入团队管理」按钮改为：`POST /api/fleets/from-pack {packId: castPackId, version}` → 成功 `go("fleets")` 并选中该舰队；失败显示原因、不静默建空壳。
- 「在平台打开」保留为次级显式出口（现状即如此，不自动弹窗）。

### D5. FleetsView 管理面：补 UI，不动后端语义

- 后端 PATCH/POST 路由已存在；FleetsView 仅补：重命名输入、岗位行内编辑（cadence 文本框 JSON、kpiSlots、harness 输入）、编排边只读列表、决策项答复表单、归档按钮、`origin:platform` 只读说明。「未接入执行方」文案保留（已存在）。所有写仍走既有路由，409/只读口径不变。

## Risks / Trade-offs

- [编辑的是声明文本而非结构化编辑器，cadence/kpiSlots 用 JSON 文本框] → 接受：谦面不管执行，声明编辑以"能读能改能存"为准；结构化编辑器可后续加。前端对 JSON 解析失败就地报错，不发脏请求。
- [`source_pack_id` 加列在既有 db 上] → 用 `ALTER TABLE ADD COLUMN` 幂等（先查 `PRAGMA table_info`），失败不影响既有行（列可空）。
- [from-pack 依赖 registry 进程内可读] → 谦面 studio.js 已有 `registry.packRowPublic/getVersion` 进程内用法，注入同一 registry 给 fleet 路由即可；registry 不可用时 from-pack 返回明确错误，不建半截行。
- [编制非法（parseFleetTemplate 拒）] → 400 + 零残留（先校验后写，写在一个事务/一批内）。

## 迁移与回滚

- 无 schema 迁移脚本（`ALTER TABLE ADD COLUMN` 幂等内联）；回滚 = 不调用 from-pack，既有空壳 POST / 仍在。
- 部署：随谦面进程发布；新路由在装配处注入 registry 依赖。

## Open Questions

- 无（幂等锚、校验器复用、落点承接均已定；JSON 文本编辑器的结构化升级不在本变更内）。
