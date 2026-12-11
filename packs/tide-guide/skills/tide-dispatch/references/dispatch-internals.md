# 派发 flag 全表与容量语义（agent 用）

`SKILL.md` 只给最小命令与常用变体；这一份是完整 flag、退出码与并行度三要素。

## 全部已上线 flag

```bash
tide dispatch --changes <id>[,<id2>] --repo <仓> --cwd <worktree> \
     [--runner facet|acp] [--facet-harness dsh|acp] \
     [--harness doubao|claude] [--model <m>] \
     [--pack <packRef> [--agent <id>]] \
     [--fleet <lane>] [--repos id:path[:branch],...] \
     [--limit <n>] [--note "..."] \
     [--dry-run] [--allow-in-flight]
```

| flag | 缺省 | 用途 |
|---|---|---|
| `--fleet <lane>` | `tide-backlog` | 并行通道（lane）。**一个 fleet 同时只开一个波次**；不同 fleet 可并行。缺省 = 单 lane，即老的串行行为 |
| `--repos id:path[:branch],…` | 无 | 跨仓成对派发。给 ≥2 条时，每个 change 按仓扇出成子卡、共享一个 `pairId`；任一仓没落地 → `blocked(unpaired_cross_repo)`，永远不算 done |
| `--runner facet\|acp` | `facet` | worker 走哪条执行线：`facet` = `facet chat --harness acp --json` 的回合；`acp` = 裸 ACP 子进程（A/B 用） |
| `--facet-harness dsh\|acp` | **当前实现未读取**（兼容 flag） | 设计意图是透传给 `facet chat --harness`（运行线）；`tide-run-backlog` 没有它的读取点，传了不生效——运行线实际由 `--harness` 那一行的解析结果决定 |
| `--harness doubao\|claude` | 由 `resolveHarness` 决定：显式 > agent > pack > 全局 default > **内建 dsh** | worker 用哪个 **agent**（与上一行不同义）。不传且没配置时 = 内建 dsh（`facet/cli/harness-config.mjs` 的 builtin），不是 `doubao` |
| `--model <m>` | 解析默认 | 透传给 `facet chat --model` |
| `--pack <ref> [--agent <id>]` | 无 | worker 带 pack 的 persona+技能+MCP。**绑了 pack 一定走 facet runner**，`--runner acp` 被忽略 |
| `--limit <n>` | `4` | 这一轮最多派几个任务（波次 capacity） |
| `--note "..."` | 无 | 操作员约束，**原文注入 worker 提示词**；跨仓时用它指明另一仓路径 |
| `--dry-run` | 关 | 建波次 + 报计划，不派发 |
| `--allow-in-flight` | 关 | 目标树有脏文件/刚有提交时放行 |

> 缺省链只有一处真源：`resolveHarness`（`facet/cli/harness-config.mjs`）。不传 `--harness` 时不要把 `doubao` 当默认值写进脚本或排查笔记——没配 harness 配置、也没有 agent/pack 覆盖时，落到的是**内建 dsh**。`--facet-harness` 只是命令行兼容位：`tide.mjs` 会原样传给驱动，但驱动侧没有读取点，别指望它切运行线。

`--fleet` 并行示例（两个 lane 同时跑）：

```bash
tide dispatch --changes a --repo <r> --cwd <w1> --fleet lane-a --dry-run
tide dispatch --changes b --repo <r> --cwd <w2> --fleet lane-b --dry-run
```

跨仓成对派发：

```bash
tide dispatch --changes <id> --repo <左仓> --cwd <worktree> \
     --repos left:<左仓路径>,right:<右仓路径>[:分支] \
     --note "右仓在 <右仓路径>；只改各自 change 点名的文件" --dry-run
```

## 退出码

| code | 含义 |
|---|---|
| 0 | 全部任务走到 done |
| 1 | 有任务 blocked/failed——报告会点名是谁 |
| 3 | 防撞门拒绝 / 旧任务仍被 claim，没派出去（`REPO_IN_FLIGHT`） |
| 4 | codeable 全绿，但环境门尾巴还欠（`env_gated_pending`）——不是失败，也绝不是「全做完」 |

## 并行度三要素对齐（改之前先读）

并行度由三个数共同决定，必须同时改、保持一致（`scripts/verify-fleet-capacity-alignment.mjs` 会在不一致时红）：

| 数 | 位置 | 默认 | env 覆盖 |
|---|---|---|---|
| `--limit` 默认值 | `tide dispatch` / `tide-run-backlog` 的 flag 字面量 | 4 | —（flag 本身） |
| `maxChildrenPerSession` | session budget（`sessionBudgetLimits()`） | 4 | `TIDE_SESSION_MAX_CHILDREN` |
| `maxLive`（并行 lane 上限） | session budget | 7 | `TIDE_SESSION_MAX_LIVE` |

- 要调并行度：改 flag 默认 + 改 env + 改部署配置三处一起；只改一处 = 你以为的扇出和实际扇出不同。
- 本机（8GB Mac）实测：doubao lane 并发 ≤3-4 条；更多会让部分会话完全空转（`opening_only_no_deliverable` 且无 trajectory）。claude harness 更稳。

## 派发器的其它事实

- 环境依赖型任务（真机 / CI 结论 / 独立仓）会被分类剥离出验收标准，并在 prompt 里标 BLOCKED——worker 不该假勾，你也不该期待它做完这些。
- 派发失败可原样重派：驱动不会在半路留毒任务行（旧 `bl-<change>` 行会被回收；有 active claim 时拒绝，exit 3）。
- `tide dispatch` 委托 `scripts/tide-run-backlog.mjs`，同一个 `--db`；`tide budget status` 看 session 预算与拒绝记录。
