# Tasks

## 1. 抽出共用渲染器（先做，后两组都依赖它）

- [x] 1.1 从 `web/src/components/packs/AgentSpecSheet.tsx` 抽出 `AcceptanceSection` 与 `MonitoringSection` 到新文件 `web/src/components/packs/ContractSections.tsx`，导出两个组件；`AgentSpecSheet` 改为 import。验证：`e2e/packs.spec.js` 全绿，且 `pack-acceptance` / `pack-monitoring` 两个 testid 在详情页仍存在（`grep -c` 源码 + e2e 断言）。

- [x] 1.2 补 `scripts/test-contract-sections-shared.mjs`：断言三处消费（详情页 `AgentSpecSheet`、控制台 `ConsoleBody`、以及将来任何调用方）都从 `ContractSections` 取，而不是各自实现。判据：`grep -L "ContractSections" web/src/components/packs/AgentSpecSheet.tsx` 应为空（即必须 import），且 `AcceptanceSection` 的定义只出现在 `ContractSections.tsx` 一处。验证：`node --test scripts/test-contract-sections-shared.mjs` 绿；把 import 改回本地定义后该测试必须红。

## 2. 服务端：console view model 挂 `contract`

- [x] 2.1 `server/console-blocks/index.js` 的 `buildConsoleViewModel` 接收 `installedManifest`（或直接接收 `contract` 输入），产出 `contract` 字段：`acceptance` 走 `deriveAcceptance()`（复用 `lib/team-derivation.js`，不另写投影），`monitoring` 按 surface 裁掉 `notify`。两者皆空时**不挂该键**。验证：新增 `scripts/test-console-contract-surface.mjs` —— 夹具声明两者时期望键存在且 `acceptance` 与 `deriveAcceptance` 结果逐项相等；夹具不声明时期望响应无 `contract` 键（`!("contract" in resp)`，不是 `contract: null`）。

- [x] 2.2 `server/routes/fleets.js::serveConsole` 把 `installed?.manifest` 传进 `buildConsoleViewModel`（它已经在局部变量里，不需要新取数）。验证：上面那个测试文件里加一条——`serveConsole` 对无来源包的队返回的 view 不含 `contract`（与现有「无 console 声明的队返回空 blocks」同一形状）。

- [x] 2.3 share 面裁剪：`surface=share` 时 `monitoring.notify` 不出现在响应体任何位置。验证：`scripts/test-console-contract-surface.mjs` 断言 `JSON.stringify(shareResp)` 不含夹具里 notify 的值；同时断言 `anomaly_criteria` / `threshold` / `severity_default` **仍在**（裁剪不能过度）。

## 3. 前端：控制台契约区

- [x] 3.1 `web/src/components/console/console-types.ts` 加 `ConsoleContract` 类型与 `ConsoleViewModel.contract?: ConsoleContract`（可选——老服务端不返回时前端不渲染）。验证：`npm run typecheck` 通过；类型与服务端产出的键集一致（由 2.1 的测试夹具对照）。

- [x] 3.2 `ConsoleBody` 在 blocks 之下、时间戳之上渲染契约区：标题「本队声明的契约 / What this team declared」，区首一句「这是安装时声明的标准，不是实时读数」，然后 `AcceptanceSection` + `MonitoringSection`。`contract` 缺失时整区不渲染。验证：`e2e/fleets-contract.spec.js`（或并入既有 fleets e2e）——声明契约的队可见 `console-contract`，未声明的队 `toHaveCount(0)`。

- [x] 3.3 两个宿主同形：壹座舰队页与谦面 `/t/<slug>` 分享页渲染同一份 `ConsoleBody`，无需额外代码，但要有一条 e2e 或脚本断言证明两边 testid 与文案一致。验证：在 `e2e/facet-shell.spec.js` 或 `e2e/fleets*.spec.js` 里对同一 view model 断言两宿主的契约区文本相同。

## 4. 文案与纪律

- [x] 4.1 五个 locale 补：`console.contract.title`、`console.contract.note`（那句「不是实时读数」）。验证：`node scripts/check-locales.js` 全绿；`scripts/test-agent-spec-sheet.mjs` 的五语非空检查覆盖到这两个键（把新键加进它的键表）。

- [x] 4.2 `console.contract.*` 与详情页 `packs.specSheet.acceptance` / `monitoring` 不得出现两名一物：契约区复用**同一组** kind/severity 文案键（`packs.specSheet.assertion.*` / `monitoringSeverityValue.*`），不新造一套。验证：新增断言——`console.contract` 命名空间下不含 kind 或 severity 的具体词条（只有 title/note 两类）。

## 5. 端到端验收（跨组）

- [ ] 5.1 用真实数据验收：挑一个在架「投研团队评测舰」同族包建队（它声明了 acceptance 9 条 + monitoring 7 条判据），打开壹座舰队页与该队的谦面分享页 `/t/<slug>`，两个页面都出现契约区且条目一致；分享页不显示 `proposal-channel`（notify）。验证：两张截图 + `curl` 两个 surface 的响应体对照，附在 PR 里。

- [x] 5.2 跑完整闸：`npm run typecheck`、`node scripts/design-lint.mjs`、`node scripts/check-locales.js`、相关 `node --test scripts/test-*.mjs`、`e2e/packs.spec.js` + `e2e/facet-shell.spec.js` + 新政的 fleets 契约 e2e。验证：全部退出码 0。

---

归档豁免：2026-11-25 5.1 用真实数据验收：需建队后在壹座舰队页与谦面分享页 `/t/<slug>` 两面对照截图；代码与单测已绿（5.2 全闸退出 0），真数据两面对照待真浏览器走查。
