# Evidence — clarify-library-surfaces

## 1. 基线与门（2026-12-03，worktree off gitee/main `3d59f0167`）

| 项 | 读数 | 结论 |
|---|---|---|
| `web/src/components/knowledge/KnowledgeWorkspace.tsx` | 1129 行（`git show gitee/main:… \| wc -l`） | 与任务 1.1 声明一致；搜索/批量/指标/图谱/地图/导出导入均在 |
| `node scripts/check-locales.js` | rc=0，5 语全绿（zh-CN 5027 键） | 2.1/6.2 的键新增后仍绿 |
| `node scripts/design-lint.mjs` | rc=1：`packs/AgentSpecSheet.tsx tiny-control found 10, allowed 9` | **预存在红，与本变更无关**：`git stash -u` 后在干净树上复跑同一条红线（rc=1、同文件同计数），即基线自带 |
| e2e（`library-page` / `documents-react` / `resources-page`） | 本地不跑（8GB Mac 禁 playwright/构建） | 交 GitHub CI 全量；本变更只改文案键与 Sidebar 呈现层 |

## 2. 侧栏定位副标题（2.1/2.2）

新增 `nav.hint.knowledge` / `nav.hint.resources` / `nav.hint.memory` 五语各一条（定位短语，非功能清单）。
`Sidebar.tsx` 用 `i18n.exists("nav.hint.<slug>")` 判在不在：三面渲染 `<span data-testid="nav-hint-<slug>">`（`text-[11px]`、`truncate`、与 label 同列两行）；其余家族无该键 ⇒ 走原路径，渲染结果与改动前逐字相同（同一 `{t(n.key)}` 文本节点，只多一层 fragment）。

- 键面自证：`nav.hint` 下**只有这 3 个 slug**，`grep -c` 其余 family 成员名皆无 —— 「其他家族零影响」由键集本身保证，不靠手工核对。
- 折叠 rail（`data-testid="nav-rail"`）不渲染副标题：那里只给 `title`/`aria-label`，空间不足且语义等价。

## 3. help 三面对照（6.1/6.2）

- `help.concepts.knowledge` 五语重写：同时讲「文档」与「知识页」两半及其分工。
- `help.start.glossary.memory` 五语新增；`HelpDialog.tsx` 的键序改为 `library, outputs, memory, experts, packs`（资料库/成果/记忆三面相邻，正好对应侧栏知识家族三条）。
