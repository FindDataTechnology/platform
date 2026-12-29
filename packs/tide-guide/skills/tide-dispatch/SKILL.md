---
name: tide-dispatch
description: 把一个 OpenSpec change 派发成一个 tide backlog 波次，交给 ACP worker（豆包/claude/qwen…）真跑，可绑 pack 带 persona+技能+MCP。当用户说派任务/派活/开波次/开个 backlog/dispatch 一个 change 给 agent 时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.51.0"
---

# 派发一个 backlog 波次（tide-dispatch）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

tide 把 OpenSpec change 变成任务卡，交给 ACP worker 真跑，收敛后过 gate。一次派发 = 一个 backlog 波次，台账默认 `~/.facet/tide.db`（`--db` 可换）。写 acceptance 判据前必读 `references/acceptance-writing.md`（gate 只执行 command 读退出码）。

## 一条命令
```bash
tide dispatch --changes <change-id>[,<id2>] --repo <仓> --cwd <隔离worktree> --dry-run
```
`--dry-run` 建波次 + 报计划、不派发，并把波次关掉——可反复试，不留 open 波次。确认后去掉 `--dry-run` 真派。

## 派前确认四件
1. `--cwd` 指独立 worktree（别在共享主树派）。
2. change 有 proposal/tasks；环境依赖型任务会被剥离标 BLOCKED；`tide flow resolve <change-id>` 确认选中的内置流程（未知 `flow_template` fail-closed 不派发；完整/简易/环境流程分别生成对应节点卡）。
3. `facet doctor` 看凭证齐；`facet harness list` 看 worker 用谁。
4. 零 worker / 无角色包有退路：`--dry-run` 验计划、`--harness dsh` 兜底、`--pack` 指定角色包。

> 流程模板：默认 `tide-standard`（完整流程）；`review_verify: combined` → 简易流程（review-verify 合成 judge 卡）；tasks 全 env-gated → 环境流程；`tide-quick` 无 merge 节点，不用于调度/合并/判据面。确定性收口（已 landed）不开 LLM 会话，由 `tide closeout --apply` 处理。详见 `docs/development-flows.md`。

> 若目标是「多 story 高并发迭代」而不是单个 change 波次：不要走 backlog 派发，改用开发模式 Sprint（`tide-sprint`；`facet mode list|recommend|use` 选 bdd/ddd/spec-driven/discovery/tdd/hybrid/solution-design/fast-sprint，`facet sprint plan|loop|status`、`/sprint` 看板）。

## 计划分卡
有 `tasks.yaml` 按任务分卡（`bl-<change>--<任务id>`，kind/role/acceptance/needs 全取计划；needs 未满足不 offer，悬空 id fail-loud）；无则整 change 单卡（legacy）。

## 退出码就是结论
- 0 全绿；1 有 blocked/failed；2 `tasks.yaml` 被拒（一张卡都没派）；3 防撞门或旧任务仍被 claim；4 codeable 全绿但环境尾巴还欠（不是失败也不是全做完）。

## Input
`--changes` 缺省从上下文推断；`--repo` 缺省当前目录；`--cwd` 缺省在 `--repo` 下开 worktree。多 change 或波次/任务 id 混淆→列候选让用户选，不要猜。

## Handle states
- **If exit 0**: 全绿，报告波次 id 和卡数。
- **If exit 1**: 读报告点名，`tide ask` 问清再决定重派或人工修。
- **If exit 2**: 点名 task/字段，修好再派。
- **If `--dry-run`**: 报计划摘要，不留 open 波次。

## Output
完成后面向用户报告：
- 真派成功：「波次已开 id=backlog-<ts>，卡数 N」+ 每张卡 change 名与角色。
- 失败：exit code + 报告正文 + 下一步建议。

## Guardrails
- 不传 `--expect-json`（豆包 CLI 原生 flag，facet 用 `--json`）。
- `--no-role` 不是默认——丢失实施岗约束，只用于 A/B。

## Entry types
- **模糊**（「帮我派一下」）→ 从上下文推断 change 缺省值。
- **点名**（「dispatch bl-x --dry-run」）→ 直接执行。

内部判定/flag 全表与完整操作手册见 references/dispatch-internals.md（agent 用）；**选哪个 harness 跑 worker：必读 references/harness-matrix.md**（三车道/别名/配置/死线/429/排障速查在 references/harness-routing.md）。

**派发是能力不是固定路由**：先跑 `tide dispatch-modes [--change <id>] [--json]` 看 single / small-batch / goal-session 三种机制与现场信号（小 change 合批、大 change 单走），由智能体按实际情况选择；详见 references/execution-modes.md。
