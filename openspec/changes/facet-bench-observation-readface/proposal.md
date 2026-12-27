---
stories:
  - us-bench-obs-facet-consumer
---

# Change: facet-bench-observation-readface

## Why

知验台 `bench_obs` P1 运行时与 FACET 薄客户端已就绪，但人类看板仍只读 legacy `tide_eval_v2_snapshots`，统一观测没有可见入口；同时 legacy 12-16/17 两份历史快照因早期捕获陈旧，导致全重叠对拍被阻断，无法作为后续切换的通过基线。

## What Changes

- 新增 `GET /api/tide/observation?days=7`（挂在 `facet/tide-overview-routes.js`，复用登录校验与 CORS）：薄客户端直读知验台 `/api/v1/obs/*`，投影 9 个 canonical 定义、只读完整自然日（Asia/Shanghai，昨天收口），上游失败/契约不符 fail-closed 返回 `available=false` + gap，不在 FACET 本地重算公式。
- `facet/web/public/observability.html` 新增「统一观测 · bench_obs」面板：展示来源/catalog digest/窗口/快照数、9 个指标最新值与按日表，`no_denominator` 显示 `—`，不可用显示具名 gap；60s 刷新并接入 `refreshAll`。
- `lib/bench-obs-client.js` 新增 `loadLocalBenchObsConfig` / `createBenchObsClientFromEnv`：环境变量优先，本机开发回退读 `~/.facet/bench-obs.json`（0600，不提交）；部署路径不依赖本地文件。
- 新增 `scripts/tide-eval-backfill.mjs`：用 `lib/tide-eval-v2.js` 从当前源重算并修复指定历史 legacy 快照桶（口径唯一实现不复制公式）；已对 `2026-12-16..2026-12-17` 实跑，双跑对拍从 96/108 变为 108/108 全通过（`docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`）。
- 测试：`facet/tide-observation-route.test.mjs`（5）+ `facet/observability-html.test.mjs` 新增统一观测面板静态检查；与既有 route 测试合计 20 pass。
- 不改动现有 `/api/tide/eval` 默认读写路径、不停写 legacy；默认读面切换仍待旧 eval 全字段迁移（`BENCH_OBS_READ_GROUPS` 未设置）。

## Impact

- 代码：`facet/tide-overview-routes.js`、`facet/web/public/observability.html`、`lib/bench-obs-client.js`、`scripts/tide-eval-backfill.mjs`、测试 2 个。
- 数据：仅本地 PG `tide.tide_eval_v2_snapshots` 的 `2026-12-16`/`2026-12-17` 两桶被重算并镜像 sqlite；其他桶未动。
- 运行：本地 canonical FACET 通过 `~/.facet/bench-obs.json` 连本机 `127.0.0.1:8110` bench_obs API；API 不可用时面板显示 gap，不影响其他业务页面。