# Design: FACET/Tide 快照可追溯与 append-only 校验（薄消费者侧）

## Context

- 蓝图 `product-blueprints/bench-observation.yaml` 的 `us-bench-obs-unified-fact-snapshot`（`links.repos: [zhiyantai-internal]`）：事实幂等、快照带定义版本与递增 revision、分母 0 报 `no_denominator` 且带具名 gap code、任意数字可追溯到定义/窗口/样本/源。
- 知验台 P1 运行时已提供 `/api/v1/obs/snapshots`、`/api/v1/obs/timeline` 等只读面；FACET 已有薄客户端 `lib/bench-obs-client.js` 与读面开关 `lib/bench-obs-read-switch.js`。
- 现状缺口：`validateSnapshot` 只要求最小字段（`revision`、`numerator/denominator`、`quality.gaps` 具名 code 未校验），读面也没有把快照解释成「定义版本 + 窗口 + 样本 + 源 + revision」的可核验结论，更没有 revision 追加/覆盖的判定。
- 本仓边界：蓝图 `out_of_scope` 明确不在 FACET 另建第二套观测内核；`obs_fact_events` / `obs_metric_snapshots` 写入、事实幂等与迟到数据重算属 `zhiyantai-internal`，当前工作树（paas `284fedad`）不含该仓代码。

## Decisions

### D1. 纯消费、零写库、零公式

`lib/bench-obs-snapshot-trace.js` 只接收薄客户端返回的快照对象，不 import 数据库驱动、不读 `bench_obs`、不计算任何指标公式、不写事实/快照。所有口径字段（`definition_version`、`catalog_digest`、`window`、`sample_count`、`numerator`/`denominator`、`quality`、`source`）原样取自内核响应并在缺失时 fail-closed。

### D2. 可追溯字段与 fail-closed 具名 gap

- 必填校验：`snapshot_id`、正整数 `revision`、`definition_id`、正整数 `definition_version`、`catalog_digest`、`bucket`、`window.start/end`（ISO 且 start < end）、`numerator`/`denominator`（数或 null）、非负整数 `sample_count`、`value`（数或 null）、`computed_at`、`quality`、`source.system`。
- `source.catalog_digest` 与快照 `catalog_digest` 不一致 → `catalog_digest_mismatch`。
- `explainSnapshot` 捕获 `SnapshotTraceError` 后返回 `traceable:false, available:false` + `gaps:[{code,field,detail}]`，不泄露猜测值（不返回 `value`），保证读面显示不可用而不是看似成立的数字。

### D3. `no_denominator` 诚实空值

- `status` 闭集 `ok | partial | unavailable | no_denominator`；未知状态 → `invalid_quality_status`。
- `gaps[]` 每项必须有非空 `code`；`no_denominator` 必须 `value===null` 且至少一个具名 gap code（否则 `missing_quality_gap_code`）。
- `no_denominator` 携带 `0`、百分比或任何非 null 数值 → `no_denominator_non_null_value`，绝不当作 0 分或百分比展示；`explainSnapshot` 暴露 `quality.quality_gap_code`（首个具名 code）与 `gap_codes`，原样保留内核 gap detail。
- `ok` 必须带有限数值；`ok` + `value=null` → `ok_snapshot_requires_numeric_value`（避免把未知值当正常结果）。计数类指标 `ok` + `value=0` 合法（如空窗口 `tide.done_cards=0`）。

### D4. append-only revision 链校验

- `verifyRevisionChain(rows)`：同一 `snapshot_id` 的 revision 历史（顺序无关）必须是唯一正整数且从 1 连续；重复 revision 视为覆盖写（`duplicate_revision`），缺号视为历史缺失（`revision_gap`），混合不同 `snapshot_id` 拒绝（`mixed_snapshot_ids`）。成功返回 `retained_revisions` 表示旧 revision 仍可查。
- `compareRevisions(previous, next)`：重算必须追加 `revision n+1`（同号 → `revision_not_incremented`，回退 → `revision_regressed`，跳号 → `revision_gap`）；同一逻辑快照的 `definition_id`/`definition_version`/`catalog_digest`/`tenant_id`/`bucket` 不得漂移（`logical_snapshot_changed`），不同 `snapshot_id` 拒绝（`snapshot_id_mismatch`）；返回 `changed_fields`（value/numerator/denominator/sample_count/quality/source_reconciliation）。

### D5. 只读 CLI 探针

`scripts/bench-obs-trace-probe.mjs` 复用 `createBenchObsClientFromEnv()`（env 优先，本机回退 `~/.facet/bench-obs.json`），也支持 `--api` / `--gateway-secret` / `--email` / `--groups`（与 `scripts/bench-obs-health.mjs` 对齐）；默认窗口取 Asia/Shanghai 完整自然日（截至昨天）。人读摘要列出 traceable/untraceable、quality 分布、revision 分布、具名 gap code、`no_denominator` 明细与 violations；`--json` 输出 `facet-obs-snapshot-trace/v1` 报告（含逐快照解释）。退出码：0 全部可追溯；1 存在契约违例；2 读面不可达或响应非法（薄客户端 contract violation 落在此类，fail-closed）。

### D6. 不触碰并行工作包在途文件

本 sprint 同时有 `pkt-001` / `pkt-003` / `pkt-018` / `pkt-025` 在改 `facet/tide-overview-routes.js`、`lib/bench-obs-client.js`、`lib/bench-obs-read-switch.js`、`observability.html`；本 change 全部新增独立文件（`lib/bench-obs-snapshot-trace.js`、`scripts/bench-obs-trace-probe.mjs`、`scripts/bench-obs-trace.test.mjs`）与自己的 openspec change 目录，不改上述文件，也不改 `product-blueprints/` 与既有 openspec 状态。

### D7. 上游内核阻塞（诚实边界）

两段验收的写侧（`obs_fact_events` 同 `tenant_id+event_id` 幂等；迟到数据重算 `obs_metric_snapshots` 追加 `revision n+1`、旧 revision 保留可查；源表与 `knowledge_units` 不变；分母 0 写入 `value=null`+`no_denominator`+具名 gap code）在 `zhiyantai-internal` 的 `src/bench/obs/*`。当前工作树基线 `284fedad` 为 paas 仓，`links.repos` 声明路径 `/Users/chengsishi/finddata/zhiyantai-internal` 不存在，按「只在当前工作树内工作」本 change 不实现写侧，也不修改蓝图状态。 <!-- // absolute-ok: 记录本机工作树基线证据 -->

本机只读核对（未修改外部仓、未写入任何库表）：

- 本机另存 `zhiyantai-internal` 克隆（`/Users/chengsishi/finddata/law-bench-internal`，origin=`…/zhiyantai-internal.git`，main=`ac97366`），其 `src/bench/obs/store.py` + `tests/test_bench_obs_runtime.py` 已覆盖事实幂等与 `no_denominator` 空值，但测试未显式覆盖「迟到重算 → revision n+1 且 revision n 仍可查」的链路断言，需上游 change 补齐。 <!-- // absolute-ok: 记录本机核对外部仓路径的证据 -->
- 本机 `bench_obs` 库（经 `BENCH_OBS_DATABASE_URL` 只读查询）现有 540 行 / 270 个逻辑快照，revision 1 与 2 共存（旧 revision 保留）；`no_denominator` 行 110 条全部 `value IS NULL` 且带具名 gap code（`zero_done_cards` / `zero_attributed_cards`）。
- 本机内核读面 `http://127.0.0.1:8110` 实测：2026-12-21..2026-12-27 共 63 条快照全部可追溯（60 ok / 3 no_denominator，revision 全部为 2，gap code 具名）；见 Verification。

## Verification

- `node --test scripts/bench-obs-trace.test.mjs` → 9 pass
- `node scripts/bench-obs-trace-probe.mjs --days 7`（对真实本机内核 `127.0.0.1:8110`）→ 63/63 traceable，exit 0
- `biome check lib/bench-obs-snapshot-trace.js scripts/bench-obs-trace-probe.mjs scripts/bench-obs-trace.test.mjs` → clean
- `openspec validate facet-bench-observation-trace --strict` → valid