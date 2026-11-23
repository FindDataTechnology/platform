# Proposal

## Why

谦面的包详情页读起来像一段机器输出：记忆段是 7 行 mono 键值（其中 4 行是平台默认值却印得像作者声明，且 `null` 字面量直接漏到英文页），看板段只印「5 blocks」而不说是哪 5 块，外部系统段把 5 个系统的四个字段用 ` · ` 连成散文。**这不只是样式问题——服务端已经派生并随响应下发了 12 项读者可用的事实，详情页一项都没渲染**（记忆四轴、每岗记忆章程、`inherited_from`、`executed`、工具面收窄、看板块名、KPI 槽位标签、岗位目标、编排边、验收断言、产物卡 `board`、监控 `monitoring`）。同时，上一轮为此写好的 11 条文案（`packs.specSheet.{memoryFrom,memoryDiverged,memoryUnexecuted,dashboardHeadline,dashboardNotInstantiated,dashboardOpen,roleNarrowed,roleFullSurface,roleNoTools,memoryCharterTitle,dashboardBlocks}`）五语齐全、代码引用 0 次。

100 个在架包的实测：`fleet` 声明 40 个、`console` 11 个、`acceptance` 11 个、`monitoring` 11 个、`memory` 9 个、`board` 4 个、`connector_bindings` 3 个——**40% 的条目有读者该看的结构，全部被渲染层丢掉**。加上 `promise`/`outcomes`/`examples`/`audience` 采纳率均为 0/100，卡片承诺位只能落到描述首句，4 列布局下标题被截成 `Investm…`：「看不出来是做什么的」由此而来。

## What Changes

- **详情页按「先答为你做什么，再答声明了什么」重排**。首屏给出承诺 + 可数信号 + 节奏；岗位 persona（约占页面 1/3 高度、且按 `lib/pack-locale-coverage.js` 的设计刻意不做本地化）折叠为「岗位概要 + 按需展开全文」——这是 `agent-spec-sheet` **早已规定但从未实现**的行为，不是新增设计。
- **记忆段从键值转储改为四轴声明卡**：存哪 / 读什么 / 谁能写 / 怎么老化；`inherited_from=platform` 的项显式标「平台默认」而非 `null`，`executed=false` 的项标「未执行」，每岗 `guidance` 单独成段。
- **看板段从块数改为块名清单**：复用已有的 `console.block.*` 五语文案（岗位 / 指标 / 最新汇报 / 待拍板 / 花费），头条字段按已声明块渲染成人话而不是 `kpi.hit_rate`。
- **工具面段改为每岗收窄视图**：显示哪个岗看到的工具比包级少（`narrowed`）、少在哪，复用 `roleNarrowed` / `roleFullSurface` / `roleNoTools` 文案。
- **外部工具段从散文改为表格**：系统 / 做什么 / 方向 / 凭据 / 必填性五列可比。
- **新增两段读者事实**：验收断言（`acceptance`，11/100 声明）、监控与升级（`monitoring`，11/100 声明）——两者目前全仓无渲染点。
- **`board` 与 `console` 的名词分界落到展示层**：`board`（产物卡）一个词目前指两个概念，详情页必须分别命名。
- **修复导航与内容的不一致**：`sectionsFor()` 只看 pack 级 `memory`，而 `derivePillars()` 在仅有 agent 级 `memory` 时也返回 `present`——实测 2 个在架包内容渲染了但左栏没有该项、内容侧也没有锚点。新增**双向**契约测试（现有 e2e 只查「每个导航项都有锚点」这一个方向）。
- **修复同页重复徽章**：`PackDetailPage` 头部与 `AgentSpecSheet` 徽章行各渲染一遍，且 testid 前缀同为 `pack`，`pack-official-badge` 在一页出现两次。
- **统一「看板」一词**：导航 `board` 与内容 `dashboardTitle` 在五语里是四种不同译法（Board/Dashboard、Tableau/Tableau de bord、ボード/ダッシュボード），违反 `facet/web/DESIGN.md` §9。
- **目录页修正**：文案称「六个物种」而页签只铺五个（`plugin` 在枚举里但 facet 无 `/api/plugin-catalog` 路由，该端点只存在于壹座），且「全部」页签的物种卡文案是一句无信息量的「Open this species」。
- **`SpecPillars` TS 类型校正**：`web/src/lib/packs-api.ts` 缺 `axes` / `declaredAt`，`dashboard.blocks` 写成 `{id,kind}` 而实际是 `{block,params,surfaces}`——类型比服务端旧，正是这一层丢失字段的原因之一。
- **不改动数据供给面**：作者侧 `promise`/`outcomes`/`identity` 的推广与 persona 的本地化（design D11）不在本次范围。

## Capabilities

### New Capabilities

（无。本变更全部落在既有能力上——这些展示契约此前已存在，缺的是实现。）

### Modified Capabilities

- `agent-spec-sheet` — 规格书是三桶的共享渲染契约。新增：派生事实必须以读者可读形式呈现（不得把枚举键、字段路径、`null` 直接印出）；声明值与平台默认值必须是两个可见态；persona 的「概要 + 可展开全文」从规定落到实现。
- `pack-marketplace` — 详情页的信息架构（现有「详情按七段式信息架构呈现」）扩展为包含团队、记忆、看板、工具收窄、外部系统、验收六类读者事实；新增「导航与内容双向一致」与「一页至多一组徽章」两条不变量。
- `facet-platform` — 素材目录的物种集合必须与文案一致，且目录页每个物种卡必须承载可判断的信息（不能以「Open this species」充数）。

## Impact

- **代码**：`web/src/components/packs/AgentSpecSheet.tsx`（主力，约 700 行）、`PackDetailPage.tsx`、`pack-sections.ts`、`PackCard.tsx`、`web/src/lib/packs-api.ts`（类型）、`web/src/lib/identity` 文案消费；`facet/web/src/CatalogView.tsx`、`catalog-model.ts`。
- **文案**：`web/src/locales/{en,zh-CN,es,fr,ja}/common.json`（接线 11 条既有键；新增 acceptance / monitoring / board / 记忆轴 / 工具收窄的读者文案；统一 board 与 dashboard 的译名）。`scripts/check-locales.js` 五语 parity 是硬门。
- **服务端**：不动。本次只消费已下发的 `pillars` / `team` / `manifest.{board,monitoring,connector_bindings}`——`derivePillars()`、`deriveTeam()` 保持唯一派生点。
- **测试**：`scripts/test-agent-spec-sheet.mjs`（文案键）、`e2e/facet-shell.spec.js`（锚点，改为双向）、`e2e/packs.spec.js`（徽章去重、绑定表格、新增段落）、`scripts/design-lint.mjs`（`text-[11px]` 债务：`AgentSpecSheet.tsx` 现有 8 处，DESIGN.md §1 明写这不是合法档位）。
- **风险**：两个宿主（壹座 `/agents/:packId`、谦面 `#/packs/<id>`）共用同一组件，改动同时生效——这是优点，也是回归面。`facet/web/DESIGN.md` 的微标白名单与字号阶梯是硬约束，新增的任何小字号必须登记。
