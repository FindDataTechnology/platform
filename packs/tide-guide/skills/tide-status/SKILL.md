---
name: tide-status
description: 看 tide 波次与任务进度、读收敛后 gate 判定（pass/fail/unknown，unknown 永不算 pass）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 看进度与 gate（tide-status）

```bash
tide status [--json]              # 各波次：id / fleet / status / 任务计数 / 是否在跑（[LIVE]）
tide list [--wave <id>] [--json]  # 任务：id / change / status / gate
tide show <taskId> [--json]       # 单任务 + 事件轨迹（gate 每项 status+reason）
tide events <taskId> [--json]     # 原始 task_events 数组（可直灌 jq）
```

settle 后状态 ∈ `done` / `ready` / `blocked` / `failed`；`[LIVE]` = 有 running/claimed/leased。

## gate 三态（关键纪律）

| verdict | 含义 | 能不能当完成 |
|---|---|---|
| `pass` | 四项检查（file-whitelist / ci / acceptance / openspec）全过 | 是 |
| `fail` | 某项明确不符 | 否 |
| `unknown` | 判不出（CI 未接、页面不可达、改了白名单外路径） | **否——unknown 永不算 pass** |

- 判「完成」只看 gate 的 `pass`，不看 worker turn 自己说「我完成了」。
- 常见 unknown：临时 run 没接 CI 探针、change-bound 任务动了 whitelist 外路径、browser-steps 页面不可达。
- `show` 里每项都带 reason，先读 reason 再下结论；要更深轨迹看 worker 的 ACP transcript（claude: `~/.claude/projects/<cwd>/<sessionId>.jsonl`）。

## 收尾

- `done` + gate `pass` → 可合并；`blocked`/`unknown` → 先 tide-ask 问清，再决定重派或人工处理。
- `--json` 是给脚本/AI 消费的结构化面，人读用默认格式。
