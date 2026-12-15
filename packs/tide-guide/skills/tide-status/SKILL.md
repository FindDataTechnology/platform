---
name: tide-status
description: 看 tide 波次与任务的进度、读 gate 结论（能不能合）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过/这波收了没时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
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
- **未判** — 还没收敛（running / ready）：`tide status` 轮询，别催合并。

## 人会犯的错
- 把 worker 那句「我完成了」当交付——只有 `gate: pass` 算数。
- 看到 `ready` 以为能合——它只说明这一轮跑完了。
- 拿 `--json` 当人读面——它给脚本；默认格式已经带 change 名与下一步。

## Input
- **参数缺省**：`tide status` 默认只列最近 10 个波次；`--all` 看全部。`tide list` 需 `--wave <id>`——缺省时从 `tide status` 输出取最近一个波次。`tide show <taskId>` 的 taskId 可从 `tide list --wave <id>` 行尾括号取。
- **歧义**：多个波次同时 active 且用户没指明——列出 active 波次让用户选，不要猜。

## Handle states
- **If gate pass**: 报告「可以合」，走 tide-merge。
- **If gate unknown / block**: 报告「不能合」，`tide show` 下钻看证据；下一步是 `tide ask`。
- **If 未判 (running/ready)**: 报告「还在跑」，建议 `tide status` 轮询，别催合并。
- **If no task <id>**: `tide list --all` 找真实 taskId。

## Output
- **正常**: 报告波次状态（change 名 / 卡数 / 状态 / wave id），关键卡 gate 人话，「下一步：能合/不能合/未判」。
- **数据不足**: 报告「判不出」，说明缺什么（缺 gate 证据 / 缺 file-whitelist / 缺 ci），给补证据路径。

## Guardrails
- 不把 `ready` 当 `pass`——只有 gate: pass 算数。
- 不用 `--json` 当人读面——它给脚本。
- 不把 worker 自述当交付——只在台账里看 gate。

## Entry types
- **Vague / 模糊**: 用户说「tide 跑到哪了」「这波收了没」——从最近波次推断。
- **Explicit / 明确点名**: 用户说「show bl-facet-components」「list 波次 backlog-…」——直接执行。

内部判定/flag 全表见 references/gate-verdicts.md（agent 用）。harness 选择与陷阱见同包 `tide-dispatch` 的 `harness-matrix.md`（agent 用）。
