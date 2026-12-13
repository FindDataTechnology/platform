# ci-only 老化判据真数据审计 — 2026-12-13 06:04 CST

- 审计对象：`lib/ci-only-aging.js`（判据：`ageMs = now - gateAt`；`ageMs > 4h` 且非出生门 ⇒ stale；出生门 = `|gateAt − MIN(session_budget.opened_at)| < 1000ms`）
- 审计时刻：`2026-12-13T06:04:03.611+08:00`，epoch `1797113043611` ms
- 数据源：`~/.facet/tide.db`（只读 SELECT，未做任何写操作）
- 对照件：`openspec/changes/tide-dispatcher-inspection/notes/inspection-2026-12-12.md`（2026-12-12 23:01–23:23 巡检，读数比本次早约 7h）

## 一、复现命令

```bash
# 1) 当前 ci-only 卡（latest task.gate 为 verdict=unknown + missing=["ci"]），全状态
sqlite3 ~/.facet/tide.db "
WITH latest_gate AS (
  SELECT task_id, at AS gate_at, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY at DESC, rowid DESC) AS rn
  FROM task_events WHERE kind='task.gate'
    AND json_extract(detail,'\$.verdict')='unknown'
    AND json_extract(detail,'\$.missing')='[\"ci\"]'
)
SELECT g.task_id, l.status, g.gate_at, 1797113043611 - g.gate_at AS age_ms
FROM latest_gate g JOIN task_ledger l ON l.task_id=g.task_id
WHERE g.rn=1 AND l.status IN ('ready','running','offered');"

# 2) 出生门（用 MIN(opened_at) 比对）
sqlite3 ~/.facet/tide.db "
WITH latest_gate AS (…同上…)
SELECT g.task_id, g.gate_at, MIN(s.opened_at), MIN(s.opened_at)-g.gate_at AS delta_ms
FROM latest_gate g JOIN session_budget s ON s.task_id=g.task_id
WHERE g.rn=1 GROUP BY g.task_id HAVING ABS(MIN(s.opened_at)-g.gate_at) < 1000;"
```

## 二、真数据实测

全台账 151 张 latest-gate 为 ci-only 的卡；其中活卡（ready 22 / offered 8 / running 2）共 **32 张**。
按判据分类：**stale 10 张、waiting 22 张**（台账是活的，读数期间数字会漂移 ±1）。

### stale 卡（判据在真数据上触发，最老在前）

| task_id | gate_at | ageMs（审计时） | 判定 |
|---|---|---|---|
| bl-gate-snapshot-pin-discipline--1.1 | 1797071785691 | 41,257,920（11.46h） | **stale** |
| bl-tide-gate-judgment-quality--1.1 | 1797083329787 | 29,713,824（8.25h） | **stale** |
| bl-blueprint-authoring-skills | 1797085983929 | 27,059,682（7.52h） | **stale** |
| bl-acp-harness-execute-rollout | 1797085984120 | 27,059,491（7.52h） | **stale** |
| bl-tide-dashboard | 1797086555740 | 26,487,871（7.36h） | **stale** |
| bl-lex-private-distribution-full | 1797091771465 | 21,272,146（5.91h） | **stale** |
| bl-wire-mattermost-notify--2.1 | 1797092914739 | 20,128,872（5.59h） | **stale** |
| bl-gate-command-shell-dialect | 1797093358272 | 19,685,339（5.47h） | **stale** |
| bl-platform-single-node-unpin--1.1 | 1797096764112 | 16,279,499（4.52h） | **stale** |
| bl-platform-single-node-unpin--1.2 | 1797096769375 | 16,274,236（4.52h） | **stale** |

### waiting 卡（未到 4h，判据不触发）

| task_id | gate_at | ageMs（审计时） | 判定 |
|---|---|---|---|
| bl-tide-card-flow-pipeline | 1797100349281 | 12,694,330（3.53h） | waiting |
| bl-flotilla-multi-device-session-layer | 1797101281309 | 11,762,302（3.27h） | waiting |
| bl-steel-cells-cold-data-to-rustfs | 1797101980307 | 11,063,304（3.07h） | waiting |
| bl-tide-portable-onboarding--6.2 | 1797111636827 | 1,406,784（0.39h） | waiting（出生门模式，见四） |
| bl-add-tide-harness-usage-skill | 1797112189233 | 854,378（0.24h） | waiting（出生门模式，见四） |
| bl-add-worktree-lifecycle--1.1 | 1797112565759 | 477,852（0.13h） | waiting（出生门模式，见四） |

### 出生门排除（负对照）

| task_id | gate_at | MIN(opened_at) | delta_ms | 判定 |
|---|---|---|---|---|
| bl-tide-gate-judgment-quality--3.1 | 1797082638952 | 1797082638971 | +19 | **birth-gate excluded**（该卡 status=done，ageMs≈44M 但不计入 stale） |

## 三、判据有效性结论

1. **判据在真数据上触发**：10 张活卡 ageMs > 4h 且非出生门 ⇒ stale。最老的 `bl-gate-snapshot-pin-discipline--1.1` 已悬空 11.46h，远超 4h 阈值——真数据证明老化判据会翻出真账，不是空转。
2. **负对照成立**：`bl-tide-gate-judgment-quality--3.1` gate 早于首个会话打开仅 19ms，与巡检记录的出生门模式（6/8/10ms）同形，被正确排除，不误报为 stale。
3. **与 2026-12-12 巡检相比数据已变**：巡检时 11 张活 ci-only 卡、最久 7.6h；本次 32 张、最久 11.46h。巡检点名的 `bl-platform-single-node-unpin--1.1`（当时 gate 15:53）已 regate，当前 latest gate 为 2026-12-13 01:32（age 4.52h，仍 stale）；`bl-tide-watch-notify--2.1`、`bl-tide-portable-onboarding--6.1` 已 settle/blocked，不再计入活 ci-only。巡检记录的历史样本不拿来冒充当前数字。

## 四、判据抓不到的（边界与盲区）

- **只认 verdict=unknown**：latest gate 是 `verdict=block`（即使 missing 里也有 ci）的卡不算 ci-only 老化——如 `bl-tide-portable-onboarding--6.1` 现为 blocked，被其他检查挡住，判据看不见。
- **只认 MIN(opened_at)**：`classifyCiOnly` 传入的 sessions 只取每个 task 的一个 openedAt（调用方通常传 MIN）。有三张 running 卡的 gate 与「后开的第二个会话」只差 13/21/24ms（`bl-add-tide-harness-usage-skill`、`bl-tide-portable-onboarding--6.2`、`bl-add-worktree-lifecycle--1.1`），若调用方不传全量会话列表，这三张不会被当出生门排除——目前它们 ageMs < 4h 未受影响，但同模式的老卡会误判 stale。
- **无 session 行的卡**：`isBirthGate` 收到空列表一律按非出生门处理；若某卡无 session_budget 行且 gate 很老，会直接判 stale（可能把「从未开过会话」误当「等 CI 超时」）。全台账仅 1 张 done 卡（`bl-facetize-settings-surface`）属此形态，无活卡命中。
- **不写台账、不升级动作**：本判据只产分类（stale/waiting/excluded），不 block、不转人工——升级动作留给后续 change（tasks.md 的 Workflow follow-up 已注明）。