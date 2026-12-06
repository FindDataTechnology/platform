# Proposal

## Why

谦面（facet.finddatatech.cloud）能**造**团队、能**看**团队，却接不上——`#/studio` 铸造出一个带完整编制（岗位/节奏/KPI 槽位/编排边）的 team pack 之后，`#/fleets` 只能 `POST /api/fleets {name}` 建一个**空壳舰队**（裸名、无岗位、无边）；`facet/studio.js` 铸造全程不碰 fleets-db，已发布 pack 的那份编制**没有任何调用方**把它落成舰队行。于是「铸造完成 → 进入团队管理」落到一个岗位为空、一切 `vacant`、只有「暂停 / 发布分享」两个按钮的页面。管理动作的路由（改岗位 cadence/kpiSlots/harness、重命名、答复决策项、归档）在 `fleets-routes.js` 全都存在，`FleetsView.tsx` 全无 UI。这是组织面**自己的闭环断了**，不是缺运行时——`facet-platform` 契约规定谦面「只管不跑」，本变更不触碰该边界。

## What Changes

- **铸造即成队（补断链）**：新增 `POST /api/fleets/from-pack`（谦面侧，纯组织、无执行器）。读本域 registry 的已发布 pack 版本 → `manifest.fleet` → 复用既有共享纯校验器 `parseFleetTemplate` → 落 `fleets`（`origin:facet`、全 `paused`）+ `fleet_members`（title/cadence/kpiSlots/harness）+ `fleet_edges`（编排边）。同一 owner 同一 pack 幂等（已有活舰队即返回，不铸孪生）。无 `fleet` 段的包 → 400 且零残留行。
- **StudioView 承接到真舰队**：铸造成功横幅的「进入团队管理」不再落空壳，改为按 `castPackId` 调 `from-pack` 得到真舰队再跳 `#/fleets`；`from-pack` 失败如实显示原因，不静默建空壳。
- **FleetsView 管理面补全**（路由已存在，只补 UI，保持「只管不跑」）：重命名、岗位行内改 cadence / kpiSlots / harness、编排边只读呈现、决策项可见可答、归档。`origin:platform` 导入舰队保持只读并显示原因（写仍 409）。「未接入执行方」常显，并提供**显式**「在平台运行」出口（点击才跨域，不自动弹窗）。
- **不改**：不引入任何派发/执行/回合；stub 掉 `consoleView` 的 executor 语义不变；不碰 `conversational-build-and-trial`（装完能试由它承接）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 新增「铸造产出的团队编制 SHALL 可在本域落成舰队组织（from-pack 幂等、无 fleet 段拒收零残留）」；强化「造完之后在同一个域里管」——管理面 SHALL 覆盖重命名/岗位节奏与槽位/harness/决策答复/归档，且「进入团队管理」MUST NOT 落到空壳舰队。

## Impact

- **代码**：`facet/fleets-routes.js`（新增 `POST /from-pack`）、`facet/index.js` 或装配处（把 registry `packRowPublic`/`getVersion` 作为依赖注入 fleet 路由）、`facet/web/src/FleetsView.tsx`（管理面 UI）、`facet/web/src/StudioView.tsx`（铸造横幅承接 `from-pack`）。
- **复用（不复制）**：`server/fleet-template.js::parseFleetTemplate`（已存在、纯、无副作用），与壹座装台器同一份校验，杜绝两宿主编制形状分叉。
- **数据**：`FACET_DATA_ROOT/fleets.db`（既有表结构，无迁移）。
- **不做**：运行时执行、回合派发、跨域写入。
- **验收**：铸造一个 3 岗 + 2 边的 team pack → `from-pack` → `#/fleets` 显示 3 岗 2 边、全 paused、executor=none；无 fleet 段包 → 400 零残留；改岗 cadence 重读一致；`origin:platform` 写 409；发布分享后 `/t/<slug>` console 与舰队组织逐字段一致。
