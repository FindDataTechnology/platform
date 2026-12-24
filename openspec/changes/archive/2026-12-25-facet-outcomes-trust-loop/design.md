# Design: facet-outcomes-trust-loop

## 1. 产出新鲜度校验（路由层探测 + 纯函数分类）

- `lib/conversation-outcomes.js` 导出 `annotateOutcomeFreshness(projection, probe, checkedAt)`：
  - 仅对有 `path` 的 outcome 标注；`probe(relPath)` 返回 `{ exists: boolean, mtimeMs?: number | null, text?: string | null }`。
  - 文件不存在 → `freshness = { state: "missing", checkedAt }`。
  - 文件存在且最新 occurrence 的 `diff` 非空且未 `truncated`、probe 返回文本 → 比较 `text === diff.newText`：相等 `ok`，不等 `modified`（`reason: "文件内容与最近记录不一致"`）。
  - 无可用文本/无完整 diff 时：`mtimeMs > Date.parse(latest.at) + 2000` → `modified`（`reason: "文件在最近记录之后被修改"`），否则 `ok`。
  - 无 `path` 的 outcome 不写 `freshness`，不伪造状态。
- `facet/acp-chat.js`：`probeOutcomeFile(cwd, relPath)` 使用 `normalizeWorkspaceRelPath` + `resolveInsideWorkspace`，`fs.statSync` 判断文件，≤1MB 且 UTF-8 可解码时返回文本；`GET /api/acp-chat/outcomes` 返回前统一 `annotateOutcomeFreshness`。再次请求即“重新核对”。

## 2. 成本/时间到产出与持续工作成本合计

- occurrence 新增可选字段 `turnDurationMs`、`turnTokens`（来自所在 turn 的 `durationMs` 与 `usage`；无值不写）。
- outcome `cost` 扩展为：
  ```ts
  { durationMs: number | null; toolCalls: number; turnCount: number; turnDurationMs: number | null; tokens: { input: number | null; output: number | null; total: number | null } }
  ```
  - `durationMs` 仍为 occurrence 工具耗时之和（无值则 null）；`toolCalls = occurrences.length`。
  - `turnCount`/`turnDurationMs`/`tokens` 按 occurrence 的 `sessionId + turnId` 去重后汇总，语义是“产出所在回合”，UI 必须标注“所在回合”，不宣称为独占分摊。
- `resource` 新增 `costs: { amount: number; currency: string }[]`：
  - 单会话：有 cost 则 `[cost]`，否则 `[]`。
  - workspace：按币种累加所有会话 cost；`costs.length === 1` 时 `resource.cost = costs[0]`，`>1` 时 `resource.cost = null`（混币种），`0` 时 `null`。

## 3. 上下文包与双去向

- `buildOutcomeContinuePrompt(outcome)` 升级：
  - 规则/规则变更：附最新 `diff.newText` 摘录（最多 600 字符，超出 `…（已截断）`），保留“需人工确认后才能生效”声明。
  - 验证：命令 + 上次结果 + `output` 摘录（最多 500 字符，标注截断）。
  - 记忆：`memoryContent` 摘录上限 1200 字符（原 300）；保留截断提示。
  - 历史：`历史 N 次出现` + 最近来源会话/turnId；若 `occurrences.length > 1`，补充最近两次会话标题。
- `WorkspacePanelProps.onContinueOutcome?: (prompt: string, target?: "new" | "current") => void`：
  - 卡片「继续工作」`acp-outcome-continue` 传 `target="new"`；`sessionId` 非空时显示「发给当前会话」`acp-outcome-continue-current` 传 `target="current"`。
  - `AcpChatView.handleContinueOutcome`：`current` 且存在活动会话时直接把提示词追加到 `draftRef`/当前会话草稿（`applyDraft(existing ? existing+"\n\n"+prompt : prompt)`），不切换会话；否则沿用 `clearToDraft()` + 追加到 `__new__` 草稿；都不自动发送、不创建会话。

## 4. 待处理收件箱、新变化与来源回合回链

- 待处理类型：`rule_pending`（rule/rule_change 且 status=pending_confirmation）、`verification_failed`（verification 且 status=failed）、`missing_file`（freshness.state=missing）、`modified_file`（freshness.state=modified）。同一产出可落入多类。
- `WorkspacePanel` 顶部 `acp-outcomes-inbox` 显示计数 chips（`acp-outcomes-todo-<type>`），点击切换 `outcomeTodoFilter` 只显示该类；与搜索、类型筛选可叠加；无命中显示 `acp-outcomes-todo-empty` 与清除按钮；切换 cwd/scope/session 时重置。
- 新变化基线：localStorage `facet.acpOutcomes.lastSeen.v1` 存 `{ [scopeKey]: generatedAt }`，scopeKey 为 `session:<id>` 或 `workspace:<cwd>`。
  - 读取某 key 首次数据时记录旧基线到 state（保持到离开当前视图/刷新页面），随后写入本次 `generatedAt` 作为下次基线；
  - `latestAt > baseline` 的 outcome 卡片显示 `新变化`（`acp-outcome-new`）；顶部显示 `自上次查看以来 N 项有更新`（`acp-outcomes-changes`）；首次查看无基线不标新。
- 来源回链：occurrence 行增加 `acp-outcome-open-source` 按钮，调用 `onOpenOutcomeSource(sessionId, turnId)`。
  - `AcpChatView`：如来源不是当前会话则先 `openSession(sessionId)`，再设置 `pendingTurnJump`；effect 在 `activeId`/`activeTurns` 更新后查找 `[data-turn-id="<turnId>"]`，`scrollIntoView({ block: "center" })` 并高亮该 `TurnView`（`data-highlighted="true"`，约 2.4s 后清除）。

## 5. 规则审阅备注与审阅记录导出

- 规则弹层底部新增备注输入 `acp-outcome-review-note`；`submitRuleReview` 在 viewer 场景附带 `note`（最多 500 字符）；审阅记录展示 actor/time/note。
- `OUTCOME_STATUS_META.confirmed.label` 与 `OUTCOME_STATUS_LABELS.confirmed` 改为 `已确认（待发布）`，规则状态文案明确“尚未发布或生效”；所有导出带声明“仅人工审阅、不代表已发布或已生效”。
- `lib/acp-chat-client.ts` 新增 `buildRuleReviewLedger(outcomes, meta)`：按待确认 / 已确认（待发布，未生效）/ 已驳回分组，列出路径、最近变更、审阅人/时间/备注、来源 occurrence；workspace 范围即跨会话待审列表。
- 工具栏 `acp-outcomes-copy-rule-reviews` 复制审阅记录（复用剪贴板失败回退），1.8s 显示已复制；`acp-outcomes-copy-digest` 的规则状态也使用新阶段标签。

## 6. 验证计划

- 单测：`lib/conversation-outcomes.test.js` 覆盖 freshness 三态、occurrence turn 字段/outcome cost 聚合、workspace costs 同币种合计与混币种；`facet/web/src/lib/acp-chat-client.test.mjs` 覆盖上下文包（diff/输出/记忆截断/历史/规则声明）、`buildRuleReviewLedger`、新状态文案；`facet/acp-chat.test.mjs` 覆盖 outcomes 路由 freshness/missing/modified 与审阅备注持久化。
- 本地 3220 Playwright `test-acp-stage8.mjs`：种子含正常/缺失/外部修改文件、规则/验证/记忆、多会话不同币种成本与上次查看基线；验证收件箱筛选、重新核对、新变化标记、成本时间展示、上下文包、双去向、打开原回合高亮、审阅备注持久化与审阅记录导出；截图。
- 回归 `test-acp-stage5/6/7.mjs`；biome、`npm --prefix facet/web run build`。