# Tide/Facet 评测与可观测体系 v2

> 目标：让"系统有没有变好"变成一个可复算的数字，而不是一段日志读感。
> 现状：已有 `tide-eval/v1`（14 个计数/中位指标）+ `tide-retro/v1`（日度收口/返工）
> + `facet-metric-ontology/v1`（33 指标四实体）。**不推翻它们**，v2 是在其上加
> 三层：口径修正、质量拆分、成本与归因。

---

## 0. 为什么必须先建评测：五个已被证实的口径缺陷

| # | 缺陷 | 实测证据 | 后果 |
|---|---|---|---|
| 1 | 用部分日与完整日比 | `tide metrics show` 今天桶 `done_cards=21` vs 基線 78 → `-73.1% worse`；同刻对齐后今天 18 张 vs 12-22 同刻 22 张（-18%） | 每天上午都误报"产能崩了" |
| 2 | CI 基础设施失败混入质量 | 12-23 gate 17 次 fail 中 **16 次含 `ci` 状态 unknown/fail**；gate 原始通过率 55.3%，剔掉 CI 噪声后 **95.5%** | 真实代码质量信号被淹没，看不到 12-20 唯一一次真跌（68.3%） |
| 3 | `tide-retro/v1` 把重复 regate 当分母 | 12-22 `gate_total=403` vs 同日 `task.gate_settled` 89 条，`gate_pass_rate=0.08` | 对外报的质量数字比事实低一个量级 |
| 4 | claim 被当成工作单元 | 24h 内 claim 有效占用 5.4%（1404 分钟 / 18×1440），但会话占用 **83.2%**（1783 会话 × 中位 12.1 分钟） | 成本/利用率算错 15 倍；`median_claim_to_settle_min` 只是真实周期的一段 |
| 5 | 事件无系统版本、无 token | `task_events` 里没有 `sysSha`/`harness`/`model`/`usage` | **无法回答"这次优化有没有用"**，只能靠人肉回忆哪天上线的 |

补充：`tide_metric_snapshots` 在 PG 里原本只有 2 行（12-22 切库后），"前 7 天中位"
基线一直是 `insufficient`，等于没有基线。本次已回填 8 个日桶。

---

## 1. 指标字典

分六层。每层只回答一个问题，禁止跨层混算。方向 `up`=越高越好，`down`=越低越好。

### L1 产出（每天做成了什么）

| id | 公式 | 方向 | 备注 |
|---|---|---|---|
| `done_cards` | `task.transition→done` 且 task_id 不含 `--merge` | up | merge 卡是合并动作，单列 |
| `done_merges` | 同上，含 `--merge` | up | |
| `done_cards_aligned` | 同口径，但历史各日只取 `[00:00, 今天此刻)` | up | **今天唯一可比的吞吐口径** |
| `done_by_blueprint` | 按 `change→blueprint` 聚合 | up | 蓝图 ETA 的输入 |

### L2 节拍（时间花在哪一段）

每张 done 卡拆四段，全部用中位数（抗长尾），单位分钟：

| id | 公式 | 体检阈值 |
|---|---|---|
| `queue_wait_p50` | `ledger.created_at → min(claim.started_at)` | ≤ 5 分钟（>15 = 排队饿死） |
| `exec_p50` | `min(claim.started_at) → max(claim.closed_at)`，只取 ≥60s 的 claim | 参考值 8–20 |
| `gate_wait_p50` | `max(claim.closed_at) → min(gate_settled.at)` | ≤ 5（>30 = CI 快照卡住） |
| `cycle_p50` | `ledger.created_at → done` | 观测趋势，不设硬阈值 |

### L3 质量（做得对不对）

| id | 公式 | 方向 | 当前值 |
|---|---|---|---|
| `gate_pass_code` | `pass / (gate_total − infra_red)` | up | 95.5%（12-23） |
| `gate_infra_red` | verdict≠pass 且 `ci` 检查 unknown/fail 的条数 | down | 16（12-23） |
| `gate_infra_red_share` | `gate_infra_red / gate_total` | down | 单列 CI 噪声占比，用于判断 gate 通过率/吞吐是否被基础设施污染 |
| `gate_code_fail` | verdict≠pass 且 CI 不是失败原因 | down | 1（12-23） |
| `gate_pass_raw` | `pass / gate_total` | info | 仅供对照，**不进任何看板结论** |
| `first_pass_rate` | 首轮 gate 即 pass 的卡 / 有 gate 的卡 | up | 待接 |
| `rework_rate` | 同卡第二次 implement / done 卡 | down | 待接 |
| `escape_rate` | 卡 done 后 24h 内同 change 又出 `fix-*` 卡 | down | 待接（用 git log 算） |
| `replay_pass@1` | 冻结语料离线复跑 acceptance 首轮通过率 | up | 待建 |

`gate_pass_code` 是质量主指标；`gate_pass_raw` 与 `tide-retro` 的 `review_pass_rate`（wave_reviews 审核通过率，原名 `gate_pass_rate` 已废弃）只作为"基础设施健康度"的下游读数。

### L4 成本与浪费

| id | 公式 | 方向 | 当前值 |
|---|---|---|---|
| `slot_util_pct` | Σ会话分钟 / (18 × 该桶已过分钟) | up | 87.1%（12-23） |
| `slot_hours_per_card` | Σ会话分钟 / 60 / done_cards（同日流式口径，含空转/重试/回收/回收前泄漏） | down | 5.85 |
| `effective_slot_hours_per_card` | (Σ会话分钟 − stale_reap 分钟) / 60 / done_cards | down | 剔除 stale 回收泄漏的流式口径 |
| `slot_hours_per_card_attributed` | Σ(当日完成卡各自的全部会话分钟，跨日) / 60 / 有会话的完成卡数 | down | **单卡归因成本主指标**：不受同日 done 腰斩/队列积压影响 |
| `slot_hours_per_card_attributed_effective` | 同上，再剔除 stale_reap 会话分钟 | down | 归因后有效成本（指导工程优化） |
| `sessions_per_done` | 会话数 / done_cards | down | 20.9（v1 口径一致） |
| `stale_reap_pct` / `stale_reap_minutes_pct` | stale_reap 会话占比 / stale_reap 会话分钟占当日总会话分钟 | down | 40.4% |
| `attributed_stale_reap_pct` | 归因会话里 stale_reap 分钟占比 | down | 区分「归因成本」中的回收泄漏 |
| `ci_pending_cards` | 当日有 `task.skip_ci_pending` 事件的卡（按卡去重） | down | 说明有多少卡被 CI 缺快照冻结 |
| `forced_closed_cards` | 当日有 `task.wave_forced_closed` 事件的卡（按卡去重） | down | 说明有多少遗留卡被强关后仍在队列 |
| `noop_pct` | <60s 就关闭的 claim / claim 总数 | down | 4.4% |
| `refusals` | `session_budget_refusals` 条数 | down | 75 |
| `tokens_per_done` | Σ usage tokens / done_cards | down | 待采（现在 `usage` 为 null） |

**口径说明（2026-12-25 修正）**：`slot_hours_per_card` 是"同日流式系统成本效率"，会随完成卡分母波动被放大：12-24 CI 红/强关波/回收泄漏叠加时它从 3.68 飙到 18.11，但按完成卡归因后单卡成本是 3.0→2.5→3.0→6.8 槽时，再剔除 stale_reap 后为 2.0→1.6→1.7→3.4。指导单卡工程迭代应看 `slot_hours_per_card_attributed(_effective)`；`slot_hours_per_card` 保留为吞吐/系统成本总览，并配合 `gate_infra_red_share`、`ci_pending_cards`、`forced_closed_cards` 一起读。批量窗口指标新增：`ci_skip_events`（暴露重复刷事件）、`ci_skip_cards`、`forced_closed_events/cards`、`stale_reap_slot_hours`、`stale_reap_slot_share`。

### L5 归因（哪次改动带来的）

| id | 公式 |
|---|---|
| `sys_sha` | 执行该卡的 drive 树 `git rev-parse --short HEAD`，写在 claim/session 事件上 |
| `cohort_delta` | 同 blueprint 加权后，`sys_sha` A vs B 的 Δdone / Δgate_pass_code / Δslot_hours_per_card |
| `replay_delta` | 冻结语料在 A/B 两版上的 Δpass@1 / Δ耗时 / Δtoken |

---

## 2. 数据采集

### 2.1 事件补字段（P1，最小改动）

`task.claimed` / `task.session` / `task.settled` 的 `detail` 增加四个字段：

```json
{"sysSha":"77d8be88d5","harness":"doubao-acp","model":"<model-id>",
 "usage":{"in":0,"out":0,"cost":0},"slotClass":"normal"}
```

- `sysSha`：launcher 启动时 `git rev-parse --short HEAD` 写入
  `~/.facet/dispatch/sys.json`，worker 读一次缓存，不每拍跑 git。
- `usage`：从 harness 的 usage 事件透传；拿不到就写 `null`，**不要写 0**（0 会污染均值）。

### 2.2 存储

- 原始：`task_events` / `task_claims` / `session_budget` / `tide_session_closings`（不裁剪，
  按月分区即可）。派生指标一律可重算——**禁止只存快照不存原始**。
- 快照：`tide_eval/v2` 日桶写进现有 `tide_metric_snapshots`（`schema` 字段区分），
  一个桶一行、按 `bucket` upsert，同桶重算覆盖同桶，不跨桶覆盖。
- 小时视图：`tide_eval_hourly`（物化视图，给看板用，不落表）。

### 2.3 采集频率

| 频率 | 动作 |
|---|---|
| 每小时 | `tide-eval-report --json` 写快照（drive 已有 55 分钟节拍，复用） |
| 每天 00:05 | 前一日 rollup + `tide-retro` 收口 |
| 每周一 | replay 语料全量 + 人审抽检 10 张 |

---

## 3. 质量三层判据

1. **自动 gate**（已有）：`gate_pass_code`，每卡实时。
2. **离线重放**（P2）：冻结 30 张已 done 卡（含 `acceptance` 命令与期望 verdict），
   在干净 worktree 里重跑 `tide-doctor`/`node --test`/判据命令，记 `pass@1`。
   这是唯一能证伪"done 其实虚过"的手段——现在 acceptance 里有 `file-contains`
   这类弱判据，存在写了就算过的风险。
3. **人审抽检**（每周 10 张）：只看 replay 通过但人判不过的卡，记 `human_veto`。

三者关系：自动指标可信 ⇐ 人审与自动一致率 ≥ 90% ⇐ 不一致的卡回流成 replay 语料。

---

## 4. 实验与合入闸门

- **灰度**：涉及调度/判据的改动先落到 `TIDE_SLOT_TARGET=3` 的灰度槽位，跑满 30 张卡
  再全量。现在 18 槽同时换代码，一次坏改动等于全厂停摆。
- **闸门**：任何 `tide-*` 自优化 change 的 merge 卡必须带一段 `eval delta`：

  ```
  done_cards_aligned: 18 → 21 (+16.7%)
  gate_pass_code: 95.5% → 95.5% (±0)
  slot_hours_per_card: 5.85 → 5.2 (-11%)
  replay: 30/30 → 30/30
  ```

  缺这段 → gate 判 `unknown`，需要显式 `--waive-eval` 才能 merge（waive 计入台账）。
- **diff-in-diff**：任务难度每天在漂，直接比前后 7 天会误判。用同蓝图同期基线做差：
  `Δ = (A_after − A_before) − (B_after − B_before)`。

---

## 5. 落地路线

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | `scripts/tide-eval-report.mjs` 只读 v2 报表（同刻对齐 + gate 拆分 + 节拍分解 + 成本） | **已完成** |
| P0 | 回填 8 个日桶 `tide-eval/v1` 快照，基线从 `insufficient` 变 `n=7` | **已完成** |
| P0.5 | v2 写快照 + `GET /api/tide/eval` + observability.html 评测 panel | **已上线**：`lib/tide-eval-v2.js` 口径唯一实现、`tide_eval_v2_snapshots`（PG+sqlite 镜像 8 桶）、`cloud.finddata.tide-eval` 小时快照、`/api/tide/eval`、看板「Tide 评测 v2」 |
| P1 | 事件补 `sysSha/harness/model/usage` + cohort 归因 | **已上线**：`tide-run-backlog` 派发带 `evalCtx{sysSha,harness}` → `task.eval_ctx` 事件（`dispatchTask` 写）+ `task.session` 补 `model/usage/cost`；`computeEvalV2Cohorts` + `tide-eval-report.mjs --cohort` 按 sysSha 归因（done/gate 代码过%/槽时每卡/token） |
| P2 | 冻结 replay 语料 30 张 + `tide-eval-replay.mjs` + 合入闸门 eval delta | **已上线**：`scripts/tide-eval-replay.mjs build|run|status`（语料 `~/.facet/eval/replay-corpus.json` 30 卡/100 判据；日 04:40 launchd `cloud.finddata.tide-eval-replay`）；首次基线 **pass@1 = 20/25 = 80%**（skipped 5 / stale 15）；`server/tide-gate.js` 的 `eval-delta` 检查（仅 `tide-*` merge 卡，缺 → unknown；`TIDE_WAIVE_EVAL=1` 或 card `waiveEvalDelta` 豁免并记 `task.eval_delta_waived`） |

---

## 6. 当前基线（`tide-eval/v2`，Asia/Shanghai）

| 日期 | 完成 | 同刻 | 排队 | 执行 | 判据等 | 周期 | gate 原始% | 溶 CI | 代码 fail | **代码过%** | 会话 | stale% | 分钟/卡 | noop% | 拒绝 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 12-17 | 51 | 19 | 2.0 | 14.5 | 121.0 | 164.5 | 85.0 | 12 | 0 | **100** | 1606 | 2.1 | 287 | 6.6 | 32 |
| 12-18 | 35 | 19 | 0.6 | 15.5 | 18.7 | 59.7 | 83.1 | 8 | 2 | **96.1** | 1479 | 17.1 | 494 | 7.5 | 381 |
| 12-19 | 56 | 14 | 0.8 | 20.4 | 0.7 | 72.8 | 90.4 | 7 | 0 | **100** | 1016 | 40.2 | 397 | 8.8 | 16 |
| 12-20 | 76 | 6 | 1.7 | 8.5 | 4.8 | 28.0 | 65.1 | 6 | **39** | **68.3** | 2569 | 27.6 | 265 | 81.8 | 3472 |
| 12-21 | 76 | 15 | 1.5 | 14.3 | 1.4 | 42.9 | 86.3 | 15 | 3 | **97.4** | 2806 | 58.4 | 221 | 12.3 | 4495 |
| 12-22 | 67 | 22 | 1.7 | 16.2 | 1.8 | 41.4 | 87.6 | 9 | 2 | **97.5** | 1923 | 38.9 | 309 | 8.7 | 1320 |
| 12-23(部分) | 18 | 18 | 1.3 | 16.6 | 2.2 | 44.4 | 55.3 | 16 | 1 | **95.5** | 458 | 40.4 | 350 | 4.4 | 75 |

读法：

- **产能**：同刻口径 6 → 22 张/6:45（12-20 → 12-22），今天 18 张。真实吞吐在 15–22 张/同刻。
- **质量**：代码级 gate 通过率 7 天里 6 天 ≥95.5%，唯一真跌是 12-20 的 68.3%（39 张代码缺陷卡）。
  今天的"55.3%"完全是 CI 快照噪声，不是代码变差。
- **成本**：单卡 3.68–8.24 槽时，今天 5.85。会话中位 12.1 分钟 × 20.9 会话/卡 ≈ 4.2 小时。
  降成本的关键不是"跑更快"，而是 `sessions_per_done` 从 20.9 降到个位数——当前
  1787 个会话/24h 里 40% 是 `stale_reap` 回收的泄漏会话。
- **浪费**：noop claim 已从 12-20 的 81.8% 降到 4.4%（10 分钟冷却共享修复生效）；
  7 天里 12-21 单日 4495 条预算拒绝仍是最大浪费源，今天 75 条。
- **利用率**：87.1%，已经接近 18 槽上限。要再提产能只能加槽或降 `slot_hours_per_card`。

---

## 7. "评测系统建成了"的判定标准

1. 任何一个优化，能在 10 分钟内给出 `Δdone / Δgate_pass_code / Δslot_hours_per_card` 三行。
2. 这三行能被 replay 语料反驳（而不是只能被相信）。
3. 看板数字与 SQL 直算逐位一致（写成自动化对比测试，防止口径漂移）。
4. CI 基础设施故障只标黄，不进入任何"质量下降"结论。
5. 换 `sys_sha` 后，cohort 表能自动分组，不需要人回忆哪天改了什么。
