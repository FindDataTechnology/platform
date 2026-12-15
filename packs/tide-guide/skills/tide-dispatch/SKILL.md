---
name: tide-dispatch
description: 把一个 OpenSpec change 派发成一个 tide backlog 波次，交给 ACP worker（豆包/claude/qwen…）真跑，可绑 pack 带 persona+技能+MCP。当用户说派任务/派活/开波次/开个 backlog/dispatch 一个 change 给 agent 时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

# 派发一个 backlog 波次（tide-dispatch）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
tide 把 OpenSpec change 变成任务卡，交给 ACP worker 真跑，收敛后过 gate。一次派发 = 一个 backlog 波次，台账默认 `~/.facet/tide.db`（`--db` 可换）。

写 acceptance 判据前必读 `references/acceptance-writing.md`（gate 只执行 command 读退出码；七例假绿事故淬出的六条规则）。

## 派前确认四件
1. **隔离 worktree**：`--cwd` 指到独立 worktree。别在共享主树派——多会话并发写同仓会互相踩。
2. **change 存在且可编码**：`openspec/changes/<id>/` 里有 proposal/tasks；环境依赖型任务会被剥离并标 BLOCKED。
3. **harness 有凭证**：`facet doctor` 一次看完 node / harness / provider / 两把键；`facet harness list` 看 worker 用谁。
4. **零 worker / 无角色包也有退路**：没有可用 ACP worker → 先 `--dry-run` 验计划，真要跑用内建 `--harness dsh`（单机会话线，需 `facet provider` 的模型键）；默认角色包不存在 → 真派会被拒，给 `--pack <role-pack>`，或显式 `--no-role`（丢失实施岗约束，只用于 A/B，**不等于默认**）。

## 按计划分卡（tasks.yaml）
change 目录里有 `tasks.yaml` 时，派发器**按任务分卡**：一张卡 = 一条 task（`bl-<change>--<任务id>`），kind（implement/review/verify）、role、acceptance、`needs` 全部取自计划；`needs` 里有卡没 done 的，这张卡不会被 offer（悬空 id 会 fail-loud 写事件，不是静默等待）。计划校验不过（id 重、环、未知 kind、acceptance 空）时整轮拒派、exit 2 并点名 task/字段。
没有 `tasks.yaml` 的存量 change 退回旧路（整条 change 一张卡），报告里标 `legacy`；只有 legacy 卡的交付判据仍是 `tasks.md` 的 `- [x]`。

## 一条命令
```bash
tide dispatch --changes <change-id>[,<id2>] --repo <仓> --cwd <隔离worktree> --dry-run
# 计划没问题就去掉 --dry-run 真派
```
```text
$ tide status
facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)
```
`--dry-run` 会建波次 + 报计划、不派发，并把波次关掉——可以反复试，不留 open 波次。

## 常用变体
- **并行 lane**：`--fleet <lane>`。缺省单 lane（串行）；不同 lane 可并行，同一 lane 同时只跑一个波次。
- **跨仓成对**：`--repos left:<路径>,right:<路径>[:分支]`。每仓一张子卡，任一仓没落地就是 blocked，永不算 done。
- **换 worker**：`--harness doubao|claude` 是 agent 名（不传按 `resolveHarness`，未配置时内建 `dsh`）；运行线用 `--runner facet|acp`。`--facet-harness` 是兼容位、驱动不读取，传了不生效。
- **带 pack**：`--pack <ref> [--agent <id>]`；绑了 pack 一定走 facet runner。
- **操作员约束**：`--note "..."` 原文注入 worker 提示词；跨仓时用它指明另一仓路径。

## 退出码就是结论
- 0 全绿；1 有 blocked/failed（报告点名）；2 `tasks.yaml` 被拒（点名 task/字段，一张卡都没派）；3 防撞门拒绝或旧任务仍被 claim；4 codeable 全绿但环境尾巴还欠——不是失败，也不是全做完。

## 何时别用 tide
tide 是**波次**机制，不是调用会话的唯一入口。下面这些直接 `facet chat`：
- 单 change 的顺手改（一两个文件）：派波次的固定成本（worktree、回合、gate）远大于收益。
- 单轮问答、要一段草稿：`facet chat --prompt "..."`。
- 临时试 pack / prompt：`facet chat --pack <ref> --prompt "..."`。

要的是「留台账、过 gate、可合并的交付」，才值得 `tide dispatch`。

## 失败了怎么办
- `REPO_IN_FLIGHT`（exit 3）：目标树有别人的在途改动——换 worktree；确认是自己的树才加 `--allow-in-flight`。
- 派发失败可原样重派：驱动不会在半路留毒任务行，旧的 `bl-<change>` 行会被回收。
- 想确认到底派没派：`tide status --all` 看有没有新波次，再 `tide list --wave <id>`。
- **调豆包不要传 `--expect-json`**：那是豆包 CLI 的原生 flag，facet 不认（facet 的对应物是 `--json`）。误传时 facet CLI 会警告并按 `--json` 语义执行（tide-acp-driver-reliability 4.1/4.5）；写脚本时一律用 `--json`。

## Input
- **参数缺省**：`--changes` 缺省时，从上下文推断用户最近提到的 change 名；推断不出来就问。`--repo` 缺省用当前目录。`--cwd` 缺省在 `--repo` 下开 worktree。
- **歧义**：用户同时提到多个 change（`bl-x` 和 `bl-y`）、或波次与任务 id 混淆时，列出候选让用户选，不要猜。

## Handle states
- **If exit 0**: 全绿，报告波次 id 和卡数。
- **If exit 1**: blocked/failed，读报告点名，去 `tide ask` 问清原因再决定重派还是人工修。
- **If exit 2**: `tasks.yaml` 校验失败，点名 task 和字段——修好再派。
- **If `--dry-run`**: 计划验证通过则退出，不留 open 波次；报告计划摘要。

## Output
- **真派成功**: 向用户报告「波次已开，id=backlog-<ts>，卡数 N」，列出每张卡 change 名与角色。
- **dry-run**: 报告计划摘要（列、卡、needs），「无 open 波次，可放心改计划」。
- **失败**: 报 exit code + 报告正文（点名哪张卡哪项没过），给出下一步建议。

## Guardrails
- 不在共享主树派 `--cwd` 指向共享工作树。
- 不传 `--expect-json`（豆包 CLI 的原生 flag，facet 不认）。
- `--no-role` 不是默认——丢失实施岗约束，只用于 A/B 对照。
- 不猜 `tasks.yaml` 里悬空 needs 的卡——fail-loud，不静默等待。

## Entry types
- **Vague / 模糊**: 用户说「帮我派一下」「开个 backlog」——从上下文推断 change 缺省值。
- **Explicit / 明确点名**: 用户说「dispatch bl-facet-components --dry-run」「开波次 facet-components」——直接执行。

内部判定/flag 全表见 references/dispatch-internals.md（agent 用）。**选哪个 harness 跑 worker：必读同目录 `references/harness-matrix.md`**（启动宽窗、豆包模板、fable 红线）。