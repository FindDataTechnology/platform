---
name: tide-dispatch
description: 把一个 OpenSpec change 派发成一个 tide backlog 波次，交给 ACP worker（豆包/claude/qwen…）真跑，可绑 pack 带 persona+技能+MCP。当用户说派任务/派活/开波次/开个 backlog/dispatch 一个 change 给 agent 时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.3.0"
---

# 派发一个 backlog 波次（tide-dispatch）

tide 把 OpenSpec change 变成任务卡，交给 ACP worker 真跑，收敛后过确定性 gate。一次派发 = 一个 **backlog 波次**（台账里的 waveId 就是 `backlog-<ts>`），落 `~/.facet/tide.db`（`--db` 可换）。

派发前确认三件事：**隔离 worktree、change 存在且可编码、harness 有凭证**。

## 最小派发

```bash
tide dispatch --changes <change-id>[,<id2>] --repo <仓> --cwd <隔离worktree>
```

- `--cwd` 必须是**隔离 worktree**，别在共享主树派（多会话并发写同仓会互相踩）。
- 先 `--dry-run` 看计划（分类、跳过项、解析出的 harness）再真派；dry-run 会把波次关掉，不留 open 波次。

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
| `--fleet <lane>` | `tide-backlog` | 并行通道（lane）。**一个 fleet 同时只开一个波次**；不同 fleet 可并行跑。缺省 = 单 lane，即老的串行行为 |
| `--repos id:path[:branch],…` | 无 | 跨仓成对派发。给 ≥2 条时，每个 change 按仓扇出成子卡、共享一个 `pairId`；任一仓没落地 → `blocked(unpaired_cross_repo)`，永远不算 done |
| `--runner facet\|acp` | `facet` | worker 走哪条执行线：`facet` = `facet chat --harness acp --json` 的回合；`acp` = 裸 ACP 子进程（A/B 用） |
| `--facet-harness dsh\|acp` | `acp` | 透传给 `facet chat --harness`（运行线，见 facet-chat） |
| `--harness doubao\|claude` | `doubao` | worker 用哪个 **agent**（注意与上一行不同义） |
| `--model <m>` | 解析默认 | 透传给 `facet chat --model` |
| `--pack <ref> [--agent <id>]` | 无 | worker 带 pack 的 persona+技能+MCP。**绑了 pack 一定走 facet runner**，`--runner acp` 被忽略 |
| `--limit <n>` | `4` | 这一轮最多派几个任务（波次 capacity） |
| `--note "..."` | 无 | 操作员约束，**原文注入 worker 提示词**；跨仓时用它指明另一仓路径 |
| `--dry-run` | 关 | 建波次 + 报计划，不派发 |
| `--allow-in-flight` | 关 | 目标树有脏文件/刚有提交时放行（见下） |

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

## 派前自查

```bash
tide status                # 已有同 fleet 的 open 波次？一个 fleet 同时只跑一个
facet doctor               # node/harness/provider/两把键/tide 台账，一次看完
facet harness list         # worker 用谁、凭证就绪没
```

- 环境依赖型任务（真机/CI 结论/独立仓）会被分类剥离出验收标准并在 prompt 里标 BLOCKED——worker 不该假勾，你也不该期待它做完这些。
- 目标 repo 有在途改动（脏文件多/刚有提交/分支不像自己起的）→ 换 worktree；确认是自己的树再加 `--allow-in-flight`，否则会被防撞门拒（`REPO_IN_FLIGHT`，exit 3）。
- 派发失败可原样重派：驱动不会在半路留毒任务行（旧 `bl-<change>` 行会被回收；有 active claim 时拒绝，exit 3）。

## 退出码（读它，别只看有没有报错）

| code | 含义 |
|---|---|
| 0 | 全部任务走到 done |
| 1 | 有任务 blocked/failed——报告会点名是谁 |
| 3 | 防撞门拒绝 / 旧任务仍被 claim，没派出去 |
| 4 | codeable 全绿，但环境门尾巴还欠（`env_gated_pending`）——不是失败，也绝不是「全做完」 |

## 派完

轮询 `tide status`（`[LIVE]` 标记在跑），细节用 tide-status；要追问 worker 用 tide-ask；gate `pass` 后的合并收尾用 tide-merge。

## 何时不用 tide

tide 是**波次**机制，不是调用会话的唯一入口。以下情况别开波次，直接 `facet chat`：

- **单一 change 的顺手改**：一个文件两行字，派波次的固定成本（worktree、回合、gate）远大于收益。
- **单轮问答**：问一句、要个解释或一段草稿，`facet chat --prompt "..."` 就够。
- **临时试跑**：想验证某个 prompt/pack 的效果，用 `facet chat --pack <ref> --prompt "..."` 跑一轮。

要的是「留台账、过 gate、可合并的交付」，才值得 `tide dispatch`。

## 并行度三要素对齐（改之前先读）

并行度由三个数共同决定，必须同时改、保持一致（`scripts/verify-fleet-capacity-alignment.mjs` 会在不一致时红）：

| 数 | 位置 | 默认 | env 覆盖 |
|---|---|---|---|
| `--limit` 默认值 | `tide dispatch` / `tide-run-backlog` 的 flag 字面量 | 4 | —（flag 本身） |
| `maxChildrenPerSession` | session budget（`sessionBudgetLimits()`） | 4 | `TIDE_SESSION_MAX_CHILDREN` |
| `maxLive`（并行 lane 上限） | session budget | 7 | `TIDE_SESSION_MAX_LIVE` |

- 要调并行度：改 flag 默认 + 改 env + 改部署配置三处一起；只改一处 = 你以为的扇出和实际扇出不同。
- 本机（8GB Mac）实测：doubao lane 并发 ≤3-4 条；更多会让部分会话完全空转（`opening_only_no_deliverable` 且无 trajectory）。claude harness 更稳。
