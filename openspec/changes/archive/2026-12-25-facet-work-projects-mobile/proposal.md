---
stories: [us-mm-project-routing-mobile]
---

# Proposal: facet-work-projects-mobile — 项目维度多机路由与手机控制面（facet 层，pack 无关）

## Why

`facet-work-multi-node` 让多台机器共享一本 work 账并按能力领取，但「一台机器」对用户仍是不透明的：三台 WinServer 上分别登录着豆包 / Marvis，各自有本地仓库（`C:\facet\ws\facet`、`C:\facet\ws\fd-wire`），而用户在手机上只想说「给 facet 项目派一单」或「给 fd-wire 派一单」，不想知道也不该手动挑机器。

缺的是 work 内核里的**项目维度**：任务声明 `requires.project` 时只落声明承载该项目的节点，且在该节点映射的项目工作目录里起 harness 会话；同时要有一个用户可见的手机控制面（按项目看机器、派任务、看哪台机器跑的与输出）。

用户 2026-12-25 明确：这是**一个用户多机器开发**的方案——豆包几台机器登录后，可以在手机上控制不同机器的不同项目；多机与项目路由属于 facet 层（pack 无关），Tide 与其它 pack 都只是消费方。用户批准走特殊处置（fix 车道）直接交付，不等 Tide 泵。

## What Changes

1. **内核 project 维度（pack 无关）**：`packages/facet-kernel/src/work.js` —— `normalizeRequires` 接受 `requires.project` / `requires.node`（字符串，非法 fail `INVALID_CARD`）；`dispatch()` 在能力过滤同一处再按节点声明的 `projects` 与 `requires.node` 过滤；`normalizeProjects` 校验 project 声明；`createWorkEngine({ projects, harness })` 把节点声明写入心跳（`work_nodes` 行带 `projects` / `harness`），`nodes()` 读面默认 `projects: []` 并带 `harness`，`nodeCanRun` 快照带 projects；`engine.projectPath(project)` 给出该节点上项目的工作目录。结算时保留 `lastHolder`（清 `leaseHolder` 的同时），读面能回答「哪台机器跑的」。
2. **CLI**：`facet/cli/work-commands.mjs` —— `--projects` / `FACET_WORK_PROJECTS`（`"facet=C:\facet\ws\facet,fd-wire=..."` 或 JSON），harness 名取 `FACET_WORK_ACP_SPEC`（或 `--harness`），`openSession` 的 `cliCwd` 优先用 `projects[requires.project]`。
3. **手机控制面 API**（`facet/mobile-work-routes.js`，挂载于 `facet/index.js`，走现有 `resolveUser` 鉴权）：`GET /api/facet/mobile/machines`（机器+能力+projects+harness+在线态）、`GET /api/facet/mobile/projects`（项目→承载机器/harness/最近任务）、`POST /api/facet/mobile/work`（按 `project` / `node` / `prompt` 派任务，自动填 harness；未知项目 409 `project_unhosted`、未知 harness 400 `harness_unknown`、harness 不匹配 400 `harness_mismatch`、指定节点离线 409 `project_node_offline`）、`GET /api/facet/mobile/work`（列表）、`GET /api/facet/mobile/work/:taskId`（精简投影 + 输出）、`POST /api/facet/mobile/work/:taskId/cancel`（终态 409 `TERMINAL_STATE`）。默认打开 `FACET_WORK_STORE_URL` / `FACET_WORK_ROOT` / `FACET_WORK_SPACE` 的共享账本，**无任何 pack 名或 tide 名分支**。
4. **手机端页面**：`facet/web/public/mobile-work.html`（自包含 H5，深色主题）：机器卡片（在线/心跳/harness/项目 chips）、项目卡片（承载机器、最近状态、最近任务、发任务按钮）、派发底部面板（指令 + 可选节点）、任务详情面板（2.5s 轮询到终态、执行机器、harness、验收、模型输出 pre、取消按钮、终态隐藏取消）、最近任务列表、15s 自动刷新；390×844 视口无横向溢出（`main` 用 `grid-template-columns: minmax(0,1fr)`、`section { min-width:0 }`）。
5. **测试与验收脚本**：`test/facet-work-projects.test.mjs`（4 例：project 路由只落承载节点、requires.node 固定节点、节点声明与项目路径、`lastHolder` 保留）；`scripts/test-facet-mobile-work.mjs`（3 例，含 401/409 负例）；`scripts/browser-check-mobile-work.mjs`（真 Chrome 390×844 视口端到端）。

## Non-Goals

- 不做新的远程执行协议：仍走 `facet-work-multi-node` 的共享 PG 账本 + 节点租约领取。
- 不按 pack 名 / Tide 名做分支或专属接口；Tide 卡要按项目派单由消费方把 `requires.project` 写进卡即可。
- 不做账号体系与多租户成员管理（沿用 facet 的 `resolveUser`）。
- 不做生产部署发布编排（platform 快照 / GHA facet-image / fd-infra-deploy 另走）。

## Capabilities

### New Capabilities
（无新 capability，扩展既有 `facet-work-fleet`）

### Modified Capabilities
- `facet-work-fleet`：增加项目维度路由（`requires.project` / `requires.node`、节点声明 `projects` / `harness`、按项目 cwd 开 harness 会话）与手机控制面（机器/项目/派单/详情/取消 API + `/mobile-work.html`）。

## Impact

- 代码：`packages/facet-kernel/src/work.js`、`facet/cli/work-commands.mjs`、`facet/mobile-work-routes.js`（新）、`facet/index.js`（注册路由）、`facet/web/public/mobile-work.html`（新）
- 数据：PG `fleet.work_nodes` 行 json 新增 `projects` / `harness`；`fleet.work_tasks` 行新增 `lastHolder`（无新表、无迁移）
- 运维：三台 WinServer（win-xinru2 `facet` / win-chengsi `fd-wire`）升级 facet CLI bundle 并设置 `FACET_WORK_PROJECTS`；win-xinru3 只升级防抢卡；共享空间必须全节点升级（旧 bundle 忽略 `requires.project` 会抢走项目卡）
- 测试：`node --test test/facet-work-projects.test.mjs test/facet-work-engine.test.mjs test/facet-work-dispatch-evidence.test.mjs facet/cli/work-commands.test.mjs scripts/test-facet-mobile-work.mjs`；`FACET_BASE=http://127.0.0.1:3399 node scripts/browser-check-mobile-work.mjs`
- 不回退点：未设 `projects` 的节点行为不变，`projects` 缺省 `[]`；未设 `FACET_WORK_PROJECTS` 的引擎无 project 过滤，与 `facet-work-multi-node` 能力过滤一致

## Stories

- `us-mm-project-routing-mobile`：项目维度多机路由与手机控制面——一个用户在多台机器登录后，手机上按项目控制不同机器上的不同项目。
