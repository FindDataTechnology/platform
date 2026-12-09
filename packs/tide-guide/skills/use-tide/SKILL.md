---
name: use-tide
description: 驱动 tide（潮汐）波次任务台账——把一个 OpenSpec change 派给 ACP worker 真跑、看收敛与 gate 判定、追问 worker、读执行轨迹。当用户说派任务/开波次/看 tide 进度/派活给 agent/tide dispatch/status 时读本技能。
---

# 驱动潮汐（tide）

tide 是一本任务台账 + 派发器：把一个 OpenSpec change 变成一张卡，交给一个 ACP worker（豆包 / claude / qwen…）真跑，跑完过一道**确定性 gate**（file-whitelist / ci / acceptance / openspec），只认 `pass` 才可合并。你不用开 dashboard——下面命令在任何 harness 里都能用。

tide **建在 facet 之上**（同一份 `~/.facet/tide.db` 台账、用 `facet chat` 跑回合）：`tide …` 和 `facet tide …` 是同一个入口，后者随 facet 一起装、无需单独配置。

## 0. 一次派发长这样

```bash
node scripts/tide.mjs dispatch --changes <change-id> --repo <仓> --cwd <worktree> \
     --harness doubao --pack <packRef>   # --pack 可选：让 worker 带该 pack 的 persona+技能+MCP
```

- `--changes` 逗号分隔的 openspec change id。
- `--cwd` 应该是**隔离 worktree**（别在共享主树跑，免得和别的会话撞）。
- `--harness` 豆包=`doubao`、claude=`claude`；不指定走 `facet harness` 的配置默认。
- `--runner facet`（默认）经 facet chat 跑；`--runner acp` 走裸 ACP adapter。

## 1. 看状态 / 进度

```bash
node scripts/tide.mjs status                 # 各波次 + 任务计数 + 是否在跑
node scripts/tide.mjs list [--wave <id>]     # 任务：id / change / status / gate
node scripts/tide.mjs show <taskId>          # 单任务 + 事件轨迹
node scripts/tide.mjs events <taskId>        # 原始 task_events
```

status 里的 `[LIVE]` 表示有 running/claimed/leased 的任务。settle 后状态 ∈ `done` / `ready` / `blocked` / `failed`。

## 2. 判读 gate（关键）

每个任务收敛后过 gate，verdict 三态：

| verdict | 含义 | 能不能当完成 |
|---|---|---|
| `pass` | 四项检查全过 | 是 |
| `fail` | 某项明确不符 | 否 |
| `unknown` | 判不出（CI 没接、页面不可达等） | **否——unknown 永远不算 pass** |

`show <taskId>` 看每一项的 status+reason。常见 `unknown`：CI 探针没接（临时 run）、change-bound 任务改了 whitelist 外的路径（不硬判）、browser-steps 页面不可达。

## 3. 追问一个 worker

```bash
node scripts/tide.mjs ask <taskId> "你跑到哪了 / 为什么 blocked"
```

它 `facet chat --resume` 接回**同一个 worker 会话**继续问，不是新开。

## 4. 读 ACP 执行轨迹（真·回放）

worker 的每一步都落在 ACP 会话 transcript 里，可随时读：

- **claude**：`~/.claude/projects/<cwd>/<sessionId>.jsonl`
- **豆包**：`~/Library/Application Support/doubao_cli/agent_mode/<id>/workspace/.sessions/<sid>/agents/<aid>/system/trajectory.jsonl`

`facet chat` 把 sessionId 记在 `<work>/.facet-acp-sessions.json`，拿去对应即可。trajectory 是 JSONL，每行一条 tool_call / tool 结果。

## 5. 纪律

- 一个 worktree 同时只跑一个 tide 波次（ledger 会拒同 fleet 的第二个 open wave）。
- 判"完成"看 gate 的 `pass`，不看 turn 自己说"我完成了"。
- 改了共享文件先提交再派，别在脏树上派活。
