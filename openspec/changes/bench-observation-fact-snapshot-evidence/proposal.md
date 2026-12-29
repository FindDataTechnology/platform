---
lane: fix
stories:
  - us-bench-obs-unified-fact-snapshot
---

# Change: bench-observation-fact-snapshot-evidence

## Why

`product-blueprints/bench-observation.yaml` 的 `us-bench-obs-unified-fact-snapshot`（统一观测事实与 append-only 快照落独立库）实现已落地：

- 写侧在知验台内核仓 `zhiyantai-internal`（`src/bench/obs/store.py` / `collectors/tide.py` / `evaluators/tide.py`）：`obs_fact_events` 按 `(tenant_id, event_id)` 唯一约束幂等去重；`obs_metric_snapshots` 迟到重算追加 `revision n+1` 保留旧 revision；分母为 0 写 `value=null` + `quality.status=no_denominator` + 具名 `quality.gap.code`；`obs_*` 写语句只落 `obs_*` 表、采集器只 SELECT 源表、全目录无 `knowledge_units` 引用。
- 本仓薄消费者侧由已归档 change `facet-bench-observation-trace`（2026-12-28 归档）交付：`lib/bench-obs-snapshot-trace.js` 可追溯与 revision 链校验、`scripts/bench-obs-trace-probe.mjs` 只读探针、`scripts/bench-obs-trace.test.mjs` 9 条单测、`scripts/test-bench-obs-stories.mjs` 两条场景只读判据。

但实时缺口扫描仍把该故事判为 `orphan-link`：`links.changes` 同时挂着跨仓 change `add-bench-observation`（`links.repos: [zhiyantai-internal]`，本机工作树读不到该仓 `origin/main`，无法核对）与已归档的 `facet-bench-observation-trace`，没有活跃承载 change 与 `acceptance.yaml`。另外，内核 `obs_*` 表新增 FORCE ROW LEVEL SECURITY（按 `bench_obs.tenant_id` 隔离）后，只读探针 `scripts/test-bench-obs-stories.mjs` 未设租户上下文，在只读事务里 fail-closed 看到 0 行（facts 空 / no_denominator 空），两条场景判据实测均 fail。

本 change 只做证据收口与探针最小修复：补 `acceptance.yaml` 场景声明、spec 增量、story-evidence change 与蓝图 `links.changes` 登记，并让探针在只读事务内设置与内核一致的租户上下文后真实通过；不改既有实现口径，不把故事 `status` 手改为 verified。

## Stories

- `us-bench-obs-unified-fact-snapshot` — 作为 r-platform-architect，希望所有域的事实按同一信封进入独立 bench_obs 库，指标快照带定义版本与递增 revision，分母为 0 或样本不足如实报不可评，以便任意数字都能追溯到定义、窗口、样本量与源表，历史不被重算覆盖，跨域比较有共同语义。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-obs-unified-fact-snapshot.acc-bench-obs-fact-1` / `acc-bench-obs-fact-2`），target 指向 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario <id>`，expect 为 `pass`，覆盖该故事全部 2 条 Given/When/Then 场景。
2. 修复 `scripts/test-bench-obs-stories.mjs`：只读事务 `BEGIN TRANSACTION READ ONLY` 之后新增 `benchObsTenant()`（`BENCH_OBS_TENANT` 或默认 `finddata`）并以 `SELECT set_config('bench_obs.tenant_id', $1, true)` 设置 RLS 租户上下文（与内核 `store.connect()` 一致）；否则 FORCE RLS 下探针只看到 0 行、两条场景判据 fail。
3. 新增 `specs/bench-observation-fact-snapshot-evidence/spec.md` 规格增量：锁定两条场景的可执行判据口径（事实唯一约束 + 0 重复组、同 snapshot_id revision 连续且值变化、旧 revision 仍可查；`no_denominator` 全 null 且具名 gap code）以及声明/蓝图双侧登记。
4. `product-blueprints/bench-observation.yaml`：为 `us-bench-obs-unified-fact-snapshot` 的 `links.changes` 追加 `bench-observation-fact-snapshot-evidence`，version 2→3、updated 2026-12-29 并追加 history v3；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径（2026-12-29 实测）

- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` → `pass ...`（exit 0）：读面 2026-11-29..2026-12-28 1607/1607 可追溯（revision>1=237）；`obs_fact_events` facts=83728、`(tenant_id,event_id)` 重复组=0、唯一约束在；`snapshot_id=0815814f7e299b979ec3db33`（`tide.done_cards_aligned`/`2026-12-19`）rev=[1..19]、值 57→25、旧 rev=1 仍可查。
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` → `pass ...`（exit 0）：`bench_obs` 库 `no_denominator`=377 全 `value=null`（非 null=0）、缺具名 gap code=0；读面 30 天窗口 `no_denominator`=176 全 null 且具名 code 覆盖 `zero_done_cards` / `zero_attributed_cards` / `no_eligible_gate` 等。
- `node --test scripts/bench-obs-trace.test.mjs` → tests 9 / pass 9 / fail 0；`./node_modules/.bin/biome check scripts/test-bench-obs-stories.mjs` → clean。
- `node scripts/check-story-acceptance-decl.mjs bench-observation-fact-snapshot-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml` → strict 通过（version 3）。
- `openspec validate bench-observation-fact-snapshot-evidence --strict` → valid。

## Non-goals

- 不改知验台内核仓 `zhiyantai-internal`（`src/bench/obs/*`）与 `add-bench-observation` 跨仓链接；不改 `lib/bench-obs-snapshot-trace.js` / `scripts/bench-obs-trace-probe.mjs` / `scripts/bench-obs-trace.test.mjs` 既有口径。
- 不改 `product-blueprints/bench-observation.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文。
- 不写 `bench_obs` 任何表、不触发采集器或重算（探针全为只读事务）；`源表与 knowledge_units 均无新增/改动` 以只读源码审计记录（`obs/` 写语句只落 `obs_*` 表、`collectors/` 0 条写语句、无 `knowledge_units` 引用），不冒充运行时写侧回归测试。

## Impact

- 代码/探针：`scripts/test-bench-obs-stories.mjs`（RLS 租户上下文最小修复）。
- 文档/规格：`openspec/changes/bench-observation-fact-snapshot-evidence/*`、`product-blueprints/bench-observation.yaml`（links + version 2→3 + history v3）。