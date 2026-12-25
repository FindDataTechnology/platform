-- 本地单机交付包初始化 schema（crawl-capability-portable 1.2）
-- 与集群 canonical 落库表对齐（writer.py 的 start_run / finish_run / report_run
-- 实际读写的列全集，含 cluster 由外部迁移补上的 outcome 列）。
-- postgres 镜像在空数据卷首次启动时自动执行本目录 SQL；本地 compose 设置
-- FD_SCHEMA_MANAGED=1 让 runner 不再抢跑不完整的运行时 DDL。
CREATE TABLE IF NOT EXISTS crawl_runs (
    id               bigserial PRIMARY KEY,
    source           text NOT NULL,
    kind             text NOT NULL DEFAULT 'runtime',
    status           text NOT NULL,
    started_at       timestamptz NOT NULL,
    finished_at      timestamptz,
    rows_written     integer NOT NULL DEFAULT 0,
    error_head       text,
    commit_sha       text,
    image_tag        text,
    cancel_requested timestamptz,
    pending_run_id   bigint,
    identity_alias   text,
    metrics          jsonb,
    outcome          text NOT NULL DEFAULT 'failed',
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crawl_runs_source_idx ON crawl_runs (source, created_at DESC);
CREATE INDEX IF NOT EXISTS crawl_runs_status_idx ON crawl_runs (status);

CREATE TABLE IF NOT EXISTS crawl_items (
    run_id  bigint NOT NULL REFERENCES crawl_runs (id) ON DELETE CASCADE,
    idx     integer NOT NULL,
    payload jsonb NOT NULL,
    PRIMARY KEY (run_id, idx)
);