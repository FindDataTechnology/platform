# Design

动机见 `proposal.md`；行为契约见 `specs/library-surface-identity`、`specs/document-management-ui`、`specs/resource-library-ui`、`specs/app-navigation`。这里只记实现形状与决定。

## Context

- **真源分叉**：本地 `paas` 工作树 `main` 上的 `web/src/components/knowledge/KnowledgeWorkspace.tsx` 是 **472 行的过期副本**（untracked，`git log -- web/src/components/knowledge/` 在本地 main 无提交）；实际在跑的是 `gitee/main` 上 **1129 行**的版本，已含概念搜索、批量操作（publish/review/status/tags）、指标面板、地图/图谱视图、导出导入、Attested Computation、重命名保留 stub、编辑器链接自动补全、admin 门。**实现必须从 `gitee/main` 新建 worktree 起手**，禁止在本地脏树改（会丢 650 行逻辑）。
- 页面现状：`DocumentsPage` 用 `PageShell` 包住，页面内顺序堆叠 `KnowledgeWorkspace` → `IngestSection` → 文档列表 → 集合 → 检索方式（语义档）。标题叫「资料库」，subtitle 是 `documents.list.count`（纯计数）。第一屏即 `KnowledgeWorkspace` 的概念编辑器。
- 侧栏由 `packages/core/src/lib/surfaces.ts` 的 `NAV_SURFACES` + `NAV_FAMILIES` 驱动；label 走 i18n `nav.<slug>`。家族成员渲染在 `web/src/components/Sidebar.tsx`。
- 原语齐全：`Tabs`（role=tablist、aria-selected、方向键/Home/End）、`EmptyState`（states-kit）、`PageShell`。全部零硬编码文案、消费 i18n。
- 门：`scripts/check-locales.js`（五语 key 对齐）、`scripts/design-lint.mjs`（棘轮门）、e2e testid 契约（`doc-row`/`doc-converse`/`col-item`/`knowledge-*`）。

## Goals / Non-Goals

**Goals**

- 三面自述：侧栏定位副标题 + 页头定位句 + 教学化空态 + help 对照，让新人无需既有知识就能知道「这是什么、我能做什么」。
- `/knowledge` 把 wiki 与文档库拆成两扇自述的门（Tabs），默认落低门槛的「文档」。
- 术语人话化：主标人话、术语降副标/tooltip。

**Non-Goals**

- 不改后端：知识库 REST/MCP、文档 RAG、成果/记忆的数据与行为不变；不新增路由。
- 不重命名侧栏 label（资料库/成果/记忆 文本保留），只加副标题——避免五语文案大改与用户肌肉记忆破坏。
- 不把 `KnowledgeWorkspace` 的能力删减（搜索/批量/指标/图谱等全部保留，只是改归属 tab 与措辞）。
- 不动 `promote-knowledge-to-product` 的独立门户 `portal/`——那是另一个产品面，此 change 只动壹座内嵌面。

## Decisions

### D1：起手用 `gitee/main` 的 worktree，不在本地脏树改

本地 `main` 的 `KnowledgeWorkspace.tsx` 是过期副本。实现从 `gitee/main` 建隔离 worktree（`git worktree add`），抽取 Tab 拆分与术语降级都基于 1129 行版。

**替代方案**：在本地 `main` 直接改 472 行副本。否决——会丢搜索/批量/指标/图谱/导出导入 650 行逻辑，回推时冲突。

### D2：`/knowledge` 用 `Tabs` 原语拆「文档 / 知识页」，默认文档

```
<PageShell title="资料库" subtitle="定位句 · 文档(N)">
  <Tabs items=[文档, 知识页] value tab onChange setTab idPrefix=knowledge>
  ── tab=文档 ──
      <IngestSection/> <DocList/> <Collections/> <RetrievalSection/>
  ── tab=知识页 ──
      <KnowledgeWorkspace/>
</PageShell>
```

- Tab 值经 URL query 可寻址（`?tab=pages`），刷新/深链可复现；默认无 query 时落 `文档`。
- testid 用 `itemProps` 注入：`knowledge-tab-docs` / `knowledge-tab-pages`，保留既有 `doc-row`/`col-item` 等不动。
- **替代方案**：保留堆叠、只加页内诗意分隔。否决——第一屏依然是术语密集的编辑器，没解决「第一屏是错的那一半」。

### D3：术语映射表集中在组件顶层，不散落

术语→人话映射（TRUST_LABEL/STATUS_LABEL 已存在，扩展 + 新增 TYPES）收在 `KnowledgeWorkspace.tsx` 顶部常量，与现状一致；原始术语放 `title`/副标/hover。不新建 i18n 命名空间爆炸——沿用 `knowledge.*` 既有 key 结构，新增 `knowledge.trust.*` 等。

### D4：侧栏定位副标题走 i18n，不改 surfaces.ts 的结构契约

`surfaces.ts` 仍是「哪些面存在」的唯一真源；副标题是**表现层**，不进 registry。在 `Sidebar.tsx` 渲染家族成员时，对 `knowledge` 家族成员按 slug 查 `nav.hint.<slug>`（新增 i18n key），有则渲染一行小字（`text-[11px] text-muted-foreground`），无则不渲染。这样：
- 契约不变（slug/route/testid/家族归属不动）；
- 其他家族零影响（无 `nav.hint.*` key 即不渲染）；
- 五语只需新增 3 个 key × 5 语。

**替代方案**：在 `surfaces.ts` 的 `RegistryEntry` 加 `hintKey?` 字段。否决——registry 是服务端也读的结构契约，加表现字段污染；i18n 侧挂更轻。

### D5：空态复用 `EmptyState`，知识页空态给两条入口

`states-kit.EmptyState` 已接受 `title/hint/action/icon`。知识页空态 action 放两个按钮（「从文档创建」→切到文档 tab 或打开导入 / 「新建空白页」→触发既有新建）。成果/记忆空态改成「说明该面是什么 + 如何被填充」的 `EmptyState`，文案与现有 `resources.empty`/`memory.empty` 对齐（已基本是一条说明，只补结构化）。

### D6：help 文案纠错 + 三面对照

`help.concepts.knowledge` 改为覆盖「文档 + 知识页两半」；`help.start.glossary` 已有 library/outputs 两条，补 memory 一条，三面对齐。五语同步。

## Risks / Trade-offs

- **[风险] Tab 拆分后 e2e 的 `doc-row` 等 testid 若被包进未激活 tab，断言失败** → 缓解：默认落「文档」tab；所有文档类 testid 在默认 tab 内，断言无需展开；新增 tab 切换测试覆盖 `knowledge-tab-pages`。
- **[风险] `gitee/main` worktree 与本地脏树漂移，提交落错分支** → 缓解：全程在隔离 worktree，提交前 `git cat-file -e gitee/main:web/src/components/knowledge/KnowledgeWorkspace.tsx` 确认基线；不在 `paas/` 共享树提交。
- **[风险] 五语 key 缺失让 check-locales 红** → 缓解：新增 key 一次写全五语（zh/en/es/fr/ja），本地跑 `node scripts/check-locales.js`。
- **[风险] 定位副标题让侧栏变高、挤压会话列表** → 缓解：副标题仅 knowledge 家族 3 条、11px 单行；沿用现有家族区滚动。
- **[风险] 用户以为「改了名字」** → 缓解：label 文本一字不改，只加副标题，help 里说明。

## Migration Plan

1. 从 `gitee/main` 建 worktree，记录 `KnowledgeWorkspace.tsx` 为 1129 行基线。
2. 侧栏定位副标题（Sidebar.tsx + i18n 五语）。
3. `DocumentsPage` Tabs 拆分 + 页头定位句。
4. `KnowledgeWorkspace` 术语降级 + 空态改造（在 worktree 的 1129 行版上）。
5. 成果/记忆页头 subtitle + 空态。
6. help 纠错 + 三面 glossary。
7. 跑 check-locales、design-lint、受影响的 e2e（library-page / documents-react / resources-page）。

**Rollback**：纯前端表现为增量；回退为 git revert 该分支提交。无后端/数据迁移，回滚零副作用。

## Open Questions

无。形态已在探讨中定死（侧栏不改名只加副标题；资料库默认落文档 tab）。
