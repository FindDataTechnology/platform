---
name: tide-ask
description: 对跑过或跑完的 tide worker 续问一句（facet chat --resume 回到同一会话），常用于问为什么 blocked / 让它补做。当用户说追问 worker/续问任务/让 agent 继续时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.3.0"
---

# 追问一个 worker（tide-ask）

```bash
tide ask <taskId> "你跑到哪了 / 为什么 blocked / 把 xx 补上" [--harness dsh|acp] [--model <m>] [--session <sid>] [--cwd <dir>]
```

- 它用任务记录里的 `facetSessionId`（事件 `task.session`）执行 `facet chat --resume`，接回**同一个 worker 会话**继续 —— 不是新开一轮，上下文都在。
- 无记录 sessionId 时（acp runner 或回合未产会话）会提示两条路：到该 worker 的 cwd 用 `facet chat --resume last`，或 `tide ask <id> "..." --session <sid>` 显式指定。
- `--harness` 是**透传给 `facet chat` 的运行线**（`dsh|acp`，缺省 `acp` 或环境变量 `FACET_HARNESS`）——和 `tide dispatch --harness <agent名>` 不是一个域，追问时别写 `doubao`。
- `--cwd` 是续问的工作目录（缺省当前仓）；`--model` 透传给 `facet chat`。
- 追问完 worker 的回复照常影响它自己的树/台账；要它重新过 gate，等它继续跑或按需重派。

## 什么时候用

- gate `blocked` / `unknown`，想弄清原因再决定重派还是人工修。
- worker 干到一半停住（回合超时、会话断开），续上同一会话让它接着做。
- 想让它对一个已完成的产物做小修补，而不值得重开波次。
