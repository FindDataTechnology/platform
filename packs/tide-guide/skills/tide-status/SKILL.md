---
name: tide-status
description: 看 tide backlog 波次与任务进度、读收敛后 gate 判定（pass/block/unknown/env_gated_pending，unknown 与 env_gated_pending 都不算 pass）、按 taskId 读事件轨迹。当用户问 tide 进度/任务跑得怎样/为什么 blocked/gate 过没过时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.3.0"
---

# 看进度与 gate（tide-status）

```bash
tide status [--json]              # 各波次：id / fleet / status / 任务计数 / 是否在跑（[LIVE]）
tide list [--wave <id>] [--json]  # 任务：id / change / status / gate
tide show <taskId> [--json]       # 单任务 + 事件轨迹（gate 每项 status+reason）
tide events <taskId> [--json]     # 原始 task_events 数组（可直灌 jq）
```

- 波次 id 形如 `backlog-<ts>`，`fleet=` 是并行通道名（缺省 `tide-backlog`）。
- 波次 `status` ∈ `open` / `closed`；`[LIVE]` = 有 `running`/`claimed`/`leased` 的任务。
- 任务 `status` ∈ `done` / `ready` / `blocked` / `failed`（在途还有 `offered` / `claimed` / `leased` / `running`）。
- 台账默认 `~/.facet/tide.db`；`--db` 换库，`--json` 是给脚本/AI 消费的结构化面。

## gate 四态（关键纪律）

`tide show <id> --json` 里的 `task.gate`（或事件 `task.gate` 的 `detail`）长这样：

```json
{ "verdict": "unknown", "missing": ["file-whitelist", "ci"],
  "checks": [ { "id": "file-whitelist", "status": "unknown", "reason": "change-bound task touched 3 path(s) outside the derived scope (not judged)" },
              { "id": "ci", "status": "unknown", "reason": "CI probe not wired" },
              { "id": "acceptance", "status": "pass", "reason": null },
              { "id": "openspec", "status": "pass", "reason": null } ] }
```

四项检查固定为 `file-whitelist` / `ci` / `acceptance` / `openspec`。

| verdict | 含义 | 能不能当完成 |
|---|---|---|
| `pass` | 四项全 pass（`missing` 为空，`ok:true`） | **是**，唯一可合并的判定 |
| `block` | 某项明确 fail | 否 |
| `unknown` | 判不出（CI 未接、页面不可达、change-bound 任务改了声明改面外的路径） | **否——unknown 永不算 pass** |
| `env_gated_pending` | codeable 半场全过，只剩环境门尾巴没验（真机/CI/独立仓） | **否**——`ok:false`；可推进 codeable，尾巴仍欠设备轮 |

- 判「完成」只看 gate 的 `verdict === "pass"`，不看 worker 回合自己说「我完成了」。
- `missing[]` 直接点名没过的检查项，比通读 `checks` 快。
- `file-whitelist` 对 **change-bound 任务**（有 changeId）只做参考：改了声明改面外的路径记 `unknown`（gate 不窄判），不记 `fail`；不是 change 绑定的任务才按白名单硬判。
- 常见 unknown：临时 run 没接 CI 探针、browser-steps 页面不可达。
- `show` 里每项都带 `reason`，先读 reason 再下结论；要更深轨迹看 worker 的 ACP transcript（claude: `~/.claude/projects/<cwd>/<sessionId>.jsonl`）。

## 收尾

- `done` + gate `pass` → 可合并，走 tide-merge；`blocked` / `unknown` → 先 tide-ask 问清，再决定重派或人工处理；`env_gated_pending` → codeable 可推进，环境尾巴留给设备轮。
- `--json` 是给脚本/AI 消费的结构化面，人读用默认格式。

## 并行度三要素

`--limit` 默认、`TIDE_SESSION_MAX_CHILDREN`（`maxChildrenPerSession`）、`TIDE_SESSION_MAX_LIVE`（`maxLive`）三数须一致；不一致时 `scripts/verify-fleet-capacity-alignment.mjs` 红。`tide status --json` 现可读并行面：`queueHealth`（队列降级/超预算/陈旧排队）、`fleetSummary`（每 lane 的 capacity/live/waveIds）、`budgetRefusals`（conductor 最近一轮拒绝）。判读：`oldestQueuedMs>300s` ⇒ 看门狗将介入；`overBudget>0` ⇒ 超预算运行；`degraded=true` ⇒ 队列降级。
