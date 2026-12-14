# 调度岗巡检 — 2026-12-12（23:01–23:23 CST）

> 载体卡：`bl-tide-dispatcher-inspection--1.1`（role=tide-dispatch）
> 基线：`3a6976f0c`（分支 `drive/dispatcher-ins`）
> 台账：`~/.facet/tide.db`；读面命令见每节末尾，全部只读。

本轮回答 proposal 的判据四问：inspect 数字 / skip 审查 / ci-only 会话数 / lane 形态。
结论先说：**机械层干净（reclaim=0、budget-leak=0），但 WIP 已越限 1、12 个有活的 change 在读面消失、merge 队列不是被槽饿死而是被准入饿死。**

---

## 一、inspect 数字（reclaim / budget-leak 与处置）

`node scripts/tide-inspect.mjs --json`（23:01:20）rc=0：

```json
{ "runningCards": 9, "openSessions": 10, "reclaim": [], "closeBudget": [] }
```

- 孤儿 running 卡：**0**；预算泄漏会话：**0** → 无需 `--apply`，无处置动作。
- 但同一时段另一次读数（23:18）`live=11`，而 `TIDE_SESSION_MAX_LIVE=10`（`~/.facet/dispatch/launcher.sh:9`）→ **越限 1**。inspect 的两项检查（孤儿卡 / 泄漏会话）**都覆盖不到「越限」这一形态**：它找的是死会话，越限是活会话太多。这一格目前没有探测器。
- 参照：`session_budget_refusals` 里 `max-live-sessions` 最近一条记在 `live=12`（22:42:35），说明当日上限被调过；越限读数必须与同一时刻的 limits 一起解释，不能跨小时对比。
- 复跑：`node scripts/tide-inspect.mjs --json`；`sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM session_budget WHERE closed_at IS NULL;"`

## 二、skip 审查（pool 模式 25 条，逐条判）

`node scripts/tide-drive.mjs --dry-run --json`（23:01）→ `planned=[]`、`free=0`、`skipped=25`。

**15 条 `no non-merge work pending (steward/CI owns the rest)`，逐条查后分两类：**

| change | 活卡形态 | 判定 |
|---|---|---|
| platform-single-node-unpin | 4 张 implement/verify ready，latest gate 全 `missing:["ci"]` | 真等 CI，跳对 |
| platform-data-migration-cheap5 | 2 张 implement ready，ci-only | 真等 CI，跳对 |
| tide-needs-gate-env-gated | 2 张 implement/verify ready，ci-only | 真等 CI，跳对 |
| gate-snapshot-pin-discipline | 1 implement ready（ci-only）+ 1 merge offered | 跳对（但见下「ci-only 超龄」） |
| tide-dashboard | 1 implement offered，ci-only | 真等 CI，跳对 |
| tide-watch-notify | 1 review ready（ci-only）+ 1 review offered | 跳对 |
| harness-limit-test-followup / mig61-test-residue / tide-admit-review-cross-wave / tide-board-gate-verdict-source / tide-ci-remote-slug | 只剩 `--merge` 占位 | steward 的活，跳对 |
| tide-role-product-probe / tide-role-verdict-filing / tide-steward-agent-execution | 只剩 `--merge` 占位（ready） | steward 的活，跳对 |
| tide-dispatcher-inspection | 只有 `--1.1`（本卡）+ `--merge` 占位 | 跳对（本卡当时的形态，见第五节） |

**可疑项 1：ci-only 超龄没人翻账。** 11 张 ci-only 卡最久已悬空 **7.6 小时**（`bl-platform-single-node-unpin--1.1`，gate 15:53），次久 6.6h（`bl-tide-watch-notify--2.1`），另有 5 张 4–5.5h。CI reader 只在新快照落地时 regate；若这批 commit 永远进不了 CI（lane 分支），卡就永久悬空。当前没有任何到期规则把「ci-only 超龄」升级为 block 或转人工。

**可疑项 2（本轮最大读面缺陷）：12 个有活的 change 在 JSON 里完全不存在。**
台账有 36 个 change 带 ready/queued/offered 卡，JSON 只点名 24 个（planned 0 + skipped 24 去重）。差集 12 个：`acp-harness-execute-rollout`、`add-domain-blueprints-lex`、`add-ops-blueprint`、`blueprint-authoring-skills`、`facet-plugin-host`、`steel-cells-cold-data-to-rustfs`、`tide-bundle-coherence-gate`、`tide-gate-judgment-quality`、`tide-must-fire-structural`、`tide-portable-onboarding-closeout`、`tide-role-write-face-lockdown`、`wire-tide-gate-verdict-into-settle`。

原因是 `tide-drive.mjs:392` 的 `filtered.slice(0, Math.min(limit, free))`：`planRound` 判了 launch，但 `free=0` 时被切掉，**既不进 `planned` 也不进 `skipped`**。读面于是把「有活干、没槽」渲染成「无事可做」——这正是「满载幻觉」的读面版本，调度岗若只读 JSON 会误判为池子空闲。

- 复跑：`node scripts/tide-drive.mjs --dry-run --json` 后比对 `SELECT DISTINCT change_id FROM task_ledger WHERE status IN ('ready','queued','offered')`（36）与 JSON 里 changeId 去重数（24）。

## 三、ci-only 会话数（b7 口径：应为 0）

- 全台账 ci-only 卡（latest `task.gate` 为 `verdict=unknown, missing=["ci"]`）：**29 张**。
- **严格口径（gate 之后新开的 worker 会话）= 0**：29 张逐一查 `session_budget`，无一在其 gate 之后被打开。**b7 达标。**
- **口径警告**：`latest gate == ci-only` 不能直接当「还在烧 worker」的判据。有 3 张 running 卡的 latest gate 写在**自己会话打开前 6–10ms**：
  - `bl-land-fleet-workspace-shared-agent-declaration` gate `1797087682264` vs session `1797087682272`（8ms）
  - `bl-lex-private-distribution-full` gate `1797087683255` vs session `1797087683265`（10ms）
  - `bl-tide-portable-onboarding--6.1` gate `1797085230599` vs session `1797085230605`（6ms）

  这是 `tide-run-backlog.mjs:3070` 起的**派发前置 regate**写的出生门（commit 还没产生，必然只缺 ci）。凡用 latest-gate 直接数，每轮都会误报这几张；正确判据要排除 `|gate.at − session.opened_at| < 1s` 的出生门，或只认 settle 之后写的门。
- 复跑：`sqlite3 ~/.facet/tide.db "SELECT t.task_id,(SELECT MAX(at) FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate') FROM task_ledger t WHERE t.status IN ('ready','running','offered');"` 再对 `session_budget` 取 `MIN(opened_at) > gate_at + 2000`。

## 四、lane 形态（lane 数 vs 目标 vs 预留槽）

| 项 | 值 | 来源 |
|---|---|---|
| 上限 maxLive | 10 | `launcher.sh:9` / plist |
| 目标 TIDE_LANE_TARGET | 8 | `launcher.sh:11` |
| 预留 TIDE_RESERVED_SLOTS | `min(2, merge-waiting 22) = 2` | `tide-drive.mjs:377-386` |
| 实测 live | 11（doubao 10 + claude 1） | 23:18 台账 |
| running/claimed 卡 | 10 | 同上 |
| 本轮 free | 0 = `max(0, 10−11−2)` | drive JSON |
| doubao 近 1h 新开 | 22（<28 溢出阈） | `session_budget` |

- **相对目标 8：137%；相对上限 10：110%（越限 1）。** 池子不是饿，是**溢**——free=0 不是「没活」，是「没槽」。
- **merge 队列：不是被槽饿死，是被准入饿死。** 22 个 change 有 merge 卡等待，但 `--steward --dry-run` 是 `planned=0`、36 条全是 `admit not passing`，**0 张可合**。为 merge 预留的 2 个槽此刻保护的是 0 张能合的卡，代价是 pool 少 2 槽——预留的计费口径（按「等待张数」而非「可合张数」）与事实脱节。
- harness 路由正常：doubao 22/h 未到 28，未溢出 claude；claude 仅 1 个活会话（8 槽基本闲置）。
- 复跑：`node scripts/tide-drive.mjs --dry-run --json`；`node scripts/tide-drive.mjs --dry-run --json --steward`；`node scripts/tide-drive.mjs --dry-run --json --rework`（三模式 rc 均 0）。

## 五、对已派 lane 收账（近 2h）

- `task.settled`：**16 incomplete（16 张不同卡）+ 2 interrupted + 7 ok**；`task.wave_forced_closed` **37 条**。incomplete 占 16/25 = 64%，且每条 wave 随后被 `closeWave` 强制关闭（`reason: wave_close_force`, operator）。
- **本卡自己就是样本**：23:21:20 被 settle `incomplete`（claimId 824）→ 23:21:27 wave 被强制关闭 → 卡片回到 `ready`，而**本会话仍在跑并写这份 note**。「判死」与「在跑」并存 → 下一轮 drive 可能对同一张卡再派一轮，形成重派空转（本卡是 `--force-redo` 载体，不会自然重派，但换一张普通 implement 卡就会）。
- 判定：这是**机制缺陷**，不是偶发——20 分钟量级的 settle incomplete + force close 在同一时段批量发生，与 maxLive 越限同时出现，符合「槽不够 → 卡被掐 → 重派 → 再掐」的正反馈。

---

## 机制缺口（立给 proposer / 机制 owner，本岗不立卡、不改码）

1. **drive 计划读面丢「被槽挡住」那一档**（12 条）→ 加 `deferred:[{changeId, reason:"no free slot"}]`，或把 slice 掉的分支单列 `waiting_for_slot`。
2. **skip 理由把 ci-only-pending 折进 `no non-merge work pending`** → 读面分不清「等 CI」与「只剩 merge」，调度岗每轮都要回查台账才能判。
3. **RESERVED 按 merge-waiting 张数计费**（`tide-drive.mjs:382-385`）→ 36/36 准入不过时仍扣 2 槽；建议按「可合张数」计费，或连续 N 轮 steward `planned=0` 时衰减到 0。
4. **ci-only 超龄无到期规则**（最久 7.6h）→ 需要「ci-only > N 小时 → 升 block 或转人工」的到期判定。
5. **settle incomplete 后 wave 立即 force-close、而 runner 还活着** → `closeWave` 前置 liveness 判定，避免同一张卡被判死又重派。
6. **inspect 没有越限探测**：两项检查只找死会话，`live > maxLive` 这种活会话越限无人报。

## 提案建议（交 proposer，不在此立卡）

- `tide-drive-plan-visible-deferred`：读面补 `deferred` 档 + ci-only 独立 skip 理由（缺口 1+2）。
- `tide-reserved-slots-admissible`：预留槽按可合数计费（缺口 3）。
- `tide-ci-only-aging`：ci-only 超龄到期规则（缺口 4）。
- `tide-wave-close-liveness`：force-close 前置 runner liveness（缺口 5）。
- `tide-inspect-over-ceiling`：inspect 增 `live > maxLive` 探测（缺口 6）。

## 本轮 report_status

```json
{
  "drive_rounds_reviewed": 3,
  "lane_verdicts": [
    {"changeId": "tide-dispatcher-inspection", "verdict": "self-sample: settled incomplete 23:21:20 / wave forced-closed 23:21:27 while session alive"},
    {"changeId": "36 live changes", "verdict": "12 invisible in plan JSON (free=0 slice)"},
    {"changeId": "22 merge-waiting changes", "verdict": "steward planned=0, 36/36 admit not passing"}
  ],
  "proposal_suggestions": [
    "tide-drive-plan-visible-deferred",
    "tide-reserved-slots-admissible",
    "tide-ci-only-aging",
    "tide-wave-close-liveness",
    "tide-inspect-over-ceiling"
  ],
  "mechanism_notes": 6
}
```
