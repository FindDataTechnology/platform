---
name: tide-merge
description: gate pass 之后的收尾步：先跑 tide admit 过合并准入（exit 0 才可合），再把合并派给主理人（--role steward）回合、对账产物、轻推远端、归档 change。当用户说合并/收尾/合进去/gate 过了/波次收了没/怎么把 worker 分支合进来时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

# gate pass 之后：收尾合并（tide-merge）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

gate pass 只在台账里，分支还在 worker 的 worktree——不合等于没交付。

合并本身是代码集成；若收尾还要触发**生产发布 / 删除 / 对外副作用动作**，走 `facet-governance` 的动作治理边界（按环境绑定 `production-release-approval` 等模式，审批经 `facet attention` 的 `action_approval`，执行后 `consume-approval`），不要绕过动作权限直接执行。详见 `docs/action-governance.md`。

流程模板核对：`tide flow resolve <changeId>` 必须落在含 `merge` 节点的流程（`tide-standard` / `tide-fast-fix` / `tide-env-gated`）；`tide-quick`（`tide-hotfix`）没有 merge 节点，不能走 steward 合并。已 landed 的 change 用 `tide closeout --apply` 确定性收口（默认 dry-run，反复幂等）。

> 开发模式 Sprint（fast-sprint/bdd/ddd/tdd/hybrid 等）的包不走本技能的 change admit/steward 合并：由 sprint 串行集成/自动落地（`facet sprint integrate|land`）完成，见 `tide-sprint`。

## 0. admit 定生死
```bash
tide admit --change <changeId>      # exit 0 才可合；exit 1 不可合（缺失: 点名）
```
- **exit 0**：三段齐（implement done+gate pass / review pass / verify pass 或环境尾巴）→ 进 0.5。
- **exit 1**：`缺失:` 点名哪张卡哪段没过——`tide ask <id> "补证据"`，**不许口头放行**；若点名 `verify-evidence-bundle` / provenance / 映射快照，先读 `tide-evidence` 修受管映射并重新映射，不许手改 `verify-evidence/` 下已落盘快照。
- **exit 2**：用法错 / 台账读不到 / 留痕写不进——都不算过。

## 0.5 合并是 steward 回合，不是本会话的手
```bash
tide dispatch --changes <changeId> --role steward --repo <repo> --cwd <worktree>
```
steward 在 worktree 里 cherry-pick → validate+archive → 回推基线分支。**任何会话都不许自己 `git merge` 一个 change 分支**；被拒不 reset（先 fetch 再 rebase）。

## 1. 对账
- `tide show <taskId> --json` 的 `task.gate.evidence.changedFiles` 与 worker 分支逐一对数。
- 证据链对账：change 若走 CI 证据，确认 `openspec/changes/<id>/notes/verify-evidence-map.json`、`notes/verify-evidence/{bundle.json,import-receipt.json,mapping-spec.json,mapping-resolution.json}` 随 change 归档且未被手改；`tide-map-evidence.mjs --list-mappings --workspace <worktree>` 应为已映射、校验通过。
- `deliverable=required` 而产物缺失 = 没交付：回 tide-ask，别用合并掩盖。

## 2. 收尾
`openspec validate <id> --strict && openspec archive <id>`（归档前备份 specs）；多仓派发每仓都要推。已 landed 的 change 优先走 `tide closeout --apply`：校验祖先链后在临时 worktree 归档、写回 `phase=archived` 并关闭 merge 卡；失败不 force push。

## Input
`--change` 缺省从上下文推断最近 changed 的 change id；`--wave` 缺省取最近活跃波次。多 change 同时待合→让用户点名，不要猜。

## Handle states
- **If admit exit 0**: 派 steward 回合。
- **If admit exit 1**: `缺失:` 点名补证据后再跑。
- **If admit exit 2**: 检查参数和台账位置。
- **If git 冲突**: 回 worktree 解，`git diff --check` + 受影响单测过再继续。

## Output
完成后面向用户报告：
- 合并成功：报告「change <id> 已合并」+ 文件数 + `git log --oneline -3` + 归档结果。
- admit 不可合：报告「不可合」+ 逐项 `缺失:` + 补证据路径。

## Guardrails
- 任何会话不许自己 `git merge` change 分支——只派 steward 回合。
- 不合 gate 非 pass 的分支；不用 `git reset --hard`；不写共享主树的提交（worktree 是唯一写面）。

## Entry types
- **模糊**（「这波能收了没」）→ 从最近 wave/status 推断。
- **点名**（「merge bl-…」）→ 直接执行。

内部判定/flag 全表与完整操作手册见 references/merge-internals.md（agent 用）；harness 选择见同包 tide-dispatch 的 harness-matrix.md（agent 用）。
