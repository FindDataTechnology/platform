# Design: FACET bench observation thin client（P1）

## Context

- 知验台运行时：`zhiyantai-internal:openspec/changes/bench-observation-runtime`；统一读面 `/api/v1/obs/*`（kernel app，scope `content:read`），同源 MCP 5 个只读工具。
- P0 边界见 `openspec/changes/facet-bench-observation-consumer/design.md`：FACET 只做生产/消费，不做观测内核，不在本地复制公式。

## Decisions

### D1. 薄客户端只校验、不计算

`lib/bench-obs-client.js` 通过 `fetch` 调统一读面，支持 `x-cloud-gateway-secret` + `x-forwarded-email` / `x-forwarded-groups` 认证头（与 kernel gateway 一致）。响应校验：
- 顶层 `snapshots/timeline` 数组 + `catalog_digest`；
- 每条 snapshot 必须含 `definition_id`、`definition_version`、`bucket_start`、`bucket_end`、`window`、`source`、`quality`、`sample_count`、`value`；
- `quality.status == "no_denominator"` 时 `value` 必须为 `null`；
- `timezone` 必填。
校验失败抛具名 `BenchObsContractError`，`snapshotsSafe` / `timelineSafe` 捕获后返回 `{ available:false, snapshots:[], gap:{ code, message } }`，不返回猜测值。

### D2. 读面开关：按指标组启用，2026-12-28 起 `tide_eval_v2` 默认 bench_obs

`lib/bench-obs-read-switch.js` 导出：
- `METRIC_GROUPS.tide_eval_v2`：9 个 canonical definition id（与知验台 catalog `tide-observation-v1` 一致）；
- `parseEnabledGroups(env)` / `readSwitchState(group, env)`：`BENCH_OBS_READ_GROUPS` 未设置 → `DEFAULT_ENABLED_GROUPS = ['tide_eval_v2']`（切读面默认）；显式值永远优先：逗号/空格分隔，命中返回 `backend:"bench_obs"`，否则 `backend:"legacy"`；空串 / `legacy` / `off` / `none` / `false` / `0` → 全量 legacy（回滚）；`all` → 全部注册组；未知组名忽略、未知 group 抛错；
- `readMetricGroup({ group, client, params, env })`：仅当启用时调用 `client.snapshotsSafe`；失败返回 `backend:"bench_obs"`、`available:false` + gap，**不**静默调用 legacy 公式；
- `EVAL_V2_FIELD_MAP`：9 个 canonical definition → legacy `tide-eval/v2` 日行字段；
- `mergeEvalV2MetricGroup({ days, snapshots, from, to })`：看板与日报共用的纯函数投影。按 bucket 覆盖 9 个 canonical 字段；缺快照 → `null` + `bench_obs_point_missing` gap（**不取 legacy 值**）；`quality.status != "ok"` → `bench_obs_quality_not_ok` gap；非 canonical 字段保留 legacy 行（过渡骨架）；仅收 `[from, to]` 内的 bucket，bench_obs 独有的 bucket 也成行；
- `legacyEvalSnapshotWriteState(env)`：读面在 bench_obs → `stopped:true, reason:"bench_obs_cutover"`；回滚 env → `enabled:true`（写自动恢复）。

调用点（1.9）：
- 看板 `GET /api/tide/eval`（`facet/tide-overview-routes.js`）：开关 `legacy` → 原 `readEvalV2Report` 路径（响应附 `switch`）；开关 `bench_obs` → 窗口取 `observationRange(days)`（完整自然日，截止昨天）→ `readMetricGroup` → `mergeEvalV2MetricGroup`（legacy 快照行作非 canonical 字段骨架）。不可用 → `200 { ok:false, available:false, backend:"bench_obs", days:[], gaps }`，不透出 legacy 数字。响应带 `backend` / `available` / `switch` / `range` / `gaps` / `field_sources`。
- 日报 `scripts/tide-eval-report.mjs`：报告路径仍 `computeEvalV2Range` 实时算，但 9 个 canonical 字段经 `readMetricGroup` 用 bench_obs 快照覆盖（`report.backend="bench_obs"`、`report.gaps`）；不可用 → 退出码 1 + 具名 gap（`--json` 输出 `{ok:false, available:false, gaps}`）。`--snapshot`：读面在 bench_obs 时默认停写 legacy `tide_eval_v2_snapshots`（退出 0，`--json` 输出 `{stopped:"legacy_snapshot_write", written:0, mirrored:0}`）；`--force-legacy-snapshot` 单次强制写；回滚 env 自动恢复写入。

### D3. 双跑对拍

`scripts/bench-obs-dual-run.mjs`：
- 输入：`--from/--to/--api/--gateway-secret/--email/--groups/--tide-dsn/--out`；
- 旧值：连接 Tide `tide_eval_v2_snapshots`（按 `bucket_start` 日桶、取与 bench_obs 同窗口的快照）；
- 新值：调 `/api/v1/obs/snapshots?definition=...&from=...&to=...`；
- 字段映射与容差：`done_cards/sessions/gate_total/gate_pass/stale_reap/slot_hours_per_card_attributed/slot_hours_per_card_attributed_effective` 对应 legacy payload 字段；`sessions_per_done` 与 `gate_pass_code` legacy 顶层字段；整数精确、浮点 0.05 容差（覆盖 legacy 缓存舍入）；缺字段单独记 `missing`，不视为匹配；
- 输出 JSON：`compared_points/matched_points/mismatched_points/missing_points/passed`、`mismatches[]` 含 `bucket_start/definition/legacy_value/bench_obs_value/legacy_taken_at`。

### D4. 对拍结果与切换门

- 稳定窗口 `2026-12-18..2026-12-27`：90/90 一致 → `passed=true`。
- 完整重叠 `2026-12-16..2026-12-27`：96/108，12 个 mismatch 全在 12-16/17：
  - legacy `taken_at` 早于后续源事件补齐（12-16 为 2026-12-23T15:51:12Z，12-17 更早）；
  - legacy 12-16/17 payload 缺少 `attributed_*` 字段；
  - 当前 Tide 源重算与 bench_obs 一致（12-16 done=177/gates=238/attributed cards=127/minutes=18880.4/stale=0；12-17 done=53/gates=82/cards=43/minutes=4117.6/stale=34.6）。
- 依据 P0 FACET spec「差异写具名 gap 并阻断切换」，当时不切默认读面、不停写 legacy；开关留作按指标组灰度与后续切换入口。

### D4.1 2026-12-28 切读面（task 1.8）：全量对拍门已过 → 默认 bench_obs + 停写 legacy

- 12-16/17 legacy 快照按当前源重算回填后，全量重叠对拍 `docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`：`compared_points=108 / matched_points=108 / mismatched_points=0 / missing_obs_points=0 / passed=true`（generated_at 2026-12-27T22:59:00.653Z）。切换门（P0 spec：差异具名 gap 并阻断切换；对拍通过并切组）满足。
- 决定：`tide_eval_v2` 默认读面切 `bench_obs`（`BENCH_OBS_READ_GROUPS` 未设置 = 默认，显式 `legacy`/空串回滚）；停写 legacy `tide_eval_v2_snapshots`（历史只读保留；`--force-legacy-snapshot` 可单次强制写）。
- 仍保留的过渡降级（具名）：① 切后只读完整自然日（截止昨天），今天部分日不在 `/api/tide/eval` 窗口内；日报 CLI 今天行 9 个 canonical 字段为 `—` + `bench_obs_point_missing`；② 非 canonical 字段来自 legacy 快照骨架且已冻结，新 bucket 缺这些字段直到迁入 catalog（P2/P3）；③ `no_denominator` → `null` + `bench_obs_quality_not_ok` gap。
- 不在本次切的范围：`tide_retro_snapshots` 未停写（`retro` 读面独有指标不在 `tide_eval_v2` 组）；线上 hosted 无统一读面网关的部署须设 `BENCH_OBS_READ_GROUPS=legacy` 回滚。
- 切换记录：`docs/bench-observation-cutover-2026-12-28.md`。

### D5. 验证

- `node --test scripts/bench-obs-client.test.mjs` → 8 passed（contract 校验缺字段失败、no_denominator 非 null 失败、switch 切读面默认 bench_obs / 显式回滚 legacy、mergeEvalV2MetricGroup 9 字段覆盖 + 缺快照 null+gap、legacy 写停/恢复、timeline 契约）。
- `node --test facet/tide-eval-cutover.test.mjs scripts/tide-eval-report-cutover.test.mjs` → 8 passed（路由切默认读 bench_obs、缺快照 null+gap、不可用 fail-closed、`=legacy` 回滚、`--snapshot` 停写）。
- `node --test facet/tide-observation-route.test.mjs facet/tide-overview-routes.test.mjs scripts/test-tide-eval-v2.mjs` → 13 passed；`node --test scripts/test-tide-eval-delta.mjs scripts/test-tide-eval-wire.mjs scripts/test-steward-merge-truth.mjs` → 22 passed。
- 真实 API 实跑（127.0.0.1:8110）：`tide-eval-report.mjs --days 3 --json` → `backend=bench_obs`，12-27 = done 3 / sessions 50 / gate_pass_code 100 / stale_reap 4 / attributed 6.09 / effective 4.53（与 legacy 快照一致）；路由实跑 `/api/tide/eval?days=3` → `backend=bench_obs, days=3, latest=2026-12-27`；`--snapshot` → 停写提示 exit 0，sqlite 文件 hash 不变。
- 双跑报告 90/90 pass；reconciled 108/108 pass。
- `openspec validate facet-bench-observation-client --strict` 通过。

## Risks / Trade-offs

- 两套快照在迁移窗口并存；12-16/17 legacy 历史快照已按当前源重算回填（reconciled 108/108），回填覆盖了历史 legacy 行，版本以 bench_obs 快照为准（历史被 bucket upsert 覆盖的版本不可恢复，记录于此）。
- 切读面后有过渡降级：只读完整自然日；非 canonical 字段取 legacy 快照骨架且已冻结（legacy 停写）。需要 P2/P3 把其余 eval 字段迁入 bench_obs catalog 才能完全去掉 legacy 骨架。
- `bench_obs` 目前仅本地 5432/8110 部署；线上集群接入与网关配置属 P3/部署项，无统一读面的部署必须显式 `BENCH_OBS_READ_GROUPS=legacy`，否则 `/api/tide/eval` 与 `tide-eval-report` 按 fail-closed 报 unavailable+gap。