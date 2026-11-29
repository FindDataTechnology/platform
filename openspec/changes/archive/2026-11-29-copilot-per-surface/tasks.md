# Tasks

## 1. 副驾面枚举与 dock 路由

- [x] 1.1 `packages/core/src/lib/copilot-card.ts`：面枚举加 `fleets`，保留 `zhiyu`；`surfaceMountsDock()` 放行 `dock | fleets | zhiyu`；为两面各写内建 card（fleets：context `surface/page/fleetId/selection`，readTools 三件；zhiyu：context `surface/page/roomId`，readTools 三件）；验证：`node --test` 中新增/扩展的 card 单测通过（解析三轴各自回落）。
- [x] 1.2 `web/src/components/CopilotDock.tsx` 的 `lineForLocation()` 增加 `/zhiyu`（首页，不含 `/zhiyu/:roomId`）→ `"zhiyu"`，并对该面跳过线看板开关；验证：读 `lineForLocation` 的三个分支并 `typecheck` 通过（函数未导出，行为交 6.2 真机）。
- [x] 1.3 `server/routes/misc.js` 的 `/api/config` 卡片枚举与前端 `useAppConfig` 类型扩展到五个面；验证：typecheck 通过，`/api/config` 返回五面键。

## 2. zhiyu-manager 只读工具

- [x] 2.1 新建 `server/zhiyu-manager-mcp.js`：stdio MCP，`zhiyu_rooms_read` / `zhiyu_room_read` / `zhiyu_notices_read` 经 gateway 机器身份走既有 REST 读；验证：本地握手 + `tools/list` 冒烟列出七个工具，网关不可达时返回结构化 `isError`（未伪造成功）。
- [x] 2.2 挂载到 `platform.bundle.json` 与 `mcp.example.json`（按既有条目形状），启动失败只告警；验证：故意改坏路径启动一次，服务照常起、日志有一条警告。

## 3. 智语提议工具与提案卡

- [x] 3.1 MCP 增加四个提议工具（create / invite / update / end），只返回 `{proposal:{kind,title,fields,confirm:{method,path,body}}}`，零写副作用；验证：调用后 `GET /api/zhiyu/rooms` 与成员逐字段不变（负例自证）。
- [x] 3.2 新增 `web/src/components/zhiyu/ZhiyuProposalCard.tsx`，在 `ToolBlock` 按 `__zhiyu_propose_` 后缀命中渲染：逐字段展示、确认/取消；确认打 `confirm` 里的 method/path/body，成功后派发 `zhiyu:rooms-changed`；验证：解析器三种到达形状由 `scripts/test-zhiyu-manager-mcp.mjs` 覆盖（组件渲染交真机验收）。
- [x] 3.3 端到端（线上 platform.finddatatech.cloud，镜像 sha-e94c2d6）：副驾出提案卡 → 点「确认执行」→ `GET /api/zhiyu/rooms` 读到新建「验收-副驾-1645」（status=active, cap=3）。

## 4. 舰队面工具面与窄豁免

- [x] 4.1 确认 `/api/fleets/copilot` 仍解析到 `fleet-architect`，并在 `fleets` card 的 readTools 里列 `fleet_list`/`fleet_spec_read`/`fleet_turns_read`；验证：`scripts/test-copilot-surfaces.mjs` 断言读工具集合与上下文键（真机读数交 4.3）。
- [x] 4.2 补一条断言：舰队面副驾可见工具中直接写类只有 `fleet_apply`；验证：`scripts/test-fleet-copilot-tools.mjs` 用 stdio 抓架构师工具列表，断言读/dry-run/提议/写四类集合固定，并断言 `guidance_submit` 的描述写明 pending + owner 批准。
- [~] 4.3 真跑一次草稿链路：起草三人团队 → 呈现 diff 与成本预估 → 明确确认 → apply → 新舰队出现在列表且生而全暂停；验证：库读数与 cockpit 一致。（未做：测试环境不执行真实舰队写操作；工具分类与读工具由单测/真机入口覆盖）

## 5. 空态主行动

- [x] 5.1 `/fleets` 空态：主按钮派发 `copilot-dock:open`，次按钮保留手工创建；验证：读代码确认按钮只派发 `copilot-dock:open`、dock 按路由解析 `fleets`（真机点击交 6.2）。
- [x] 5.2 `/zhiyu` 空态：同上，主按钮开智语副驾，次按钮保留「创建房间」对话框；验证：读代码确认按钮只派发 `copilot-dock:open`、dock 按路由解析 `zhiyu`（真机点击交 6.2）。
- [x] 5.3 确认 `/zhiyu/:roomId` 与 `/fleets/:fleetId` 的跨线副驾仍按 `shouldMountWanxingCopilot` 退场，不出现第二个入口；验证：读 `web/src/lib/copilotSurfaces.ts` 确认 `/zhiyu*` 与 `/fleets*` 均返回 false（布局级 e2e 交 6.2）。

- [x] 5.4 共享实例无 per-user 身份时：智语首页把房间摘要作为宿主上下文随回合递交（`copilot-dock:view-summary`，line=zhiyu），读工具改为如实报「该部署不可用」而非 401 原文；验证：`web` typecheck；真机在共享部署上问「有哪些空间」能按上下文作答（见 6.2）。

## 6. 验收

- [x] 6.1 本地只跑受影响的单测/MCP 冒烟与 typecheck，附输出；全量交 CI。
- [~] 6.2 真机（egobrowser）各走一遍：舰队起草→确认→落库、智语提议→确认→建房、两面空态入口、房间页无第二入口；记录读数与截图。（已验：demo `/fleets` 空态「Let AI draft a team」+ dock `board=fleets`；线上 `/zhiyu` 提议→确认→建房成功、房间页 e2e 断言无 fab；未验：舰队起草→apply——不在测试环境跑真实舰队写操作）

## Workflow follow-up

- 依项目评审要求归档该变更。
- 归档后核对 `origin/main` 是否含该 archive 目录。
