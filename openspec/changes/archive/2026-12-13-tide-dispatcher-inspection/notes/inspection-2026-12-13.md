# 调度岗巡检 — 2026-12-13（20:21–20:28 CST）

> 载体卡：`bl-tide-dispatcher-inspection`（wave `backlog-1797164473718-d11yv7`，role=tide-dispatch）
> 基线：`0ebc5770e`（= HEAD）；巡检 note 已随 `cbc2a75e0` 归档，本轮为**归档后再派**。
> 台账：`~/.facet/tide.db`；读面命令见每节末尾，全部只读。

本轮四问结论：**机械层干净（reclaim=0 / budget-leak=0 / over-ceiling=0），b7 达标（0 张 ci-only 卡在 gate 后新开 worker）；但 drive 计划只披露 4 条 launch、15 条 skip，39 张 merge 等待卡全部被准入饿死；本卡自身陷入「归档后重派 → 恒 block」的永久空转。**

---

## 一、inspect 数字（reclaim / budget-leak 与处置）

`node scripts/tide-inspect.mjs --json`（20:28）rc=0：

```json
{"runningCards":4,"openSessions":6,"reclaim":[],"closeBudget":[],"overCeiling":null,
 "boardProbe":{"rc":0,"ok":true,"failedFaces":[]},
 "nodeLeases":{"ok":false,"stale":[{"name":"liuliangjkiimypbdzxa","ageMs":1856653}]}}
```

- 孤儿 running 卡 **0**、预算泄漏会话 **0**、越限 **0** → 无 `--apply` 动作。
- **唯一红旗：node 租约 `liuliangjkiimypbdzxa` 心跳龄期 30.9 min**（非 json 输出也报警「kubelet 可能已死而 Ready 仍 True」）。这是**节点层可疑**，不是本岗能修的：本岗不碰生产节点/kubelet，记为机制/环境线索交运维；inspect 的 reclaim/closeBudget 两项都不覆盖「租约陈旧但卡未 orphan」这一格。
- 阈值变更：`launcher.sh:9-10` 现在 `TIDE_SESSION_MAX_LIVE=14`、`TIDE_LANE_TARGET=10`（12-12 巡检时是 10/8），`RESERVED_SLOTS` 计费已按「可合 merge 数」实现（`tide-drive.mjs:803-823`），12-12 提的缺口 3 已关闭。越限探测仍是 `null`（未接线）。
- 复跑：`node scripts/tide-inspect.mjs --json`；`grep -nE 'TIDE_(SESSION_MAX_LIVE|LANE_TARGET|RESERVED_SLOTS)' ~/.facet/dispatch/launcher.sh`

## 二、skip 审查（pool 模式 15 条，逐类判）

`node scripts/tide-drive.mjs --dry-run --json`（20:28）→ `free=4`、`planned=4`（`fix-ci-ci-20261213`, `add-domain-blueprints-lex`, `add-facet-pack-dashboard-ia`, `add-acp-turn-watchdog`）、`skipped=15`。

| 理由 | 条数 | 判定 |
|---|---|---|
| `archived (…)` | 3 | 规则正确（add-human-tide-board / mig61-task-flow-reassign / tide-browser-evidence-live） |
| `in flight (runner alive or card running)` | 3 | 规则正确（tide-optimization-carrier / tide-role-write-face-lockdown / add-tide-harness-usage-skill） |
| `no non-merge work pending (steward/CI owns the rest)` | 9 | 抽样 3 条：add-blueprint-gap-scan（3.1 offered + merge queued）、career-wave1-compat-entry（全 done + merge done + 父卡 ready）、recruitment-entry-wire-compat（同形）——都是 steward/CI 尾工，跳对；但理由把「等 CI」与「只剩 merge」折成一句，读面分不清（缺口 1 仍在） |

**本轮最大读面缺口（续 12-12 缺口 1）：** JSON 没有 `deferred` 档。台账 `ready|queued|offered` 卡分布在远超 4 个 change，JSON 只点名 19 个 change（4 planned + 15 skipped）。`free=4` 时不进 planned 的卡既不进 skipped 也不进任何「等槽」档；调度岗只读 JSON 会把「没槽」误读成「没活」。侧证：同一拍 stderr 有 `[escalate] change=tide-portable-onboarding task=…5.1 verdict=block streak=20 — tree unchanged since first block`，以及 `blueprint gaps → investment-research, securities-trading, … (covered: 7, claimed: 5)`——后者是 board 缺口但无播报卡，按分工交 proposer，本岗不立卡。

- 复跑：`node scripts/tide-drive.mjs --dry-run --json`；对照 `sqlite3 ~/.facet/tide.db "SELECT DISTINCT change_id FROM task_ledger WHERE status IN ('ready','queued','offered');"`

## 三、ci-only 会话数（b7 口径：应为 0）

- latest gate 为 `verdict=unknown, missing` 含 `ci` 的 ready/running/offered 卡：**41 张**。
- **gate 之后新开的 worker 会话（> gate.at + 2s）= 0** → **b7 达标**。
- 口径同 12-12：出生门（gate 写在会话打开前 <1s）必须排除，否则每轮误报；本轮 `MIN(opened_at) > gate_at + 2000` 口径下为 0。
- 复跑：`sqlite3 ~/.facet/tide.db "WITH g AS (SELECT task_id,at,detail FROM task_events e WHERE kind='task.gate' AND at=(SELECT MAX(at) FROM task_events x WHERE x.task_id=e.task_id AND x.kind='task.gate')) SELECT COUNT(*), SUM(CASE WHEN s.opened_at>g.at+2000 THEN 1 ELSE 0 END) FROM g JOIN task_ledger t ON t.task_id=g.task_id LEFT JOIN (SELECT task_id,MIN(opened_at) opened_at FROM session_budget GROUP BY task_id) s ON s.task_id=g.task_id WHERE t.status IN ('ready','running','offered') AND json_extract(g.detail,'$.verdict')='unknown' AND json_extract(g.detail,'$.missing') LIKE '%ci%';"`

## 四、lane 形态（lane 数 vs 上限 vs 预留槽）

| 项 | 值 | 来源 |
|---|---|---|
| 上限 maxLive | 14（原 10） | `launcher.sh:9` |
| 目标 TIDE_LANE_TARGET | 10（原 8） | `launcher.sh:10` |
| 预留 TIDE_RESERVED_SLOTS | 按可合 merge 数计费（默认上限 2） | `tide-drive.mjs:803-823` |
| 实测 live / 卡 running | 6 / 4 | inspect json |
| 本轮 pool free | 4 = `min(14−6−RESERVED, 10−6)` | drive json |
| steward dry-run | `planned=0, skipped=61, free=8` | 三模式之一 |
| merge-waiting 卡 | 39 | task_ledger `--merge` 计数 |

- 相对目标 10：60%；相对上限 14：43%——**不溢不饿，pool 有 4 空槽**。
- **merge 队列仍被准入饿死**：39 张 merge 等待，`--steward` 计划 0、61 条 skip；预留槽按「可合数」计费已修，但可合数此刻为 0 → 预留 0 槽也没救活 merge，因为卡在 `admit`，不在槽。12-12 的结论仍成立，只是计费口径的浪费已经堵住。
- harness 路由：本轮 `harness=doubao`；live=6 远低于 14，未触发溢出。
- 复跑：`node scripts/tide-drive.mjs --dry-run --json`；`node scripts/tide-drive.mjs --dry-run --json --steward`

## 五、对已派 lane 收账（近 3h）

- `task.settled` **45** 条、`task.wave_forced_closed` **96** 条（`reason: wave_close_force`）——12-12 的「判死 + force close」正反馈仍在，且量级翻倍（16→45 / 37→96）。
- **本卡自身是永久空转样本**：`task.created` 20:21:13 → `offered` 20:21:13 → `claimed`（backlog-claude, role=worker）20:21:19 → `gate block` 20:21:19；此卡自 09:39 起已被派 **9 轮**（verify note 09:39/09:59/10:28/10:33/10:46/10:53/12:21 + 本轮），每轮同一结论。
- 判定：**机制缺陷，不是偶发**。

## 机制缺口（立给 proposer / 机制 owner，本岗不立卡、不改码）

1. **归档 change 的常设巡检卡仍被 launcher `--force-redo` 重派，但 gate 的 `ticks` probe 指向已不存在的 live `changes/<id>/tasks.md`，`openspec validate` 也因 archived entry 恒 fail** → 卡永远 block、每轮烧一个 worker claim。解除条件：gate 对 archived carrier 做豁免（或 launcher 在 change 归档后停 force-redo，或 ticks probe 回退到 archive 路径）。**本 note 是缺陷 note，不是修复。**
2. **drive 计划 JSON 仍无 `deferred`/`waiting_for_slot` 档**（12-12 缺口 1 未关闭）→ 计划只露出 4+15，等槽的活不可见。
3. **merge 39 张全被 admit 挡住**，`--steward planned=0` → 需要 steward 面修准入，不是调度岗能开槽解决的。
4. **ci-only 超龄无到期规则**（12-12 缺口 4 未关闭）→ 本轮仍无 age 阈值把 ci-only 升 block/转人工。
5. **settle incomplete + force-close 与 runner 存活并存**（12-12 缺口 5 未关闭）→ `closeWave` 前置 liveness 判定仍缺。
6. **inspect 无越限探测、node 租约陈旧无归属**（12-12 缺口 6 + 本轮新发现）→ overCeiling 恒 `null`；陈旧 node lease 30.9 min 只报警不派单。
7. **skip 理由把 ci-only-pending 折进 `no non-merge work pending`**（12-12 缺口 2 未关闭）。

## 提案建议（交 proposer，不在此立卡）

- `tide-archived-carrier-gate-exempt`（新，缺口 1）——本轮最高优先，直接止住重派空转。
- `tide-drive-plan-visible-deferred`（缺口 2）
- `tide-multi-merge-admit-repair`（缺口 3，交 steward）
- `tide-ci-only-aging`（缺口 4）
- `tide-wave-close-liveness`（缺口 5）
- `tide-inspect-over-ceiling`（缺口 6）

## 本轮 report_status

```json
{
  "drive_rounds_reviewed": 3,
  "lane_verdicts": [
    {"changeId": "tide-dispatcher-inspection", "verdict": "self-sample: archived-then-redispatched; ticks probe targets missing live tasks.md + openspec archived-invalid → permanent block, 9 rounds since 09:39"},
    {"changeId": "39 merge-waiting changes", "verdict": "steward planned=0 / 61 skipped; admit-starved, not slot-starved"},
    {"changeId": "node lease liuliangjkiimypbdzxa", "verdict": "stale 30.9min — infra lead to ops, no dispatcher action"}
  ],
  "proposal_suggestions": [
    "tide-archived-carrier-gate-exempt",
    "tide-drive-plan-visible-deferred",
    "tide-multi-merge-admit-repair",
    "tide-ci-only-aging",
    "tide-wave-close-liveness",
    "tide-inspect-over-ceiling"
  ],
  "mechanism_notes": 7
}
```
