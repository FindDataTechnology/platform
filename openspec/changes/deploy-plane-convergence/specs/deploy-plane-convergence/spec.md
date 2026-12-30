# Delta for deploy-plane-convergence

## Purpose

锁定 wanxing-runtime 蓝图 `us-wxr-deploy-convergence`（部署面收敛到单一数据面与标准探针）两条验收场景的判据口径：旧 SQLite 数据目录经迁移进入统一 PostgreSQL 逻辑隔离（role=`wanxing` / database / schema `facade`、`observer`、`stats`），新版本启动后历史数据可读、重启读数不回退、旧库兼容期仍可读；依赖（PG/上游）不可用时 liveness 仍 200、readiness 返回 503，`/metrics` 暴露 lease/queue 计数。判据以兄弟仓 `fd-wanxing` 真实实现（真实 store、`scripts/import-wanxing-pg.mjs`、真实 Express observer）与本机临时 PostgreSQL 集群的真跑探针 `scripts/wanxing-deploy-convergence-probe.mjs` 及 `scripts/test-wanxing-runtime-stories.mjs` 的 `us-wxr-deploy-convergence.A1` / `.A2` 为准。

## ADDED Requirements

### Requirement: 旧 SQLite 数据目录迁入 PG 逻辑隔离且新版本可读、重启不回退
`us-wxr-deploy-convergence.A1` SHALL 真跑兄弟仓 `fd-wanxing` 的 PG 数据面：用真实 SQLite 账本在旧数据目录写入历史行，运行 `scripts/import-wanxing-pg.mjs` 迁入临时 PostgreSQL（role=`wanxing`、database=`wanxing_probe`、schema `facade`/`observer`/`stats`），再以 `WANXING_PG_URI` 启动全新进程的新版本 observer 读回历史数据；重启（第二个全新进程）读数 MUST 与第一次一致，旧 SQLite 目录在兼容期内 MUST 仍可读。

#### Scenario: 旧 SQLite → PG 迁移 → 新版本读回 → 重启动不回退 → 旧库仍可读
- **GIVEN** 一个由真实 fd-wanxing SQLite 账本写入历史事件与设备行的旧数据目录
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-deploy-convergence --scenario A1`
- **THEN** 退出 0：PG 连接 `current_user=wanxing` 且 `current_database()=wanxing_probe`，表全落 `facade`/`observer`/`stats`（`public` 零表），`observer.events` 与 `facade.wanxing_devices` 历史行数与旧库一致；新版本 HTTP 时间线与 facade store 读回同一批历史行，第二个全新进程读回结果逐字段相同，`WANXING_BACKEND=sqlite` 下旧库仍读出全部历史行

### Requirement: 依赖不可用时 liveness 200、readiness 503；/metrics 暴露 lease/queue 计数
`us-wxr-deploy-convergence.A2` SHALL 两段真跑真实 observer：依赖不可用时 `/healthz` MUST 200、`/readyz` MUST 503 并点名依赖，`/metrics` MUST 200 且不伪造 lease/queue 数值；依赖可用且有租约与排队时 `/readyz` MUST 200，`/metrics` MUST 暴露 `wanxing_active_leases` 与 `wanxing_queue_depth` 数值行。

#### Scenario: 依赖不可用时探针语义 + 依赖可用时 lease/queue 计数
- **GIVEN** 依赖（PG 与上游 registry）均不可用的新版本运行环境，以及一个真实临时 PostgreSQL 上「1 条活跃租约 + 两 cell 排队（最新快照 a→4 + b→1）」的正常运行环境
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-deploy-convergence --scenario A2`
- **THEN** 退出 0：降级段 `GET /healthz`=200（liveness 不随依赖挂），`GET /readyz`=503 且 `reasons` 点名 `store:` / `stats_store:` / `registry:`，`GET /metrics`=200 的 Prometheus 文本（`wanxing_observer_up 1`、`wanxing_observer_ready 0`，存储降级时不把 lease/queue 写死成 0）；正常依赖段 `GET /readyz`=200，`GET /metrics`=200 且含 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5` 的数值行

### Requirement: 探针缺失实现/依赖或断言失败时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 通过 `resolveFdWanxingRoot({ feature: "deploy-convergence" })` 定位含 PG 数据面文件（`lib/pg-env.js`、`lib/pg-sync.js`、三份 `scripts/sql/*.sql`、`scripts/import-wanxing-pg.mjs`）、`pg` 依赖、`/readyz`+`/metrics`（含 `wanxing_active_leases` / `wanxing_queue_depth`）与 stats 降级实现的兄弟仓检出（`FD_WANXING_ROOT` 可覆盖；无现成检出时临时克隆并检出部署面收敛落地提交 `e0f7e2c`）；找不到实现/依赖、缺本机 PostgreSQL 服务端二进制或任一真跑断言失败 MUST 非零退出并输出具名 `fail`，不得 skip 或用静态文件锚放绿。

#### Scenario: 缺实现或缺依赖时报红
- **WHEN** 在无部署面收敛实现或无 PostgreSQL 服务端二进制的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wxr-deploy-convergence.A1`/`A2` 及缺失原因

### Requirement: 声明与蓝图登记一致
`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-deploy-convergence` 的 `links.changes` MUST 含 `deploy-plane-convergence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 场景声明合法
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs deploy-plane-convergence`
- **THEN** 输出 `deploy-plane-convergence: 2 scenario declaration(s) valid` 且退出 0
