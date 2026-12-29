# Tasks

## 1. 故事证据载体与探针最小修复

- [x] 1.1 复核既有实现与探针：`lib/bench-obs-snapshot-trace.js`（`validateQuality` / `validateTraceableSnapshot` / `explainSnapshot` / `verifyRevisionChain` / `compareRevisions`，no_denominator 诚实空值 + 具名 gap code + revision 链校验）、`scripts/bench-obs-trace-probe.mjs`、`scripts/bench-obs-trace.test.mjs`（9 条）与 `scripts/test-bench-obs-stories.mjs` 两条场景只读判据（内核读面 + `bench_obs` 只读事务）均在基线 `5c215bb79e` 已落地
- [x] 1.2 修复 `scripts/test-bench-obs-stories.mjs`：`obs_*` 表启用 FORCE ROW LEVEL SECURITY（按 `bench_obs.tenant_id` 隔离）后，无租户上下文的只读事务 fail-closed 看到 0 行（修复前实测 fact-1 报 `obs_fact_events 为空`、fact-2 报 `bench_obs 库没有 no_denominator 快照可核验`，均 exit 1）；新增 `benchObsTenant()`（`BENCH_OBS_TENANT` 或默认 `finddata`）并在 `BEGIN TRANSACTION READ ONLY` 后执行 `SELECT set_config('bench_obs.tenant_id', $1, true)`（与内核 `store.connect()` 一致），不写任何表
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.4 新增 `specs/bench-observation-fact-snapshot-evidence/spec.md` 规格增量（两场景只读判据口径 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench-observation.yaml` 为 `us-bench-obs-unified-fact-snapshot` 的 `links.changes` 追加 `bench-observation-fact-snapshot-evidence`，version 2→3、updated 2026-12-29 并追加 history v3（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证（2026-12-29 实测）

- [x] 2.1 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` → pass（exit 0）：读面 2026-11-29..2026-12-28 1607/1607 可追溯（revision>1=237）· facts=83728 重复组=0 唯一约束=在 · snapshot `0815814f7e299b979ec3db33` rev=[1..19] 57→25，旧 rev=1 仍可查
- [x] 2.2 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` → pass（exit 0）：`bench_obs` 库 no_denominator=377 全 `value=null`（非 null=0）且缺码=0 · 读面 no_denominator=176 全 null + 具名 codes=[no_agent_token_samples,no_eligible_gate,no_handoff_samples,no_subagent_usage_events,zero_attributed_cards,zero_attributed_minutes,zero_claims,zero_done_cards,zero_gate_total,zero_harness_minutes,zero_sessions]
- [x] 2.3 `node --test scripts/bench-obs-trace.test.mjs` → tests 9 / pass 9 / fail 0
- [x] 2.4 `./node_modules/.bin/biome check scripts/test-bench-obs-stories.mjs` → Checked 1 file, No fixes applied（exit 0）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs bench-observation-fact-snapshot-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml` → `OK — 5 story(ies), version 3` / `✔ strict 通过`（exit 0）
- [x] 2.7 `openspec validate bench-observation-fact-snapshot-evidence --strict` → `Change 'bench-observation-fact-snapshot-evidence' is valid`（exit 0）
- [x] 2.8 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-observation-fact-snapshot-evidence` → 已具备 Purpose（exit 0）
- [x] 2.9 只读源码审计（本机上游检出 `/Users/chengsishi/finddata/zhiyantai-internal-obs-p0-wt`，未修改）：`src/bench/obs/` 写语句只落 `obs_catalog_releases` / `obs_fact_events` / `obs_metric_snapshots` / `obs_ingest_checkpoints` / `obs_collector_health` / `obs_retention_policies` / `obs_deletion_audit`，`collectors/` 0 条写语句（仅 SELECT 源表 `task_events` / `session_budget`），全目录 `knowledge_units` 引用 0 处
- [x] 2.10 `node --input-type=module -e 'import { scanRepoGaps } from "./lib/goal-loop-scanner.js"; ... blueprint:"bench-observation", scanChanges:false, limit:0'` → `us-bench-obs-unified-fact-snapshot` 不再列为 story gap（剩余 3 条为本 blueprint 其他故事）
- [x] 2.11 `node scripts/check-product-blueprint.mjs changes --strict` → exit 1，`✘ 11 处违反` 与改动前基线一致（含 `add-bench-observation` 跨仓不可读的 RELATION_CHANGE_UNKNOWN，为基线既有），无一条由本 change 新增
- [x] 2.12 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-observation-fact-snapshot-evidence/spec.md` 合并进 `openspec/specs/bench-observation-fact-snapshot-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-obs-unified-fact-snapshot` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；跨仓 `add-bench-observation` 的 RELATION_CHANGE_UNKNOWN 属基线既有（本机读不到 `zhiyantai-internal@origin/main`），不在本包范围。