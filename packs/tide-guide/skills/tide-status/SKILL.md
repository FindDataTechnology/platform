---
name: tide-status
description: 看 tide 波次与任务的进度、读 gate 结论（能不能合）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过/这波收了没时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.7.0"
---

# 看进度与 gate（tide-status）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
问「跑到哪了」「能不能合」，都从这三条命令回答；先读人读行，再决定要不要下钻。

## 一条命令
```bash
tide status            # 波次：change 名 / 计数 / 状态 / (波次 id · fleet)
tide list --wave <id>  # 任务：change 名 / 状态 / gate / (taskId)
tide show <taskId>     # 摘要头（gate 人话 + 下一步 + runCwd）+ 最近 10 条事件
```
默认只列**最近 10 个波次**（历史空波次是噪音）；`--all` 看全部，`--json` 给脚本、永远全量。还在跑的波次行尾带 `[LIVE]`。

## 状态口径
台账（`tide status` / `tide list`）是进度的**唯一**口径；`openspec status` 只答「工件写完没」，不是任务进度。带 `tasks.yaml` 的 change 按任务分卡，taskId 形如 `bl-<change>--<任务id>`；`tasks.md` 的复选框只是投影，勾了不算交付。

## 真实输出（本机台账实跑）
```text
$ tide status
facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)

$ tide list --wave backlog-1796902416147
# facet-components  (backlog-1796902416147)
  facet-components  · [ready]  gate=unknown  (bl-facet-components)

$ tide show bl-facet-components
gate: unknown — 判不出（不算过）；下一步: 不能合 — tide ask <id> "…"
runCwd: …/paas-facet-components-wt · 事件: 共 11 条（--all 看全量）
```

## 三种处置
- **pass** — 能合，走 tide-merge。
- **unknown / block** — 不能合：先 `tide ask <id> "…"` 问清哪项，再决定重派还是人工修。
- **未判** — 还没收敛（running / ready）：**挂事件，不轮询**（见下节）。

## 等进度：挂 `tide watch`，禁止 sleep 轮询
`tide watch --since <iso> --follow` 是常驻终端事件读者：每行一条 `TASK <id> -> done|blocked|failed|cancelled` / `WAVE <id> closed`，退出码 0 表示没有开着的波次了。**它是「等 lane 跑完」的唯一正确姿态**——`tide status` 只在你要看当前快照时用一次，不进循环。用户明说（2026-12-13）：「应该是他完成后主动通知你啊，你到这挂个定时任务，是很奇怪的行为」。
```bash
tide watch --follow            # 常驻：别的波次关完也不退
tide watch --once --json       # 脚本取一批（游标在输出里）
```
管这类事是机制的本职（launcher 的 `tide drive` 15s 泵 + `tide-ci-reader` 180s 读者），**你的会话只消费事件、不制造心跳**。若你需要「某个 change 全 done 时叫我」，就挂 `tide watch --follow | grep <change>`，不是 `while :; do sleep; tide status; done`。

## 人会犯的错
- **`while sleep` 轮询进度**（机制早就有 watch；轮询是「没用好机制」的直接体征）。
- 把 worker 那句「我完成了」当交付——只有 `gate: pass` 算数。
- 看到 `ready` 以为能合——它只说明这一轮跑完了。
- 拿 `--json` 当人读面——它给脚本；默认格式已经带 change 名与下一步。

## 失败了怎么办
- `no task <id>`：`tide list --all` 找真实 taskId（行尾括号那个）。
- 什么都显示不出来：该波次没任务，或 `--wave` 写错；`tide status --all` 核对。
- 台账不在默认位置：加 `--db <path>`（默认 `~/.facet/tide.db`）。
内部判定/flag 全表见 references/gate-verdicts.md（agent 用）。
