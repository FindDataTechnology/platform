---
name: tide-ask
description: 对跑过或跑完的 tide worker 续问一句（facet chat --resume 回到同一会话），常用于问为什么 blocked / 让它补做。当用户说追问 worker/续问任务/让 agent 继续时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.7.0"
---

# 追问一个 worker（tide-ask）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
```bash
tide ask <taskId> "你跑到哪了 / 为什么 blocked / 把 xx 补上" [--harness dsh|acp] [--model <m>] [--cwd <dir>]
```
它用任务记录的会话 id 执行 `facet chat --resume`，接回**同一个 worker 会话**——不是新开一轮，上下文都在；落点是任务派发时记录的 runCwd。
## 真实输出（先看它在哪、能不能合）
```text
$ tide show bl-facet-components
facet-components  · [ready]  (bl-facet-components)
gate: unknown — 判不出（不算过），先补证据；缺 file-whitelist / ci
下一步: 不能合 — tide ask bl-facet-components "补证据/接 CI 探针"，unknown 永不算过
runCwd: /Users/chengsishi/finddata/paas-facet-components-wt
```

## 什么时候用
- gate blocked / unknown：先弄清原因，再决定重派还是人工修。
- worker 干到一半停住（回合超时、会话断开）：续上同一会话让它接着做。
- 已完成的产物要小修补：不值得重开波次。

## 人会犯的错
- 把 `--harness` 写成 `doubao`：这里的 `--harness` 是运行线（dsh|acp），agent 名只属于 `tide dispatch`。
- 以为 ask 会重跑 gate：它只续问；要它继续跑或按需重派。

## 失败了怎么办
- 「无记录 sessionId」：用 `--session <sid>` 显式指定，或到 runCwd 里 `facet chat --resume last`。
- 「会话目录不存在」/ 任务无 runCwd：用 `--cwd <worker 的 worktree>` 指定实际目录。

内部判定/flag 全表见 references/ask-internals.md（agent 用）。harness 选择与陷阱见同包 `tide-dispatch` 的 `harness-matrix.md`（agent 用）。
