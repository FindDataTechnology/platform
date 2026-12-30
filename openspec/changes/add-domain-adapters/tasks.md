# Tasks

## 1. 主题桥（先做，后面都依赖它）

- [x] 1.1 `theme-bridge/index.ts`：`echartsTheme(mode)` / `xyflowTheme(mode)` / `shikiTheme(mode)` / `xtermTheme(mode)`，
      输入只读 `facet-tokens` 的 CSS 变量
      （落地为 `src/theme-bridge/index.mjs` + `index.d.mts`；四主题全部只吃 `resolveTokens` 结果）
- [x] 1.2 亮/暗两套快照测试（图表配色、画布节点、代码高亮、终端），切模式后无上游默认色残留
      （`test/theme-bridge.test.mjs`：echarts/shiki 亮暗差、xyflow 节点边框与背景、xterm cursor 取 token）
- [x] 1.3 主题闸门：扫业务代码里的上游主题字段名，报 `THEME_HARDCODED`
      （`scripts/check-theme-hardcoding.mjs`，root `check:theme` + CI「Component supply + surface budgets」步骤；
      574 文件零命中；原 WorkspaceTerminal 的 18 个硬编码色已随终端迁入适配器消除）

## 2. 图表适配器

- [x] 2.1 `src/chart/register.ts`：只注册 Line/Bar/Pie/Scatter/Heatmap + Grid/Tooltip/Legend/Title/Dataset/
      Transform + LabelLayout + CanvasRenderer（落地在 `src/adapters/echarts/register.ts` + `register-heatmap.ts`）
- [x] 2.2 `src/chart/index.tsx`：`<Chart>`（自有 props + 三态 + `onPointClick`）与 `<Sparkline>`
- [x] 2.3 懒加载：`import()` 图表 chunk，占位骨架复用 `ui-states` loading
- [x] 2.4 `MISSING_CHART_REGISTRATION` 失败态（带图型名与已注册清单）
- [x] 2.5 替换 `dashboard-grid/sparkline.ts` 的四处调用（几何由 `sparklinePath` 单测覆盖）
      — 几何唯一实现在 `src/adapters/echarts/options.mjs`（`sparklinePoints/Path/AreaPath/Direction`），
      `dashboard-grid/sparkline.ts` 仅 re-export，`dashboard-grid/index.tsx` 改渲染 adapter `<Sparkline>`；
      `dashboard.test.ts` 13/13、`chart-adapter.test.mjs` 7/7 通过。
- [x] 2.6 `scripts/check-chart-bundle.mjs`：断言无整包入口、图表 chunk 独立、体积上限

## 3. 图形与编辑器

- [x] 3.1 `src/graph/`：`GraphCanvas`（`@xyflow/react` 懒加载 + `xyflowTheme`）
      — `src/adapters/graph/index.tsx`：动态 `import("@xyflow/react")`、三态、`GRAPH_RUNTIME_UNAVAILABLE`、
      `--fc-*`→`xyflowTheme`→`--xy-*` 变量；壹座 `KnowledgeGraphView` 已迁入。FleetCanvas 因自定义节点/边需要
      `Handle/BaseEdge/applyNodeChanges` 等原语，仍留在自身懒加载块直连（登记表已注明）。
- [x] 3.2 `src/editor/`：`CodeEditor`（CodeMirror 6，按语言注册，懒加载）
      — `src/adapters/editor/{index.tsx,languages.ts}`：state/view/commands 动态 import，18 种语言各自动态 import；
      `facet/web/src/WorkspaceCodeEditor.tsx` 已改为薄壳并保留 `acp-file-editor` 测试钩子；无 CodeMirror 时退化 textarea。
- [x] 3.3 两者写入登记表（L3），许可证 MIT，实测体积
      — graph / terminal / editor 均登记 L3 + MIT + 实测 gzip；`editor-codemirror` 88.57KB（state+view+commands+language 核心），
      16 个 `@codemirror/*` 配套包逐包登记与实测；`scripts/link-adapter-peers.mjs` 已链接全部 peer；
      `FleetCanvas` 改从 `adapters/graph/primitives` 取 React Flow 原语（懒加载块内）。

## 4. AI 面

- [x] 4.1 `docs/tide/decisions/ai-surface.md`：能力矩阵（chat-kit / fd-conversation-kit / assistant-ui ×
      流式 / tool call / reasoning / approval / 附件 / 主题 / 许可证 / gzip）+ 主选 + 备选 + 退役路径
- [x] 4.2 `src/chat/`：`<ChatSurface>` wrapper（只包主选，页面不直接 import 上游）
      — wrapper 已建（`src/chat/surface.tsx` 经 `@finddatatechnology/facet-components/chat` 导出）；另新增
      `src/chat/primitives.ts` + `src/chat/styles.css`，壹座与 FACET 共 8 个宿主文件（AssistantTurnKit/assistant-turn-adapter/
      MessageBubble/ChatHeaderKit/chat-header-adapter/main/AcpChatView/ConversationTranscript）改从
      `@finddatatechnology/facet-components/chat/primitives` 与 `/chat/styles.css` 导入，不再直接依赖上游包。
- [x] 4.3 tool call 成组折叠 + approval 卡（确认/拒绝回调）+ 主题随 tokens 的单测
      — `test/dom/adapters-surface.test.tsx`：分组折叠/error 优先/单调用不成组/approval 同 tick 双击只生效一次并锁卡/
      deny 回调/error alert/空态/卡片样式只含 `--fc-*` 变量不出现色值；另有 `test/chat-surface.test.mjs` 纯逻辑单测。
- [x] 4.4 `scripts/check-ai-surface-decision.mjs`：决策文件存在且只有一个主选
- 补充（markdown 面）：`src/adapters/markdown/index.tsx` 落地（不预装插件、不启用 rehype-raw），
  `web/src/components/chat-kit/Markdown.tsx` 与 `knowledge/KnowledgeWorkspace.tsx` 已改走适配器；`supply.json`
  `markdown-react-markdown` 的 wrapper 恢复为 `src/adapters/markdown`。

## 5. 验证（交付前必跑）

- [x] 5.1 `node scripts/check-chart-bundle.mjs` exit 0
- [x] 5.2 主题快照亮/暗全绿；主题闸门对既有代码零误报（`check-theme-hardcoding.mjs` 574 files, 0 hits）
- [x] 5.3 `node --test packages/facet-components/test/{chart-adapter,theme-bridge,chat-surface}.test.mjs` 全绿
      （另加 `test/domain-adapters.test.mjs` 7 条：图/终端/markdown/chat 适配器、宿主接线、登记表诚实性；
      `test/dom/adapters-surface.test.tsx` 7 条 DOM 测试，整套 vitest 44/44）
- [x] 5.4 `node scripts/check-surface-budget.mjs` 仍 exit 0（适配器未把预算顶穿：yizuo-web 397.0/420KB，facet-web 743.1/760KB）
- [x] 5.5 `openspec validate add-domain-adapters --strict` exit 0
