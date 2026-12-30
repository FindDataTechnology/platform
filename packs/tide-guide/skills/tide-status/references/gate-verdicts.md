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

## 本机实跑样本（正文示例迁移至此）

```text
$ tide status
facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)

$ tide list --wave backlog-1796902416147
# facet-components  (backlog-1796902416147)
  facet-components  · [ready]  gate=unknown  (bl-facet-components)

$ tide show bl-facet-components
gate: unknown — 判不出（不算过）；下一步: 不能合 — tide ask <id> "…"
runCwd: …/paas-facet-components-wt · 事件: 共 11 条（--all 看全量）
```

## 等进度：tide watch 全旗标（2026-12-13 起正文的指针落点）

- `tide watch --since <iso|epoch-ms> --follow`：常驻事件读者，每行一条
  `TASK <id> -> done|blocked|failed|cancelled` 或 `WAVE <id> closed`；
  `--follow` 永不自行退出（关完所有波次也不退）。
- `tide watch --once --json`：脚本取一批（游标随输出返回）。
- 用户原话（2026-12-13）：「应该是他完成后主动通知你啊，你到这挂个定时任务，
  是很奇怪的行为」——判据来源 `tide.mjs` 的 tide-watch-notify 1.1 注释：
  coordinator used to learn "the lane finished" by sleeping and polling。
- 需要「某个 change 全 done 时叫我」：`tide watch --follow | grep <change>`，
  不是 `while :; do sleep; tide status; done`。

## 读面与 blocked 归因（2026-12-25 由正文迁入）

流程模板只读面：

```bash
tide flow summary          # 活跃 change 流程分布（按模板计数 + phase 分布 + 未知显式模板）
tide flow resolve <change> # 该 change 的 flowId/选择原因/traits/节点链
```

`/api/tide/runtime?view=summary` 的 `summary.flows` 与 `tide flow summary` 共用 `summarizeFlowSelections` 同一裁决口径；`flow_template_unknown` 是 fail-closed 异常，必须点名。

### 先看 `data:` 行（2026-12-24 读面统一，必读）
`tide status` 首屏两行：`code:`（source 源码树 / bundle 安装包）、`data:`（`postgres user@host:port/db` = 活台账；`sqlite 快照 …` = 冻结旧数据）。
- **`data:` 是 sqlite 快照时，你看到的波次/状态是旧的**（看不到今天的波次 ≠ 没派新任务；这是 2026-12-24 误判的根因）。真实进程没有 `TIDE_PG_*` 时自动读 `~/.facet/tide-pg.env`（与泵同一本活台账，见 `lib/tide-pg-url.js`）；文件被删/清空才退回 `~/.facet/tide.db`。先修数据源再下结论。
- 报数/归因前先念出 `data:` 行；`tide list --json | grep <change>` 返回 0 条也要先确认不是 sqlite 快照。

### blocked / 「没在跑」必读（别只看 status 行）
- **gate 缺哪项看 `task.gate.checks` 明细**（`tide show` 只显示摘要，lint fail / acceptance fail / ci unknown 逐项在那）：台账查 `SELECT detail FROM task_events WHERE task_id='<id>' AND kind LIKE 'task.gate%' ORDER BY id DESC LIMIT 1`（`detail.checks[*].{id,status,reason}`）。
- **是不是真在跑看 `session_budget WHERE closed_at IS NULL`**（live 会话才是真实并发；槽位面板的 working 数不是会话数）；`session_budget_refusals` 记 `max-live-sessions` 等拒绝——波次会因此一卡未跑就空退（`offered` + 预算拒绝）。
- 报「在推进」前必须同时读到：`task.gate.checks` 明细 + live `session_budget` 行；两者缺一就说不知道。
