# Design: facet-outcomes-consume-loop

## 1. 仍保持投影是只读派生层，规则确认单独记台账

- 会话记录（`<dataRoot>/acp-chat/<id>.json`）仍是产出物的唯一事实来源；`lib/conversation-outcomes.js` 仍是纯函数，不写任何文件。
- 人工对规则产出的确认/驳回属于“审阅决定”，不能改写会话里的工具记录，因此单独存放在 `<dataRoot>/acp-chat/rule-reviews.json`：
  ```json
  {
    "<occurrenceId>": {
      "occurrenceId": "...",
      "decision": "confirm",
      "actor": "user@example.com",
      "at": "2026-12-25T...",
      "sessionId": "acp-a",
      "turnId": "turn-2",
      "toolId": "rule-1",
      "artifactKey": "constraints/outcomes-first.md",
      "path": "constraints/outcomes-first.md"
    }
  }
  ```
- 投影支持 `projectSessionOutcomes(record, { ruleReviews })` 与 `projectWorkspaceOutcomes(records, { cwd, limit, ruleReviews })`；仅当**最新 occurrence** 有 review 时状态变为 `confirmed` / `rejected` 并附 `outcome.review`。
- 同一规则路径后续又发生新改动时，最新 occurrence 变化且没有 review，状态自然回到 `pending_confirmation`，不沿用旧确认。

## 2. 规则确认 API

`POST /api/acp-chat/outcomes/rule-review`

请求：`{ sessionId, occurrenceId, decision: "confirm" | "reject" | "reset", note? }`

- `sessionId` 不存在 → 404 `NO_SESSION`
- `occurrenceId` 不在该会话投影中 → 404 `OCCURRENCE_NOT_FOUND`
- occurrence 类型不是 `rule` / `rule_change` → 400 `NOT_RULE_OCCURRENCE`
- `decision` 非法 → 400 `DECISION_INVALID`
- `confirm` / `reject` 写台账并返回 `{ occurrenceId, status, review }`；`reset` 删除记录并返回 `pending_confirmation`
- 语义边界：`confirmed` 文案为「已确认」，提示“已记录人工确认，规则生效/发布仍由既有流程承接”；绝不展示“已自动生效”。

## 3. 投影新增字段

- 文件类 occurrence 带 `diff?: { path, oldText, newText, truncated? }`（仅当原 block 有 diff 内容；old/new 各限 12000 字符，超出标记 `truncated: true`）
- 规则 outcome 最新 occurrence 带 `review?: { decision, actor, at, note? }`；`status` 扩展 `confirmed | rejected`
- 验证 occurrence 带 `output?: string`（`resultFull` 截取 4000 字符）、`outputTruncated?: boolean` 与 `resultSummary`
- 这些字段全部由现有会话记录派生；旧记录缺少字段时保持 `undefined`，不伪造内容。

## 4. 前端降噪与消费

- `OUTCOME_PRIMARY_KINDS = [document, dashboard, rule, rule_change, verification, memory]`；`OUTCOME_DETAIL_KINDS = [code, asset]`。
- 「全部」筛选只统计并展示主区类型；主区末尾提供默认折叠的「实现细节（N）」控制条（`acp-outcome-details-toggle`），展开后显示 `code` / `asset` 分组。筛选 chip 仍提供「代码」「资产」直接查看。
- 仅有 `code`/`asset` 时显示提示“本对话没有文档/规则/验证等高价值产出，只有实现细节（N）”，并可展开实现细节，不显示“还没有结构化产出”的空态。
- 面板内消费弹层（`acp-outcome-viewer`）：
  - document：`readAcpWorkspaceFile(cwd, path)` → `StreamingMarkdown` 渲染；文件缺失/过大/非文本显示错误
  - dashboard：同一读取接口；HTML 走 `<iframe sandbox="allow-scripts" srcDoc=...>`（无 same-origin、无 top-navigation），JSON 尝试格式化后 `<pre>` 展示，其它文本原样 `<pre>`
  - rule：优先用 `outcome.occurrences[0].diff` 经 `buildDiffRows` 逐行展示；无 diff 时读取当前规则文件并显示“当前文件内容”
- 验证重跑（`acp-outcome-runner`）：复用 `POST /api/acp-chat/workspace/exec` SSE（`streamAcpExec` / `cancelAcpExec`），展示上次记录命令/证据与实时输出、退出码、耗时；关闭弹层时取消运行中的进程。
- 保留所有 Stage1-5 testid 与底层文件/Git/终端功能。

## 5. 验证计划

- 单测：`lib/conversation-outcomes.test.js` 覆盖 review 状态、新改动回退待确认、diff 截断、验证输出；`facet/acp-chat.test.mjs` 覆盖 rule-review 正常/异常与持久化。
- 构建检查：biome、`npm --prefix facet/web run build`。
- 本地 3220 Playwright `test-acp-stage6.mjs`：种子会话带 3 个文档+看板+规则+验证+多个代码/资产；验证默认只露出主区卡片与折叠实现细节、规则确认后刷新仍在与驳回/重开、文档预览、看板预览、验证重跑实时输出；截图。
