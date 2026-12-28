---
stories:
  - us-bench-obs-unified-fact-snapshot
---

# Change: facet-bench-observation-trace

## Stories

- us-bench-obs-unified-fact-snapshot

## Why

`us-bench-obs-unified-fact-snapshot` 要求：同一信封的观测事实进入独立 `bench_obs` 库；指标快照带定义版本与递增 `revision`；分母为 0 或样本不足如实报不可评（`value=null`、`quality.status=no_denominator`、具名 `quality_gap_code`），任意数字能追溯到定义、窗口、样本量与源表，历史不被重算覆盖。

该故事的**写侧**（`obs_fact_events` / `obs_metric_snapshots` 落库、事实幂等、迟到数据重算生成 `revision n+1`、旧 revision 保留、源表与 `knowledge_units` 不变）归知验台内核（`zhiyantai-internal`，`links.repos` 声明仓），不在本仓。FACET/Tide 侧已有薄客户端 `lib/bench-obs-client.js` 只校验了最小读取字段（`validateSnapshot` 不检查 `revision`、不要求 `no_denominator` 的具名 gap code，也不解释快照的完整口径），没有消费面把快照解释成可核验的「定义版本 + 窗口 + 样本 + 源 + revision 链」结论，也没有失败封闭的缺口输出。

本 change 只做**薄消费者侧的快照可追溯与 append-only 校验收尾**：不读 `bench_obs` 数据库、不重算公式、不写事实/快照、不在 FACET 另建第二套观测内核（沿用蓝图 `out_of_scope`）。

## What Changes

- 新增 `lib/bench-obs-snapshot-trace.js`：
  - `validateTraceableSnapshot(snapshot, {definitionId})`：严格校验 `obs.snapshot/v1` 可解释字段（`snapshot_id`、正整数 `revision`、`definition_id`/`definition_version`/`catalog_digest`、`bucket`、`window.start/end`、`numerator`/`denominator`/`sample_count`、`value`、`computed_at`、`quality`、`source.system`/`source.reconciliation`），并拦截 `source.catalog_digest` 与快照 digest 不一致。
  - `validateQuality(quality, {value})`：`status` 闭集 `ok | partial | unavailable | no_denominator`；`gaps[]` 每项必须带具名 `code`；`no_denominator` 必须 `value=null` 且至少一个具名 gap code，出现 `0`/百分比/比率一律拒绝（`no_denominator_non_null_value`）；`ok` 必须带有限数值。
  - `explainSnapshot(snapshot, opts)`：投影为 `facet-obs-snapshot-trace/v1` 解释记录（定义版本+digest、窗口+时区、样本、quality + `quality_gap_code`、source/reconciliation、revision）；任何契约违例 fail-closed 返回 `traceable:false` + 具名 gap，绝不猜值或填 0。
  - `verifyRevisionChain(rows)`：同一 `snapshot_id` 的 revision 历史必须从 1 连续递增且无重复（重复 = 覆盖写而非追加 `duplicate_revision`，缺号 = `revision_gap`）；返回 `retained_revisions` 证明 revision n 仍保留可查。
  - `compareRevisions(previous, next)`：校验迟到数据重算后 `revision n+1` 追加（同号重写 `revision_not_incremented`、回退 `revision_regressed`、跳号 `revision_gap`），同逻辑快照身份不得漂移（`snapshot_id_mismatch` / `logical_snapshot_changed`），并列出 `changed_fields`。
  - `summarizeTraceability(snapshots, opts)`：按窗口汇总 traceable/untraceable、`by_status`、`by_revision`、具名 gap code 计数、`no_denominator` 明细与 violations；存在不可解释快照时 `ok=false`。
- 新增 `scripts/bench-obs-trace-probe.mjs`：只读 CLI，经薄客户端读 `/api/v1/obs/snapshots`（env 优先，本机回退 `~/.facet/bench-obs.json`，支持 `--days` / `--from` / `--to` / `--definition` / `--tenant` / `--json` / `--api` / 网关头参数），输出人读摘要或 JSON；退出码 0 = 全部可追溯，1 = 存在契约违例，2 = 读面不可达/响应非法。
- 新增 `scripts/bench-obs-trace.test.mjs`（9 用例）：可追溯字段缺失 fail-closed、`no_denominator` 诚实空值与伪造 0/百分比拒绝、revision 追加/覆盖/跳号/回退/身份漂移、窗口汇总、本机日范围、probe 注入 stub 与真实 HTTP stub CLI 退出码。
- 新增 `scripts/test-bench-obs-stories.mjs`：`us-bench-obs-unified-fact-snapshot` 两场景只读验收探针（kernel 读面 30 天窗口全可追溯 + `bench_obs` 库只读事务校验事实唯一约束/0 重复、同 `snapshot_id` revision 追加保留与值变化、`no_denominator` 全 null 且具名 gap code）。
- 新增 `acceptance.yaml`（两场景证据声明），补齐 `## Stories` 段并按仓库规范归档本 change（spec delta 并入 `openspec/specs/facet-bench-observation-trace/spec.md`）。
- 新增本 change（`openspec/changes/facet-bench-observation-trace/*`）。

## Non-goals（写侧归上游内核，本 change 只做消费侧 + 只读验收）

- 不在 FACET 写 `obs_fact_events` / `obs_metric_snapshots`、产品路径不读 `bench_obs` 数据库、不实现采集器幂等与迟到重算 revision 写入；这些属于 `zhiyantai-internal` 的 `src/bench/obs/*`（`store.py` / `collectors/tide.py` / `evaluators/tide.py`）。上游只读验收证据见 `tasks.md` 2.1–2.3 与 `design.md` D7（本机上游检出 + 真实 `bench_obs` 库只读实测，未修改上游仓）。
- 不改 `product-blueprints/bench-observation.yaml` 的故事状态（仅在 `us-bench-obs-unified-fact-snapshot.links.changes` 追加本 change 做双侧登记，故事 `status` 保持 `draft`）；不改既有 openspec 状态、不改并行工作包在途的 `facet/tide-overview-routes.js`、`lib/bench-obs-client.js`、`lib/bench-obs-read-switch.js`、`observability.html`。

## Impact

- 代码：`lib/bench-obs-snapshot-trace.js`、`scripts/bench-obs-trace-probe.mjs`、`scripts/bench-obs-trace.test.mjs`、`scripts/test-bench-obs-stories.mjs`。
- 文档：`openspec/changes/archive/2026-12-28-facet-bench-observation-trace/*`、`openspec/specs/facet-bench-observation-trace/spec.md`、`product-blueprints/bench-observation.yaml`（仅 `links.changes` 登记）。
- 运行时：只读调用 `/api/v1/obs/snapshots`；验收探针只读 `bench_obs` 库（只读事务、不写任何库表），不改现有读写路径。