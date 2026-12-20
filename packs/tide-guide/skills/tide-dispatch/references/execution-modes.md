# 派发/执行机制（能力目录，不是固定路由）

派发本质上是一组能力和机制，不是一套写死的流程。智能体先看现场（change 体量、
数量、是否同一目标、同仓/白名单冲突），再选择下面任意一种机制，并说明理由。

## 三种机制

| 机制 id | 是什么 | 什么时候用 | 怎么调用 |
| --- | --- | --- | --- |
| `single` | 单 change 独立 worktree / lane / gate / merge | **大 change**（acceptance≥3 或 files≥4）、跨模块或高风险、没有小批同伴 | `tide dispatch --changes <id> --repo <r> --cwd <隔离 worktree>` |
| `small-batch` | 2–5 个**小 change**共用一次 lane（`--changes a,b,c`） | 同仓、同 kind / 同领域亲和、文件白名单互不相交、每个都是小 change | `tide dispatch --changes <id1>,<id2>,... --repo <r> --cwd <隔离 worktree>` |
| `goal-session` | 一个 owner 会话领目标，自己或开子代理/ACP 会话处理多个相关 change | 同一目标/需求下有很多 change（尤其 >5 个），需要共享上下文和连续决策 | 读 `tide-goal` / `tide-flow`，owner 用 `tide status/list`、`tide dispatch`、子代理或 ACP 编排 |

## 硬边界（自动 planner 已守）

- **小 change 合批，大 change 单走**：单个 change 的 live implement 卡合计
  `acceptance≥3` 或 `files≥4` 即大 change（`isBigCard` / `isBigCardTask` 同口径）。
  `batchPlanOf` 会把大卡放进 `axis=standalone, size=big` 的单卡批，
  `planDispatchBatches` 再还原为原来的 standalone launch，绝不混进小批。
- `goal-session` 里也可以协调大 change，但大 change 仍按 `single` 独立执行，
  不因放进同一个目标就拖长小 change 的交付。
- 不论选哪种机制：不绕过 gate、不手写 SQL 改台账、不自行 `git merge` change 分支
  （合并派 `--role steward`）。

## 先看现场信号

```bash
tide dispatch-modes                    # 完整机制目录（人读）
tide dispatch-modes --json             # 给智能体/脚本读
tide dispatch-modes --change <id>      # 读台账判体量，给该 change 的建议与不适用项
tide dispatch-modes --change <id> --peers 3 --goal --json
```

`--change` 的体量来自该 change 台账里的 live implement 卡（acceptance 数、文件白名单
并集）。`--peers` 由操作者/智能体按当前池子里的候选小 change 数传入，`--goal` 表示
同目标的多 change 编排场景。输出里的 `recommendedMode` 只是建议，`agentChoice: true`
表示由智能体按实际现场决定。

## 典型选择

- 一个 acceptance 5 条的 change：`single`。
- 同仓 3 个各 1–2 条判据、白名单不冲突的小 change：`small-batch`。
- 一个需求下 8 个互不冲突的小 change + 其中 1 个大 change：owner 会话走
  `goal-session` 统筹，8 个小 change 可分小批（或每小批 dispatch），大 change
  单独 `single`。
- 不确定时：先 `tide dispatch-modes --change <id> --json` 看输出，再决定并留痕。