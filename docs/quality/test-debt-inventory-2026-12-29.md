# 测试债盘点与迭代基线（2026-12-29）

> 目标：先回答「测试债怎么盘、按什么顺序还」，再开始第一轮可验证迭代。本文是基线，后续每轮用同一工具复跑对比。
>
> 复跑：`node scripts/audit-test-debt.mjs --markdown --top 12`（机器读：`--json`；仅列候选：`--top N`）。

## 0. 结论先行

1. **已发现并修复三个真实缺陷 / 盲区**（均已通过对应测试）：
   - **20 个已写好的测试文件从未进入 unit 车道**：14 个 `web/src` 测试（186 条断言，Node 26 原生跑 `.ts`）+ 6 个 `packages/*` 包内测试（117 条断言）。它们此前被 coverage gate 的 `web/ 无 unit lane`/`packages` 豁免放行。已接入 `scripts/unit-shard.mjs` 的 `UNIT_DIRS`，并让 coverage gate 扫描 `.test.ts/.tsx` 且取消 `web/` 整目录豁免，以后新增孤儿会判红。
   - **脆弱断言随文档漂移**：`facet/cli/capability-commands.test.mjs` 硬编码 `tide-explore=1926 / tide-goal=1588` 等 SKILL token 成本，SKILL.md 一改就红（本次跑出 2 个 fail）。已改为从 `estimateSkillCostTokens()` 实时推导，14/14 通过；这类「把内容字数控死」的测试是测试债，不是被测代码坏了。
   - **Tide 误把基础设施失败当候选失败永久跳过**：`lib/facet-sprint.js` 的 `classifySprintFailure` 漏了 `ACP initialize timed out` 和 `ACP session/prompt Internal error ... session is history-only`，历史记录里 27 条 ACP initialize 超时 + 1 条 history-only 被记为 `candidate`（不可重试）；`failureInfoOfPacket` 又无条件信任存储的 `candidate`。已补分类规则，并让历史 `candidate` 记录在错误文本可识别为可重试时自动升级（只升不降），新增规划级回归测试；`test/facet-sprint.test.mjs` 33/33 通过。
2. **测试债规模（启发式 triage，非行覆盖率）**：1945 个生产模块中 **540 个未被测试直接导入或命名（约 9.7 万行）**；重灾区是前端（壹座 Web 55%、FACET Web 47%、Miniapp 82%）、共享 `packages` 30%，而 `lib` 5%、`server` 3%、`FACET CLI/核心` 8%——**不能按「模块数」一刀切补，要按风险 + 可测性排序**。
3. **建议的还债方式**：不做全仓覆盖率冲刺；按 **P0 安全/数据/调度 → P1 用户主路径 → P2 前端模型/状态机 → P3 大 UI 组件** 四批推进；每批用 `node --test --experimental-test-coverage` 对自己的范围实测行覆盖，先写「会红」的行为测试再修实现。大 UI 组件不追求快照堆量，优先抽纯模型/状态 reducer，再用 Playwright/组件测试覆盖关键交互。

## 1. 调研方法与口径

| 手段 | 性质 | 用途 |
| --- | --- | --- |
| `scripts/unit-shard.mjs` 的 `UNIT_DIRS` / `unitFiles()` | 精确 | CI unit 车道到底跑哪些测试文件 |
| `scripts/audit-test-debt.mjs` 孤儿扫描 | 精确 | 磁盘 `.test.*/.spec.*`（含 `scripts/test-*.mjs`）不在 unit 车道的文件，并标注是否属于 app/miniapp/e2e/facet-components package CI |
| `scripts/audit-test-debt.mjs` 源码引用扫描 | 启发式 triage | 解析测试里的相对路径 import + 唯一文件名词元引用；**通过路由表/动态导入/字符串拼路径间接用到的模块会被误报为缺口**，只用于挑下一批候选 |
| `node --test --experimental-test-coverage` | 精确（按批） | 每批补测试后用真实 V8 行覆盖验证，不设全仓统一红线 |

当前 unit 车道：2407 个测试文件；`lane-skip` 74 个（多为需 `--story/--scenario` 的故事探针，以及需要共享 PG/重运行时的单文件）、`workspace-only` 7 个（依赖仓外兄弟目录，不在单仓 CI 跑）。这些不是孤儿，但说明「测试文件存在 ≠ 每次提交都验」。

## 2. 自动基线快照

| 指标 | 数值 |
| --- | ---: |
| unit 车道测试文件 | 2407 |
| 磁盘测试文件（含 app/miniapp/e2e/package） | 2633 |
| 孤儿测试（不在 unit 车道） | 226 |
| 其中不在已知其它车道 | **0** |
| 扫描生产模块 | 1945 |
| 未被测试直接导入/命名（启发式） | 540（97,429 行） |

| 区域 | 生产模块 | 未被测试命名 | 占比 | 未命名行数 | 最大缺口（行数） |
| --- | ---: | ---: | ---: | ---: | --- |
| FACET CLI/核心 | 138 | 11 | 8% | 4,044 | `facet/index.js`（1358）<br>`facet/cli/spec-commands.mjs`（1030）<br>`facet/cli/collab-metrics-commands.mjs`（524） |
| FACET Web 前端 | 74 | 35 | 47% | 22,190 | `facet/web/src/WorkspacePanel.tsx`（3902）<br>`facet/web/src/AcpChatView.tsx`（3320）<br>`facet/web/src/InfraView.tsx`（3191） |
| 平台 lib | 518 | 25 | 5% | 3,105 | `lib/rbac-host-routes.js`（477）<br>`lib/human-brief-store.js`（250）<br>`lib/video-generation/media.js`（241） |
| 平台 server | 361 | 12 | 3% | 1,714 | `server/archive/cli.mjs`（346）<br>`server/routes/speaker-attribution.js`（279）<br>`server/archive/kf/cli.mjs`（252） |
| 共享 packages | 148 | 44 | 30% | 7,841 | `packages/core/src/api/extensions-api.ts`（1029）<br>`packages/chat-kit/src/ControlStrip.tsx`（763）<br>`packages/facet-components/src/data-hooks/index.ts`（511） |
| 壹座 Web | 429 | 238 | 55% | 40,082 | `web/src/components/zhiyu/TopicPanel.tsx`（1730）<br>`web/src/pages/FlowBoardPage.tsx`（1147）<br>`web/src/components/chat-kit/ControlStrip.tsx`（1052） |
| Packs | 7 | 2 | 29% | 676 | `packs/bench/facet-plugin/workbench-page.mjs`（552）<br>`packs/mcp-local/facet-plugin/index.mjs`（124） |
| App | 58 | 26 | 45% | 4,820 | `app/src/components/CaptureEntry.tsx`（1356）<br>`app/src/app/(tabs)/zhiyu/[roomId].tsx`（434）<br>`app/src/lib/capture-upload.ts`（422） |
| Miniapp | 176 | 145 | 82% | 12,557 | `miniapp/src/pages/chat/index.tsx`（963）<br>`miniapp/src/pages/zhiyu/room/index.tsx`（562）<br>`miniapp/src/pages/cron/index.tsx`（432） |
| Agent Runner | 36 | 2 | 6% | 400 | `agent-runner/index.js`（322）<br>`agent-runner/shared-workspace-claim.js`（78） |

> 注：上表是自动扫描的 triage 结果，数字会随新增测试/文件变动；重点不是「540 个都要补」，而是用它定批次并追踪缺口是否收敛。

## 3. 结构性缺口（比单文件缺测试更重要）

1. **coverage gate 只管「测试文件有没有被车道收」，不管「源码有没有被测」**。已补上 `.test.ts/.tsx` 孤儿扫描和 `web/` 去豁免，但 `packages/facet-components/test/{logic,dom}` 仍在 package 发布 CI（`facet-components-publish.yml` 仅 tag 触发）里；主 CI 每次提交并不跑它们，且 `test:logic` 依赖 `tsx`（根 `node_modules` 没有），本次只能记录为待办而非硬接 unit 车道。
2. **环境门测试默认不跑**：`test/harness-spec-cli.test.mjs`（`facet spec` 真 PG CLI smoke）需要 `TIDE_ALLOW_PG_IN_TESTS=1` + 共享 PG；`scripts/test-rbac-*.mjs` 等多是 `--story/--scenario` 探针，常规 `npm run test:unit` 跳过。结果是 **RBAC / PG 存储等安全、数据面缺少每次提交的确定性单测**，只在故事证据探针里被按需执行。
3. **内容耦合测试**：把文档长度/token 估算、文案全文硬编码进断言的测试，会随文档正常更新而红（`capability-commands.test.mjs` 就是实例）。应断言「由输入推导的性质」（例如 cost = f(SKILL.md) 且选择结果满足预算），不锁具体数字。
4. **前端测试几乎只有纯函数**：新建的 web 测试车道目前覆盖 `web/src/lib` 纯函数与少量组件渲染模型；`WorkspacePanel / AcpChatView / TopicPanel / FlowBoardPage` 这类 1000–3900 行组件没有模型层测试。直接写 DOM 快照收益低，先抽 reducer/selector/model 并测状态迁移。

## 4. 迭代批次建议（按优先级）

### P0：安全、持久化、调度核心（下一批先做；候选已按人工复核筛选）

> 以下先列为「启发式候选」，开工前仍需 `grep`/读测试确认不是间接覆盖；确认后先写会红的测试再补实现。

- `facet/cli/spec-commands.mjs`（1030 行）：实际只被 `TIDE_ALLOW_PG_IN_TESTS=1` 门控的 PG smoke 间接调用；把参数解析、`--json`/错误码/缺参路径拆成离线单测，进入每次提交的 unit 车道。
- `facet/cli/collab-metrics-commands.mjs`（524 行）：核心 `lib/collab-metrics.js` 已有测试，但 CLI 输出契约/参数解析无单测；补离线表驱动用例。
- `lib/human-brief-store.js`（250 行）、`lib/video-generation/media.js`（241 行）：存储校验/路径与媒体参数边界。
- `server/archive/cli.mjs`（346 行）、`server/archive/kf/cli.mjs`（252 行）：命令行失败路径/输出格式（先确认现有 `test/archive-*` 是否只测库不测 CLI）。
- `scripts/test-rbac-*.mjs` 等 PG 门控探针改造：拆出无 PG 的纯裁决/路由表单测进 unit lane，PG 集成留在显式环境门。
- 生成物一致性：`lib/rbac-host-routes.js` 是 `scripts/rbac-host-wire-gen.mjs` 自动生成的表，不手写单测；补「重新生成结果与仓库一致」的漂移检查（已有 `test/rbac-host-inventory.test.mjs` 可复用扫描器）。

### P1：用户主路径与 API 契约

- `packages/core/src/api/extensions-api.ts`（1029 行）、`packages/core/src/api/resources-api.ts`（572 行）：请求校验、错误码、租户/权限字段。
- `facet/web/src` 大组件：先抽 `WorkspacePanel`、`AcpChatView`、`InfraView`、`PackWorkbenchView` 的纯状态模型测（加载/空态/错误/权限/并发刷新）；UI 行为交 Playwright 快车道。
- 壹座 Web：`TopicPanel`、`FlowBoardPage`、`TasksPage`、`BotsPage` 的 store/model/reducer 测试；已有 `web/src/lib` 纯函数车道继续扩。

### P2：共享包与 Packs

- `packages/core/src/api/extensions-api.ts`（1029 行）等 API 客户端类型面：补请求/响应契约与错误路径测试（先用现有 mock fetch 风格确认可行性）。
- `facet-components`：将 `test/logic` 的 11 个文件接进每次提交的 unit 车道（补 `tsx` 依赖或改为 Node 原生可解析的 `.ts` 扩展名导入），`test/dom` 走 vitest 保留 package CI。这是当前最大的「测试存在但每次提交不跑」残留。
- Packs 运行时代码（7 个模块）：人工复核确认 `workbench-page.mjs` 已有 `test/bench-workbench-page.test.mjs`、`mcp-local` 有 pack-local 测试，说明启发式命中的 2 个其实是命名假阳性；**Packs 的真实债主要在纯资产 pack 的清单/技能校验与 pack-local 测试模板缺失**，优先补有运行时插件代码的 pack 的入口/错误路径，而非给纯 Markdown 资产硬写单测。

### P3：大 UI 与低风险脚本

- 不追求逐文件覆盖；按真实 bug/回归热点补 Playwright 行为用例。自动化审计继续按 `--top` 输出候选，但不作为“必须清零”的 KPI。

## 5. 本轮已落地改动与验证

| 改动 | 文件 | 验证 |
| --- | --- | --- |
| 将 14 个 web 测试接入 unit 车道 | `scripts/unit-shard.mjs` | `node --test web/src/lib/*.test.ts web/src/components/...`：186 条断言通过；`test-unit-shard-coverage` 通过 |
| 将 6 个 packages 测试接入 unit 车道 | `scripts/unit-shard.mjs` | 117 条断言通过 |
| coverage gate 扫描 `.test.ts/.tsx`、取消 `web/` 豁免 | `scripts/test-unit-shard-coverage.mjs` | 8/8 通过；孤儿未归属=0 |
| 修复 token 成本硬编码脆弱断言 | `facet/cli/capability-commands.test.mjs` | 14/14 通过 |
| Tide 失败分类补 ACP initialize/history-only，历史误分类自动升级 | `lib/facet-sprint.js`、`test/facet-sprint.test.mjs` | 33/33 通过 |
| 新增可复跑测试债审计 | `scripts/audit-test-debt.mjs`、`scripts/test-audit-test-debt.mjs` | 自测 2/2 通过；本报告基线由它生成 |
| Sprint 01 直接处理：补 P0 CLI/存储/媒体测试 | `test/human-brief-store.test.mjs`、`test/archive-cli.test.mjs`、`test/archive-kf-cli.test.mjs`、`test/video-generation-media.test.mjs`、`facet/cli/spec-commands.test.mjs`、`facet/cli/collab-metrics-commands.test.mjs` | 6 个文件 27 条测试全部通过；biome 通过；`test-unit-shard-coverage` 8/8 |
| Sprint 01 直接处理：修复宿主 RBAC 生成物漂移 | 重新生成 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`（987 actions / 479 writes / 508 reads） | `node scripts/rbac-host-wire-gen.mjs --check` 通过；`test/rbac-host-wire.test.mjs` 4/4 通过 |

## 6. 下一步入口

- 复跑审计：`node scripts/audit-test-debt.mjs --json > /tmp/test-debt.json`
- 定批次后：给对应模块先写会红的测试 → 再修/补实现 → 用 `node --test --experimental-test-coverage --test-coverage-include='<目标路径>' <测试文件>` 记录覆盖与用例结果。