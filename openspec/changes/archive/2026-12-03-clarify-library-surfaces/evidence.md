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

## 4. 上线与真机验收（7.2，2026-12-03）

出片：公开快照 `9d12bf2`（源 paas gitee/main `121aac9a0`）→ GHA run `47101743055` success（hkccr `sha-9d12bf2`，smoke 六项全绿）→ ccr 可拉（探针 pod `Succeeded`）→ `fd-infra-deploy` `62b10349` 同片滚动（fanout 闸绿：`platform` / `platform-demo` / `agent-runner-c` / `agent-runner-serving` 四份同为 `sha-9d12bf2`）→ ArgoCD `Synced`，pod `platform-ddcc8cc86-xgknf` 3/3 Running，`/api/config` 200。

真机（ego-browser，登录态 aloadtree@gmail.com，`Network.setCacheDisabled`，2026-12-03 12:2x UTC）：

| 项 | 实测 | 截图 |
|---|---|---|
| 侧栏三面各带定位副标题，其他家族不带 | `[data-testid^="nav-hint-"]` 恰返回 3 条：`nav-hint-knowledge=你的资料与知识页`、`nav-hint-resources=智能体产出，自动归档`、`nav-hint-memory=跨会话记住的偏好与事实` | `clib-01c-knowledge.png` |
| `/knowledge` 默认落文档 tab | `knowledge-tab-docs aria-selected=true`；`knowledge-panel-docs hidden=false`，`knowledge-panel-pages hidden=true`；页头「资料库——你给智能体的资料都放这里，回答时会被引用。 · 文档（14）」 | `clib-02-tabs.png` |
| 切到知识页 tab、URL 可寻址 | 点 `knowledge-tab-pages` → URL 变 `?tab=pages`，两 tab 选中态与两面板 `hidden` 互斥 | `clib-03-pages-tab.png` |
| 术语人话化 + 原始术语留在 tooltip | 徽章「人工审核/未审核/机器确认」；输入框「分组（可选）」`title="space"`；页头 `title="OKF Wiki"`；新建输入「新页标题」、检索「按标题或正文检索概念」；批量操作条与指标面板并存 | `clib-04-pages-content.png` |
| 空态说明 + 两个入口可用 | 无选中时「知识页是团队的结构化页面……」，按钮「从文档创建」「新建空白页」；点「从文档创建」→ URL 回 `/knowledge`（退出 `?tab=pages`）且 `knowledge-tab-docs aria-selected=true` | `clib-08-empty-cta.png` |
| 成果面 subtitle + 空/有数据态 | 「智能体产出，自动归档 · 2365 个资源」，六类分面计数（图表 6 / 文档 2355 / …），无空态（有数据） | `clib-05-resources.png` |
| 记忆面 subtitle 保留 + 空态语义 | 「智能体记得的一切，都在这里」；L0/L1/L2 分层与时间线正常渲染 | `clib-06-memory.png` |

7.2 验收时补的一个真缺陷（已修）：指标面板的「按信任档 / 按状态」仍打印引擎原键（`human-reviewed 7 · unverified 254`），与 4.1 的人话化不一致。`formatTally` 改为接受标签映射（`bb1573c96`），徽章与指标现在同一套词。

## 5. CI（7.1）

- 快照 `9d12bf2de` 的 CI run `47101743196`。**此前这条写错了一次**（说三份 spec 在 shard 1 且该分片 success），按产物核对后更正：三份 spec 落在 **shard 2** 与 **shard 3**，不在 shard 1。逐条读数（artifact `e2e-shard-{2,3}.json`）：

| 分片 | 文件 | 条数 | failed |
|---|---|---|---|
| 2 | `documents-react.spec.js` | 5 | 0 |
| 2 | `library-page.spec.js` | 3 | 0 |
| 3 | `resources-page.spec.js` | 14 | 0 |

- **这不是对本变更的 CI 判定。** `9d12bf2de` 的树是 paas `4161677a1` 的快照；该快照之后的提交（`121aac9a0` tiny-control、`bb1573c96` 指标文案、`075dae649` 归档等）不在其中。下面这些都是**在该快照树上**取得的产物级读数，只能说明「那三份 spec 在那一版上是绿的」，不得读成「CI 判过本变更」。本变更要等下一次 mirror 发布才被 CI 判到。
- **run 整体结论：未取得。** 写这条时 `e2e (shard 4/4)` 仍 `in_progress`（自 12:02:49Z 起 >35 分钟，其余三个分片与 `unit` 都已结束），所以 `47101743196` 既不是 success 也不是 failure。7.1 依据的是**产物级读数**：三份受影响的 spec 所在的分片各自 `0 failed`，不依赖聚合结论。若该 run 判红且红在 `library-page` / `documents-react` / `resources-page`，7.1 须立即撤回。**若 shard 4 因 45 分钟作业上限超时，那不是测试结果，7.1 不因此撤回**（此刻 shard 4 已在其第 12 步停留 35 分钟以上，属 runner 问题）。
  两个分片各自的 `unexpected` 分别是 1（`fleets.spec.js`）与 1（`pack-agent-scoping.spec.js`），都与本变更无关。`lint→contracts→typecheck→locales→build` 与 `e2e (shard 1/4)` 均 success。
- 该 run 的 `unit (shard 5/8)` 红与本变更无关：`scripts/test-design-lint.mjs` 断言 `AgentSpecSheet.tsx tiny-control 10>9`，由 `afdd88ee4` 新增的 `py-0.5` 徽章引入。已修（`121aac9a0`，`py-1` 抬到 28px 底线），本地 `test-design-lint` 19/19、`design-lint` rc=0。
- **覆盖边界（必须记住）**：快照 `9d12bf2de` 的 base 是 `4161677a1`，因此 **不含** 之后的提交——`121aac9a0`（tiny-control 修复）、`bb1573c96`（指标文案）、`988b34248`（copilot board）、`a09696b08`（流转面判据）、`37e9852b9`（e2e 修复）、`075dae649`（归档）以及 shell 相关改动。这些只在**下一次 mirror 发布**后才有 CI 判定，本变更不为它们声称覆盖。
