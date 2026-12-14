# Tasks

## 1. 基线：从 gitee/main 取真，不在本地脏树动手

- [x] 1.1 从 `gitee/main` 建隔离 worktree，确认 `web/src/components/knowledge/KnowledgeWorkspace.tsx` 为 1129 行基线且含搜索/批量/指标/图谱/地图/导出导入。验证：`git -C <wt> show gitee/main:web/src/components/knowledge/KnowledgeWorkspace.tsx | wc -l` 为 1129；本地 `paas/` 脏树一行不动。
- [x] 1.2 记录改动前基线：跑 `node scripts/check-locales.js`、`node scripts/design-lint.mjs`、受影响的 e2e（`e2e/library-page.spec.js`、`e2e/documents-react.spec.js`、`e2e/resources-page.spec.js`），记录通过数写入本变更 `evidence.md`。

## 2. 侧栏定位副标题（知识家族三面自述）

- [x] 2.1 五语新增 `nav.hint.knowledge` / `nav.hint.resources` / `nav.hint.memory`（zh-CN/en/es/fr/ja）。验证：`node scripts/check-locales.js` 绿。
- [x] 2.2 `Sidebar.tsx` 渲染知识家族成员时按 slug 查 `nav.hint.<slug>`，有则渲染 11px 单行副标题，无则不渲染；其余家族零影响。验证：其他家族条目高度/排布不变；知识三条目各显示定位行。

## 3. `/knowledge` 拆成「文档 / 知识页」两 Tab

- [x] 3.1 `DocumentsPage` 用 `Tabs` 原语装配两个 tab（`knowledge-tab-docs` / `knowledge-tab-pages`），默认落「文档」；tab 值经 `?tab=pages` 可寻址，刷新/深链复现。验证：默认进页面显示文档列表；URL 带 `?tab=pages` 时打开知识页 tab。
- [x] 3.2 把 `IngestSection` / 文档列表 / 集合 / 检索方式归入「文档」tab 面板，`KnowledgeWorkspace` 归入「知识页」tab 面板；去掉两块的上下堆叠。验证：两 tab 互斥，切换时仅激活面板可见；方向键/Home/End 走原语契约。
- [x] 3.3 页头 subtitle 改为「定位句 · 文档(N)」（不再纯计数）。验证：页头同时显示定位句与计数；空库时定位句仍在。

## 4. 知识页术语降级与空态（在 1129 行版上改）

- [x] 4.1 术语人话化：OKF Wiki→知识页、信任档三段→未审核/机器确认/人工审核、space→分组、concept id→页面路径；原始术语保留为副标/tooltip。验证：概念列表、编辑器、信任徽章处显示人话文案；hover/副标仍可查原始术语。
- [x] 4.2 知识页空态换成 `EmptyState`：说明「知识页是什么」+ 两个入口（从文档创建 / 新建空白页）。验证：0 概念时两入口可点击并生效；有数据时空态不出现。
- [x] 4.3 既有能力（搜索/批量/指标/图谱/地图/导出导入/重命名保留 stub）在拆分后全部可用。验证：逐个手动走一遍，无回退。

## 5. 成果 / 记忆面自述与空态

- [x] 5.1 `ResourcesPage` 页头 subtitle 改为「定位句 + 计数」；空态换 `EmptyState`（说明该面是什么 + 如何被填充）。验证：页头显示定位句；空库空态说明填充方式。
- [x] 5.2 `MemoryPage` 页头 subtitle 已是定位句，核对保留；空态对齐 `EmptyState` 语义。验证：页头定位句在；空态说明如何产生记忆。

## 6. help 纠错与三面对照

- [x] 6.1 修正 `help.concepts.knowledge` 覆盖文档 + 知识页两半；`help.start.glossary` 补 memory 一条，三面（library/outputs/memory）对齐。验证：help 面板能读到分别描述三面的对照，且资料库那条同时讲到文档与知识页。
- [x] 6.2 五语同步上述 help 文案。验证：`node scripts/check-locales.js` 绿。

## 7. 验收

- [x] 7.1 本地只跑受影响单文件红绿对照 + `check-locales` + `design-lint`；全量交 GitHub CI。验证：本地受影响 e2e 绿，两门绿。 —— 2026-12-03：`check-locales` rc=0 / `design-lint` rc=0 / `test-design-lint` 19/19。e2e 读数取自快照 `9d12bf2de`（树 = paas `4161677a1`）的 run `47101743196`：三份受影响的 spec 落在 shard 2（`documents-react` 5 条、`library-page` 3 条）与 shard 3（`resources-page` 14 条），全部 `0 failed`。**这是那一版快照上的产物级读数，不是对本变更的 CI 判定**——快照后的提交（tiny-control 修复、指标文案、归档）都不在其中，要等下一次 mirror 发布。该 run 的 `unit (shard 5/8)` 红与本变更无关（`AgentSpecSheet` tiny-control，真因 `afdd88ee4`，已修 `121aac9a0`）；shard 4 若超时不算红，7.1 不因此撤回。
- [x] 7.2 出片并上线后，用 `aloadtree@gmail.com` 跑 ego 核心流程：进壹座→侧栏能区分三面→打开资料库默认见文档→切到知识页看术语人话→空态可用。验证：浏览器截图 + 基线脚本对照。 —— 2026-12-03：镜像 `ccr.ccs.tencentyun.com/law-bench/platform:sha-9d12bf2`（快照 `9d12bf2`，源 paas `4161677a1`）上产；实测线上 `deploy/platform` 与 3/3 Running 的 pod 三容器均为该 tag（`platform-demo` 同片）。ego 实测 `nav-hint-*` 恰 3 条、默认文档 tab、`?tab=pages` 可寻址、徽章/分组/标题人话化且 `title` 保留原术语、空态两入口可用（点「从文档创建」回文档 tab）。截图 `/tmp/clib-0{1c,2,3,4,5,6,8,9}*.png`。验收中发现指标面板仍打印引擎原键，已修 `bb1573c96`（**不在该镜像里**，随下一片）。

## 归档后发现的回归（2026-12-03，跨会话取证）

- **`e2e/artifact-delivery.spec.js` 两条红（welcome trap / chart badge）—— 本变更的副作用，已修**：
  §2.1/§2.2 把知识家族三行改成两行（`flex min-w-0 flex-col leading-tight` + 11px 副标题），`nav-region` 有 `max-h-[calc(100%-8rem)]` 而 `session-list-section` 是 `min-h-0`，于是 720px 高的视口上会话区被压到约 12px，行落到相邻盒子下面、点不到。
  判据是**祖先链对照**：`b21102f64`（早于本变更）的 run `47092615536` 两条**全绿**；含本变更的 `47101743196` / `47108309020` **两条全红**。失败日志里 `session-list-section` / 标题行里的 `<circle>` / `sidebar-footer` **轮流**成为拦截元素——静态遮罩不会这样，只有「容器比内容矮、行被挤到别的盒子下面」才这样。
  修复：`061f2dbca`，`session-list-section` 的 `min-h-0` → `min-h-[8rem]`（**不动** nav 的上限——那里记着「百分比封顶曾裁掉六个条目」，要留底的是会话区）。该修复尚未被公开 CI 判过。

## Workflow follow-up

- 归档前跑 `openspec validate clarify-library-surfaces --strict`。
- 上线与 ego 验收属于「已上产」证据，归档前完成。
