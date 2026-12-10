---
name: tide-merge
description: gate pass 之后的收尾步：对账产物、合并 worker 分支、按仓库纪律同步远端、归档 change。当用户说合并/收尾/合进去/gate 过了/波次收了没/怎么把 worker 分支合进来时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.4.0"
---

# gate pass 之后：收尾合并（tide-merge）
dispatch 派、status/ask 看与追问、merge 收口。gate pass 只在台账里，分支还在 worker 的 worktree——不合等于没交付。

## 先问「能不能合」
```bash
tide show <taskId>          # 摘要头第 2、3 行直接回答：gate 人话 + 下一步
tide list --wave <waveId>   # 整波：每张卡的 status + gate
```
```text
$ tide show bl-facet-components
facet-components  · [ready]  (bl-facet-components)
gate: unknown — 判不出（不算过），先补证据；缺 file-whitelist / ci
下一步: 不能合 — tide ask bl-facet-components "补证据/接 CI 探针"，unknown 永不算过
runCwd: /Users/chengsishi/finddata/paas-facet-components-wt
```
- **gate: pass** — 摘要头写「能合」，往下走。
- **gate: unknown / block** — 摘要头写「不能合」并给出 `tide ask`，先问清哪项没过。
- **gate: 未判** — 还没收敛（running / ready），等它跑完再回来。能合要三条同时成立：gate 是 pass、产物在、分支是你的。少一条就停。

## 1. 对账：产物和台账对上
- `tide show <taskId> --json` 的 `events[]` 里最后一条 `task.gate` 带 `evidence.changedFiles`：拿它跟 worker 分支的实际改动逐个对——台账说 8 个文件，分支上就得是 8 个。
- `deliverable` 是 required 而产物缺失 = 没交付：回 tide-ask，别用合并掩盖。
- 波次台账（`closed`）与任务卡（`done`）+ gate（`pass`）是两层账，前者只说明这一轮跑完了。

## 2. 合并分支
```bash
git -C <worktree> status --porcelain      # 先看有没有别人的在途改动
git -C <worktree> add <你改的每个文件>      # 逐条列，别用 -A
git -C <worktree> commit -m "<scope>: <做了什么>"
git -C <repo> checkout <基线分支>
git -C <repo> merge --no-ff <worker-branch>
```
四条 git 纪律（都是踩过的）：
1. 只 `git add` 自己的文件，禁止 `git add -A`——并行会话常在树上留别的 change 的半成品。
2. 合并前先 `git status`：同仓多会话在跑时，确认这次 merge 不覆盖别人的提交。
3. push 被拒不 `reset`：先 `git fetch`，确认远端已含并行提交再 rebase；**绝不 `git reset --hard`**。
4. 不在共享主树上派、也不在主树上合；合并回主树前先确认主树干净。

## 3. 同步远端
```bash
git -C <repo> push origin <基线分支>
git -C <repo> log --oneline -3
```
多仓派发的要每仓都推——单边落地在 gate 里就是 blocked，补齐另一仓才算完。

## 4. 收尾
```bash
openspec validate <change-id> --strict
openspec archive <change-id>
```
- 归档前备份 `openspec/changes/<id>/specs/`。
- 波次里还有 blocked / unknown 的卡，别合完一张就宣布整波完成。

## 失败了怎么办
- gate 不是 pass：别合。`tide ask <id> "…"` 问清哪项没过。
- git 冲突：回 worktree 里解，不要在基线分支上解。
- push 被拒：按纪律 3 处理，不 reset。

内部判定/flag 全表见 references/merge-internals.md（agent 用）。
