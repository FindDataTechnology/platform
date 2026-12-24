---
name: tide-status
description: 看 tide 波次与任务的进度、读 gate 结论（能不能合）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过/这波收了没时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.13.0"
---

# 看进度与 gate（tide-status）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。先读人读行再下钻。

## 一条命令
```bash
tide status            # 波次：change 名 / 计数 / 状态 / (波次 id · fleet)
tide list --wave <id>  # 任务：change 名 / 状态 / gate / (taskId)
tide show <taskId>     # 摘要头（gate 人话 + 下一步 + runCwd）+ 最近 10 条事件
```
默认只列最近 10 个波次；`--all` 全量，`--json` 给脚本。行尾 `[LIVE]` = 还在跑。台账是进度的**唯一**口径（`openspec status` 只答工件写完没）；taskId 形如 `bl-<change>--<任务id>`，tasks.md 勾选只是投影不算交付。

流程模板只读面：

```bash
tide flow summary          # 活跃 change 流程分布（按模板计数 + phase 分布 + 未知显式模板）
tide flow resolve <change> # 该 change 的 flowId/选择原因/traits/节点链
```

`/api/tide/runtime?view=summary` 的 `summary.flows` 与 `tide flow summary` 共用 `summarizeFlowSelections` 同一裁决口径；`flow_template_unknown` 是 fail-closed 异常，必须点名。

## 先看 `data:` 行（2026-12-24 读面统一，必读）
`tide status` 首屏两行：`code:`（source 源码树 / bundle 安装包）、`data:`（`postgres user@host:port/db` = 活台账；`sqlite 快照 …` = 冻结旧数据）。
- **`data:` 是 sqlite 快照时，你看到的波次/状态是旧的**（看不到今天的波次 ≠ 没派新任务；这是 2026-12-24 误判的根因）。真实进程没有 `TIDE_PG_*` 时自动读 `~/.facet/tide-pg.env`（与泵同一本活台账，见 `lib/tide-pg-url.js`）；文件被删/清空才退回 `~/.facet/tide.db`。先修数据源再下结论。
- 报数/归因前先念出 `data:` 行；`tide list --json | grep <change>` 返回 0 条也要先确认不是 sqlite 快照。

## blocked / 「没在跑」必读（别只看 status 行）
- **gate 缺哪项看 `task.gate.checks` 明细**（`tide show` 只显示摘要，lint fail / acceptance fail / ci unknown 逐项在那）：台账查 `SELECT detail FROM task_events WHERE task_id='<id>' AND kind LIKE 'task.gate%' ORDER BY id DESC LIMIT 1`（`detail.checks[*].{id,status,reason}`）。
- **是不是真在跑看 `session_budget WHERE closed_at IS NULL`**（live 会话才是真实并发；槽位面板的 working 数不是会话数）；`session_budget_refusals` 记 `max-live-sessions` 等拒绝——波次会因此一卡未跑就空退（`offered` + 预算拒绝）。
- 报「在推进」前必须同时读到：`task.gate.checks` 明细 + live `session_budget` 行；两者缺一就说不知道。

## 真实输出

本机实跑样例见 `references/gate-verdicts.md`（波次行 `change  ready=N/M  [closed]  (waveId · fleet)`、任务行 `change · [ready] gate=unknown (taskId)`）。

## Input
`tide status [--all]`；`tide list --wave <id>`；`tide show <taskId>`——id 都从上一级输出行尾取。多波次 active 且用户未指明→列出让用户选，不要猜。

## Handle states
- **If gate pass**: 「可以合」→ 走 tide-merge。
- **If gate unknown/block**: 「不能合」→ `tide show` 下钻，再 `tide ask`。
- **If 未判 (running/ready)**: 「还在跑」→ 轮询不催合。
- **If 无此 taskId**: `tide list --all` 找真 id。

## Output
完成后面向用户报告：
- 波次行 + 关键卡 gate 人话 + 「下一步」。
- 判不出时报告缺什么（gate 证据 / file-whitelist / ci）。

## Guardrails
- `ready` ≠ `pass`——只有 gate: pass 算数。
- `--json` 给脚本，不当人读面。
- worker 自述不算交付——只看台账 gate。

## Entry types
- **模糊**（「跑到哪了」）→ 从最近波次推断。
- **点名**（「show bl-…」）→ 直接执行。

内部判定/flag 全表见 references/gate-verdicts.md（agent 用）；harness 选择见同包 tide-dispatch 的 harness-matrix.md。
