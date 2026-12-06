# Tasks

## 1. 数据层：来源包锚

- [x] 1.1 `facet/fleets-db.js` 给 `fleets` 表幂等加 `source_pack_id TEXT`（先 `PRAGMA table_info` 判断，缺失则 `ALTER TABLE ADD COLUMN`），`createFleet`/`updateFleet`/行读映射补该列（camelCase `sourcePackId`），既有行读为 null。
- [x] 1.2 新增 `getFleetBySourcePack({ ownerEmail, packId })`（同 owner + 同 sourcePackId + 未删除），供幂等闸；单测断言命中/未命中。

## 2. 组织面路由：from-pack

- [x] 2.1 `facet/fleets-routes.js` 新增 `POST /api/fleets/from-pack`：读 `{packId, version?}` → 依赖注入的 registry 取 manifest → `parseFleetTemplate(manifest.fleet 所在 manifest)`；无 fleet 段或校验失败 → 400 `pack has no valid fleet template`，写前返回、零残留。
- [x] 2.2 幂等：先 `getFleetBySourcePack` 命中即返回既有舰队（200）；否则建舰队（`origin:facet`、`state:paused`、`sourcePackId`）+ members（title/cadence/kpiSlots/harness，ref→id 映）+ edges（from/to 用 ref→member.id 重写）。
- [x] 2.3 装配处（`facet/index.js` 或 fleet 路由注册处）注入 registry 依赖（`packRowPublic`/`getVersion`，与 `facet/studio.js` 同一 registry 实例）。
- [x] 2.4 单测：3 岗 2 边包 → 落到 3 members/2 edges、paused、sourcePackId 记；重复调用返回同一 id 不增行；无 fleet 段包 → 400 且三表零新增。

## 3. 创作台承接

- [x] 3.1 `facet/web/src/StudioView.tsx`：铸造成功横幅「进入团队管理」改为先 `POST /api/fleets/from-pack {packId: castPackId, version: castPackVersion}`，成功后 `onOpenFleets()` 并携带选中舰队 id；失败就地显示原因（不建空壳）。
- [x] 3.2 「在平台打开」保持为次级显式动作（点击才跨域），不自动弹窗。

## 4. 管理面完整

- [x] 4.1 `facet/web/src/FleetsView.tsx`：重命名舰队输入（PATCH `name`）。
- [x] 4.2 岗位行内编辑：cadence（JSON 文本框，解析失败就地报错不发请求）、kpiSlots（JSON）、harness（文本）→ PATCH `/:id/members/:memberId`。
- [x] 4.3 编排边只读呈现（`detail.edges`：kind / from→to 解析为岗位标题）。
- [x] 4.4 决策项：列出 `detail.decisions`，open 状态可答复（POST `/:id/decisions/:decisionId/answer`），answered 显示结论。
- [x] 4.5 归档舰队按钮（PATCH `state=archived`）+ `origin:platform` 只读说明（隐藏所有写控件，保留原因文案）。
- [x] 4.6 保留既有「未接入执行方」显式状态与既有两个按钮；`consoleView` 仍 `executor:null`。

## 5. 验收（对真实数据求值，非接口 200）

- [x] 5.1 真机：铸造一个 3 岗 2 边的 team pack → 铸造横幅点「进入团队管理」→ `#/fleets` 显示 3 岗 2 边、全 paused、executor=未接入。
- [x] 5.2 真机：改某岗 cadence 后重开一致，其它岗不变；归档后状态为 archived。
- [x] 5.3 真机：`origin:platform` 舰队所有写控件不可用且显示只读原因。
- [x] 5.4 真机：发布分享后 `/t/<slug>` console 的岗位/边与 `#/fleets` 逐字段一致（两宿主同构）。
- [x] 5.5 负例：对无 fleet 段 pack 调 from-pack → 400，且该 owner 名下舰队数不变。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-from-cast`（需先 sync delta 到 `openspec/specs/facet-fleet-plane`）。
