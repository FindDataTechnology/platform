# bench_obs 读面切换记录 — `tide_eval_v2`（2026-12-28）

- change：`openspec/changes/facet-bench-observation-client/`（task 1.8 / 1.9）
- 切换组：`METRIC_GROUPS.tide_eval_v2`（9 个 canonical 定义）
- 结论：全量对拍门已过（reconciled 108/108 `passed=true`）→ `tide_eval_v2` 默认读面切到 `bench_obs`，legacy `tide_eval_v2_snapshots` 停写（历史只读保留）；回滚只需设环境变量，不用改代码。

## 1. 切换门证据

| 报告 | 范围 | 结果 |
|---|---|---|
| `docs/bench-observation-dual-run-2026-12-18_2026-12-27.json` | 稳定窗口 10 天 | 90/90 匹配，`passed=true` |
| `docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json` | 全量重叠 12 天（generated_at 2026-12-27T22:59:00.653Z） | `compared_points=108 / matched_points=108 / mismatched_points=0 / missing_obs_points=0 / passed=true` |

原全量报告（`docs/bench-observation-dual-run-2026-12-16_2026-12-27.json`）里的 12 个 mismatch 全在 12-16/17，是 legacy 快照陈旧（`taken_at` 早于后续源事件补齐、缺 `attributed_*` 字段），不是计算差异；12-16/17 legacy 快照按当前源重算回填后 reconciled 报告 108/108。按 P0 spec「差异写具名 gap 并阻断切换」，此时门已满足。

## 2. 切了什么

### lib/bench-obs-read-switch.js

- `DEFAULT_ENABLED_GROUPS = ['tide_eval_v2']`：`BENCH_OBS_READ_GROUPS` **未设置** 时默认启用 `tide_eval_v2`（`source: "default_cutover_2026-12-28"`）。
- 回滚令牌：`BENCH_OBS_READ_GROUPS=`（空串）/ `legacy` / `off` / `none` → 该组回到 `legacy`；显式列表与 `all` 语义不变。
- `EVAL_V2_FIELD_MAP`：9 个 canonical definition → legacy `tide-eval/v2` 日行字段（`done_cards` / `sessions` / `sessions_per_done` / `gate_total` / `gate_pass` / `gate_pass_code` / `stale_reap` / `slot_hours_per_card_attributed` / `slot_hours_per_card_attributed_effective`）。
- `mergeEvalV2MetricGroup({ days, snapshots, from, to })`：纯函数，看板与日报共用。把 bench_obs 快照按 bucket 覆盖到 legacy 日行上；**fail-closed**——切了 bench_obs 后 canonical 字段不再取 legacy 值，缺快照 → `null` + 具名 gap `bench_obs_point_missing`；`quality.status != "ok"` → gap `bench_obs_quality_not_ok`（`no_denominator` 的 `value` 为 `null`）。
- `legacyEvalSnapshotWriteState(env)`：`tide_eval_v2` 读面在 bench_obs 时 legacy 快照停写（`stopped: true, reason: "bench_obs_cutover"`）；回滚后自动恢复。

### 看板 `GET /api/tide/eval`（`facet/tide-overview-routes.js`）

- 开关 `legacy` → 行为不变：`readEvalV2Report` 读 `tide_eval_v2_snapshots`，响应附 `switch`。
- 开关 `bench_obs`（默认）→ `readMetricGroup({ group: "tide_eval_v2", params: { from, to, tenant } })` 读统一观测面：
  - 窗口取 `observationRange(days)`：**只读完整自然日（截止昨天）**，与 `/api/tide/observation` 同窗口；
  - 9 个 canonical 字段按 bucket 来自 bench_obs；其余字段保留 legacy 快照行作过渡骨架（`field_sources: { canonical: "bench_obs", other: "legacy_snapshot" }`）；
  - bench_obs 不可用 → `200 { ok:false, available:false, backend:"bench_obs", days:[], gaps:[...] }`，不回退旧公式、不透出 legacy 数字；
  - 响应新增 `backend` / `available` / `switch` / `range` / `gaps` / `field_sources`。

### 日报 `scripts/tide-eval-report.mjs`

- 报告路径（`--json` / 表格）：仍 `computeEvalV2Range` 实时算，但 `tide_eval_v2` 组默认把 9 个 canonical 字段按 bucket 用 `readMetricGroup` 的 bench_obs 快照覆盖（`report.backend = "bench_obs"`、`report.gaps`）。bench_obs 不可用 → 退出码 1 + 具名 gap（`--json` 时 stdout 输出 `{ok:false, available:false, gaps}`），不回退旧公式。
- 快照路径（`--snapshot`）：读面在 bench_obs 时**默认停写** legacy `tide_eval_v2_snapshots`（`--json` 输出 `{stopped:"legacy_snapshot_write", written:0, mirrored:0}`；直接运行打印停写与回滚提示；退出码 0）。`--force-legacy-snapshot` 可单次强制写；回滚 env 自动恢复写入。
- `scripts/tide-eval-backfill.mjs`（手动历史桶修复工具）仍可直接写 legacy 快照：显式人工操作，等同单次 `--force-legacy-snapshot`，不随开关自动停（本次 12-16/17 回填即由它完成）。

## 3. 没有切/没有停的

- `tide_retro_snapshots`（`cloud.finddata.tide-retro`）**没停写**：`retro` 读面（`/api/tide/retro`、`reportRetro`）不在 `tide_eval_v2` 组的 9 个定义里，其独有指标（settle_ok_rate / rework_rate 等）尚未迁入 bench_obs catalog；停写会让 retro 读面直接失真。属 P2/P3（旧采集/旧读面清理）。
- 线上 hosted 部署：`bench_obs` 目前只在本地 5432/8110 部署；没有统一读面网关的部署须设 `BENCH_OBS_READ_GROUPS=legacy` 回滚，直到 P3 网关配置落地。

## 4. 已知过渡降级（具名，不藏）

1. **只读完整自然日**：切换后 `/api/tide/eval` 的日桶截止昨天；今天（部分日）不在切换读面里。日报 CLI 的今天部分日仍会出现，但 9 个 canonical 字段为 `—`（`bench_obs_point_missing` gap）。
2. **其余字段来自 legacy 快照骨架且已冻结**：legacy 停写后，`done_cards_aligned` / `queue_wait_p50` / `slot_util_pct` / `batch_metrics` 等非 canonical 字段停在最后一条 legacy 快照值；新 bucket 没有 legacy 行时这些字段为空（UI 显示 `—`），直到它们迁入 bench_obs catalog（P2/P3）。
3. **`no_denominator`**：如 12-26 的 `sessions_per_done` / 两个 attributed 槽时，值为 `null` + gap `bench_obs_quality_not_ok`（与 legacy 表里 `–` 一致）。

## 5. 回滚

| 目的 | 操作 | 效果 |
|---|---|---|
| 读面回 legacy | `BENCH_OBS_READ_GROUPS=legacy`（或空串 / `off` / `none`） | `/api/tide/eval` 走 `readEvalV2Report`；`tide-eval-report` 不再读 bench_obs；`--snapshot` 恢复写入 legacy 表 |
| 单次强制写 legacy 快照 | `tide-eval-report.mjs --snapshot --force-legacy-snapshot` | 仅本次写入，不影响开关 |
| 重新切回 bench_obs | 删掉 `BENCH_OBS_READ_GROUPS` 或设 `tide_eval_v2` | 与默认一致 |

## 6. 验证（真实输出）

```
$ node --test scripts/bench-obs-client.test.mjs
# tests 8 / pass 8 / fail 0
$ node --test facet/tide-eval-cutover.test.mjs scripts/tide-eval-report-cutover.test.mjs
# tests 8 / pass 8 / fail 0
$ node --test facet/tide-observation-route.test.mjs facet/tide-overview-routes.test.mjs scripts/test-tide-eval-v2.mjs
# tests 13 / pass 13 / fail 0
$ node --test scripts/test-tide-eval-delta.mjs scripts/test-tide-eval-wire.mjs scripts/test-steward-merge-truth.mjs
# tests 22 / pass 22 / fail 0
$ ./node_modules/.bin/biome check <6 changed files>
# Checked 6 files in 155ms. No fixes applied.
```

真实 bench_obs（`127.0.0.1:8110`，本机凭据）实跑：

```
$ node scripts/tide-eval-report.mjs --days 3 --json
backend bench_obs, schema tide-eval/v2, days 3, gaps 12
2026-12-26  done 0  sessions 25  gate_pass_code 100  stale_reap 0  attr –  attr_eff –
2026-12-27  done 3  sessions 50  gate_pass_code 100  stale_reap 4  attr 6.09  attr_eff 4.53
2026-12-28(部分) done – sessions –  gate_pass_code –    stale_reap –  attr –  attr_eff –
gaps: 12-26 ×3 bench_obs_quality_not_ok(no_denominator)；12-28 ×9 bench_obs_point_missing

$ (express app + registerTideOverviewRoutes + 真实 benchObsClient) GET /api/tide/eval?days=3
ok true  backend bench_obs  switch bench_obs  days 3  gaps 3  range {"days":3,"from":"2026-12-25","to":"2026-12-27"}
latest 2026-12-27 done 3 sessions 50 gate_pass_code 100 attr 6.09 queue_p50 0
field_sources {"canonical":"bench_obs","other":"legacy_snapshot"}

$ node scripts/tide-eval-report.mjs --snapshot
tide-eval-report: 已停写 legacy tide_eval_v2_snapshots（tide_eval_v2 读面已切 bench_obs）；回滚：BENCH_OBS_READ_GROUPS=legacy
exit=0；~/.facet/tide.db sha256 前后一致（66f399fb3693fc49…）
```