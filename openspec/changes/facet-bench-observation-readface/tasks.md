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

- [ ] 2.1 旧 `/api/tide/eval` 全字段迁入 bench_obs catalog 后切默认读面（`BENCH_OBS_READ_GROUPS=tide_eval_v2`）并停写 legacy `tide_eval_v2_snapshots`/`tide_retro_snapshots`
- [ ] 2.2 bench_obs API / collector 本机常驻服务化（launchd + 定时 collect）与部署文档
- [ ] 2.3 P2 扩展（collab 35 / solution-ops 5 域 / platform host/facet / 成本 token / 空表补齐）与 `eval-verdict-ledger` 桥接
- [ ] 2.4 P3 多租户 RLS / 保留删除 / 旧采集归档

## Validation

- `node --test facet/tide-observation-route.test.mjs facet/observability-html.test.mjs facet/tide-overview-routes.test.mjs facet/evidence-route.test.mjs` → 20 pass
- `node scripts/tide-eval-backfill.mjs --from 2026-12-16 --to 2026-12-17` → ok, written 2, mirrored 2
- `node scripts/bench-obs-dual-run.mjs --from 2026-12-16 --to 2026-12-27 ...` → 108/108 pass
- `npx biome check ...` → 5 files no fixes
- `openspec validate facet-bench-observation-readface --strict` → 通过