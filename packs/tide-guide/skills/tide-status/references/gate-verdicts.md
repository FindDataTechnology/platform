# gate 判定与 JSON 形状（agent 用）

`SKILL.md` 只写「人怎么用」；这一份是判定语义与结构化面，供 agent / 脚本消费。

## gate 四态（关键纪律）

`tide show <id> --json` 里的 `task.gate`（或事件 `task.gate` 的 `detail`；台账行上通常没有 gate 列，结论在事件里）长这样：

```json
{ "verdict": "unknown", "missing": ["file-whitelist", "ci"],
  "checks": [ { "id": "file-whitelist", "status": "unknown", "reason": "change-bound task touched 108 path(s) outside the derived scope (not judged)" },
              { "id": "ci", "status": "unknown", "reason": "CI probe not wired" },
              { "id": "acceptance", "status": "pass", "reason": null },
              { "id": "openspec", "status": "pass", "reason": null } ] }
```

四项检查固定为 `file-whitelist` / `ci` / `acceptance` / `openspec`（`server/tide-gate.js` 的 `CHECK_IDS`）。

| verdict | 含义 | 能不能当完成 |
|---|---|---|
| `pass` | 四项全 pass（`missing` 为空，`ok:true`） | **是**，唯一可合并的判定 |
| `block` | 某项明确 fail | 否 |
| `unknown` | 判不出（CI 未接、页面不可达、change-bound 任务改了声明改面外的路径） | **否——unknown 永不算 pass** |
| `env_gated_pending` | codeable 半场全过，只剩环境门尾巴没验（真机/CI/独立仓） | **否**——`ok:false`；可推进 codeable，尾巴仍欠设备轮 |

- 判「完成」只看 `verdict === "pass"`，不看 worker 回合自己说「我完成了」。
- `missing[]` 直接点名没过的检查项，比通读 `checks` 快；每项都带 `reason`，先读 reason 再下结论。
- `file-whitelist` 对 **change-bound 任务**（有 changeId）只做参考：改了声明改面外的路径记 `unknown`（gate 不窄判），不记 `fail`；不是 change 绑定的任务才按白名单硬判。
- 常见 unknown：临时 run 没接 CI 探针、browser-steps 页面不可达。
- 更深轨迹看 worker 的 ACP transcript（claude: `~/.claude/projects/<cwd>/<sessionId>.jsonl`）。

## 人读渲染读的是哪份数据

`scripts/tide.mjs` 的 `gateView(task, events)`：先读台账行 `task.gate`，**没有再回落到最后一条 `task.gate` 事件的 `detail`**。台账行常常没有 gate 列（结论只写在事件里），只看行会把一个已判 `unknown` 的任务显示成「未判」——这正是本层要消掉的谎。

## --json 形状

- `tide status --json` → `{ db, waves: [ { waveId, fleetId, status, capacity, tasks, counts, changes: [{changeId,title}], live, queueHealth, fleetSummary, budgetRefusals, pairing } ], envGatedTails: [] }`；永远全量，不受 `--all` / 默认 10 条影响。
- `tide list --json` → `{ db, waves: [ { waveId, tasks: [...] } ] }`；永远全量。
- `tide show <id> --json` → `{ task: { taskId, changeId, status, attempt, gate, deliverable, runCwd }, events: [...] }`；事件全量。
- `tide events <id> --json` → 事件**数组本身**，可直接灌 `jq`。
- `tide budget status --json` → `{ db, free, perHourRemaining, childrenRemaining, limits, refusals }`。

## queueHealth 判读（九键）

`status --json` 的 `queueHealth`（缺省补 0，不编造）：

| 键 | 含义 | 判读 |
|---|---|---|
| `queued` / `running` | 排队 / 在跑 | 常态 |
| `oldestQueuedMs` | 最老排队时长 | `>300s` ⇒ 看门狗将介入 |
| `overBudget` | 超预算运行数 | `>0` ⇒ 有任务越过容量在跑 |
| `degraded` | 队列降级 | `true` ⇒ 队列降级（先看 budget） |
| `queuedExempt` / `superseded` / `droppedStale` / `stalledIgnitions` | 豁免 / 被取代 / 陈旧丢弃 / 点火卡住 | 异常计数，涨了要查 |

## 并行度三要素

`--limit` 默认值、`maxChildrenPerSession`（env `TIDE_SESSION_MAX_CHILDREN`）、`maxLive`（env `TIDE_SESSION_MAX_LIVE`）三数须一致；不一致时 `scripts/verify-fleet-capacity-alignment.mjs` 红。三者的位置与默认值见 `packs/tide-guide/skills/tide-dispatch/references/dispatch-internals.md`。
