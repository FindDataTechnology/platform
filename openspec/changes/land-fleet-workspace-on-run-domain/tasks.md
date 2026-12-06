# Tasks

> paas 仓（gitee/main 为准）。

## 0. 现状核对

- [x] 0.1 复核平台 fleets 无 workspace 列：`git show gitee/main:server/routes/fleets-db.js | sed -n 43,50p` + `grep -n "ALTER TABLE fleets ADD COLUMN"`（无 workspace）。
- [x] 0.2 复核谦面有：`git show gitee/main:facet/fleets-db.js | grep -n "workspace"`（含列与 create/update）。
- [x] 0.3 复核运行时只读 agent 级：`git show gitee/main:lib/agent-serving.js | sed -n 492,512p`。
- [x] 0.4 复核 compose 认 `metadata.workspace.shared`：`git show gitee/main:agent-runner/compose.js | sed -n 816,835p`。
- [x] 0.5 复核归档 tasks 的挂账原话：`git show gitee/main:openspec/changes/archive/2026-12-01-surface-shared-workspace-across-entries/tasks.md | grep -n "cwd 真落地\|收敛环"`。

## 1. 数据面

- [x] 1.1 `fleets` 加 `workspace TEXT`（迁移）；`createFleet`/`updateFleet`/行解析 JSON 化（与 `source_template` 同源）。
      验证：单测——写入读回一致；旧行 NULL 兼容。

## 2. 收敛（路线 A）

- [x] 2.1 `provisionFleetFromTemplate`：逐成员把舰队 `workspace` 合进部署请求的 `serving.workspace.shared = {root, tenant, unit}`（unit 用 memberId 或 fleetId，与既有约定一致）。
- [x] 2.2 冲突：agent 自带 `serving.workspace.shared` 时 agent 胜，并在组合记录标注 `workspaceSource`。
      验证：组合级测试——声明 workspace 的舰队某岗 spawn 后 `dataDir === root`；agent 级覆盖时以 agent 为准且留痕。

## 2.5 模板可携带 workspace（新增前提）

- [x] 2.5.1 `server/fleet-template.js` 的 `fleet` 段**当前不接受 workspace**（已核：模板已知键只有 name/members/orchestration/plugins）。若本变更要走"从模板铸队带 workspace"，先让模板接受一个可选 `fleet.workspace = {root, members?}`（形状与舰队行一致，校验同 collectPlaceholderError 风格），并在 `provisionFleetFromTemplate` 落库。
      验证：单测——带 workspace 的模板通过校验并落到舰队行；缺省逐字节等价。

## 3. 跨域铸队（依赖 `sync-fleet-organization-across-domains`）

- [ ] 3.1 谦面 `from-pack` 若已接运行域成对铸队，则请求带 `workspace`；运行域落库。
- [ ] 3.2 **blocked**：facet `from-pack` 仍未成对铸运行域舰队（`facet/fleets-routes.js` from-pack 只 landFleet 本地），故 3.1 无转发对象。依赖 `sync-fleet-organization-across-domains`；求第 1、2 组已落地。
      验证：跨域铸队后运行域读回同一 workspace。

## 4. 读面

- [ ] 4.1 **部分**：`GET /api/fleets/:id` 与 `PATCH /api/fleets/:id` 已透传 `workspace`（`deserializeFleet`/`updateFleet`，单测覆盖）；cockpit/前端展示盘地址+来源未做。

## 5. 跨仓 delta + 验收

- [ ] 5.1 在根 `openspec` 为 `shared-agent-workspace` 提 delta（舰队级声明必须可被运行时消费）；在 `paas/openspec` 为 `facet-fleet-plane` / `fleet-machine-console` 提相应 delta。
- [ ] 5.2 单测红绿；全量交 CI。
- [ ] 5.3 上线 ego：给一支团队声明共享盘 → 其成员回合在真 `fd-workspace-service` 上认领同一单元；机器详情 claims 显示该盘。