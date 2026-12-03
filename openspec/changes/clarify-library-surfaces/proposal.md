# Proposal

## Why

用户进壹座看到侧栏「知识」下的 资料库 / 成果 / 记忆 三个近义词，点进「资料库」第一屏是 `OKF Wiki / 信任档 / Markdown 是真源 / 只看待审核(0)` 和一句「选择或新建一个知识页」，**全站没有任何一处用一句人话说清这三个面分别是干什么的、我在这里能做什么**。结果是新人进得来、看不懂，以为坏了（0 概念 + 14 份同名文档 + 100% 未审的空态尤其放大）。

页面本身能力不缺（`gitee/main` 上已有搜索、批量、指标、地图/图谱、导出导入），缺的是**身份声明**：名称不说自己是谁，页头不说自己在干嘛，术语（OKF、信任档、concept id、space）明文铺在首屏而无对照。

## What Changes

- **三个知识面向自述**：在侧栏「知识」家族内，为 资料库 / 成果 / 记忆 各加一行定位小字（输入 / 输出 / 记忆），并修正页头 subtitle——资料库页头从纯计数改为「一句定位 + 计数」，成果 / 记忆页头补定位句。
- **`/knowledge` 拆成两扇自述的门**：把现在上下堆叠的「概念页 wiki」与「文档库」改成 `文档 / 知识页` 两个 Tab（走 Tabs 原语），默认落在低门槛的「文档」；「知识页」是进阶面，进入才见 OKF 术语。每个 Tab 顶部一行说明自己是什么。
- **术语降级**：主标改人话（OKF Wiki→知识页、未审/机核/人审→未审核/机器确认/人工审核、space→分组、concept id→页面路径），术语保留为副标 / tooltip 供懂的人查。
- **空态教学化**：三面空态从「暂无数据 / 选择或新建一个知识页」改为「说明这是什么 + 下一步动作」的 `EmptyState`（复用 states-kit），0 概念时给「从文档建页 / 新建空白页」两条路。
- **help 文案纠错**：修正讲错的 `help.concepts.knowledge`（只讲了文档那半），补一套「资料库/成果/记忆」三面的 glossary 对照。

## Capabilities

### New Capabilities

- `library-surface-identity`: 三个知识面（资料库 / 成果 / 记忆）在导航与页头自述其身份与用途——定位行、页头说明句、术语人话降级、教学化空态；侧栏与页头的文案契约由本能力持有。

### Modified Capabilities

- `document-management-ui`: `/knowledge` 页由「wiki + 文档堆叠」改为「文档 / 知识页」两 Tab，默认落文档；页头 subtitle 带定位句；空态教学化。文档列表、上传、集合、@doc: 交接、无问答框等既有契约不变。
- `resource-library-ui`: 成果页页头补定位 subtitle、空态改教学化说明（列表/筛选/绑定/保存行为不变）。
- `app-navigation`: 知识家族内三个条目的渲染增加一行定位副标题（label 文本本身不变，仍由 i18n 解析），不改变 slug / 路由 / 分组 / 顺序。

## Impact

- **代码**：`web/src/components/knowledge/KnowledgeWorkspace.tsx`（拆分 Tab、术语降级、空态）、`web/src/pages/DocumentsPage.tsx`（Tabs 装配 + 页头）、`web/src/pages/ResourcesPage.tsx` 与 `web/src/pages/MemoryPage.tsx`（页头 / 空态）、`web/src/components/Sidebar.tsx` + `packages/core/src/lib/surfaces.ts`（家族内定位副标题）、`web/src/components/HelpDialog.tsx`。
- **i18n**：五语（zh-CN/en/es/fr/ja）同时增改 key；`scripts/check-locales.js` 必须绿。
- **契约**：既有 e2e testid（`doc-row`/`doc-converse`/`col-item`/`knowledge-*`）不得改名或消失；Tabs 走原语 `itemProps` 注入 testid。
- **基线真源**：实现从 `gitee/main` 起（本地 `main` 的 `KnowledgeWorkspace.tsx` 是 472 行过期副本，`gitee/main` 为 1129 行已含搜索/批量/指标/图谱/地图/导出导入的版本）。
- **样式门**：`design:lint` 棘轮门、原语零硬编码文案、颜色不单独表意。
