---
name: tide-ask
description: 对跑过或跑完的 tide worker 续问一句（facet chat --resume 回到同一会话），常用于问为什么 blocked / 让它补做。当用户说追问 worker/续问任务/让 agent 继续时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 追问一个 worker（tide-ask）

```bash
tide ask <taskId> "你跑到哪了 / 为什么 blocked / 把 xx 补上" [--harness <name>] [--model <m>]
```

- 它用任务记录里的 sessionId 执行 `facet chat --resume`，接回**同一个 worker 会话**继续 —— 不是新开一轮，上下文都在。
- 无记录 sessionId 时（acp runner 或 turn 未产会话）会提示：到该 worker 的 cwd 用 `facet chat --resume last`，或 `--session <sid>` 显式指定。
- 追问完 worker 的回复照常影响它自己的树/台账；要它重新过 gate，等它继续跑或按需重派。

## 什么时候用

- gate `blocked`/`unknown`，想弄清原因再决定重派还是人工修。
- worker 干到一半停住（turn 超时、会话断开），续上同一会话让它接着做。
- 想让它对一个已完成的产物做小修补，而不值得重开波次。
