# bench_obs 本机常驻服务与部署文档（Tide/FACET 消费侧）

> 对应 change `facet-bench-observation-readface` 任务 2.2（launchd + 定时 collect 与部署文档）
> 以及 2.3 / 2.4 的跨仓核验口径。核验时间：2027-01-01（Asia/Shanghai）。
> 观测内核与采集器部署在 `zhiyantai-internal` 工作树
> `/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229`（远端 `origin/main`），
> FACET/Tide 只经 `http://127.0.0.1:8110` 薄客户端消费，不直连 `bench_obs` 库。

## 1. 常驻服务（launchd）

全部为 `~/Library/LaunchAgents/cloud.finddata.bench-obs-*.plist`，统一通过
`BENCH_OBS_ENV_FILE=~/.facet/bench-obs.env`（权限 0600，含 `FACET_GATEWAY_SECRET`、
`BENCH_OBS_DATABASE_URL`、`BENCH_OBS_PYTHON`、`BENCH_OBS_API_PORT=8110`、`TIDE_DSN`
等，不提交凭据）加载配置；直接以 `/bin/bash <script>` 启动（不要用 `/bin/bash -lc`：
本机登录 shell 的 PATH 解析会 exit 127，见内核仓 dogfood 文档 §7）。

| launchd label | 内核仓脚本 | 调度 | 日志（`~/.facet/logs/`） | 作用 |
| --- | --- | --- | --- | --- |
| `cloud.finddata.bench-obs-api` | `scripts/bench_obs_local_api.sh` | `KeepAlive` + `RunAtLoad`（常驻） | `bench-obs-api.log` / `.err.log` | 8110 API（uvicorn `src.web.kernel_app:app`，`AUTH_MODE=facet`） |
| `cloud.finddata.bench-obs-collect` | `scripts/bench_obs_local_collect.sh` | `StartInterval=3600`（每小时，RunAtLoad） | `bench-obs-collect.log` / `.err.log` | 定时采集：Tide 事实/快照 + facet-metrics + pack/agent + collab + solution-ops + platform + work/decisions/ability |
| `cloud.finddata.bench-obs-coverage-patrol` | `scripts/bench_obs_local_coverage_patrol.sh` | `StartInterval=86400`（每日） | `bench-obs-coverage-patrol.log` / `.err.log`；输出 `~/.facet/obs-patrol/*.json` | 覆盖度/新鲜度巡检（`alerts.status`） |
| `cloud.finddata.bench-obs-retention` | `scripts/bench_obs_local_retention.sh` | `StartInterval=604800`（每周） | `bench-obs-retention.log` / `.err.log` | `prune-retention --tenant finddata --apply`（保留策略 + `obs_deletion_audit`） |

远端访问（可选，非 Tide 读面必需）：`cloud.finddata.obs-gateway`（Caddy，配置
`~/.facet/obs-gateway/Caddyfile`）与 `cloud.finddata.obs-tunnel`（SSH 隧道，KeepAlive），
日志 `/tmp/obs-gateway.*.log`、`/tmp/obs-tunnel.*.log`。

> 历史遗留：`cloud.finddata.tide-eval`（每小时 `tide-eval-report.mjs --snapshot`）在
> 切读面后已只输出“停写 legacy `tide_eval_v2_snapshots`”提示（no-op）；`tide-retro`
> 仍在写 `tide_retro_snapshots`（其独有指标尚未迁入 bench_obs catalog，见 §5 未闭合项）。

## 2. 确定性核验命令

在本仓（paas-tide 工作树）执行，只读、不可变更服务：

```bash
node scripts/bench-obs-local-service-check.mjs          # 人类可读
node scripts/bench-obs-local-service-check.mjs --json   # 机器可读（含 services/api/collectLog 明细）
node --test scripts/bench-obs-local-service-check.test.mjs
```

退出码：`0` 无 fail 级缺口（允许 warnings）；`1` 有 fail 级缺口；`2` 用法错误。
fail 级缺口：`env_file_missing` / `env_file_mode` / `launchd_plist_missing` /
`launchd_not_loaded` / `launchd_api_not_running` / `collector_last_exit` /
`bench_obs_api_unavailable` / `bench_obs_definitions_unavailable` /
`bench_obs_definitions_empty` / `bench_obs_health_unavailable` /
`bench_obs_snapshots_unavailable` / `collect_log_missing`。
warn 级：`scheduled_job_last_exit`（patrol/retention 上次非零退出，可能是瞬态 PG 重启或
巡检告警）、`collector_degraded`（如 solution_ops 上游 503）、`collect_log_stale`、
`bench_obs_latest_bucket_stale`、`bench_obs_health_status`。

### 2.1 本机实录（2027-01-01 03:32 +08）

```text
bench_obs 本机常驻服务核验 @ 2026-12-31T19:32:42.868Z → OK
  - cloud.finddata.bench-obs-api: plist=yes loaded=yes state=running
  - cloud.finddata.bench-obs-collect: plist=yes loaded=yes state=not running runs=5 lastExit=0
  - cloud.finddata.bench-obs-coverage-patrol: plist=yes loaded=yes state=not running runs=1 lastExit=1
  - cloud.finddata.bench-obs-retention: plist=yes loaded=yes state=not running runs=1 lastExit=1
  - bench_obs API http://127.0.0.1:8110: up definitions=228 catalogs=5 health=degraded latestBucket=2026-12-31 snapshots=1096
  - definitions by domain: {"pack_agent":35,"solution_ops":74,"collab":35,"tide":64,"platform":20}
  - collect log age: 36m
  ⚠ [warn] scheduled_job_last_exit: cloud.finddata.bench-obs-coverage-patrol last exit=1（查看 ~/.facet/logs/bench-obs-coverage-patrol.err.log）
  ⚠ [warn] scheduled_job_last_exit: cloud.finddata.bench-obs-retention last exit=1（查看 ~/.facet/logs/bench-obs-retention.err.log）
  ⚠ [warn] collector_degraded: health=degraded solution_ops:upstream_http_503
```

对两条 warn 的解释（均为实录，不是脚本臆测）：

- patrol / retention 最近一次（2026-12-31 22:51）失败日志是
  `psycopg.OperationalError: FATAL: the database system is starting up`——共享 PG 5432
  那一刻在重启，属瞬态；下一次调度（patrol 每日 / retention 每周）会自动重试。
  patrol 更早一轮（12-30 / 12-31 12:41）为 `alerts.status=warning`（`--fail-on warning`
  退出 3，告警项见 `~/.facet/obs-patrol/latest.json`）。
- `health=degraded` 仅由 `solution_ops` 采集器的 `upstream_http_503`（`investment-research`
  上游 503）导致，其余 7 个采集器（ability / collab / decisions / facet-metrics /
  pack_agent / tide / work）均 `ok` 且 fresh；health 明确列出 gap，不伪造 0。

### 2.2 人工复核命令

```bash
launchctl print gui/$(id -u)/cloud.finddata.bench-obs-api  | grep -E "state =|runs =|last exit code|path ="
launchctl print gui/$(id -u)/cloud.finddata.bench-obs-collect | grep -E "state =|runs =|last exit code"
tail -5 ~/.facet/logs/bench-obs-collect.log
tail -5 ~/.facet/logs/bench-obs-coverage-patrol.err.log
tail -5 ~/.facet/logs/bench-obs-retention.err.log
```

重启（仅内核仓维护者需要；本仓只读消费）：

```bash
launchctl kickstart -k gui/$(id -u)/cloud.finddata.bench-obs-api
launchctl kickstart -k gui/$(id -u)/cloud.finddata.bench-obs-collect
```

## 3. 读面与契约

- FACET `/api/tide/observation`：9 个 canonical 指标预览（`METRIC_GROUPS.tide_eval_v2`），
  只读完整自然日；`GET /api/tide/eval` 与 `scripts/tide-eval-report.mjs` 自 2027-01-01 起
  按 `EVAL_V2_READ_DEFINITIONS`（64 个定义 = 41 日字段 + 23 批指标）全字段读 bench_obs，
  缺失点 fail-closed（`null` + `bench_obs_point_missing` gap，不回落 legacy 冻结值）。
- 回滚开关：`BENCH_OBS_READ_GROUPS=legacy`（或空串）→ 回 legacy 读面并自动恢复
  legacy `tide_eval_v2_snapshots` 写入；`BENCH_OBS_READ_GROUPS=tide_eval_v2` 为默认。
- 凭据：`~/.facet/bench-obs.env`（0600）与 `~/.facet/bench-obs.json`（本地回退），
  由 `lib/bench-obs-client.js` 的 `loadLocalBenchObsConfig` / `createBenchObsClientFromEnv` 读取。

## 4. P2 扩展核验（任务 2.3 的已完成部分，跨仓）

本机 API `/api/v1/obs/definitions` 实录（2027-01-01）：

- combined release：`pack-observation-v2,solution-ops-observation-v1,collab-observation-v7,tide-observation-v2,platform-observation-v1`
  （published_at `2026-12-28T17:04:08Z`），共 **228** 个定义：
  - `collab` 35（`collab-observation` digest `a9903a17…`）
  - `solution_ops` 74（5 个域，`solution-ops-observation` digest `7776cbed…`）
  - `tide` 64 = 41 日字段 + 23 `tide.batch.*`（`tide-observation` digest `8d2c561c…`）
  - `pack_agent` 35（`pack-observation` digest `9412259b…`，含成本 token）
  - `platform` 20（host/facet 等，`platform-observation` digest `95a59e2c…`）
- collector 采集器：8 个（ability / collab / decisions / facet-metrics / pack_agent /
  solution_ops / tide / work），7 个 `ok`，`solution_ops` 因上游 503 `degraded`（具名 gap）。

以上为内核仓 `zhiyantai-internal` 的实现与部署（详见其 `docs/bench-observation-dogfood.md`
§7、§10–§12 与 `openspec/changes/bench-observation-runtime/tasks.md` 3.2），本仓不重复实现。

## 5. P3 核验与未闭合项

已在内核仓落地并有单测/实录（dogfood §11）：多租户 RLS（6 张表 `ENABLE/FORCE ROW
LEVEL SECURITY` + `obs_tenant_isolation` policy）、保留删除（`obs_retention_policies` +
`obs_deletion_audit` + 周级 launchd `prune-retention --apply`）、不可变 catalog release、
完整日导出、覆盖度巡检（launchd 每日）。遗留边界：HTTP 层仍按显式 `tenant` 参数切换，
尚未把租户与用户身份强绑定（内核仓记录在案）。

本 change（`facet-bench-observation-readface`）尚未闭合的项：

1. **停写 legacy `tide_retro_snapshots`**（任务 2.1 剩半条）：`tide_retro_snapshots` 的
   独有指标（`settle_ok_rate` / `first_pass_rate` / `rework_rate` 等）尚未迁入 bench_obs
   catalog（tide-observation-v2 只有 `retro.gate_*` 3 个），停写会让 `/api/tide/retro`
   直接失真。需先在 `zhiyantai-internal` 增加 retro 指标定义与采集，再在本仓按
   `legacyEvalSnapshotWriteState` 同款方式给 `tide-retro` 加停写门。
2. **`eval-verdict-ledger` 桥接**（任务 2.3 剩半条）：内核仓
   `openspec/changes/bench-observation-runtime/tasks.md` 3.1 仍未完成；本仓没有可落地的
   本地替代（契约明确禁止另造 verdict 存储）。
3. **旧采集归档**（任务 2.4 剩半条）：`cloud.finddata.tide-eval` 已实际成为 no-op
   小时任务，但 plist 仍挂在 launchd；卸载属于内核仓/本机运维动作，未在本包内改动。
