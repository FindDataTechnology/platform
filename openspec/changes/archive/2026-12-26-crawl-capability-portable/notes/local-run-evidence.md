# local-run-evidence — crawl-capability-portable 2.1

日期：2026-12-26 初版（本机 macOS 无 docker，等价链路）；2026-12-27 补测（cheap9 Docker 活体）

## 判定摘要

- **2.1 PASS（2026-12-27 补测）**：在装有 Docker 的 cheap9（Docker 29.9.3 + Docker Compose
  v5.7.1）上，用交付包原始文件在隔离临时目录 `/tmp/crawl-local-verify` + 全新 compose 卷
  按 `docs/runbooks/crawl-local-runbook.md` 三步跑通：
  - 第一步 `bash deploy/local/install.sh` 成功生成 `.env.local` 与 `sources/`；
  - 第二步放入 3 个真实源：`carbon-monitor` / `chinabond-monthly` / `agri-casde`；
  - 第三步 `docker compose ... up -d db scheduler` 起 `postgres:16-alpine` + 胖 runner 镜像，
    `db` healthy、`scheduler` 常驻循环启动。
- 三个真实源经 `docker compose ... run --rm runner <src> --limit <manifest.limit> --window-auto`
  均落库 `crawl_runs = success / ok / rows_written=100`，`crawl_items = 300`；scheduler 到期
  触发 `carbon-monitor` 也落库 `success / ok / 100`；运行中新增一个源（只写
  `sources/spiders/<src>/manifest.yaml` + 适配器目录，未改 compose/scheduler/runner，未重建
  镜像、未重启容器），下一 tick 自动发现并跑出 `success / ok / 100`。最终库内 6 条 run 全部
  `success / ok / 100`，`crawl_items = 600`（`rows>0`）。
- 环境适配说明：cheap9 的 Docker Hub 镜像源返回 401，故先把同源镜像
  `ccr.ccs.tencentyun.com/finddata/postgres:16-alpine` 拉到本地并 `docker tag` 成 compose
  声明的标准 tag `postgres:16-alpine`，再执行原样的 compose 三步；交付包文件未做任何修改。
  runner 镜像为默认 `ccr.ccs.tencentyun.com/finddata/fd-industry-runner:sha-d99474d`
  （digest `sha256:e9481add35393ee48b941ae2a6101f3c60139761f3f5af9d9eab3d6bb2e8b1e9`）。
- 实测顺带修正一处文档漂移：runbook 原写 `crawl_runs` 出现 `completed` 即成功，writer 实际
  写 `status='success'`，已改为 `success`。
- 历史背景（2026-12-26）：为验证本地链路发现并修复了 writer 运行时自带 DDL 缺
  `crawl_runs.outcome` 列的问题；本地交付包新增 `deploy/local/initdb/001_schema.sql`
  并在 compose db 挂载进 `/docker-entrypoint-initdb.d`，runner/scheduler 带
  `FD_SCHEMA_MANAGED=1` 与集群同口径。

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

## 2) 本地 scheduler + 真实源落库（等价链路，非 docker；2026-12-26 历史证据）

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

## 3) Docker compose 三步起量（cheap9 活体，2026-12-27）

执行目录：`/tmp/crawl-local-verify`（交付包 `deploy/local/` 原始文件副本，空 compose 卷）。
源目录放入 `carbon-monitor` / `chinabond-monthly` / `agri-casde` 三个真实源及 `universes/`。

### 3.1 安装 + 启动

```
$ bash deploy/local/install.sh
install: 已生成 /tmp/crawl-local-verify/deploy/local/.env.local（数据库口令自动生成，无需手填）
install: 源目录就绪 .../deploy/local/sources （spiders/ universes/）
install: 下一步见 docs/runbooks/crawl-local-runbook.md —— 三步起量并验收 rows>0

$ docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml up -d db scheduler
 Container crawl-local-db-1 Started
 Container crawl-local-db-1 Healthy
 Container crawl-local-scheduler-1 Started
NAME                      STATUS
crawl-local-db-1          Up (healthy)   postgres:16-alpine
crawl-local-scheduler-1   Up             fd-industry-runner:sha-d99474d
scheduler: loop started sources_dir=/content/spiders tick=30.0s
```

### 3.2 真实源经 compose runner 落库（3 个）

```
$ docker compose ... run --rm runner carbon-monitor --limit 100 --window-auto
fd-runner: carbon-monitor -> success rows=100 in 13.3s (window 2025-12-01..2026-12-26)

$ docker compose ... run --rm runner chinabond-monthly --limit 100 --window-auto
fd-runner: chinabond-monthly -> success rows=100 in 9.2s (window 2025-12-01..2026-12-26)

$ docker compose ... run --rm runner agri-casde --limit 100 --window-auto
fd-runner: agri-casde -> success rows=100 in 1.8s (window 2025-12-01..2026-12-26)

$ docker compose ... exec -T db psql -U crawl -d crawl \
  -c "select source,status,outcome,rows_written from crawl_runs order by started_at desc limit 5;" \
  -c "select count(*) as rows from crawl_items;"
      source       | status  | outcome | rows_written
-------------------+---------+---------+--------------
 agri-casde        | success | ok      |          100
 chinabond-monthly | success | ok      |          100
 carbon-monitor    | success | ok      |          100
 rows = 300
```

### 3.3 scheduler 按到期时间自动触发

```
$ docker compose ... run --rm --entrypoint python3 scheduler \
    /opt/crawl-local/scheduler.py --once --now 2026-12-27T04:37:00+08:00 \
    --fail-on-error --sources-dir /content/spiders --state /state/state.json
scheduler: run carbon-monitor (attempt 1/2): fd-runner carbon-monitor --limit 100 --window-auto
（进程完成；上游本次较慢约 2.5 分钟，最终落库）
psql: carbon-monitor | success | ok | 100
```

### 3.4 运行中加源自动发现（不触碰 runner / compose）

在常驻 `scheduler` 运行期间，仅复制真实源目录为 `sources/spiders/agri-live-add/` 并改
`manifest.yaml` 的 `name` 与 `schedule: "* * * * *"`；未改 compose / scheduler.py / runner
镜像，未重启容器。下一次 tick 的容器日志：

```
scheduler: run agri-live-add (attempt 1/4): fd-runner agri-live-add --limit 100 --window-auto
fd-runner: agri-live-add -> success rows=100 in 8.2s (window 2025-12-01..2026-12-26)
```

### 3.5 最终验收查询

```
$ docker compose ... exec -T db psql -U crawl -d crawl \
  -c "select source,status,outcome,rows_written from crawl_runs order by id;" \
  -c "select count(*) as rows from crawl_items;"
      source       | status  | outcome | rows_written
-------------------+---------+---------+--------------
 carbon-monitor    | success | ok      |          100
 chinabond-monthly | success | ok      |          100
 agri-casde        | success | ok      |          100
 carbon-monitor    | success | ok      |          100
 agri-live-add     | success | ok      |          100
 agri-live-add     | success | ok      |          100
 rows = 600
```

结论：三步起量 `rows>0`（600 行）、`crawl_runs.status='success'`、真实源 ≥3、加源不触碰
runner 本体，四项均已在 Docker 活体链路实测通过。`abs-sdmx` 因上游当时返回 HTTP 503
未作为落库源。