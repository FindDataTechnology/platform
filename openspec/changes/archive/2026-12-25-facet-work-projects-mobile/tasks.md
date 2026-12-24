# 任务：facet-work-projects-mobile

> 机读派发输入是 `tasks.yaml`（`tasks: []`：本 change 走特殊处置 fix 车道由 main-agent 交付，不派卡）。
> 本文件是人读投影与证据清单。

## 1. P0 内核：project 维度（pack 无关）

- [x] 1.1 `requires.project` / `requires.node` 进 `normalizeRequires` 与 `dispatch()`；`createWorkEngine({projects,harness})`；`nodes()`/`nodeCanRun` 快照带 projects；`engine.projectPath()`；`lastHolder` 保留。
  - 证据：`packages/facet-kernel/src/work.js:529`（normalizeRequires 接受 project/node）、`:553`（dispatch 同处过滤）、`:985`（normalizeProjects）、`:1029`（createWorkEngine projects/harness）、`:1074`（心跳带 projects/harness）、`:1105`（nodeCanRun 快照）、`:1424`（`task.lastHolder = holder`）、`:1569`（projectPath）。
- [x] 1.2 CLI：`--projects` / `FACET_WORK_PROJECTS`、harness 名取 ACP spec、`openSession` cliCwd 按项目映射。
  - 证据：`facet/cli/work-commands.mjs:158`（parseProjectMap）、`:189`（FACET_WORK_PROJECTS）、`:194`（harness fallback）、openSession 传 `projects[task.card.requires.project] ?? cliCwd`。
- [x] 1.3 单测：`test/facet-work-projects.test.mjs`（4 例，含 `lastHolder` 断言）。
  - 复跑：`node --test test/facet-work-projects.test.mjs test/facet-work-engine.test.mjs test/facet-work-dispatch-evidence.test.mjs facet/cli/work-commands.test.mjs` → 52 tests / 51 pass / 0 fail / 1 skipped。

## 2. P1 手机控制面 API

- [x] 2.1 `facet/mobile-work-routes.js` 六路由（machines / projects / work POST / work GET / work/:id / cancel），错误码 project_unhosted(409)、project_node_offline(409)、harness_unknown(400)、harness_mismatch(400)、NO_TASK(404)、TERMINAL_STATE(409)、INVALID_PROMPT(400)。
  - 证据：`facet/mobile-work-routes.js:121,156,200,291,311,340`；`facet/index.js:51,608` 挂载。
  - 复跑：`node scripts/test-facet-mobile-work.mjs scripts/test-facet-mobile-dispatch.mjs` → 31/31 通过（前一数为 3 例控制面含 401/409 负例）。
- [x] 2.2 `viewTask` 精简投影带 `node: task.leaseHolder ?? task.lastHolder ?? null`（终态也能读出执行机器）。

## 3. P1b 手机端页面

- [x] 3.1 `facet/web/public/mobile-work.html`：机器卡片 / 项目卡片 / 派发 sheet / 详情 sheet 2.5s 轮询 / 取消 / 最近任务 / 15s 刷新。
- [x] 3.2 390px 视口横向溢出修复：`main { grid-template-columns: minmax(0,1fr) }` + `section { min-width:0 }`（修前 innerWidth 被长标题撑到 589，修后 390）；详情空字段不再渲染成 `null`。
- [x] 3.3 真 Chrome 端到端脚本 `scripts/browser-check-mobile-work.mjs`：390×844 isMobile hasTouch，真实派单到真机并断言详情/输出/机器名/关闭/列表/后端复核/pageerror=0。
  - 真机验收（2026-12-25 07:03Z / 07:08Z）：
    - `FACET_BASE=http://127.0.0.1:3399 node scripts/browser-check-mobile-work.mjs` → `MOBILE_WORK_BROWSER_OK token=PAGE-FACET-MY26AQAV task=m-my26as52-mwdv ... task.node=win-xinru2`（20 条 PASS，含「终态详情显示实际执行机器」「详情不把空字段渲染成 null」）
    - `FACET_BASE=http://127.0.0.1:3399 MOBILE_WORK_PROJECT=fd-wire node scripts/browser-check-mobile-work.mjs` → `MOBILE_WORK_BROWSER_OK token=PAGE-FDWIRE-MY269UL9 task=m-my269wfr-6yvd ... task.node=win-chengsi`（截图 `/tmp/mobile-work-browser-fdw.png`）

## 4. P2 真机与文档

- [x] 4.1 三台 WinServer 升级 facet CLI bundle（v0.5.6，4,638,805 B，含 project 路由与 `lastHolder`），`win-xinru2` `FACET_WORK_PROJECTS={"facet":"C:\\facet\\ws\\facet"}`、`win-chengsi` `{"fd-wire":"C:\\facet\\ws\\fd-wire"}`、`win-xinru3` 不声明只升级防抢卡；三台 FacetWorkNode 已重启并在共享 PG 心跳（含 projects/harness）。
- [x] 4.2 文档：`docs/facet-work-nodes.md` §11（项目维度与手机控制面、真机与浏览器实证）、`docs/fix-log.md`；蓝图 `product-blueprints/multi-machine-dev-fleet.yaml` v2 增 `us-mm-project-routing-mobile` 与 O6。
