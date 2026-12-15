---
name: tide-flow
description: 全流程管控：从需求澄清到归档对账的七步编排（澄清→explore→蓝图→propose→dispatch→验收合并→归档），每步给可复制的命令、关键节点必须人拍板，中断可续跑。当用户说从头走一个需求、帮我走全流程、把这个想法从调研到上线走一遍时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

> **入口梯度**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`（逐级降级，语义等价）；档位与自检见 `tide-onboard`。

# 全流程管控（tide-flow）

> **流程型 skill**：编排七个既有动词成一个连贯流程。它不重复实现任何一步——每步调已有 skill 的动词；它只负责**顺序、人拍板节点**、以及中断后的续跑。

## 第 0 步：入口自检

```bash
tide status            # 只读探测：当前波次与 change 在途状态
```

`tide status` 无输出或异常 → 先 `tide-onboard` 恢复入口再走全流程。

## Input

- `--change <id>`：已有 change id（续跑），缺省时从用户话语推断；若用户明确要从头走则跳到第 1 步。
- **歧义时让用户选**：多个 change 在途且用户未指明 → 列出让选，不猜。
- **无 change 时**：从头走全流程，从第 1 步澄清需求开始。

## Handle states

- **If flow-state.md 已存在**：读它，从第一个 `pending`/`running` 步续跑，`done` 的步骤不重做。
- **If 命中拍板节点且 decision\* 为空**：先补人拍板再推进，不跳过。
- **If 没有 flow-state.md**：从头走，从第 1 步需求澄清开始。
- **If 最后一步 done**：向用户报告全流程完成，建议归档或对账。

## flow state：中断可续

唯一状态文件是 change 目录下的 `openspec/changes/<change-id>/flow-state.md`；每步状态变化立刻写它，不另立第二份格式。

```markdown
# flow state for <change-id>
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: running
step5_dispatch: pending
step6_accept: pending
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision3_blueprint: <谁/何时确认了哪版蓝图；逐条改了什么>
decision4_scope: <谁/何时圈定了哪些条目进 change>
decision6_merge: <谁/何时放行合并；admit 输出摘要>
```

每步取值：`pending` / `running` / `done` / `blocked`（blocked 行尾附一句原因）。三个拍板字段必须写具体结论；空着或等于「已确认」不算拍板，续跑时回到那步重问。

**续跑**：先 `cat openspec/changes/<change-id>/flow-state.md`，找到第一个 `pending` 或 `running` 的步，从那步继续；`done` 的步骤不重做。若命中的是拍板节点且对应 `decision*` 为空，先补人拍板再推进。

## 第 1 步：需求澄清

**进**：用户一句话（「给 wire 加一个 X」）。
**出**：领域名 + 要解决的问题 + 明确不做什么，足够 explore 开工。

```bash
tide role list                         # 看可用岗位与 harness/model
tide role open proposer                # 带岗位 persona 讨论拆法（此时 change 还未建，无 --change）
tide role chat proposer "这个需求该划定什么边界？"
```

澄清结果整理成三句写进 flow state（step1_clarify: done）；**人拍板**：确认边界后进入第 2 步。

## 第 2 步：调研（tide-explore）

调 `tide-explore` skill——领域事实核对（已有 change/蓝图/数据源）+ 与 AI 共创蓝图。
explore 是 stance 型 skill，不写代码；每写一个文件前要人确认。

```bash
tide blueprint list                    # 先看该领域有没有既有蓝图，避免重复调研
tide blueprint show <domain>           # 有则读现状，逐条核对哪些能力已覆盖
```

**人在此拍板**：explore 产出的蓝图草稿 → 人确认或逐条改，结论写进 `decision3_blueprint` 才能落盘。

## 第 3 步：蓝图落盘

- explore 已落盘 `product-blueprints/<domain>.yaml`（含 acceptance 判据）。
- 跑机检闸确认合法：`node scripts/check-product-blueprint.mjs product-blueprints/<domain>.yaml`

- **人拍板**：蓝图 acceptance 判据覆盖「怎么知道做成了」且判据在真实数据上能红一次；缺判据回 explore 修。

## 第 4 步：change 提案（openspec-propose）

调 `opsx:propose` 或 `openspec-propose` skill，把蓝图条目变成 change card：
- proposal.md：从蓝图取 Why / What Change。
- tasks.yaml：按蓝图条目拆 `implement` 卡，每条带 `acceptance`。
- specs/<capability>/spec.md：蓝图的 acceptance 翻译成 Scenario。

```bash
openspec context --json                # 先认 OpenSpec 根，root 为 null 就停手
openspec new change "<change-id>"
openspec validate "<change-id>" --strict
```

**人拍板**：提案范围——只做蓝图里有可触发 acceptance 判据的条目，不是蓝图全文照搬。

## 第 5 步：派发（tide-dispatch）

```bash
tide dispatch --changes <change-id> --repo <repo> --cwd <worktree> --dry-run
# plan 没问题去掉 --dry-run 真派
```

- 派前确认：`tasks.yaml` 在、`--cwd` 是隔离 worktree、harness 有凭证。
- 派后跟踪：`tide status --wave <waveId>` 看收敛、`tide show <taskId>` 读单卡、`tide ask <taskId> "..."` 追问。

## 第 6 步：验收合并（tide-merge）

```bash
tide admit --change <change-id>        # exit 0 才可合，exit 1 点名缺哪段证据
tide status --wave <waveId>            # implement / review / verify 三段齐
```

- implement done + gate pass + review pass + verify pass → admit exit 0。
- 合并派给主理人回合：`tide dispatch --changes <change-id> --role steward --repo <repo> --cwd <worktree> --note "admit: <摘要>"`。
- **人拍板**：合并放行——admit 过了不等于合了，确认台账三段齐再派 steward。

## 第 7 步：归档对账

```bash
openspec validate <change-id> --strict
# 归档前先备份：
cp -R openspec/changes/<change-id>/specs/ /tmp/规格备份-$(date +%Y%m%d-%H%M%S)/
openspec archive <change-id>
```

- 对账：change 的文件全在、分支已合、远端已推、台账 closed。
- 蓝图里被消耗的条目标 done；新条目回流蓝图供下轮 sweep。

## 人拍板节点汇总

三个节点必须人拍板，拍板结论必须落 flow state；其余步骤按命令推进：1. **蓝图定稿**（第 3 步末）；2. **提案范围**（第 4 步末）；3. **合并放行**（第 6 步末）。

## Output

全流程完成后向用户报告：
- 各步最终状态 + 三个拍板结论（谁/何时/确认了什么）；
- 归档命令执行结果 + 对账项（文件/分支/远端/台账四项）；
- 若半途中断：报告 flow state 当前进度卡在哪步。

## Guardrails

- 不重复实现——每步调已有 skill 的动词。
- 不跳过人拍板节点。
- 不替人拍板——decision\* 字段必须写具体结论。
- 不 `git reset --hard` 解决合并冲突——回 worktree 手解。
- 不重派同一张 blocked 卡——先 `tide ask` 补证据。

## Entry types

- **模糊**（「从头走一个需求」）→ 从第 1 步澄清开始。
- **点名**（「续跑 bl-xxx--1.2」）→ 读 flow-state.md，从第一个 pending/running 步续。
- **半途下船**（只想调研/只想提案）→ 跳到对应单步 skill，`tide-flow` 是编排面不是锁链。