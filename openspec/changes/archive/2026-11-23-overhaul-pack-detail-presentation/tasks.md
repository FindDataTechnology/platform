# Tasks

## 1. 类型补全（先做，后两组依赖它）

- [x] 1.1 按 design D8 补 `web/src/lib/packs-api.ts` 的 `SpecPillars`：新增 `memory.axes`、`memory.declaredAt`、`memory.roles`，把 `dashboard.blocks` 从 `{id?, kind?}` 改为 `{block: string; params?: Record<string, unknown>; surfaces?: string[]}`，`toolkit.roles` 补 `{agentId, declared, effective, effectiveServers, narrowed}` 形状。验证：`npm run typecheck` 通过，且 `grep -n "block: string" web/src/lib/packs-api.ts` 命中。
- [x] 1.2 写 `scripts/test-pack-pillars-type-mirror.mjs`：用 `lib/pack-pillars.js::derivePillars()` 对一个含全部三支柱的夹具 manifest 求出结果，断言其键集是 `packs-api.ts` 中 `SpecPillars` 声明键集的子集（读文件做正则键提取），防止类型再次落后于派生。验证：`node --test scripts/test-pack-pillars-type-mirror.mjs` 绿；把 `SpecPillars` 里 `axes` 删掉后该测试必须变红。

## 2. 记忆段改为四轴卡（design D2）

- [x] 2.1 新增 `web/src/components/packs/MemoryAxes.tsx`：以 `pillars.memory.rows` 为唯一数据源，按 `store`/`read`/`write`/`process` 分组渲染四轴；每行按 D2 的四态判定渲染（作者声明 / 平台默认 / 声明被改写 / 未执行），沿用 `packs.specSheet.{memoryDiverged,memoryUnexecuted}` 两条既有文案，新增 `memoryFromPlatform` / `memoryFromRole` 两条。验证：`scripts/test-pack-pillars.mjs` 既有断言不变并新增一条——用实测响应 `{"store.home":{"declared":"member","inherited_from":"pack","effective":"member","executed":false}}` 渲染快照，断言输出含 `member` 且不含字符串 `null`。
- [x] 2.2 每岗 `guidance` 单独成段，按 `agentId` 归属到岗位名，使用既有 `packs.specSheet.memoryCharterTitle`。验证：`scripts/test-memory-charter-render.mjs` 断言两条 guidance 各自出现在其岗位名下，且没有 guidance 时不渲染该段（不出现空标题）。
- [x] 2.3 `AgentSpecSheet.tsx` 中 `PillarMemorySection` 改为渲染 `MemoryAxes`，删除原 `<dl>` 键值转储。验证：`e2e/packs.spec.js` 新增一条——打开一个 `memory.state === "present"` 的夹具包，断言页面上不出现正则 `/(^|\s)null(\s|$)/` 且出现「平台默认」文案。

## 3. 看板段复用 console 块名（design D3）

- [x] 3.1 `PillarDashboardSection` 改为把 `dashboard.blocks[].block` 映射到 `t("console.block.<id>")` 逐项列出，保留 `dashboardBlocks` 作为次要计数；`headline` 渲染为块名，原始路径进 `title` 属性。验证：`scripts/test-pack-dashboard-blocks.mjs` 断言 `['team','kpi','stream','decisions','spend']` 渲染出 5 个中文块名，且页面文本不含 `kpi.hit_rate`。
- [x] 3.2 断言所用 `console.block.<id>` 键在五语齐全（复用既有键，不得新造同名键）。验证：`node scripts/check-locales.js` 通过；`scripts/test-agent-spec-sheet.mjs` 增一条对 `console.block.*` 的五语非空检查。

## 4. 工具面每岗收窄（design D2/D3 同源）

- [x] 4.1 在工具段下按 `pillars.toolkit.roles[]` 渲染每岗的工具面差异，`narrowed === true` 用既有 `roleNarrowed`、`fullSurface` 用 `roleFullSurface`、空用 `roleNoTools`。验证：`scripts/test-tool-face-narrowed.mjs` 断言实测夹具中收窄岗位显示「收窄至 N 个工具」、未收窄显示「未收窄：继承包级工具面」，且三条既有文案被真实引用（`grep -c` 从 0 变 3）。

## 5. 外部系统改五列表格（design D4）

- [x] 5.1 新增 `web/src/components/packs/ConnectorTable.tsx`：五列 `external_system` / `surface` / `direction` / `credential` / `optional`，`note` 独占整行；<640px 退化为每行一张卡。验证：`e2e/packs.spec.js` 既有的 bindings 用例（`pack-bindings-declared`）保持通过且断言从 `toContainText` 升级为按列断言；新增一条 390×844 视口用例，断言 `document.documentElement.scrollWidth <= clientWidth`。
- [x] 5.2 无 `connector_bindings` 的包仍不渲染该段（既有契约）。验证：`pack-bindings-none` 用例仍断言 `toHaveCount(0)`。

## 6. 新增验收 / 监控 / 产出三段（design D5）

- [x] 6.1 验收段：渲染 `team.acceptance[]` 的 `kind` + `target`，按 `assertion-kinds.ts` 的闭集给出五语文案；`rubric` 不渲染。验证：`scripts/test-acceptance-kinds-agreement.mjs` 仍绿；新增断言——夹具含 5 类 kind 时页面出现 5 条，且页面文本不含夹具里的 rubric 原文（`not projected` 哨兵串不出现）。
- [x] 6.2 监控段：渲染 `manifest.monitoring.anomaly_criteria[]`、`escalate.threshold`、`escalate.severity_default`；未声明则整段不出现。验证：`scripts/test-pack-monitoring-render.mjs` 断言 7 条判据全部渲染、未声明夹具渲染 0 段。
- [x] 6.3 产出段：渲染 `manifest.board[]` 的 `artifact` + `title` + `discipline`，段标题用「产出」而非「看板」，与 `console` 段的「看板」区分。验证：`scripts/test-board-vs-console-naming.mjs` 断言同一夹具同时声明 `board` 与 `console` 时，两段标题在五语中各不相同（读 locale JSON 比较）。

## 7. 导航双向一致 + 徽章去重（design D6/D7）

- [x] 7.1 `facet/web/src` 与 `web/src` 共用的 `pack-sections.ts::sectionsFor()` 改为按 `pack.pillars.*.state` 与 `pack.team.state` 判定章节，不再读 `pack.manifest.memory` / `.console` / `.cluster` 原始字段；`board` 段的判据同时覆盖 `manifest.board`。验证：新增夹具包（仅角色级 memory）——`scripts/test-pack-sections.mjs` 断言其导航含 `memory`，且渲染内容中存在恰好一个 `[data-section="memory"]`；改动前该用例必须红。
- [x] 7.2 `e2e/facet-shell.spec.js` 的锚点断言补反向：每个 `[data-section]` 元素都必须在导航中有对应项。验证：在仅角色级 memory 夹具上跑该 e2e，改动前红、改动后绿；对全量在架包（`curl /api/packs` 逐个）跑一遍 `sectionsFor()` 做离线对账，断言无包出现「内容有锚点、导航无项」。
- [x] 7.3 `PackDetailPage.tsx` 页头移除类型徽章与官方徽章（保留 `private`/`adopted`/`vendor`/`pricing`），由 `AgentSpecSheet` 单独渲染。验证：新增 e2e 断言 `page.getByTestId("pack-official-badge")` 的 `toHaveCount(1)`（改动前为 2），且页面上 `[data-testid]` 无重复值——加一条通用断言：收集全部 testid，断言集合大小等于元素数。

## 8. 目录页物种集合与卡片信息量（design D9）

- [x] 8.1 `catalog.lead` 与相关文案改为按 `SPECIES_SPECS.length` 插值（`{{n}}`），五语同步；删除写死的「六个物种 / Six species」。验证：`node scripts/check-locales.js` 通过；`scripts/test-facet-shell-labels.mjs` 新增断言——页面渲染文本中的数字等于 `SPECIES_SPECS.length`。
- [x] 8.2 「全部」页签的物种卡改为承载该物种 `catalog.speciesDesc.<species>` + 计数，删除 `catalog.allHint`（「Open this species」）的使用。验证：`e2e/facet-shell.spec.js` 新增断言——每个 `[data-testid^="catalog-all-"]` 元素文本包含对应 `speciesDesc` 首句，且不含旧文案。

## 9. 五语文案与字号纪律（横跨 2–8，随各自落地）

- [x] 9.1 补齐新增文案的五语键：`memoryFromPlatform`、`memoryFromRole`、验收 `assertion.*` 五种 kind、监控段标题与三字段、产出段标题、连接器表五个列名、工具收窄补充语。验证：`node scripts/check-locales.js` 通过（parity 硬门），且 `scripts/test-agent-spec-sheet.mjs` 对该变更触及的每个键逐一五语非空。
- [x] 9.2 统一「看板」译名：让 `packPage.sections.board` 与 `packs.specSheet.dashboardTitle` 在五语中取同一个词（en: Board 与 Dashboard 二者择一，其余四语同步）。验证：新增 `scripts/test-facet-board-naming.mjs` 断言两键在每语相等；`facet/web/DESIGN.md` §9 一名一概念得到满足。
- [x] 9.3 把本次触及行里的 `text-[11px]` 降到 `text-xs`（`AgentSpecSheet.tsx` 现存 8 处中属于本次改动的部分），其余不动。验证：`npm run design:lint` 通过且 `AgentSpecSheet.tsx` 的 tiny-control/字号计数不高于基线（`--json` 对比 baseline）。若新增微标确有必要，登记进 `facet/web/DESIGN.md` §1 白名单。

## 10. 端到端验收（跨组，最后跑）

- [x] 10.1 用真实在架数据验收：对 `https://facet.finddatatech.cloud` 上三个包逐页截图并人工确认——完整团队+记忆+看板 `NBUjv3Z8HWNpEjblQzB6Ow`（投研团队评测舰）、连接器最重 `y8gnMHFMze-Mylsd6JXpkA`（仓配分销连接器包）、仅角色级记忆 `NB6qXcvdOHvVkkFT8v_6dg`（投研团队评测两岗岗位包，导航缺项的那个）。确认六项：无 `null` 字面量、无裸字段路径、看板段有块名、外部系统是表格、导航与内容一致、徽章只一组。验证：三张截图附在 PR 描述里，任一项不满足则本任务未完成。
- [x] 10.2 跑完整闸：`npm run typecheck`、`npm run lint`、`npm run check:locales`、`npm run design:lint`、`npm run test:unit`、`npm run test:e2e` 全部绿。验证：六条命令退出码均为 0。
