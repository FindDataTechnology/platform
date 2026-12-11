---
name: tide-status
description: 看 tide 波次与任务的进度、读 gate 结论（能不能合）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过/这波收了没时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.5.0"
---

# 看进度与 gate（tide-status）
问「跑到哪了」「能不能合」，都从这三条命令回答；先读人读行，再决定要不要下钻。

## 一条命令
```bash
tide status            # 波次：change 名 / 计数 / 状态 / (波次 id · fleet)
tide list --wave <id>  # 任务：change 名 / 状态 / gate / (taskId)
tide show <taskId>     # 摘要头（gate 人话 + 下一步 + runCwd）+ 最近 10 条事件
```
默认只列**最近 10 个波次**（历史空波次是噪音）；`--all` 看全部，`--json` 给脚本、永远全量。还在跑的波次行尾带 `[LIVE]`。

## 真实输出（本机台账实跑）
```text
$ tide status
facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)
…（其余 9 行同形；没有任务的波次显示 `—  tasks=0`）

$ tide list --wave backlog-1796902416147
# facet-components  (backlog-1796902416147)
  facet-components  · [ready]  gate=unknown  (bl-facet-components)

$ tide show bl-facet-components
facet-components  · [ready]  (bl-facet-components)
gate: unknown — 判不出（不算过），先补证据；缺 file-whitelist / ci
下一步: 不能合 — tide ask bl-facet-components "补证据/接 CI 探针"，unknown 永不算过
runCwd: /Users/chengsishi/finddata/paas-facet-components-wt
事件: 共 11 条，显示最近 10 条（--all 看全部，--json 给全量对象）
```

## 三种处置
- **pass** — 能合，走 tide-merge。
- **unknown / block** — 不能合：先 `tide ask <id> "…"` 问清哪项，再决定重派还是人工修。
- **未判** — 还没收敛（running / ready）：`tide status` 轮询，别催合并。

## 人会犯的错
- 把 worker 那句「我完成了」当交付——只有 `gate: pass` 算数。
- 看到 `ready` 以为能合——它只说明这一轮跑完了。
- 拿 `--json` 当人读面——它给脚本；默认格式已经带 change 名与下一步。

## 失败了怎么办
- `no task <id>`：`tide list --all` 找真实 taskId（行尾括号那个）。
- 什么都不显示：该波次没任务，或 `--wave` 写错；`tide status --all` 核对。
- 台账不在默认位置：加 `--db <path>`（默认 `~/.facet/tide.db`）。
内部判定/flag 全表见 references/gate-verdicts.md（agent 用）。
