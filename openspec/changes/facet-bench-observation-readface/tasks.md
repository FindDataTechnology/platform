# Tasks

## 1. 统一观测可见读面（本 change）

- [x] 1.1 `facet/tide-overview-routes.js` 新增 `GET /api/tide/observation?days=7`（`observationRange` / `summarizeObservation`），复用登录校验/CORS，薄客户端直读 `/api/v1/obs/*`，完整自然日、fail-closed gap
- [x] 1.2 `lib/bench-obs-client.js` 新增 `loadLocalBenchObsConfig` / `createBenchObsClientFromEnv`（env 优先，本机 `~/.facet/bench-obs.json` 0600 回退；不提交凭据）
- [x] 1.3 `facet/web/public/observability.html` 新增「统一观测 · bench_obs」面板：pills、9 指标卡、按日表、no_denominator 显示 —、gap 显式展示、60s 刷新
- [x] 1.4 新增 `facet/tide-observation-route.test.mjs`（5 用例）+ `observability-html.test.mjs` 面板断言；相关 route/HTML 测试合计 20 pass
- [x] 1.5 真实本机联调：`GET /api/tide/observation?days=7` 返回 200 / available=true / 7 days / 9 definitions / digest `ff7829aca362…` / latest `2026-12-27`
- [x] 1.6 新增 `scripts/tide-eval-backfill.mjs`（复用 `lib/tide-eval-v2.js`，PG + sqlite mirror，支持 `--dry-run`）
- [x] 1.7 实跑 backfill：`--from 2026-12-16 --to 2026-12-17` → written=2 mirrored=2
- [x] 1.8 全重叠双跑：`2026-12-16..2026-12-27` → 108/108 matched / passed=true，报告 `docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`（原 96/108 报告保留）
- [x] 1.9 `npx biome check`（changed JS）+ `openspec validate facet-bench-observation-readface --strict` 通过

## 2. 留待后续（不声称完成）

- [x] 2.1a 旧 `/api/tide/eval` 全字段迁入 bench_obs catalog 后切默认读面（`BENCH_OBS_READ_GROUPS=tide_eval_v2`）：`EVAL_V2_DAILY_FIELD_MAP`（41）/ `EVAL_V2_BATCH_FIELD_MAP`（23）/ `EVAL_V2_READ_DEFINITIONS`（64，`lib/bench-obs-read-switch.js`），`/api/tide/eval` 与 `scripts/tide-eval-report.mjs` 按 64 定义读 bench_obs、缺失点 fail-closed（`null` + `bench_obs_point_missing` gap）；`/api/tide/eval` 响应新增 `batch_metrics` / `batch_bucket`，`field_sources.eval_fields=batch_metrics=bench_obs`（`facet/tide-overview-routes.js`）。测试：`scripts/bench-obs-client.test.mjs`、`facet/tide-eval-cutover.test.mjs`
- [x] 2.1b 停写 legacy `tide_eval_v2_snapshots`（`legacyEvalSnapshotWriteState` 默认停写，`scripts/tide-eval-report.mjs --snapshot` 输出停写提示不写表；回滚 `BENCH_OBS_READ_GROUPS=legacy` 自动恢复）。测试：`scripts/tide-eval-report-cutover.test.mjs`
- [ ] 2.1c 停写 legacy `tide_retro_snapshots` —— **阻塞（上游 zhiyantai-internal）**：retro 独有指标（`settle_ok_rate` / `first_pass_rate` / `rework_rate` 等）尚未迁入 bench_obs catalog（`tide-observation-v2` 仅含 `retro.gate_*` 3 个定义）；本仓停写会让 `/api/tide/retro` 直接失真。详见 `docs/bench-observation-local-service.md` §5
- [x] 2.2a bench_obs API / collector 本机常驻服务化（launchd）：`cloud.finddata.bench-obs-{api,collect,coverage-patrol,retention}` 已部署运行（内核仓 `scripts/bench_obs_local_*.sh`）；核验脚本 `scripts/bench-obs-local-service-check.mjs` + `scripts/bench-obs-local-service-check.test.mjs`，2027-01-01 实录 OK（API up、definitions 228、catalogs 5、latestBucket 2026-12-31）
- [x] 2.2b 部署文档：`docs/bench-observation-local-service.md`（服务/调度/日志/env 文件、核验命令与实录、warn 解释、读面契约、P2/P3 核验、未闭合项）
- [ ] 2.3 P2 扩展（collab 35 / solution-ops 5 域 / platform host/facet / 成本 token / 空表补齐）**已在 zhiyantai-internal 落地**（本机 API 实录 228 定义 / 5 catalog，2027-01-01 核验，见上文档 §4）；**未完成**：`eval-verdict-ledger` 桥接——内核仓 `bench-observation-runtime` 3.1 pending，契约禁止本仓另造 verdict 存储
- [x] 2.4 P3 多租户 RLS / 保留删除 / 不可变 catalog / 覆盖度巡检已在内核仓落地（dogfood §11，6 表 FORCE RLS + `obs_deletion_audit` + 周级 launchd retention）；旧采集：`tide_eval_v2_snapshots` 已停写（2.1b）
- [ ] 2.4b 旧采集归档残余 —— **阻塞**：`tide_retro_snapshots` 仍在写（同 2.1c）；`cloud.finddata.tide-eval` 已为 no-op 但 plist 仍挂 launchd（内核仓/本机运维动作，不在本仓改动面）

## Validation

- `node --test facet/tide-observation-route.test.mjs facet/observability-html.test.mjs facet/tide-overview-routes.test.mjs facet/evidence-route.test.mjs` → 20 pass
- `node scripts/tide-eval-backfill.mjs --from 2026-12-16 --to 2026-12-17` → ok, written 2, mirrored 2
- `node scripts/bench-obs-dual-run.mjs --from 2026-12-16 --to 2026-12-27 ...` → 108/108 pass
- `npx biome check ...` → 5 files no fixes
- `openspec validate facet-bench-observation-readface --strict` → 通过
- （2027-01-01 第二轮）`node --test scripts/bench-obs-client.test.mjs facet/tide-eval-cutover.test.mjs scripts/tide-eval-report-cutover.test.mjs facet/tide-observation-route.test.mjs` → 24 pass / 0 fail
- （2027-01-01 第二轮）`node --test scripts/bench-obs-local-service-check.test.mjs` → 7 pass / 0 fail
- （2027-01-01 第二轮）`node scripts/bench-obs-local-service-check.mjs` → exit 0，OK（api running / collect lastExit=0 / definitions 228 / catalogs 5 / latestBucket 2026-12-31）
- （2027-01-01 第二轮）`node scripts/tide-eval-report.mjs --days 4 --json` → backend bench_obs，每天 44 键（41 指标 + bucket + slot_target + partial_day），01-01 缺完整日快照 fail-closed 为 null + gaps；`--days 8 --json` → 12-28 桶 23 个 `batch_metrics`