---
lane: deep
stories: [us-collab-context-pack, us-collab-memory-precipitation]
domain: facet
flow_template: tide-simple
---

# Proposal：ACP 记忆闭环——采集与挂载解耦、开场召回真实注入

## Why（推进哪条目标契约、哪个 milestone、为什么现在）

`us-collab-context-pack` 与 `us-collab-memory-precipitation` 在 work 车道已闭环（facet 库 `harness_memory_entries 757 / candidates 679 / receipts 665 / usage 116`）。但 ACP 服务面（agent-runner）三条断口使"长期记忆成型"只停在工具面：

1. **采集开关与 MCP 挂载被同一个判断绑死**：`manager.js` 里 `this.memory = config.memoryEnabled && memoryUrl && memoryToken`，而 ACP 挂载用 `if (this.memory)`。于是 `AGENT_RUNNER_MEMORY_ENABLED` 未置 1 时，agent **既不被采集，也看不到 fd-memory 工具**——"平台固有 MCP 义务挂载"在服务面不成立，且这个耦合无法只开一边。
2. **开场召回依赖 agent 自觉**：纪律文本声称"最近 note 会在开场自动带上"，但 ACP 侧无 hook、MCP `initialize` 不返回 instructions（实测握手结果无 `instructions` 字段），runner 也不注入。真实行为是：agent 不主动 `memory_recent` 就完全看不到历史。实测本机 `injection-history.log` 最后一条停在 12-23，`memory.observations` 只有 1 条（本次诊断写入），106 个分区近乎全空。
3. **失败只降级不回收**：`MemoryCapture` 投递失败时只在内存里 requeue，进程重启即丢；本地 hook 侧已有 5000 行封顶的 spool 积压且没有自动回收路径。

本质是同一个闭环缺口：**记忆要么真的在开场进来、要么记录缺口，不能靠一句提示词让 agent 自觉**。修复不新增记忆层，只把已有采集/召回接到 ACP 车道上。

世界级判据：前沿基线是"会话开始即有召回摘要、事件采集与工具挂载解耦、投递失败有持久队列且能自动回收"（同类产品如 Mem0/Zep 的 session-start recall、Codex/Claude 的 hook 级 capture）。gap：当前 ACP 面开场召回为零、采集与挂载耦合、失败即丢。lead_criterion：冷启动 ACP 会话首轮 prompt 中可见 `memory_recent` 摘要（探针断言）、只开挂载不开采集的部署能成立（单测断言）、投递失败重试后事件数不丢（探针断言）。

## 范围

- `agent-runner/manager.js`：拆出 `memoryCapture`（`AGENT_RUNNER_MEMORY_ENABLED`）与 `memoryMount`（URL+TOKEN）两个独立能力；MCP 挂载不再依赖采集开关。
- `agent-runner/memory-preface.js`（新）：`buildMemoryPreface({url, token, namespace, tokenBudget})` 调 fd-memory `/digest`（失败降级 `memory_recent`，再降级空串，逐级 warn），渲染成可注入的 markdown 块；复用 yongyi-client 的降级阶梯语义，不新造协议。
- `agent-runner/manager.js`：ACP spawn 时把 preface 拼进 `acpSystemPrompt`（claude/codex）或作首轮 prompt 前缀（doubao 等忽略 `_meta` 的 harness），并在回执/日志记录 `memoryPreface: {source, entries, chars}`。
- `agent-runner/memory-capture.js`：投递失败改为落本地 spool 文件（有界，默认 2000 行），`drain` 时优先重投 spool，不再只 requeue 内存。
- `agent-runner/memory-discipline-acp.js`（新）：在 `MEMORY_DISCIPLINE` 之后追加 ACP 专用段，把"开场自动带上"改为"开场先调 memory_recent/handoff_list"，并对齐实际挂载名。
- 探针 `scripts/probe-acp-memory-loop.mjs`：真实 HTTP 打本机 fd-memory，断言 preface 产出、解耦开关、spool 重投。

## 不在本 change 范围

- 不改 fd-memory 服务的蒸馏/分层实现（`tier` 提升、`page_vectors`）；那是 fd-memory 仓的独立迭代，本 change 只在调用面消费 `/digest` 与 `/capture`。
- 不改 work 车道已有 memory pack（`harness_memory_*` 账本）。
- 不做跨租户记忆共享语义。
- 不引入模型调用做蒸馏（成本与配额另议）。

## Stories

- `us-collab-context-pack`
- `us-collab-memory-precipitation`

## 验收目标

1. `memoryMount` 与 `memoryCapture` 可独立开启：只配 URL+TOKEN 时 ACP 会话有 fd-memory 工具且不采集；只配 ENABLED 时采集但无工具。
2. 冷启动 ACP 会话的首轮注入文本包含 preface 块（真实 fd-memory 返回的条目标题），且 preface 失败时为空串并逐级 warn，不影响回合。
3. 投递失败 N 次后 spool 文件行数增加，服务恢复后 `drain` 把事件全部投出、spool 归零。
4. ACP 纪律文本不再声称"自动带上"，而是给出 `memory_recent` 开场指令。
