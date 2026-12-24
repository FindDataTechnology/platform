# Design: facet-conversation-outcomes

## 1. 投影是只读派生层，不新增第二套存储

- 输入：ACP 会话记录 `{ id, cwd, title, createdAt, updatedAt, turns, contextUsage }`；turn 含 `durationMs`、`usage`、`blocks`。
- 输出：`projectSessionOutcomes(record)` 与 `projectWorkspaceOutcomes(records)` 的纯函数结果；不写文件、不落库，随时可从会话记录重算。
- 这样历史会话无需迁移即可被读取，也不会出现“产出物记录与会话记录不一致”的第二真源。

## 2. 产出物模型

```json
{
  "id": "document:docs/plan.md",
  "kind": "document",
  "artifactKey": "docs/plan.md",
  "title": "docs/plan.md",
  "path": "docs/plan.md",
  "summary": "修改文档，+12 -3 行",
  "status": "produced",
  "latestAt": "2026-12-25T...",
  "firstAt": "2026-12-25T...",
  "occurrences": [
    {
      "id": "acp-1:turn-1:tool-1",
      "sessionId": "acp-1",
      "sessionTitle": "...",
      "turnId": "turn-1",
      "turnAt": "...",
      "userText": "把方案整理成文档",
      "toolName": "修改文件",
      "toolKind": "edit",
      "at": "...",
      "changeSummary": "修改文档，+12 -3 行",
      "evidence": "diff +12 -3 行",
      "status": "produced",
      "durationMs": 120
    }
  ],
  "cost": { "durationMs": 120, "toolCalls": 1 }
}
```

状态语义：
- `produced`：文档、看板、代码、资产类工具产出已落工作区（本版不自动判“已发布”）
- `verified` / `failed`：验证命令成功 / 失败
- `pending_confirmation`：规则或规则变更（写了文件不等于已生效）
- `recorded`：记忆写入或无法判定的验证记录

## 3. 分类启发式（先稳定覆盖常见路径，再由后续 change 扩展）

- 先看工具轨迹的 `diffs[].path`，再从 `rawInputText`（JSON 或文本）提取 `file_path/path/file/target` 等路径字段
- `dashboard`：路径含 `dashboards/`、`dashboard/`、`boards/`、`*.dashboard.*`，或工具名/入参含 dashboard/看板
- `memory`：路径含 `memory/`、`memories/`、`.facet/memory/`、`MEMORY.md`，或工具名/入参含 memory/remember/记忆/mem0
- `rule` / `rule_change`：路径位于 `rules/`、`constraints/`、`product-blueprints/`、`openspec/`、`.facet/rules/`、`.agents/skills/`；新建且无 oldText 为 `rule`，修改为 `rule_change`
- `verification`：工具名/入参/命令命中 test/verify/验证/校验/check/lint/validate/build/pytest/playwright 等语义，且为执行类工具
- `document`：路径扩展名 `.md/.mdx/.markdown/.txt/.rst/.adoc/.doc/.docx/.pdf` 或位于 `docs/`、`notes/`
- `code` / `asset`：其余代码扩展名 / 二进制资产扩展名；未知文件归 `code`
- 非以上信号的工具调用（如查看目录、读文件）忽略，避免把过程噪声当产出
- 同一产出物按 `artifactKey`（kind + path 或验证命令）合并，occurrences 时间倒序

## 4. API

`GET /api/acp-chat/outcomes?sessionId=<id>`
`GET /api/acp-chat/outcomes?cwd=<abs path>`

响应：
```json
{
  "scope": "session",
  "sessionId": "acp-1",
  "cwd": "/path/to/ws",
  "outcomes": [ /* ... */ ],
  "resource": {
    "turnCount": 2,
    "toolCallCount": 3,
    "durationMs": 1500,
    "tokens": { "input": 13, "output": 24, "total": 37 },
    "cost": null,
    "sessionCount": 1
  },
  "generatedAt": "2026-12-25T..."
}
```
- cwd 模式取最近 20 条同 cwd 会话聚合（按 updatedAt 倒序），每条 occurrence 带 sessionId/sessionTitle。
- 缺失字段保持 `null`：没有任何 usage 时 tokens 三个字段均 null；没有任何 duration 时 durationMs 为 null；toolCallCount 与 turnCount 可以是 0。
- 路由对当前 live session 优先使用内存 snapshot，避免刚结束的回合落盘延迟读不到。

## 5. 前端

- `WorkspacePanel` 新增 props：`sessionId: string | null`、`refreshKey?: string | number`；`WorkspaceTab` 增加 `"outcomes"` 并设为默认。
- 顶部 tab：产出 | 底层：文件 / Git / 终端；底层按钮保持既有 testid。
- 产出视图：
  - 范围切换：本次对话（sessionId 存在时）/ 持续工作（cwd）
  - 资源条：回合、耗时、token、工具调用；缺失显示“未记录”
  - 按类型分区：文档、看板、规则/规则变更、验证、记忆、代码/资产
  - 每张卡片：标题、状态徽标、最新变更摘要、来源会话/回合、出现次数时间线（可展开）、证据/变更明细
  - 空态：“还没有结构化产出” + 提示可切到底层查看文件/Git/终端
- 类型与 API 客户端加在 `acp-chat-client.ts`；`AcpChatView` 传 `sessionId={activeId}` 与 `refreshKey`。

## 6. 测试策略

- `lib/conversation-outcomes.test.js`（纯函数）：分类、合并、状态边界、资源合计与缺失 null、空会话。
- `facet/acp-chat.test.mjs`：在 workspace 测试或新增测试中 seed 一会话记录，验证 `/api/acp-chat/outcomes` sessionId/cwd 两种模式、错误码。
- Playwright `/tmp/facet-local-stack/test-acp-stage5.mjs`：本地 3220 打开 seeded session，验证默认产出 tab、分类卡片、状态边界、资源、范围切换、底层文件/Git/终端仍可用、空态、无 usage 显示未记录；截图。
