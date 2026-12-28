# Tasks

## 1. FACET 侧快照可追溯与 append-only 校验收尾（本 change）

- [x] 1.1 新增 `lib/bench-obs-snapshot-trace.js`：`validateQuality`、`validateTraceableSnapshot`、`explainSnapshot`、`verifyRevisionChain`、`compareRevisions`、`summarizeTraceability`（可追溯字段 fail-closed、`no_denominator` 空值 + 具名 gap code、revision 追加/覆盖/跳号/回退判定）
- [x] 1.2 新增 `scripts/bench-obs-trace-probe.mjs`：只读 CLI（`--days` / `--from` / `--to` / `--definition` / `--tenant` / `--json` / `--api` / 网关头参数），人读摘要与 `facet-obs-snapshot-trace/v1` JSON，退出码 0/1/2
- [x] 1.3 新增 `scripts/bench-obs-trace.test.mjs`：9 用例（字段缺失 fail-closed、`no_denominator` 空值与伪造 0/百分比拒绝、revision 链追加/覆盖/跳号/回退/身份漂移、窗口汇总、日范围、注入 stub probe、真实 HTTP stub CLI 退出码）
- [x] 1.4 对本机真实内核 API `127.0.0.1:8110` 运行 `node scripts/bench-obs-trace-probe.mjs --days 7` → 63/63 traceable（ok=60、no_denominator=3、revision 全部 2、具名 gap code `zero_done_cards` / `zero_attributed_cards`），exit 0
- [x] 1.5 `openspec validate facet-bench-observation-trace --strict` 通过

## 2. 上游写侧验收（只读实证；不修改上游仓）

- [x] 2.1 验收 `acc-bench-obs-fact-1` 写侧：`zhiyantai-internal` 采集器写同一 `tenant_id+event_id` 事实两次幂等不重复计数；迟到数据重算同一逻辑快照新增 `revision n+1` 且 `revision n` 仍保留可查；源表与 `knowledge_units` 均无新增/改动（2026-12-28 只读实证：`node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` → pass；上游检出 `pytest tests/test_bench_obs_contracts.py tests/test_bench_obs_runtime.py` → 13 passed；真实 `bench_obs` 库 facts=73868、`(tenant_id,event_id)` 重复组=0、唯一约束 `obs_fact_events_tenant_id_event_id_key` 在；snapshot `0815814f7e299b979ec3db33` rev=[1,2,3] 值 57→25→26 且旧 revision 仍可查；上游 `collectors/tide.py` 仅 SELECT、`obs/` 写语句只落 `obs_*` 表、全目录无 `knowledge_units` 引用）
- [x] 2.2 验收 `acc-bench-obs-fact-2` 写侧：有效分母为 0 时写入 `value=null`、`quality.status=no_denominator` 且带具名 `quality_gap_code`，不写 0 或伪造百分比（2026-12-28 只读实证：`node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` → pass；真实 `bench_obs` 库 `no_denominator` 289 行全部 `value IS NULL`、缺具名 code=0（`zero_attributed_cards`×84、`zero_done_cards`×84、`no_eligible_gate`×39 等）；读面 30 天窗口 `no_denominator`=173 全 null + 具名 code）
- [x] 2.3 阻塞核对已解除（只读）：上游 `zhiyantai-internal` 本机检出 `law-bench-internal`（origin=`…/zhiyantai-internal.git`，main=`e3ca83d`，工作树干净）与 `zhiyantai-internal-obs-p0-wt`，未修改上游仓；蓝图 `out_of_scope` 仍禁止在 FACET 另建观测内核（本 change 仅消费侧 + 只读验收探针）

## Validation

- `node --test scripts/bench-obs-trace.test.mjs` → 9 pass
- `node scripts/bench-obs-trace-probe.mjs --days 7` → exit 0, 512/512 traceable（2026-12-28 复跑，见 design.md Verification）
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` → pass（facts=73868 重复组=0、rev=[1,2,3] 旧 revision 可查）
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` → pass（no_denominator=289 全 null + 具名 code）
- `biome check lib/bench-obs-snapshot-trace.js scripts/bench-obs-trace-probe.mjs scripts/bench-obs-trace.test.mjs scripts/test-bench-obs-stories.mjs` → clean
- `openspec validate facet-bench-observation-trace --strict` → valid
- `node scripts/check-story-acceptance-decl.mjs facet-bench-observation-trace` → 2 scenario(s) valid
- `node scripts/check-product-blueprint.mjs changes --strict` → 本 change 0 错误（`## Stories` / `acceptance.yaml` / 双侧 `links.changes` 登记齐全）