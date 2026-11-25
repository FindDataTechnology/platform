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
- [x] 5.5 浏览器级真机走查（ego-browser，真身份 aloadtree@gmail.com）：facet `#/studio` 新建 agent 文档 → 填名字/一句话/岗位名/persona → 校验绿 → 批准 → 铸造。验证：**2026-11-25 在 `sha-49428fc` 上与已登录真身份全通**：
  - 新建 agent 文档 → 校验绿「与发布门同一套校验器」→ approve → **toast「已批准」**。
  - cast 无 en（官方作者闸）→ 422 → **错误 toast「操作失败：cast — official publishes must carry full en coverage…」**（失败不再静默）。
  - 经 JSON 轨注入 `i18n.en` → apply → re-approve → cast 成功 → **toast「已铸造：包 XvxiHm-WV8AKgtZN7Q2GAQ v1」** + ribbon「已铸造到市场包」+ 文档库状态「已铸造」。
  - `ws-cast-exits` 三件套渲染；`ws-open-market` → `#/packs/<id>` 详情页正确（标题/作者/角色/版本历史）；`ws-trial-handoff` → 实测 `window.open("https://platform.finddatatech.cloud/packs?deployCastPack=XvxiHm-WV8AKgtZN7Q2GAQ&trial=1","_blank")`（跨域交运行域）。
  - 旧 `ws-emit` 块确认已删。
  - **纠偏**：上一轮（在旧 pod `sha-89debb4` 上）判「toast 静默 / useSyncExternalStore subscribe 失效」是**错的**——那是旧 pod 未挂 ToastV2Host + console 补丁采集时机造成的假象。本地 dev 与本地 prod build（vite preview）都装探针实测：toast bus 单实例、host 订阅、push→render→DOM 全正常。缺陷已由 `9c56438d6` 修复并随 `sha-49428fc` 上产生效。探针改动与临时 vite proxy 已还原，工作树干净。

## Workflow follow-up

- 归档前确认 5.3 的真机记录已落档（无真人走查不得归档）。
- 管理面 IA 合并（四个 section / 统一创建入口）为独立 change，不在本单范围。
