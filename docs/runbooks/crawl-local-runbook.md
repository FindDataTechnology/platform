# 爬虫本地单机交付包 Runbook（crawl-capability-portable）

目标：在一台只装了 docker 的机器上，用同一份 `spiders/<src>/manifest.yaml` + 适配器 +
胖 runner，把真实源抓下来并落进本地 PostgreSQL。不需要任何集群编排或集群端口暴露。

本地形态与集群形态的差异只在调度宿主：集群由 chart 渲染 CronJob，本地由 compose 里的
`scheduler` 容器按 `manifest.schedule` 驱动同一套 `fd-runner`。业务语义（源标识、
`--limit`、`backoff_limit`、时区、writer 上限、水位字段）一致，由
`scripts/probe-crawl-render-parity.mjs` 对拍。

## 三步起量

### 第一步：安装（生成本地配置与源目录）

```bash
bash deploy/local/install.sh
```

产物：
- `deploy/local/.env.local`：自动生成数据库口令并写好 `FD_CRAWL_DB_URL`（权限 600，
  不要提交）。如需换镜像改 `RUNNER_IMAGE`。
- `deploy/local/sources/spiders/` 与 `deploy/local/sources/universes/`：放源声明与适配器。

### 第二步：放入真实源

把一个真实源的目录（`manifest.yaml` + 适配器 + 其它同目录文件）放进
`deploy/local/sources/spiders/<src>/`；若该源依赖共享宇宙，把内容仓的 `universes/`
拷进 `deploy/local/sources/universes/`。例如：

```bash
mkdir -p deploy/local/sources/spiders deploy/local/sources/universes
cp -R /path/to/fd-industry-data/spiders/abs-sdmx deploy/local/sources/spiders/
cp -R /path/to/fd-industry-data/universes/. deploy/local/sources/universes/
```

源名、`schedule`、`schedule_tz`、`limit`、`backoff_limit`、`data_period_field` 全部由
该 `manifest.yaml` 决定，不改 compose、不改 runner 本体。

镜像说明：compose 默认使用 `.env.local` 里的 `RUNNER_IMAGE`（集群同款胖 runner）。
若本机可访问该镜像仓库直接进入第三步；否则在内容仓本地构建并改
`RUNNER_IMAGE=fd-industry-runner:local`：

```bash
docker build -t fd-industry-runner:local /path/to/fd-industry-data
# 然后在 deploy/local/.env.local 里设置 RUNNER_IMAGE=fd-industry-runner:local
```

### 第三步：启动并验收 `rows>0`

```bash
docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml up -d db scheduler
```

`scheduler` 每 30 秒重新扫描 `sources/spiders/*/manifest.yaml`，按 manifest 的
`schedule`（默认时区 Asia/Shanghai，可用 `schedule_tz` 覆盖）到期时调用同镜像里的
`fd-runner <src> --limit <manifest.limit> --window-auto`。`limit >= 1000` 的源会自动把
`FD_WRITER_MAX_ITEMS` 抬到同一值，与集群 chart 一致。空数据卷首次启动时 db 容器自动执行
`deploy/local/initdb/001_schema.sql` 建立 canonical 表（`crawl_runs` / `crawl_items`），
无需手工建表。

立即手动跑一次（不等待 schedule；`--limit` 取 manifest 声明值，不要写死 100）：

```bash
LIMIT=$(awk '/^limit:/ {print $2; exit}' deploy/local/sources/spiders/abs-sdmx/manifest.yaml)
LIMIT=${LIMIT:-100}
docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml \
  run --rm runner abs-sdmx --limit "$LIMIT" --window-auto
```

验收（目标库 `rows>0`）：

```bash
docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml \
  exec db psql -U crawl -d crawl -c \
  "select source, status, rows_written from crawl_runs order by started_at desc limit 5;"
docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml \
  exec db psql -U crawl -d crawl -c "select count(*) as rows from crawl_items;"
```

`crawl_runs` 出现 `completed` 且 `rows_written > 0`（且 `crawl_items` 行数 > 0）即起量成功。
本地形态落的是 canonical 原始落库表 `crawl_runs` / `crawl_items`；`semantic_observations`
是集群侧抽取管线的语义表，不属于本地抓取交付包的落库目标。

## 加源不触碰 runner 本体

本地形态运行中，新增一个源只需写 `deploy/local/sources/spiders/<src>/manifest.yaml` +
适配器。`scheduler` 下一次 tick（默认 30s）重新扫描目录即可发现它，到点自动触发；不需要
改 compose、重建镜像或新增 systemd 单元。验证发现情况：

```bash
docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml \
  run --rm --entrypoint python3 scheduler /opt/crawl-local/scheduler.py \
  --list --sources-dir /content/spiders
```

## 常见问题

- `relation "crawl_runs" does not exist`：说明 db 容器启动时 `initdb/001_schema.sql`
  没被挂载/执行（常见于用了旧版 compose 或复用了旧数据卷）。确认 compose 存在
  `./initdb:/docker-entrypoint-initdb.d:ro` 与 `FD_SCHEMA_MANAGED: "1"`；空卷重建：
  `docker compose ... down -v && docker compose ... up -d db scheduler`（`-v` 会清空本地库，
  已有数据请先备份）。
- 源一直没被调度：确认 manifest 的 `schedule` 非空、`parked` 未置真、`enabled` 不为
  `false`，且 `scheduler` 容器在运行（`docker compose ... logs scheduler`）。
- 手动跑大源只落了 1000 行：检查 `--limit` 是否取自 manifest，以及 `limit >= 1000`
  时通过 scheduler 运行会自动抬 `FD_WRITER_MAX_ITEMS`；手动 `run` 时可在 `.env.local`
  里显式设置 `FD_WRITER_MAX_ITEMS`。
- 手工起停：`docker compose --env-file deploy/local/.env.local -f deploy/local/compose.yaml up -d`；
  停止：把 `up -d` 换成 `down`（`pgdata` 卷保留数据）。