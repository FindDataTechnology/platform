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

### D2. 读面开关默认关闭、按指标组启用

`lib/bench-obs-read-switch.js` 导出：
- `METRIC_GROUPS.tide_eval_v2`：9 个 canonical definition id（与知验台 catalog `tide-observation-v1` 一致）；
- `readSwitchState(group, env)`：`BENCH_OBS_READ_GROUPS` 逗号/空格分隔；命中返回 `backend:"bench_obs"`，否则 `backend:"legacy"`；未知组抛错；
- `readMetricGroup({ group, from, to, env, client })`：仅当启用时调用 `client.snapshotsSafe`；失败返回 `backend:"bench_obs"`、`available:false` + gap，**不**静默调用 legacy 公式。legacy 路径由调用方在开关关闭时继续使用，改造范围仅新增模块，不触碰现有调用点。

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
- 依据 P0 FACET spec「差异写具名 gap 并阻断切换」，当前不切默认读面、不停写 legacy；开关留作按指标组灰度与后续切换入口。

### D5. 验证

- `node --test scripts/bench-obs-client.test.mjs` → 5 passed（contract 校验缺字段失败、no_denominator 非 null 失败、switch 默认 legacy/显式启用、safe wrapper fail-closed gap、timeline 契约）。
- 真实 API 对拍两份报告：90/90 pass；96/108 具名 mismatch。
- `openspec validate facet-bench-observation-client --strict` 通过。

## Risks / Trade-offs

- 两套快照在迁移窗口并存，12-16/17 legacy 历史快照无 `attributed_*` 不可由旧行补齐；若要切默认读面，需先决定「重写/重采 legacy 历史快照」或「接受以 bench_obs/当前源重算为准」并更新 P0 验收口径。
- 当前客户端只做读，未改看板/日报调用点；开关开启后是否需要展示层接入由后续小步改造完成，P1 不擅自改现有 UI 默认行为。
- `bench_obs` 目前仅本地 5432 部署；线上集群接入与网关配置属 P3/部署项，不在本 change 声称完成。