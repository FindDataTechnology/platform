# Design: FACET 统一观测可见读面（P1.5）

## Context

- 知验台 P1：`zhiyantai-internal:openspec/changes/bench-observation-runtime`，独立 `bench_obs` 库、9 个 Tide 定义、`/api/v1/obs/*` 与同源 MCP。
- FACET P1：`openspec/changes/facet-bench-observation-client`，薄客户端、契约校验、读面开关、双跑脚本。
- 现状缺口：① 看板 `observability.html` 没有统一观测数据入口；② legacy `tide_eval_v2_snapshots` 的 12-16/17 是早期小时快照（lacked attributed fields / late events），全重叠双跑 96/108 一直阻断切换。

## Decisions

### D1. 统一观测预览读面（不触碰旧 eval 默认路径）

`facet/tide-overview-routes.js` 新增 `GET /api/tide/observation?days=7`：
- `observationRange(days, now)` 按 Asia/Shanghai 取最近 N 个**完整自然日**（`to = 昨天`，`from = to - (N-1)`，N∈[1,30]）；
- 通过 `createBenchObsClientFromEnv()` 创建薄客户端，调用 `/api/v1/obs/definitions?domain=tide` 与 `/api/v1/obs/snapshots?from&to&tenant`；
- `summarizeObservation` 纯函数按 bucket 聚合 `values/quality`，保留 `catalog_digests`、definitions（id/title/unit/version/status）；
- 上游 `snapshotsSafe` 不可用时返回 HTTP 200 `{ok:false, available:false, gaps, days:[]}`，不伪造 0、不调用 legacy 公式；
- 响应附 `switch` 元数据（当前 `readSwitchState("tide_eval_v2")` 默认 legacy），但本读面是显式预览，不依赖开关。

之所以不直接改 `/api/tide/eval` 默认返回：旧路由承载 19 个展示字段（同刻、节拍 p50、slot_util、noop、batch_metrics 等），当前 `bench_obs` P1 只冻结 9 个 canonical 定义；在其余字段未迁入前切换会破坏既有看板。先用独立读面让统一观测可见、可比、可验证，旧路径零影响。

### D2. 看板呈现

`observability.html` 在 Tide 评测 v2 区块后新增「统一观测 · bench_obs」section：
- pills：来源（`bench_obs · digest前12位` / `unavailable`）、窗口、快照数；
- 9 张指标卡（取最新完整日）；按日表展示所有返回 bucket；
- `quality.no_denominator` 或 null 值显示 `—`；错误落 `#obserr` 并在表内显示 gap，不展示零值；
- 60s 刷新，加入 `refreshAll()`（保持既有测试断言的函数邻接顺序不变，追加在末尾）。

### D3. 本机凭据回退

`lib/bench-obs-client.js` 新增 `loadLocalBenchObsConfig(env)` 与 `createBenchObsClientFromEnv(env)`：
- 优先级：进程 env（`BENCH_OBS_API_URL` / `BENCH_OBS_GATEWAY_SECRET` / `FACET_GATEWAY_SECRET` / `BENCH_OBS_EMAIL` / `BENCH_OBS_GROUPS`）> `BENCH_OBS_CONFIG_FILE` 或 `~/.facet/bench-obs.json`；
- 文件缺失/JSON 坏 → `{}`，不抛错；文件权限本地设 0600（不在仓库中提交）；
- 这样 canonical FACET broker 无需改 plist/重启即可连本机 8110 内核 API。

### D4. legacy 历史快照显式修复

`scripts/tide-eval-backfill.mjs --from --to [--dry-run] [--no-mirror]`：
- 复用 `openMetricsDb` / `computeEvalV2Range` / `writeEvalV2Snapshot`，口径完全来自 `lib/tide-eval-v2.js`；
- `now=Date.now()`、`days = dayIndexOf(now) - dayIndexOf(from) + 1`（≤31），过滤 bucket ∈ [from,to] 后 upsert，并默认镜像 `~/.facet/tide.db`；
- 实跑 `--from 2026-12-16 --to 2026-12-17`：PG `tide.tide_eval_v2_snapshots` + sqlite mirror 各写 2 桶；
- 复跑 `bench-obs-dual-run.mjs --from 2026-12-16 --to 2026-12-27`：108/108 完全匹配，`passed=true`（新报告 `docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`；原 96/108 报告保留为历史证据）。

### D5. 边界与后续

- 默认读面切换（`BENCH_OBS_READ_GROUPS=tide_eval_v2`）与停写 legacy 仍未启用：需先把旧 eval 其余字段迁入 catalog（P2）或确认只迁移 9 指标分组后的展示降级策略。
- `bench_obs` API 目前为本机临时 uvicorn 8110；常态本地服务化（launchd/collector 定时采集）列入本地运行手册，不在本 change 声称完成。

## Verification

- `node --test facet/tide-observation-route.test.mjs facet/observability-html.test.mjs facet/tide-overview-routes.test.mjs facet/evidence-route.test.mjs` → 20 pass
- 真实本机 API 联调：`GET /api/tide/observation?days=7` → 200, available=true, 7 days, 9 definitions, digest `ff7829aca362…`, latest `2026-12-27` 9 metrics
- `node scripts/tide-eval-backfill.mjs --from 2026-12-16 --to 2026-12-17` → written=2 mirrored=2
- `node scripts/bench-obs-dual-run.mjs --from 2026-12-16 --to 2026-12-27` → 108/108 passed
- `npx biome check` on changed JS + `openspec validate facet-bench-observation-readface --strict` 通过