# yizuo-workspace-export-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-workspace-export`（团队编制可整体导出再导入）两条验收场景的证据口径：
按模板实例化的团队导出产物含成员、角色引用与 cadence 且可被模板解析器接受（A1）；导出产物在另一
workspace 导入成立同构团队，目标环境缺成员依赖（pack/模型）时整单拒收并逐项指出缺什么（A2）。
证据以 `server/routes/fleets.js` 的真实 HTTP 路由（`GET /api/fleets/:id/export`、
`POST /api/fleets/import`）、`server/fleet-template.js` 的真实模板解析器（`exportFleetToTemplate`
/ `parseFleetTemplate` / `checkFleetTemplateDependencies`）与 `server/fleet-provisioner.js` 的
`importFleetFromTemplate`（`test/fleet-template-portability.test.mjs`）及
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针为准，并完成 `acceptance.yaml` 声明与蓝图
`links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-workspace-export 的验收以真实导出/导入路由与真实模板解析器为证据源

yizuo 蓝图的 `us-yz-workspace-export` SHALL 以真实 express loopback 路由（`GET /api/fleets/:id/export`、
`POST /api/fleets/import`）+ 真实 fleet sqlite 落盘 + 真实 `parseFleetTemplate` 解析器
（`test/fleet-template-portability.test.mjs`）为证据对象；判据 MUST 是可执行断言：导出产物缺成员、
缺角色引用（`target`/`packId`）或缺 `cadence`，不能被 `parseFleetTemplate` 接受；在另一 workspace
导入未成立同构团队（成员名册、父子边、角色引用、cadence、运行调优、编导段未随新岗位 id 重连），或
目标环境缺成员依赖（未安装 pack / 名册无声明模型）时未整单拒收并逐项点名缺失项时，MUST 具名报红。

#### Scenario: 按模板实例化的团队导出产物含成员、角色引用与 cadence 且可被模板解析器接受

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A1`
- **THEN** 退出 0：以 `POST /api/fleets/from-template` 按模板实例化的团队（CEO/电商部/助理岗三岗）经
  `GET /api/fleets/:id/export` 导出为白名单产物，`fleet.members` 含 3 名成员且逐项带 `ref`、`title`、
  角色引用 `target`（`pack-preset` 岗位导出为 `{kind: "existing-persona", id: <presetId>}` 并带来源
  `packId` 依赖）、`kpiSlots`、`cadence`（`cron`/`tz`/`promptTemplate`）、父子 `parentRef` 与运行调优
  （`model`/`fallbackModel`/`effort`/`contextBudget`/`workbench`）；非 pack 成员不虚构 `packId` 依赖；
  真实模板解析器 `parseFleetTemplate(artifact)` 返回 `ok: true` 且解析出 3 名成员。

#### Scenario: 导出产物在另一 workspace 导入成立同构团队，缺依赖时整单拒收并逐项指出缺什么

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A2`
- **THEN** 退出 0：将导出产物 `POST /api/fleets/import` 到另一 workspace（独立 fleet sqlite 库）
  返回 201，落地团队归属目标 owner、状态 `paused`、`sourceTemplate.imported === true`，成员 3 名与
  源团队同构（角色引用 `targetKind`/`targetId` 与 `packId` 保留，父子边与调优、cadence 逐项一致且
  `cadence.enabled === false`，编导段 edges 重连到新岗位 id）；源 workspace 名册不受影响、目标
  workspace 只多出这一支导入团队；再次导出仍可被解析器接受并保留 `packId` 与 cadence。目标环境缺
  依赖（未安装来源 pack 且模型名册缺 `model-b`）时导入返回 422 `code: "dependencies-missing"`，
  `missing` 一次列全 pack 与 model 两类缺口（带依赖标识与依赖它的成员 `refs`），目标 workspace 零
  写入；补齐依赖后同一产物重试导入 201 落地 3 名成员。同 cell 另一 workspace 导入保留角色引用且
  占用冲突如实上报（不静默清空）；畸形模板/匿名导入被 400/401 拒绝且零写入；模型名册不可知
  （`null`）时依赖预检放宽为只查 pack。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-export-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-workspace-export` 的 `links.changes` 含 `yizuo-workspace-export-evidence`，且 status 仍为
  draft（不手改 verified）。
