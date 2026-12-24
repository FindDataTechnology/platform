---
stories:
  - us-outcomes-first-class
  - us-outcomes-continuous-timeline
  - us-outcomes-cost-visible
  - us-outcomes-rules-memory-boundary
lane: deep
---

# Proposal: facet-conversation-outcomes — 产出物优先的对话工作台（P0 投影 + #/chat 产出视图）

## Stories

- `us-outcomes-first-class`
- `us-outcomes-continuous-timeline`
- `us-outcomes-cost-visible`
- `us-outcomes-rules-memory-boundary`

## Why（2026-12-25 用户原话 + 现状核实）

用户 2026-12-25 提出：「以后人们不需要理解文件夹和 git 的版本概念，不用专注于海量文件或者文件管理，而应该专注对话中对未来和持续工作有高价值的产出物，包括但不限于文档产出、dashboard 产出、规则产出、规则变更、验证产出、记忆产出、消耗资源、消耗时间等信息」，并在落地提案后回复「我同意」。

现状（本仓复核）：

| 现状 | 证据 |
|---|---|
| 工作区面板默认是文件树，文件/Git/终端是唯一入口 | `facet/web/src/WorkspacePanel.tsx` 默认 `tab = "files"`，`acp-workspace-tab-files/git/terminal` 三个 tab |
| 工具轨迹、验证、记忆、用量各散一处 | `facet/acp-chat.js` 的 `publicTurn` 暴露 blocks/usage/durationMs，但没有统一产出物读面；`#/chat` 只把它们画在对话流里 |
| 用户不知道一次对话留下什么 | 不知道改了哪些文档/看板/规则、哪次验证通过、写入了什么记忆、花了多少时间与 token，只能翻文件树、Git 历史和消息 |
| 没有跨会话的持续工作视图 | `listRecords()` 可按 cwd 找到会话，但没有任何聚合投影把同一产出的多次修改连成时间线 |

## What Changes

1. **纯函数投影模块 `lib/conversation-outcomes.js`**：从 ACP 会话记录（turns/blocks/usage/durationMs）派生统一产出物模型：
   - 类型：`document` / `dashboard` / `rule` / `rule_change` / `verification` / `memory` / `code` / `asset`
   - 产出物按 `artifactKey` 合并多次 occurrence，带来源（sessionId/turnId/at/userText/toolName）、变更摘要、证据、状态
   - 规则与规则变更固定 `pending_confirmation`，记忆固定 `recorded`；验证按工具状态与结果给 `verified` / `failed` / `recorded`
   - 资源聚合：回合数、工具调用数、耗时、input/output/total token（缺失一律 `null`，不伪零）
2. **API `GET /api/acp-chat/outcomes`**（`facet/acp-chat.js`）：
   - `?sessionId=<id>` → 单会话产出物（「本次对话」）
   - `?cwd=<path>` → 同工作目录最近会话聚合（「持续工作」，默认最近 20 条会话）
   - 404 `NO_SESSION` / 400 `CWD_NOT_FOUND` 与既有路由一致
3. **`#/chat` 工作区面板产出视图**（`WorkspacePanel.tsx` + `acp-chat-client.ts` + `AcpChatView.tsx`）：
   - 默认 tab 改为「产出」；顶部「本次对话 / 持续工作」范围切换
   - 顶部资源摘要（回合、耗时、token、工具调用；无数据显示“未记录”）
   - 产出物卡片按类型分组，展示最新变更、状态徽标、来源回合、出现次数与时间线、证据/diff 摘要
   - 文件 / Git / 终端保留在「底层」分组，功能与既有 testid 不变
   - 传入 `sessionId` 与刷新 key（回合结束/切换会话自动刷新产出物）
4. **收口**：`docs/fix-log.md` 记录、本地 3220 Playwright 实测与截图、单测/biome/build 全绿后提交推送 `gitee/main`。

## 判据（用户可见面实测）

- 本地 `http://127.0.0.1:3220/#/chat` 打开带真实工具轨迹的会话：默认显示「产出」而非文件树；文档/看板/规则变更/验证/记忆卡片可见；规则变更显示「待确认」，资源摘要显示真实耗时/token/工具调用。
- 切「持续工作」可看到同一 cwd 跨会话的同一产出物合并时间线；切回「本次对话」只剩当前会话。
- 底层入口可打开文件树、Git（变更+历史）、终端（清屏/PTY）且不回归。
- 纯文本会话显示空态，不伪造卡片；未记录 usage/duration 显示“未记录”。
- 单测 `node --test lib/conversation-outcomes.test.js`、`node --test facet/acp-chat.test.mjs` 全绿；`biome check` 0 错；`facet/web build` 成功。

## 本轮不做

- 不做产出物审批/发布/生效流（规则生效仍由 RBAC/发布面承接）
- 不替换 fd-memory 或新增长期记忆存储服务
- 不做计费结算；只读已落盘的 usage/duration
- 不做跨项目全局知识库
