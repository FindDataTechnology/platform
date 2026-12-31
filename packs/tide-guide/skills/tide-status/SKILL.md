---
name: tide-status
description: 看 tide 波次与任务的进度、读 gate 结论（能不能合）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过/这波收了没时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.68.1"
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

> 开发模式 Sprint 进度不在 backlog 波次台账：用 `facet sprint status --id <sprintId>`、`/sprint` 看板或 `GET /api/tide/sprint` 查看；多模式选择、实验 verdict/report/apply、阶段覆盖与对象文档见 `tide-sprint`。

读面与 blocked 归因：先念 `tide status` 的 `data:` 行（`sqlite 快照`=旧数据，先修数据源）；流程模板只读面 `tide flow summary|resolve`；报「在推进」前须同时读到 `task.gate.checks` 明细与 live `session_budget` 行。细则见 `references/gate-verdicts.md`。gate 卡在 `verify-evidence-bundle` 或 `evidence_provenance_failed` 时转 `tide-evidence`（CI 原始材料→受管映射→bundle）；看板 `#/tide?view=evidence` 看客户证据、`#/tide?view=mappings` 看受管映射生命周期。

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
