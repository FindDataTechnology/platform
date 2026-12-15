---
stories: [us-facet-acp-conversation]
---

## Stories

- us-facet-acp-conversation

# Proposal: facet-acp-conversation-surface

## Why（用户 2026-12-15 goal + 形态澄清）

用户原话：「facet 的 acp 对话渲染我希望你参考orca和hermes，而不是照搬zed，我是
说要有acp的能力，但是orca其实也有acp的能力，他可能和我们的目标更像」。

现状：
- facet 已有对话面（`facet/web/src/ConversationTranscript.tsx`，走 chat-kit 组件，
  接 C3 hosted 端点或 C2 本地网关）——但形态是纯文本轮次，没有思考/工具轨迹渲染；
- facet chat CLI 支持 ACP harness（claude/codex/doubao 等 catalog agent），会话
  以 JSONL 存储（`~/.facet/chat/dsh/sessions/<cwd>/<sid>/session.v4.jsonl`，事件
  类型 session/turn/step/assistant-attempt/…）——数据面已足够富，**缺的是渲染面**；
- 本机 hermes（v0.21.4）已装，其 TUI（`~/.hermes/hermes-agent/ui-tui`）是形态
  参照：React+Ink，工具调用渲染为可折叠轨迹（ToolTrail：名称/参数/状态/耗时/
  子代理树/热力条），思考与正文分区，流式 markdown；Orca 同为 agent 运行时形态。
  Zed 是编辑器形态——**借鉴其渲染品质感，但 IA 按 Orca/Hermes 的 agent 运行时**。

## What Changes

1. 对话面渲染升级（facet/web 的 ConversationTranscript 或新视图）：
   - 流式 markdown 渲染（增量更新，非整段刷新）；
   - 工具调用轨迹组件：可折叠（名称/参数摘要/结果状态/耗时），嵌套子任务树；
   - 思考内容分区（默认折叠，可展开）；
   - 会话切换器：按 cwd 分组，恢复完整轮次历史。
2. 数据面：会话事件直接由 facet 自己的会话存储提供（ACP JSONL 已富）；如需
   远程面走现有 C2/C3 通道，不新增协议。
3. ACP 会话发起：对话面可选任意 catalog agent（复用 `facet chat` 的 harness
   解析），会话生命周期归 facet 自身（session 目录与 CLI 同源）。

## 判据

见蓝图 us-facet-acp-conversation A1/A2/A3。

## Out of Scope

- 不做代码编辑器（那是 Zed 的形态，不是我们的目标）；
- 不改 ACP 协议与 agent catalog 机制；
- 不做多用户托管（本 change 面向单机 local 模式；hosted 面沿用现有 posture 规则）。
