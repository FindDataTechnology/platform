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

本 sprint 同时有 `pkt-001` / `pkt-003` / `pkt-018` / `pkt-025` 在改 `facet/tide-overview-routes.js`、`lib/bench-obs-client.js`、`lib/bench-obs-read-switch.js`、`observability.html`；本 change 全部新增独立文件（`lib/bench-obs-snapshot-trace.js`、`scripts/bench-obs-trace-probe.mjs`、`scripts/bench-obs-trace.test.mjs`、`scripts/test-bench-obs-stories.mjs`）与自己的 openspec change 目录，不改上述文件，也不改 `product-blueprints/` 的既有故事状态（仅按 `check-product-blueprint` 双侧登记要求在 `us-bench-obs-unified-fact-snapshot.links.changes` 追加 `facet-bench-observation-trace`，故事 `status` 保持 `draft`）与既有 openspec 状态。

### D7. 上游写侧验收（只读实证，不改上游仓）

两段验收的写侧（`obs_fact_events` 同 `tenant_id+event_id` 幂等；迟到数据重算 `obs_metric_snapshots` 追加 `revision n+1`、旧 revision 保留可查；源表与 `knowledge_units` 不变；分母 0 写入 `value=null`+`no_denominator`+具名 gap code）在 `zhiyantai-internal` 的 `src/bench/obs/*`。按「只在当前工作树内工作」本 change 不实现写侧、不修改上游仓；写侧验收以本机只读实证核验（`scripts/test-bench-obs-stories.mjs` + 上游 `pytest` + 真实 `bench_obs` 库只读事务 + 上游源码只读审计）：

- 上游本机检出 `zhiyantai-internal`：`law-bench-internal`（origin=`…/zhiyantai-internal.git`，main=`e3ca83d`，工作树干净）与 `zhiyantai-internal-obs-p0-wt`；只读运行 `pytest tests/test_bench_obs_contracts.py tests/test_bench_obs_runtime.py` → 13 passed（含事实幂等二次采集 `count_facts` 不变、`no_denominator` 行 `value is None` + gaps 非空断言）。
- 真实 `bench_obs` 库只读实测（2026-12-28）：`obs_fact_events` 73868 行，`(tenant_id,event_id)` 重复组 0，唯一约束 `obs_fact_events_tenant_id_event_id_key` 在；`obs_metric_snapshots` 2455 行 / 2098 逻辑快照，revision 1×2098、2×318、3×39；snapshot `0815814f7e299b979ec3db33`（`tide.done_cards_aligned` / `2026-12-19`）rev=[1,2,3] 值 57→25→26，旧 revision 仍可查；`no_denominator` 289 行全部 `value IS NULL`、缺具名 gap code 0 行（`zero_attributed_cards`×84、`zero_done_cards`×84、`no_eligible_gate`×39 等）。
- 本机内核读面 `http://127.0.0.1:8110` 实测：2026-11-28..2026-12-27 共 1455 条快照全部可追溯（`no_denominator`=173 全 null + 具名 code；revision>1=48）。
- 源表与 `knowledge_units` 不动（源码只读审计）：`src/bench/obs/collectors/tide.py` 仅 SELECT；`src/bench/obs/` 的 INSERT/UPDATE/DELETE 只落 `obs_catalog_releases` / `obs_fact_events` / `obs_metric_snapshots` / `obs_ingest_checkpoints` / `obs_collector_health`，全目录无 `knowledge_units` 引用。
- 诚实边界：上游 `tests/test_bench_obs_runtime.py` 仍未显式断言「迟到重算 → revision n+1 且 n 保留」（由真实库多 revision 共存与值变化佐证）；本 change 未修改上游仓。

## Verification

- `node --test scripts/bench-obs-trace.test.mjs` → 9 pass
- `node scripts/bench-obs-trace-probe.mjs --days 30`（对真实本机内核 `127.0.0.1:8110`）→ 1455/1455 traceable，exit 0（2026-12-28 复跑；`--days 7` 为 512/512 traceable）
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` → pass（读面 1455/1455 可追溯、facts=73868 重复组=0、rev=[1,2,3] 旧 revision 仍可查）
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` → pass（库内 `no_denominator`=289 全 null + 缺码=0；读面 173 全 null + 具名 code）
- `biome check lib/bench-obs-snapshot-trace.js scripts/bench-obs-trace-probe.mjs scripts/bench-obs-trace.test.mjs scripts/test-bench-obs-stories.mjs` → clean
- `openspec validate facet-bench-observation-trace --strict` → valid
- `node scripts/check-story-acceptance-decl.mjs facet-bench-observation-trace` → 2 scenario(s) valid
- `node scripts/check-product-blueprint.mjs changes --strict` → 本 change 0 错误