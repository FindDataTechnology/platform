---
name: tide-ask
description: 对跑过或跑完的 tide worker 续问一句（facet chat --resume 回到同一会话），常用于问为什么 blocked / 让它补做。当用户说追问 worker/续问任务/让 agent 继续时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

# 追问一个 worker（tide-ask）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
```bash
tide ask <taskId> "你跑到哪了 / 为什么 blocked / 把 xx 补上" [--harness dsh|acp] [--model <m>] [--cwd <dir>]
```
它用任务记录的会话 id 执行 `facet chat --resume`，接回**同一个 worker 会话**——不是新开一轮，上下文都在；落点是任务派发时记录的 runCwd。

## 什么时候用
- gate blocked / unknown：先弄清原因，再决定重派还是人工修。
- worker 干到一半停住（回合超时、会话断开）：续上同一会话让它接着做。
- 已完成的产物要小修补：不值得重开波次。

## 真实输出
```text
$ tide show bl-facet-components
facet-components  · [ready]  (bl-facet-components)
gate: unknown — 判不出（不算过），先补证据；缺 file-whitelist / ci
下一步: 不能合 — tide ask bl-facet-components "补证据/接 CI 探针"，unknown 永不算过
runCwd: /Users/chengsishi/finddata/paas-facet-components-wt
```

## 人会犯的错
- 把 `--harness` 写成 `doubao`：这里的 `--harness` 是运行线（dsh|acp），agent 名只属于 `tide dispatch`。
- 以为 ask 会重跑 gate：它只续问；要它继续跑或按需重派。

## 失败了怎么办
- 「无记录 sessionId」：用 `--session <sid>` 显式指定，或到 runCwd 里 `facet chat --resume last`。
- 「会话目录不存在」/ 任务无 runCwd：用 `--cwd <worker 的 worktree>` 指定实际目录。

## Input
- **参数缺省**：`<taskId>` 必填——缺省时从上下文推断（最近一条 `tide list` 或 `tide status` 输出的 taskId）。`--harness` 缺省时为 `acp`（ACP 运行线）；`--cwd` 缺省取任务的 runCwd。
- **歧义**：多个任务同时跑且 taskId 不明确——`tide list --all` 列出候选让用户选，不要猜。

## Handle states
- **If 续问成功**: worker 回到同一会话，回答「已续问」，说明续问内容。
- **If 无 sessionId**: 用 `--session <sid>` 兜底，或到 runCwd 里 `facet chat --resume last`。
- **If 会话目录不存在**: 用 `--cwd` 指定正确目录重试。
- **If taskId 查不到**: `tide list --all` 找真实 taskId，或提示该任务可能已被回收。

## Output
- **续问成功**: 报告「已续问 worker」，说明续问内容和 worker 的第一轮回复摘要。
- **失败**: 报告失败原因（无 sessionId / 目录不存在），给出具体补救命令。

## Guardrails
- `--harness` 是运行线（dsh|acp），不是 agent 名——agent 名只属于 `tide dispatch`。
- ask 不重跑 gate——它只续问。
- 不新开会话——用 `--resume` 接回同一 worker。

## Entry types
- **Vague / 模糊**: 用户说「那个 block 住了问问我」「跟 worker 说一声」——从最近 taskId 推断。
- **Explicit / 明确点名**: 用户说「ask bl-facet-components '补证据'」，直接执行。

内部判定/flag 全表见 references/ask-internals.md（agent 用）。harness 选择与陷阱见同包 `tide-dispatch` 的 `harness-matrix.md`（agent 用）。