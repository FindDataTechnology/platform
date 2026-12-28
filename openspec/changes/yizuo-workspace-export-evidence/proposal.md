---
lane: fix
stories:
  - us-yz-workspace-export
---

# yizuo 团队编制整体导出再导入证据：us-yz-workspace-export

## Stories

- `us-yz-workspace-export` — 团队编制可整体导出再导入：把一支已配好的团队（角色、编制、cadence）整体导出，在另一 workspace 导入复现，好用的队形可以复制给别的团队，不重新手工搭。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-workspace-export` 实现已在基线
`66aa4e32f1d191f5a7c95e0820b17c7277d39094` 落地：

- `server/fleet-template.js`：`exportFleetToTemplate` 白名单导出团队（成员/角色引用 `ref` + `target`、
  `kpiSlots`、`cadence`、模型/备选模型/effort/上下文预算/载体/输入策略/并行份数/工作台等调优、
  `packId` 依赖、`orchestration`、`workspace` 与团队级授权段），产物可被 `parseFleetTemplate` 接受；
  `checkFleetTemplateDependencies` 逐项核对成员声明的外部依赖（来源 pack 是否已安装、声明模型是否在
  目标机名册），多个缺失一次列全（`missing[]` 带 `kind` + 依赖标识 + 引用成员 `refs`）；
- `server/routes/fleets.js`：`GET /api/fleets/:id/export` 返回导出产物（含来源 pack 模板段判出的
  `packId` 依赖）；`POST /api/fleets/import` 复用同一模板解析器，缺依赖时 422
  `dependencies-missing`（`missing` / `missingPacks` / `missingModels`），齐备时 201 落一支导入团队；
- `server/fleet-provisioner.js`：`importFleetFromTemplate` 以 `parseFleetTemplate` 解析产物 → 依赖预检
  整单拒收（不落任何一行）→ `materializeFleetFromTemplate` 落成同构团队（岗名/角色引用/父子边/
  cadence/运行调优随新岗位 id 重连，出生暂停）；
- `test/fleet-template-portability.test.mjs`：7 条用例以真实 express loopback 路由 + 各自 fleet
  sqlite 库 + 真实模板解析器覆盖 A1（导出含成员、角色引用与 cadence，可被解析器接受）与 A2
  （另一 workspace 导入成立同构团队；缺 pack/模型依赖整单拒收并逐项点名）。

但蓝图侧 `us-yz-workspace-export` 没有挂任何活跃/已归档载体 change，也没有 `acceptance.yaml`
场景声明，实时缺口扫描因此持续把该故事列为无载体故事。本 change 只补故事证据载体、场景声明、
场景探针与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改 verified），
也不改历史归档。

## What Changes

1. 新增 `openspec/changes/yizuo-workspace-export-evidence/acceptance.yaml`：以 `command-succeeds`
   将 `us-yz-workspace-export.A1` / `.A2` 两条场景绑定到场景探针
   `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A1|A2`（期望 `pass`）。
2. 新增 `specs/yizuo-workspace-export-evidence/spec.md` 规格增量，锁住 A1/A2 判据与声明/蓝图双侧登记。
3. 在 `test/fleet-template-portability.test.mjs` 把原 `A1/A2` 合并用例拆成场景前缀命名的
   `A1:` 与 `A2:` 用例（共用一个「按模板实例化并导出」夹具，原有断言全部保留），供探针按
   `^A1:` / `^A2:` 精确取用；并在 `scripts/test-yizuo-stories.mjs` 新增
   `runFleetExportScenario` 与 `us-yz-workspace-export.A1/A2` 探针登记。
4. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
5. `product-blueprints/yizuo.yaml`：为 `us-yz-workspace-export` 登记
   `links.changes: [yizuo-workspace-export-evidence]`，version 12→13、updated 置 2026-12-29、
   追加 history v13 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A1`
  → `pass us-yz-workspace-export.A1`（exit 0）；
- `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A2`
  → `pass us-yz-workspace-export.A2`（exit 0）；
- `node --test test/fleet-template-portability.test.mjs` → 7/7 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-export-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 13）；
- `openspec validate yizuo-workspace-export-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `server/fleet-template.js`、`server/fleet-provisioner.js`、`server/routes/fleets.js`
  既有实现（基线已落地，本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档或台账。
- 验证覆盖 A1/A2 的真实 HTTP 路由装配、真实 fleet sqlite 落盘与真实模板解析器链路；目标环境依赖
  （已装 pack、模型名册）以测试接缝 `dbModule` 已装包记录与 `routeCtx.dshModels` 名册控制
  （仓库既有测试约定），不覆盖浏览器端到端 UI 与多节点集群环境。
