# next — agent-rbac（2026-12-24 归档后）

## 本轮转绿的故事与证据

8 条故事（us-rbac-unified-decision / role-inheritance / pack-compat / local-directory /
business-api / crud-generation / immediate-audit / api-projection）本日按 Tide 特殊处置
（fix 车道，不派波次）落 main = `a4a6bbbc77`，快照镜像仓 `1dafaf72`：

- 统一裁决点：`lib/rbac-decision.js`（deny 优先、未知 action fail-closed、策略不缓存→撤销即时生效），
  策略/决策 PG 面 `facet/rbac-routes.js`（`rbac_policies` 软删 + `rbac_decisions`），
  `/api` 写方法闸（默认档 allow、shadow 只记、enforce 才拦），`#/rbac` 可见面。
- 岗位继承只减不增：`lib/rbac-roles.js` + `POST /api/rbac/policies` 保存期对拍
  （越界 400 `ROLE_OUT_OF_TEAM_SCOPE`）。
- packs 与四层闸取交集：`lib/rbac-toolface.js`（团队∩岗位取交集非并集），`POST /api/rbac/toolface`。
- 目录读改运行时强制：`lib/rbac-directory.js` + `facet/acp-chat.js` `#fsGate`
  （reject 回 `-32001`，不读写文件）。
- 业务 API 动作级：`lib/rbac-business-api.js` + `POST /api/rbac/authorize`（默认 fail-closed）。
- AI 生成 CRUD 内嵌裁决：`lib/rbac-crud-gen.js`（每动作走唯一 `decide()`）。
- 双视图投影：`lib/rbac-resource-catalog.js` + `lib/rbac-projection.js`
  （`/api/rbac/views`、`/api/rbac/mcp-tools`、`/api/rbac/catalog`、`/api/rbac/role-scope`）。

证据：

- 单测：`node --test test/rbac-*.test.mjs` 29/29；`facet/acp-chat.test.mjs` 6/6。
- 本地运行态 E2E（3155 + 真 PG）：`/tmp/rbac-e2e2.mjs` 16/16。
- 真浏览器：`notes/browser-check-rbac.mjs` → `BROWSER_CHECK_OK` 17 条 PASS。
- 线上：见 `docs/fix-log.md` 2026-12-24 行与 `fd-infra-deploy` 发布提交（facet 镜像
  `facet-1dafaf7`、platform `sha-1dafaf7`）；部署面上的 `#/rbac` 与 `/api/rbac/*` 可用性以当次
  in-pod 实证为准。

## 距目标契约还差什么

- 生产 platform 部署节点 `cheap-7` NotReady 时 platform 片起不来（与本次代码无关，
  但 `EFFECTIVE` 的运行时证据要在 facet 片与 platform 片都 ready 后复验）。
- 蓝图 v3 仍为 `ready → verified`：Tide 台账按 fix 车道不写 task.gate，故
  `tide blueprint board --product agent-rbac` 判词仍以台账为准（不手改 `status: verified`）。
  后续如把本域转入 deep，需要按 story-evidence-binding 写 `acceptance.yaml` 并派波次产出台账证据。

## 下一个厚 change 候选

- 把 `#/rbac` 的策略编辑接到真实业务面动作（mypacks / 对话 / 工具面）的运行时强制，
  并把 `enforce` 档设成生产默认（当前默认 allow、shadow 观察）。
- 目录读改与 MCP 工具面：把 `permissionSurfaceStatus` 的「无权限请求面」从探测失败改成
  驱动侧硬报警（facet 启动自检 / 巡检 reader）。

## 2026-12-25 追加：运行时收编已完成

默认档表/API/UI、业务规范动作映射（`lib/rbac-wire.js`）、权限面硬报警（`lib/rbac-surface-alarm.js` + `/api/rbac/surface`）已落 origin/main 46e1340b3f 并发布；本地 E2E 与单测（rbac 37 + acp-chat 9）通过。

仍开放：
- `product-blueprints/team-builder.yaml` 的 `us-tb-rbac-by-preference`（A1 四者交集/越界落决策记录、A2 撤销下一调用即时拒、A3 未知权限项 fail-closed）仍 ready，下一轮可立 change。
- 生产 `deploy/platform` / `deploy/agent-runner-c` 仍受 cheap-7 NotReady 阻塞（platform 整片含 Dockerfile 修复待节点恢复后起 pod 复检）。
