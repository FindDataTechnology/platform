# Tasks

## 1. 服务端：agent 文档开铸造车道

- [x] 1.1 `server/routes/blueprints.js` 的 `POST /:id/approve` 去掉 `kind === "agent"` 的 409；验证：agent 文档 validate 绿后 approve 返回 200 且 `approvedBy` 落戳（新增 `server/routes/__tests__` 或 `scripts/test-agent-document-cast.mjs` 一条断言）。
- [x] 1.2 同文件 `POST /:id/cast` 去掉 `kind === "agent"` 的 409；验证：测试里 approve→cast 返回 200，`cast.packId` 非空。
- [x] 1.3 `POST /:id/trial` 与 `POST /:id/trial-signoff` 的 409 保留，文案改为点名「agent 文档无试跑车道——没有舰队可跑回合」；验证：测试断言两者仍 409 且 `body.kind === "agent"`。
- [x] 1.4 测试断言铸造产物：`publisher.getPack({packId}).manifest.category === "agent"`、`manifest.fleet === undefined`、`manifest._casting.blueprintId === 文档 id`；验证：同 1.2 的测试文件。

## 2. 前端：agent 版 ribbon 投影

- [x] 2.1 `web/src/lib/workspace-lifecycle.ts` 把 `teamRibbon` 扩为 `ribbon(doc, ctx, kind)`（或新增 `agentRibbon` 共用 `stage`/`isApprover`）：agent 阶段集为 `["draft","approve","cast"]`，cast 态无 next action；验证：`scripts/test-workspace-lifecycle.mjs` 新增 agent 三条（draft→approve 受 verdictOk 门、approved→cast 受 approver 门、cast→next=null 且 stages 不含 trial/sign/ reseal）。
- [x] 2.2 `RibbonStageKey` 不新增值；agent 视图的 `stages` 数组里出现 `trial`/`sign`/`reseal` 即为缺陷，测试反断言。验证：同 2.1 测试。
- [x] 2.3 `web/src/pages/AgentStudioPage.tsx` 渲染 ribbon 的条件从 `docKind === "team"` 放开到两种 kind，传入 kind；验证：`e2e/agent-studio-kind` 的类型断言改为新形态（或新增一条「agent 文档渲染 ws-ribbon」）。

## 3. 前端：Studio 发射口替换

- [x] 3.1 删除 `AgentStudioPage.tsx` 的 `ws-emit` 区块、`emitPreset`、`emitDraft` 及其 import（`presetsApi` 若仅此处用则一并去）；验证：`rg "ws-emit-preset|ws-emit-draft|emitPreset|emitDraft" web/src` 零命中。
- [x] 3.2 agent/team 铸后（`doc.status === "cast"`）呈现「装进工作台试用」+「查看市场详情」两项：试用走既有 `trialHandoffHref(runOrigin, castPackId)` 深链，详情走 `onNavigate(/agents/<id>)`；验证：`web/src/pages/AgentStudioPage.tsx` 有对应 testid（`ws-trial-handoff` / `ws-open-market`），且 `facet/web/src/StudioView.tsx` 的 `handleNavigate` 已解析 `/agents` 前缀。
- [x] 3.3 team 铸后的既有 `ws-deploy-team` 不变；验证：`rg "ws-deploy-team" web/src` 仍命中且 `deployTeam` 未被删。

## 4. 文案

- [x] 4.1 `web/src/locales/{en,zh-CN,es,fr,ja}/common.json` 新增 agent ribbon 终止态与试用/详情入口文案（`studio.workspace.agentRibbon.*` / `studio.workspace.trialHandoff` / `studio.workspace.openMarket`）；验证：`npm run check:locales` 五语 parity 通过。
- [x] 4.2 删除只被发射口使用的旧文案键（`studio.emit.preset`/`studio.emit.draft`/`studio.emit.presetOk`/`studio.emit.draftOk`），若被别处引用则保留；验证：`rg "studio.emit.(preset|draft)" web/src` 零命中后再删。

## 5. 验收

- [x] 5.1 本机红绿对照：`node --test scripts/test-workspace-lifecycle.mjs` + 新增的服务端铸造测试全绿；验证：命令输出 0 failure。
- [x] 5.2 `npm --prefix web run typecheck` 通过（本机只跑这两项，全量交 CI）；验证：命令退出码 0。
- [x] 5.3 上产后真机走查（供片后）：谦面身份新建 agent 文档 → 校验绿 → 批准 → 铸造 → 市场出现 `category: "agent"` 新版本 → 试用深链可打开；trial/signoff 仍 409；验证：**2026-11-25 上产 sha-89debb4 后 in-pod 实证全通**——facet/platform 双 pod 内 `grep` 旧 409 字符串已消失、新 trial 文案在场；经内部认证通道（`x-facet-user` aloadtree@gmail.com）实跑 create 201 → validate 200 true → approve 200 → **cast 200 `packId=_CcrhCDcBI_GM8rFJegY-Q` v1** → 匿名 `GET /api/packs/<id>` 200 且 `category=agent`、`fleet` 缺省、`_casting.blueprintId` 回指原文档、`_casting.source=fleet-blueprint-studio`；trial 409 `kind=agent`「no trial lane — there is no fleet to run a round」。前端 bundle in-pod 实证：`castExits` 在 common chunk、`ws-trial-handoff`/`ws-open-market` 在 index chunk、旧 `ws-emit-preset` 零命中。探针文档已删 2 份（第 3 份因已铸造 409 拒删，其包已 `private` 下架，匿名 404）。**注**：官方作者（OFFICIAL_AUTHOR_EMAILS）走完整发布须带 en 覆盖（`official_en_coverage_incomplete`），这是既有闸，非本变更引入；实证文档补了 i18n.en 后 cast 成功。
- [x] 5.4 `openspec validate fix-agent-document-emit --strict` 通过；验证：命令退出码 0。
- [ ] 5.5 浏览器级真机走查（ego-browser，真身份 aloadtree@gmail.com）：facet `#/studio` 新建 agent 文档 → 填名字/一句话/岗位名/persona → 校验绿 → 批准 → 铸造；验证：**2026-11-25 实测结果分两半**。
  - **铸造车道与发射口全通**（本 change 的核心价值，已达成）：真身份建 agent 文档 → 校验绿「与发布门同一套校验器」→ 批准（ribbon 推进 cast）→ **铸造成功**（ribbon「已铸造到市场包」，文档库状态「已铸造」，`ws-cast-exits` 三件套渲染）→ `ws-open-market` 点击 → `#/packs/O0znYsQTk35Wxhuu32HL3Q` 详情页正确渲染（标题/作者/角色/版本历史）。`ws-trial-handoff` 也在。带 en 覆盖（官方作者闸）后 cast 200 成功——与 API 层实证一致。旧 `ws-emit` 块确认已删。
  - **未闭环：toast 静默**（真缺陷，根因未定位到行）：铸造失败（422 官方作者缺 en 覆盖）时界面零反馈；成功时也无「已铸造」toast。**已修但未生效**：facet App 挂 `ToastV2Host`（commit `9c56438d6`，bundle 实证 `closeLabel:s("common.close")` 在线上、`toast-v2-host` 组件在树上），但本地 dev 加日志实测——**host 渲染了（`[toast-probe] host render, visible=0` 每次 render 都打），却从不出现 `subscribed` 日志**，`showToast` push 后 host 不重渲染。判据：`useSyncExternalStore` 的 `subscribe` 未把 listener 接到 host，或 `state` 与 host 读的引用不同步。**排除了**双 React（bundle 仅 19.3.0 一份）、双 toast 模块（state 声明单份）、import 路径不同（均 `@/components/ui/toast`）。**这是 facet 薄壳 + MemoryRouter 下的既有 hooks 同步问题，非本 change 引入**；本 change 的价值是让铸造能到、失败的文档状态可恢复（停在「已批准」可重试），不丢数据。**后续独立 change** 排查 `useSyncExternalStore` 在 facet 宿主的订阅失效（疑似 React 19 并发调度 + MemoryRouter 边界），修好后 5.5 复测失败/成功双 toast。

## Workflow follow-up

- 归档前确认 5.3 的真机记录已落档（无真人走查不得归档）。
- 管理面 IA 合并（四个 section / 统一创建入口）为独立 change，不在本单范围。
