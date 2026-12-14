# 11.1 BLOCKED — ResourcesPage 重建为 MasterDetail + DataTable + FilterBar

- 簇：`bl-facet-components` / 分支 `tide/comp2` / 基线 `64a3d647`
- 判读：**不可按字面执行**。不是工程量问题，是「目标页形态 × 组件契约 × e2e 断言」三方互斥；且 e2e 不在本簇文件白名单内。
- 本次未改任何源码，未勾 11.1（`tasks.md` 保持未完成并留证）。

## 1. 目标页不是提案里写的那种页

11.1 把 `ResourcesPage.tsx` 描述为「密钥/模型/技能列表」。本树里它是**资源库卡片墙**（`web/src/pages/ResourcesPage.tsx`，831 行）：

- 每张卡是一整套交互：ECharts 画布（:429）、卡片内联改名输入（:252-276）、内联 tag 编辑器（:323-343）、remember / 置正典 / 改 tag 三手势（:354-383）、历史时点横幅（:405-428）、绑定条与时间轴（:453-477）、下载/跳源/改名/删除四动作（:479-530）。
- 页面级筛选是**四排常驻 chip**：类型页签（:650-663）、层级（:679-690）、时间窗（:716-729）、文件分组带 facet 计数（:738-759）。
- 本仓最接近「密钥/模型列表」的是 `web/src/pages/ModelsPage.tsx`（234 行；provider 增/改/删 + 默认模型 + 连通性测试，API key 只回 `hasKey`）。但它是 `ProviderCard` 卡片列表，且自带一份同等规模的卡片作用域 e2e 契约：`llm-provider-card`（`e2e/llm-models.spec.js` 7 次、`e2e/llm-model-sync.spec.js` 4 次）+ `llm-add-provider` / `llm-provider-save` / `llm-provider-name|baseurl|apikey` / `llm-delete-btn|confirm` / `llm-test-btn|failed` / `llm-model-*` / `llm-default-check`，横跨 4 个规格约 40 个 testid（`ModelsPage.tsx` 自身只留 4 个 testid，其余在 `ProviderCard`/`VoiceCard` 里）。
  ⇒ 换页面不是绕开 e2e，是换一份同等规模的 e2e。**paas/web 里不存在「无 e2e 契约、可直接吃掉 11.1 硬验收」的真实列表页**。

## 2. 四类结构性冲突（任一条即足以判失败）

### 2.1 DataTable 装不下这张卡

- 行高是固定值：`packages/facet-components/src/data-table/index.tsx:118`（`compact 36 / cozy 44`）、`:153`（`height = rowHeight ?? DENSITY_HEIGHT[density]`）、`:656`（`<tr style={{height}}>`）。
- 单元格裁剪：同文件 `:698-700`（`overflow:hidden; textOverflow:ellipsis; whiteSpace:nowrap`）。
- 行上只有自动 testid，没有宿主自定义属性的入口：`:652` 只产出 `${testId}-row-${index}`，无法挂 `data-resource-id`。

而 e2e 要求**每个资源一个可寻址容器**、且该容器是**唯一**匹配（strict mode）：

- `e2e/resources-page.spec.js:113-114`、`:209-218`、`:283`、`:289-299`、`:310-321`、`:354`、`:391-392`：`getByTestId("resource-card")` 计数 == 列表长度。
- `:117-120`、`:139-148`、`:155-172`、`:196-204`、`:398-425`、`:434-447`：`[data-resource-id="…"]` 作用域内取 `echart canvas`、`resource-open`、`resource-download`、`resource-rename*`、`resource-tag-*`、`resource-remember`、`resource-tier-toggle`，全部**无需先选中**。
- `:168`：删除后 `[data-resource-id]` `toHaveCount(0)` —— 一个资源只允许一个带该属性的元素。

把 350 行的 `ResourceCard`（含画布与两个内联编辑器）塞进一个 44px、`nowrap` 的 `<td>`，是「手搓表格」的反向版本：既违反派单约束（不 fork、不手搓），也让「页面功能一致」不成立。

### 2.2 MasterDetail 会把卡移出列表

- 详情体只在有选中行时才渲染：`src/master-detail/index.tsx:247-257`；无选中是 EmptyState（`:256`）；选中靠点行（`:350-357`）。

后果：`resource-card` 计数从 N 变 0/1，上面 2.1 列的全部断言连带失败，而且每个卡片手势都要先多点一次。这正是 spec 里「Selection synchronized with URL」的设计——对一个**卡片墙**（本页无选中语义）是错配。

### 2.3 FilterBar 表达不出三排常驻单选 chip，也缺 `data-count`

- `FilterKind` 只有六种：`src/data-hooks/query.ts:11-17`（text/select/multi-select/date-range/number-range/boolean）；`FilterDef` 见 `src/filter-bar/filters.ts:41-56`，没有「常驻单选 chip 行」这种呈现。
- `select` 是原生 `<select>`：`src/filter-bar/index.tsx:253-268` —— 选项不可单独定位，而 e2e 直接点 `resources-filter-chart`（`:122`、`:126`、`:307`、`:318`）。
- `multi-select` 的 chip 有 `data-checked`（`:338`）和 `disabled`，**但全 `src/` 无 `data-count`**（`grep -rn data-count src` → 空），而 e2e 断言四颗 chip 的 `data-count`（`:274-277`、`:294`）。
- 容器 testid 也对不上：e2e 用 `resources-group-row` / `resources-time-row`（`:319-320`、`:343-344`），FilterBar 只有整条 `${testId}`（`:669`）。

结论：`resources-filter-{all|chart|file}`、`resources-tier-*`、`resources-time-{all|7d|30d}` 三排（`ResourcesPage.tsx:650-663/679-690/716-729`）用现有 FilterBar 无一可替换。

### 2.4 e2e 是 CI 判官，却在白名单外

- `.github/workflows/ci.yml` 跑 fast e2e；`playwright.config.js` 的 `testDir: "./e2e"`、`workers: 1`。
- 本簇白名单**没有 `e2e/` 任何路径**（`/tmp` 下列了 60+ 条，全部在 `packages/facet-components/`、`web/src/`、`openspec/changes/facet-components/` 内）。
- 受影响断言总量：`resources-page.spec.js` 76 行 + 另外 6 个规格 11 行（resources-binding 2、resources-save 2、projects-automation 2、artifact-delivery 1、session-solution 1、live-functional 3）。

即：按字面重建必然要改 e2e；改 e2e 就越界。**11.1 自己的 verify 行还写着「no regressions in E2E」**——两边同时满足不存在。

## 3. 本机能跑的验收面（已核实）

- `web/package.json` 无 `test` 脚本、无 vitest；`web/node_modules` 不存在 ⇒ 「受影响 web 测试」在本机**没有可跑的东西**，`npm --prefix web run typecheck` 也需先装依赖（本机禁全量 build）。
- `packages/facet-components` 无 `node_modules` ⇒ `npm test`（tsx/vitest）同样跑不了；能跑的是零依赖脚本（见下）。

## 4. 解除条件（二选一，需调度岗/主理人拍板）

**Path A（推荐，约 1 个簇）**：批准「信息架构变更」并把 `e2e/resources-*.spec.js` + `e2e/helpers.js` 加进白名单。落点：
- `MasterDetail`：`listConfig` = DataTable 列 `标题(含层级徽标) / 类型 / 分组 / 标签 / 创建时间`；
- `detailContent` = 现卡内容（图表、绑定、手势、动作），`onNavigate` 接 `react-router` 的 `navigate`（本页已有 `useNavigate`，`ResourcesPage.tsx:536`）；
- `FilterBar`：`q`(text) + `type`/`tier`/`time`(select) + `groups`(multi-select) + `tags`(asyncOptions)；
- 需同步改的断言：`resource-card` 计数 → 行计数；卡内手势 → 详情面板内；`resources-filter-*` 三排 → 下拉/新增控件；`data-count` 断言 → 包侧补 `data-count`（`filter-bar/index.tsx:331-362`）或改断言。

**Path B（不碰 e2e，代价是 11.1 的硬指标作废）**：承认本页是卡片墙，11.1 只保留已在 note 记账的壳层迁移（states + 确认框，已完成），硬验收（MasterDetail + DataTable + FilterBar + 删行 > 增行）改由一条**新 change** 承接，且必须把目标页与它的 e2e 切片（`e2e/*.spec.js`）放进同一个簇。候选页 `ModelsPage.tsx`（真 CRUD、描述最贴 11.1）自带约 40 个 testid / 4 个规格，不降低难度，但比卡片墙更符合 MasterDetail + FormDialog 的形态。

**Path C（需产品决策 + 新控件）**：给包加「常驻单选 chip 行」呈现 + `option.count → data-count`，再回来做 FilterBar 那半；列表那半仍要走 Path A。

## 5. 已完成的读证（可作为后续 lane 的输入）

- `schemas/capability-index.json`：9 条能力、7 个 schema、版本 1.0.0。
- 实读组件 Props：`DataTableProps`（`data-table/index.tsx:85-116`）、`MasterDetailProps`（`master-detail/index.tsx:34-67`）、`FilterBarProps`（`filter-bar/index.tsx:68-86`）、`OptionChip`（`:331-362`）。
- 校验脚本（零依赖，已跑）：见下方命令与输出。
