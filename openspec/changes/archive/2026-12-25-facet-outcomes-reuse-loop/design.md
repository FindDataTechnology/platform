# Design: facet-outcomes-reuse-loop

## 1. 记忆正文派生（只读投影，不新增存储）

- `lib/conversation-outcomes.js` 新增 `extractMemoryContent({ rawInputText, argsSummary, resultSummary, diff })`：
  - 有 diff 且 `newText` 非空：取 `newText`（当前记忆文件内容）
  - 否则解析 `rawInputText` JSON，递归查找 `content` / `text` / `memory` / `note` / `value` / `fact` / `preference` / `body` 字段（深度 ≤ 3，字符串或字符串数组）
  - JSON 无命中且 rawInput 为纯文本（非文件路径形态）时取 rawInput；再回退 argsSummary/resultSummary 的纯文本描述
  - 统一 `clampMultiline(text, 4000)`，超出标记 `memoryContentTruncated: true`
- occurrence 与 outcome 新增可选字段 `memoryContent?: string`、`memoryContentTruncated?: boolean`；只对 `memory` 产出派生，其它类型不写入。
- workspace 合并时使用最新 occurrence 的 `memoryContent`（与 diff/review 同口径，旧值删除）。

## 2. 记忆查看弹层

- `OutcomeViewerKind` 扩展 `"memory"`；`openOutcomeViewer("memory", outcome)`：
  - 有 `outcome.path`：走 `readAcpWorkspaceFile(cwd, path)` 读当前文件；错误信息沿用文档预览（不存在/非文本/过大）
  - 无 `path`：直接使用 `outcome.memoryContent`（带截断提示），不读文件
  - 两者都没有：明确提示“没有可显示的记忆内容”
- 记忆弹层正文用 `StreamingMarkdown` 渲染（`data-testid="acp-outcome-memory-preview"`）；卡片按钮 `data-testid="acp-outcome-preview-memory"`。

## 3. 从产出物继续工作

- `WorkspacePanel` 新增可选回调 `onContinueOutcome?: (prompt: string) => void`；每张卡片底部操作栏在回调存在时显示「继续工作」（`data-testid="acp-outcome-continue"`）。
- `lib/acp-chat-client.ts` 导出纯函数 `buildOutcomeContinuePrompt(outcome: AcpOutcome): string`：
  - 基本行：产出类型/标题、路径、当前状态、最近变更、来源（最新 occurrence 的会话标题 + turnId）
  - 规则类追加：`规则变更需人工确认后才能生效，不要假设已经生效或直接改写规则文件。`
  - 验证类追加：命令与上次结果摘要
  - 记忆类追加：记忆正文摘录（截断）
  - 末尾带 `我要继续做的下一步：` 供用户编辑
- `AcpChatView` 传入 `handleContinueOutcome(prompt)`：
  - 若当前处于已有会话：调用现有 `clearToDraft()`（会先把当前会话草稿与附件存入草稿表，再切到 `__new__` 草稿）
  - 若 `__new__` 已有未发送草稿则追加 `\n\n` + 提示词，不覆盖已有草稿
  - 通过 `applyDraft(next)` 写入 `draftRef`、`draftsByKeyRef.__new__` 与 localStorage，并聚焦输入框；不自动发送、不创建会话

## 4. 产出简报（复制 Markdown）

- `lib/acp-chat-client.ts` 导出纯函数 `buildOutcomesDigest(data: AcpOutcomesResponse): string`：
  ```
  # 对话产出简报（本次对话 / 持续工作）
  生成时间：YYYY-MM-DD HH:mm
  工作目录：...
  资源：N 会话 · N 回合 · N 次工具调用 · 耗时 ... · Token ... · 成本 ...
  
  ## 高价值产出（N）
  ### 文档（N）
  - [已产出] 标题 · 路径
    最近：摘要
    来源：会话标题（turnId） · 时间 · N 次出现
  ...
  ## 实现细节（N）
  - 代码 N 项、资产 N 项（默认折叠）
  ```
- 资源缺失项写 `未记录`；规则状态用「待确认/已确认/已驳回」并附一句“规则确认仅记人工审阅，不代替发布/生效流程”，绝不写“已生效”。
- `WorkspacePanel` 工具栏按钮 `acp-outcomes-copy-digest`：调用 `navigator.clipboard.writeText`（失败回退临时 textarea + execCommand），成功后 1.8s 内显示「已复制」。

## 5. 搜索与归属

- 搜索框 `acp-outcomes-search` 在产出非空时显示；关键词小写匹配 `title/path/summary/kind label` 与所有 occurrence 的 `sessionTitle/userText/changeSummary/evidence/command`。
- 过滤同时作用于主区与实现细节；kind 计数基于搜索结果重算；无匹配显示 `acp-outcomes-search-empty` 与「清除搜索」按钮 `acp-outcomes-search-clear`；切换范围或会话时清空关键词。
- 卡片底部在去重会话数 > 1 时显示 `· N 个会话`（`data-testid="acp-outcome-session-count"`）。

## 6. 验证计划

- 单测：`lib/conversation-outcomes.test.js` 覆盖文件记忆正文、工具记忆正文、截断、workspace 最新记忆口径；`facet/web/src/lib/acp-chat-client.test.mjs` 覆盖 `buildOutcomeContinuePrompt` 与 `buildOutcomesDigest`（范围、资源缺失、规则状态、细节数量）；`facet/acp-chat.test.mjs` 回归。
- 构建检查：biome、`npm --prefix facet/web run build`。
- 本地 3220 Playwright `test-acp-stage7.mjs`：种子会话含文件记忆、工具记忆、文档、规则、验证；验证记忆查看（文件与正文）、搜索与清除、复制简报（剪贴板内容）、继续工作（新对话草稿预填且不自动发送、原草稿保留、刷新仍在）、持续工作会话归属；截图。
- 回归 `test-acp-stage5.mjs`、`test-acp-stage6.mjs`。
