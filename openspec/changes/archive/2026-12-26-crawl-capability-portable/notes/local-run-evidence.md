# local-run-evidence — crawl-capability-portable 2.1

日期：2026-12-26（本机 macOS，`command -v docker` 为空）

## 判定摘要

- **机制路径已在真实源 + 真实 scheduler + 真实 PostgreSQL 上跑通**：`carbon-monitor`
  经 `deploy/local/scheduler.py --once` 到期触发 `fd-runner`，writer 落库
  `crawl_runs = success / ok / rows_written=100`、`crawl_items = 100`，即 `rows>0`。
- **空机器 docker compose 三步本身未执行**：本机没有 docker，无法真起 `postgres:16-alpine`
  与 runner 容器；该项记 **BLOCKED(needs-environment)**，解除条件见文末。
- 为验证本地链路，本次新发现并修复了一个真实缺口：writer 运行时自带 DDL 缺
  `crawl_runs.outcome` 列，集群由外部迁移补齐；本地交付包已新增
  `deploy/local/initdb/001_schema.sql`（含 outcome 等 writer 全列）并在 compose db 挂载进
  `/docker-entrypoint-initdb.d`，runner/scheduler 带 `FD_SCHEMA_MANAGED=1` 与集群同口径。

## 1) render parity（真实 AppSet + 真实 helm + 真实 3 源）

```
$ node scripts/probe-crawl-render-parity.mjs --root /Users/chengsishi/finddata
render parity: 3 个真实源，0 处字段漂移
compared: source/schedule/timeZone/suspend/backoffLimit/limit/writerMaxItems/windowAuto；watermarkField=manifest-only（chart 零引用，walk 本地计划保留 manifest 值）
rc=0
```

```
$ node --test scripts/test-crawl-render-parity.mjs
✔ three real-shaped sources parity green through AppSet + helm contract
✔ non-tencent site renders zero cluster resources and is caught as drift
✔ AppSet dropping limit parameter is caught with source and field
✔ appset schedule_tz drop is caught
✔ isolated checkout without sibling repos exits UNKNOWN 2 instead of fake green
✔ missing helm exits UNKNOWN 2 instead of fake green
✔ local scheduler renders same manifest and cron due semantics
ℹ tests 7  ℹ pass 7  ℹ fail 0
```

## 2) 本地 scheduler + 真实源落库（等价链路，非 docker）

环境：临时 PostgreSQL 17 实例（`initdb` 空库 → 应用 `deploy/local/initdb/001_schema.sql`），
临时 `PATH` 里 `fd-runner` 指向 `.venv/bin/python -m fd_industry_data.runner_cli`，
`/tmp/crawl-verify-sources/spiders/carbon-monitor` 为真实内容仓源目录副本（manifest + 适配器）。

```
$ python3 deploy/local/scheduler.py --once \
    --sources-dir /tmp/crawl-verify-sources/spiders \
    --state /tmp/crawl-verify-state.json \
    --now 2026-12-26T04:37:00+08:00 --fail-on-error
scheduler: run carbon-monitor (attempt 1/2): fd-runner carbon-monitor --limit 100 --window-auto
fd-runner: carbon-monitor -> success rows=100 in 6.7s (window 2025-12-01..2026-12-26)

$ psql ... -c "select source,status,outcome,rows_written from crawl_runs ..."
 carbon-monitor | success | ok | 100
$ psql ... -c "select count(*) as rows from crawl_items;"
 100
```

状态文件记录 `carbon-monitor@2026-12-26T04:37` 已跑过（同分钟不会重复触发）。该结果
证明本地 scheduler 的 manifest 渲染（默认 limit 100、`--window-auto`）、同镜像 runner
调用和 canonical 落库链路可得 `rows>0`。

## 3) 阻断项：空机器 docker 三步

- 状态：**BLOCKED(needs-environment) — 本机无 docker**
- 未执行内容：`bash deploy/local/install.sh` 的 `docker compose version` 检查，以及
  `docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml up -d db scheduler`
  起真实 `postgres:16-alpine` + 胖 runner 镜像三步。
- 解除条件：在装有 docker + compose v2 且能拉取（或本地 build）runner 镜像的机器上，
  按 `docs/runbooks/crawl-local-runbook.md` 三步执行，并确认：
  `psql -c "select count(*) from crawl_items"` 返回 >0（`rows>0`）且 `crawl_runs.status='success'`。
- 本次已用静态校验 + 等价链路覆盖：`bash -n deploy/local/install.sh`、compose YAML 解析、
  `initdb SQL` 在空 PG 17 实跑成功、真实源经 scheduler 落库 100 行。
- 其余限制：`abs-sdmx` 真实上游本次返回 `HTTP 503`（`data.api.abs.gov.au`），未作为本次落库源；
  换 `carbon-monitor` 完成真实抓取。