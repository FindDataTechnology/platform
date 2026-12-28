# yizuo-workspace-lifecycle-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-workspace-lifecycle`（workspace 归档与恢复——数据不丢、成员可见）两条验收场景的证据口径：归档后默认列表隐藏且成员读面得到「已归档」明确提示而非 404（A1）；恢复后团队、编制与历史运行记录完整回来、无缺项（A2）。证据以本仓 `server/routes/fleets.js`、`facet/fleets-routes.js`、`facet/run-bridge-client.js` 的真实 HTTP 路由与真实 sqlite 落盘测试为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-workspace-lifecycle 的验收以真实路由与真实 sqlite 落盘为证据源

yizuo 蓝图的 `us-yz-workspace-lifecycle` SHALL 以 `server/routes/fleets.js`（主站路由）、`facet/fleets-routes.js` 与 `facet/run-bridge-client.js`（facet 供应域）的真实 HTTP 路由为证据对象；判据 MUST 是可执行断言，归档后仍出现在默认列表、成员访问返回裸 404、缺少「已归档」明确提示、或恢复后团队/编制/运行记录任一缺项时 MUST 具名报红。

#### Scenario: 归档后默认列表隐藏且成员访问得到已归档提示（非 404）

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-lifecycle --scenario A1`
- **THEN** 退出 0：`PATCH /api/fleets/fl_life` 置 `archived` 后 `GET /api/fleets` 默认列表不含该 workspace（`includeArchived=1` / `state=archived` 可查）；`/api/fleets/fl_life`、`/cockpit`、`/runs`、`/runs/run_1`、`/turns`、成员 turns/reports 均返回 200 而非 404，且带 `archived=true`、`code=workspace_archived`、含「已归档」的 `notice` 与 `restore` 入口；`PATCH` 不能直接取消归档（409）；facet 供应域同样断言默认列表隐藏、detail 与 overlay 带 `workspace_archived` 提示、linked fleet 的 run-readout 返回归档视图而非 404

#### Scenario: 恢复后团队、编制与历史运行记录完整回来

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-lifecycle --scenario A2`
- **THEN** 退出 0：`POST /api/fleets/fl_life/restore` 返回 200（`restored=true`，默认回到 `paused`，也支持显式 `state=active`），workspace 回到默认列表且不再带归档提示；成员名单（id/title/targetKind/targetId）、运行列表与用量、run 详情回合、团队回合历史、成员回合历史与周报与归档前逐字段一致，无缺项；再次 restore 返回 409 `workspace_not_archived`；facet 供应域断言 linked fleet restore 转发到运行域、失败时 fail-closed 保持 archived

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-lifecycle-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的 `us-yz-workspace-lifecycle` 的 `links.changes` 含 `yizuo-workspace-lifecycle-evidence`，且 status 仍为 draft（不手改 verified）
