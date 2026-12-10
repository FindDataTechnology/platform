---
name: tide-merge
description: gate pass 之后的收尾步：对账波次台账、合并 worker 分支、按仓库纪律同步远端、归档 change。当用户说合并/收尾/合进去/gate 过了/波次收了没/怎么把 worker 分支合进来时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.3.0"
---

# gate pass 之后：收尾合并（tide-merge）

tide 循环的第四段。dispatch 派、status/ask 看与追问、**merge 收口**——gate `pass` 只在台账里，分支还在 worker 的 worktree 里，不合等于没交付。

`allowed-tools` 比前三个 tide 技能多一个 `git`：合并这一步只能靠 git 做。

## 0. 先判能不能合

```bash
tide show <taskId> --json     # 读 task.gate：verdict / missing / checks[].reason
tide list --wave <waveId>     # 整波：每个任务 status + gate
```

| gate.verdict | 能不能合 | 下一步 |
|---|---|---|
| `pass` | **能**（`missing` 为空，`ok:true`） | 往下走 |
| `block` | 不能 | 读 `reason`；修不了就重派，别硬合 |
| `unknown` | 不能 | 先补证据（接 CI 探针 / 看清哪项判不出）；unknown 永不算 pass |
| `env_gated_pending` | 默认不能 | codeable 半场可推进，但设备尾巴未验；只有 conductor 显式 `allowEnvGatedPending` 才放行，且四项 check 仍须全 pass |

- 合并准入由 gate 的 `assertMergeAllowed` 把门：**只有 conductor 角色能合**，其他角色返回 `MERGE_REQUIRES_CONDUCTOR`；`env_gated_pending` 即使放行，也只是「推进 codeable」，绝不把环境任务记成 pass。
- worker 回合里说「我完成了」不是证据；台账里的 `pass` 才是。

## 1. 对账：先让产物和台账对上

```bash
tide show <taskId> --json     # deliverable / gate.evidence.changedFiles / 事件轨迹
tide status                   # 该波次是否已 closed，同 fleet 有没有别的 open 波次
```

- 拿 `gate.evidence.changedFiles` 跟 worker 分支上的实际改动对一遍：台账说改了 8 个文件、分支上是 8 个，才算收敛产物对得上。
- `deliverable` 是 `required` 的任务，产物缺失就是没交付——回 tide-ask，不要靠合并掩盖。
- 波次台账（`backlog-<ts>`）与任务树是两层账：波次 `closed` 只说明这一轮跑完了，任务 `done` + gate `pass` 才说明这张卡成了。

## 2. 合并分支（按仓库纪律）

```bash
git -C <worktree> status --porcelain          # 先看有没有别人的在途改动
git -C <worktree> add <你改的每个文件>          # 逐条列，别用 -A
git -C <worktree> commit -m "<scope>: <做了什么>"
git -C <repo> checkout <基线分支>
git -C <repo> merge --no-ff <worker-branch>
```

四条纪律，都是踩过的：

1. **只 `git add` 自己的文件，禁止 `git add -A`**：并行会话常在树上留别的 change 的在途改动，一把抓会把别人的半成品提交进去。
2. **并行会话防撞**：合并前 `git status` 看目标分支/工作树；同一仓多会话在跑时，先确认这次 merge 不覆盖别人的提交。
3. **push 被拒不 `reset`**：远端拒绝（non-fast-forward）说明基线动了——先 `git fetch`，用
   `python3 <infra>/tools/verify_ref_fresh.py --ref <ref> --must-contain <并行 sha>` 或 `git merge-base --is-ancestor` 确认远端已含并行提交，再 rebase/重放；**绝不 `git reset --hard` 覆盖别人的提交**（本仓 2026-12-01 真撞过：用过期基线覆盖了并行提交，事后手工恢复）。
4. **别在共享主树上派、也别在主树上合**：worktree 隔离是派发前提，合并回主树前确认主树干净。

## 3. 同步远端

```bash
git -C <repo> push origin <基线分支>
git -C <repo> log --oneline -3                # 确认落地
```

- 推完再回头看一次 `tide show <taskId> --json`：`deliverable` 的 evidence 若是按分支/sha 记的，确认它指向已推的提交。
- 多仓（`--repos` 成对派发）要**每仓都推**；单边落地在 gate 里就是 `blocked(unpaired_cross_repo)`，合并阶段补齐另一仓再算完。

## 4. 收尾

```bash
openspec validate <change-id> --strict        # 合完再验一次 change 自身契约
openspec archive <change-id>                  # 需要归档时：specs 进 openspec/specs/
```

- 归档前按工作区纪律备份 `openspec/changes/<id>/specs/`。
- 更新台账类文档（如 `docs/registry-maintenance.md` 的发布记录）再收工；别让「已合并」只活在聊天记录里。
- 波次里还有 `blocked` / `unknown` 的卡，不要合完一张就宣布整波完成。

## 反例（别这么干）

- gate `unknown` 就合并，理由是「测试本地绿了」——unknown 的定义就是「判不出」，本地绿不是 CI 绿。
- `env_gated_pending` 直接记 pass——环境尾巴没验，设备轮还要跑。
- `git add -A` 一把提交——把并行会话的在途 change 一起带走。
- push 被拒后 `reset --hard` 到本地——覆盖远端别人的提交，不可逆。

示例里的 `<worktree>` / `<repo>` / `<worker-branch>` / `<change-id>` 是占位符，按台账与分支实际值替换。
