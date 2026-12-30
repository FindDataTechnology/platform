---
stories:
  - us-wxr-deploy-convergence
---

# Change: deploy-plane-convergence

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-deploy-convergence`（部署面收敛到单一数据面与标准探针）已是 ready，`links.changes` 指向 `deploy-plane-convergence`，但这个 change 在本仓 `openspec/changes/` 下并不存在，两条验收场景 `A1` / `A2` 没有可复跑的 producer。

故事 `scope.files`（`services/fleet-observer/`、`services/wanxing-facade/`、`Dockerfile`）全部位于兄弟仓 `fd-wanxing`（Wanxing 已按独立仓库分阶段剥离），不在本仓（`paas`）工作树内；本轮 fast-sprint 工作树只能提交 `paas` 内的改动，因此本 change 做两件事：

1. **本仓可落地的验收载体**：新增真跑探针 `scripts/wanxing-deploy-convergence-probe.mjs`，并在 `scripts/test-wanxing-runtime-stories.mjs` 注册 `us-wxr-deploy-convergence.A1` / `.A2` 判据；补 `acceptance.yaml` 声明与规格增量。
2. **钉住兄弟仓已落地的实现并如实记录证据**（不重复实现、不伪造通过）。

**fd-wanxing 已有（2026-12-30 15:21 落 origin/main `e0f7e2c`，来自 fd-wanxing sprint-1798607877488「万星部署面收敛（三切片）」pkt-001 `eac0e3f` + pkt-002 `70c48ba`）**

- `lib/pg-env.js`：`WANXING_PG_URI`（或离散 `WANXING_PG_HOST/...`）→ PG 优先，`WANXING_BACKEND=sqlite` 或未配置 → better-sqlite3 回退。
- `lib/pg-sync*.js`：同步 PG 兼容桥（worker + SharedArrayBuffer + Atomics），三 store 的同步 API 不变；PG 连接带超时（默认 5s），不可达时快速进入降级。
- `scripts/sql/{wanxing-facade,fleet-observer,fleet-stats}.sql`：幂等 DDL，顶部带 `CREATE SCHEMA IF NOT EXISTS`；逻辑隔离口径为 role=`wanxing`、schema=`facade`/`observer`/`stats`。
- `services/fleet-observer/store.js`、`stats-store.js`、`services/wanxing-facade/store.js`：PG 优先 / SQLite 回退；PG 不可用时**不再启动即崩**——事件库降级到独立本地 spool（`<fleet-events.db>.degraded.db`），stats-store 进显式降级态并保留有界待写队列（`<stats.db>.pending.json`，重连后回放）。
- `scripts/import-wanxing-pg.mjs`（SQLite→PG 导入，`TRUNCATE` 重载幂等 + BIGSERIAL setval 对齐）与 `verify-wanxing-pg.mjs`（行数 + 抽样对拍）。
- **`/readyz`（fleet-observer 与 wanxing-facade）**：逐项检查依赖（`store` / `stats_store` / `registry`，facade 为 store / sub2api / packs / registry），down 时 503 并在 `reasons` 点名；依赖恢复后回 200。`/healthz` 只表 liveness（进程活着就 200，附 `degraded` 快照）。
- **`/metrics`（fleet-observer 与 wanxing-facade）**：Prometheus 文本（`text/plain; version=0.0.4`）；observer 暴露 `wanxing_observer_up` / `wanxing_observer_ready` / `wanxing_active_leases` / `wanxing_queue_depth` / `wanxing_runner_queue_depth` / `wanxing_cold_wakes_total` / `wanxing_warm_wakes_total` 等；存储降级时**不伪造** lease/queue 数值（缺省，由 `observer_ready 0` + `/readyz` reasons 表达）。
- `Dockerfile`：COPY `lib/` 与 `scripts/sql/`，构建期断言 pg 模块可解析、三份 DDL 存在非空。

**仍不在本工作树（外部 follow-up，不阻断本 change 的两条判据）**

- 迁移仍是显式离线步骤（`scripts/import-wanxing-pg.mjs --sqlite-dir ...`），不是新版本启动时自动触发；A1 判据按「部署序列：先跑迁移脚本，再以 `WANXING_PG_URI` 启动新版本」建模（见「判据口径」）。
- `fd-infra-deploy`（`all-services/prod/wanxing-observer.yaml` / `wanxing-facade.yaml`）的 `readinessProbe` 仍指 `/healthz`，需随故事切到 `/readyz`（并与 livenessProbe `/healthz` 分离）。

## What Changes

1. 新增 `scripts/wanxing-deploy-convergence-probe.mjs`：加载兄弟仓 `fd-wanxing` 的真实实现（真实 observer/facade store、真实 `scripts/import-wanxing-pg.mjs`、真实 Express 应用）与本机临时 PostgreSQL 集群（`initdb`/`pg_ctl`，`PG_BIN` 可覆盖），真跑两条场景：
   - `A1`：旧 SQLite 数据目录（真实 observer/facade store 写入 3 条事件 + 1 台设备 + 1 条 kv_meta）→ `import-wanxing-pg.mjs` 迁入临时 PG（role=`wanxing` / database=`wanxing_probe` / schema `facade`+`observer`+`stats`，`public` 零表）→ 以 `WANXING_PG_URI` 启动全新进程的新版本 observer 经 `GET /api/fleet/v1/agents/:slug/timeline` 与 facade store 读回历史行 → 第二个全新进程重启读数一致（不回退）→ 旧 SQLite 目录在兼容期（`WANXING_BACKEND=sqlite`）仍只读可读。
   - `A2`（两段式）：**降级段**（PG 端口不可达 + 上游 registry 不可达）新版本仍能启动并提供探针：`/healthz`=200、`/readyz`=503 且 `reasons` 点名 `store:` / `stats_store:` / `registry:`、`/metrics`=200（`text/plain`，`wanxing_observer_up 1` / `wanxing_observer_ready 0`，存储降级时不把 lease/queue 写死成 0）；**正常依赖段**（临时 PG，真实 HTTP 造 1 条活跃租约 + 两 cell 排队快照，最新快照口径合计 5）`/readyz`=200、`/metrics` 暴露 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5`。
2. 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wxr-deploy-convergence.A1` / `.A2` 判据（`resolveFdWanxingRoot({ feature: "deploy-convergence" })` 校验检出确含 PG 数据面文件、`pg` 依赖、`/readyz`+`/metrics`+lease/queue 计数与 stats 降级实现；无现成检出时临时克隆并检出 **部署面收敛落地提交 `e0f7e2c`**（`FD_WANXING_DEPLOY_CONVERGENCE_COMMIT`），缺实现/依赖时具名报红）；注册 `runDeployConvergenceScenario`。
3. 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/deploy-plane-convergence/spec.md` 规格增量、`proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`。

## Stories

- `us-wxr-deploy-convergence` — 部署面收敛到单一数据面与标准探针：作为 运维，希望 运行数据落统一 PostgreSQL 逻辑隔离，readiness 反映依赖，指标可抓，以便 滚动升级不断数据面，监控能直接接 Prometheus。

## 判据口径

- `A1`：Given「旧的 SQLite 数据目录」= 用 fd-wanxing 真实 SQLite 账本写入历史行的数据根；When「新版本启动」= 部署序列中的迁移步 `scripts/import-wanxing-pg.mjs --sqlite-dir <旧目录>` 之后，以 `WANXING_PG_URI` 启动全新进程的新版本 observer（真实 Express + PG store）；Then「历史数据可读并迁入 PG（role/db 逻辑隔离），重启后读数不回退」= PG 连接 `current_user=wanxing` / `current_database()=wanxing_probe`，表全落 `facade`/`observer`/`stats`（`public` 0 张表），迁移后 `observer.events` 3 行与 `facade.wanxing_devices` 1 行与旧库一致；新版本 HTTP 时间线读回 3 条同 id 事件、facade 读回设备 email；第二个全新进程读回结果与第一次逐字段相等；旧 SQLite 目录仍可读 3 行。
- `A2`：Given「依赖（PG/上游）不可用」= `WANXING_PG_URI` 指向无监听端口且 `registryUrl` 不可达；When「探针请求 /healthz 与 /readyz」= GET 两个端点（并取 `/metrics`）；Then「liveness 仍 200，readiness 返回 503；/metrics 暴露 lease/queue 计数」= 降级段 `/healthz` 200，`/readyz` 503 且 `reasons` 点名三项依赖，`/metrics` 200 `text/plain`（`wanxing_observer_up 1` / `wanxing_observer_ready 0`，且不伪造 lease/queue 数值行）；随后正常依赖段（临时 PG + 1 条活跃租约 + 两 cell 排队最新快照 4+1）`/readyz` 200、`/metrics` 出现 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5` 的 Prometheus 数值行。

## 当前真跑结论（2026-12-30 复跑，fd-wanxing origin/main `e0f7e2c`）

- `A1`：**PASS**（exit 0）。旧 SQLite 3 事件 + 1 设备 + kv_meta → `import-wanxing-pg.mjs` 迁入 role=wanxing/db=wanxing_probe/schema facade+observer+stats（public 零表）→ 新版本经 PG 读回一致 → 第二个全新进程重启不回退 → 旧库仍可读。
- `A2`：**PASS**（exit 0）。降级段：依赖不可用时新版本仍可启动，`/healthz`=200、`/readyz`=503（reasons 点名 store/stats_store/registry）、`/metrics`=200（up=1 ready=0，不伪造 lease/queue 数值）；正常依赖段（临时 PG + 1 活跃租约 + 排队 5）：`/readyz`=200、`/metrics` 暴露 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5`。

## Non-goals

- 不在本仓（`paas`）重复实现 fleet-observer / wanxing-facade 或 PG 数据面逻辑（Wanxing 已剥离独立仓库，重复实现与架构决策冲突）；
- 不在本工作树修改兄弟仓 `fd-wanxing`、`fd-infra-deploy`（部署清单 readinessProbe）或 `product-blueprints/wanxing-runtime.yaml`；
- 不把故事 `status: ready` 改写成 verified，不制造通过结果。

## Impact

- 文档：`openspec/changes/deploy-plane-convergence/*`。
- 测试/探针：`scripts/wanxing-deploy-convergence-probe.mjs`（新增）、`scripts/test-wanxing-runtime-stories.mjs`（新增 A1/A2 判据、deploy-convergence 检出特性检测与 `e0f7e2c` 钉住提交临时检出）。
- 运行依赖：A1/A2 需要本机 PostgreSQL 服务端二进制（`initdb`/`pg_ctl`，非 root）与兄弟仓 `fd-wanxing` 含部署面收敛实现的检出（`e0f7e2c` 之后，或 `FD_WANXING_ROOT` 指定）；缺任一条件具名报红。
