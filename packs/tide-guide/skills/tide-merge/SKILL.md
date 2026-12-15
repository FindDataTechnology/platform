---
name: tide-merge
description: gate pass 之后的收尾步：先跑 tide admit 过合并准入（exit 0 才可合），再把合并派给主理人（--role steward）回合、对账产物、轻推远端、归档 change。当用户说合并/收尾/合进去/gate 过了/波次收了没/怎么把 worker 分支合进来时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

# gate pass 之后：收尾合并（tide-merge）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试（后两级与第一级语义等价）；档位与降级见 `tide-onboard`。
dispatch 派、status/ask 看与追问、merge 收口。gate pass 只在台账里，分支还在 worker 的 worktree——不合等于没交付。

## 0. 合并前先跑 tide admit
```bash
tide admit --change <changeId>      # 读台账三证据给 verdict；--json 给结构化面
```
- **exit 0 才可合**：implement done 且 gate pass、review pass、verify pass（或环境尾巴待验）三段齐，才进下面 0.5-4。
- **exit 1 不可合**：`缺失:` 点名哪张卡哪段没过（如 `bl-x--2.1:review`）——停下 `tide ask <id> "补证据"` 补完再跑，**不许口头放行**。
- **exit 2**：用法错、台账读不到或留痕写不进（含该 change 无任务行）；都不算过。
```text
$ tide admit --change facet-components
tide admit: facet-components — 可合（波次 backlog-…）
  implement facet-components--1.1  status=done gate=pass
  review    facet-components--2.1  verdict=pass
  verify    facet-components--3.1  verdict=pass gate=pass
  缺失: （无）
```
每次求值都在实现卡上留一条 `task.merge_admission` 事件：合并前问过谁、缺什么，台账里有据。

## 0.5 主理人回合：合入派给 steward
admit exit 0 之后，合并是 **tide-steward 岗位的回合**，不是协调者会话里的手工动作：
```bash
tide dispatch --changes <changeId> --role steward --repo <repo> --cwd <worktree> \
  --note "admit: 三段齐（<admit 输出摘要>）"
```
- steward 在 worktree 里 cherry-pick / fast-forward worker 分支 → `openspec validate <id> --strict && openspec archive <id>` → 回推基线分支；产物与台账由它交回。这条通路走 legacy 单卡 change；`tasks.yaml` 分卡的合并回合见 5.1 的 merge 占位卡。
- **协调者纪律**：任何会话都不许自己 `git merge` 一个 change 分支；只派主理人回合、收编结果，被拒就 `tide ask` 补证据。`--role steward` 的 claim role 落 `tide-steward`。

## 1. 再说单卡 gate
```bash
tide show <taskId>          # 摘要头第 2、3 行：gate 人话 + 下一步
tide list --wave <waveId>   # 整波：每张卡的 status + gate
```
- **gate: pass** 往下走；**unknown / block** 先 `tide ask` 问清哪项没过；**未判** 等它跑完。能合要三条同时成立：gate 是 pass、产物在、分支是你的。

## 2. 对账：产物和台账对上
- `tide show <taskId> --json` 最后一条 `task.gate` 的 `evidence.changedFiles` 跟 worker 分支逐一对——台账说 8 个文件，分支上就得是 8 个。
- `deliverable` 是 required 而产物缺失 = 没交付：回 tide-ask，别用合并掩盖。波次 `closed` 与任务 `done`+gate `pass` 是两层账。

## 3. 合并分支（steward 回合内执行）
```bash
git -C <worktree> status --porcelain   # 先看有没有别人的在途改动
git -C <worktree> add <你改的每个文件>   # 逐条列，别用 -A
git -C <worktree> commit -m "<scope>: <做了什么>"
git -C <repo> checkout <基线分支> && git -C <repo> merge --no-ff <worker-branch>
```
四条 git 纪律（都是踩过的）：
1. 只 `git add` 自己的文件，禁止 `git add -A`——并行会话常在树上留别的 change 的半成品。
2. 合并前先 `git status`：同仓多会话在跑时，确认这次 merge 不覆盖别人的提交。
3. push 被拒不 `reset`：先 `git fetch`，确认远端已含并行提交再 rebase；**绝不 `git reset --hard`**。
4. 不在共享主树上派、也不在主树上合；合并回主树前先确认主树干净。

## 4. 同步远端、收尾
```bash
git -C <repo> push origin <基线分支> && git -C <repo> log --oneline -3
openspec validate <change-id> --strict && openspec archive <change-id>
```
- 多仓派发的要每仓都推——单边落地在 gate 里就是 blocked，补齐另一仓才算完。
- 归档前备份 `openspec/changes/<id>/specs/`；波次里还有 blocked / unknown 的卡，别合完一张就宣布整波完成。
- 失败：gate 不是 pass 就别合；git 冲突回 worktree 解；push 被拒按纪律 3。

## Input
- **参数缺省**：`--change` 缺省时从上下文推断最近一条 changed 的 change id；波次已 closed 时从 `tide status` 取。`--wave` 缺省用最近活跃波次。
- **歧义**：多个 change 同时 gate pass 待合——让用户点名合哪个，不要猜。

## Handle states
- **If admit exit 0**: 三段齐，进 0.5 派 steward 回合。
- **If admit exit 1**: 不可合——`缺失:` 点名哪张卡哪段没过，`tide ask` 补证据后再跑。
- **If admit exit 2**: 用法错或台账读不到——检查参数和台账位置。
- **If git 冲突**: 回 worktree 手解解，解完 `git diff --check` + 受影响单文件测试都过再 continue。

## Output
- **合并成功**: 报告「change <id> 已合并」，列出合并的文件数、`git log --oneline -3` 输出、归档结果。
- **admit 不可合**: 报告「不可合」，列出 `缺失:` 每项，给补证据路径。

## Guardrails
- 任何会话不许自己 `git merge` change 分支——只派 steward 回合。
- 不合 gate 不是 pass 的分支。
- 不用 `git reset --hard`（先 fetch，确认远端已含并行提交再 rebase）。
- 不写共享主树上的提交（worktree 是唯一写面）。

## Entry types
- **Vague / 模糊**: 用户说「这波能收了没」「合进去吧」——从最近 wave/status 推断。
- **Explicit / 明确点名**: 用户说「merge bl-facet-components」「admit <id> 后合」——直接执行。

内部判定/flag 全表见 references/merge-internals.md（agent 用）。harness 选择与陷阱见同包 `tide-dispatch` 的 `harness-matrix.md`（agent 用）。
