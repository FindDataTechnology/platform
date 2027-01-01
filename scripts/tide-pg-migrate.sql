-- tide ledger → Postgres migration
-- Run: psql "$DAAS_DATABASE_URL" -f scripts/tide-pg-migrate.sql

-- 1. wave_ledger
CREATE TABLE IF NOT EXISTS wave_ledger (
    wave_id        VARCHAR(128) PRIMARY KEY,
    started_at     BIGINT NOT NULL,
    capacity       INT NOT NULL,
    wip_limit      INT NOT NULL,
    status         VARCHAR(32) NOT NULL DEFAULT 'open',
    escalation_config JSONB NOT NULL DEFAULT '{}',
    closed_at      BIGINT,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    fleet_id       VARCHAR(128),
    change_id      VARCHAR(128),
    change_ids     JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_wave_ledger_fleet ON wave_ledger(fleet_id);
CREATE INDEX IF NOT EXISTS idx_wave_ledger_change ON wave_ledger(change_id);

-- 2. wave_clusters
CREATE TABLE IF NOT EXISTS wave_clusters (
    id             BIGSERIAL PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL REFERENCES wave_ledger(wave_id) ON DELETE CASCADE,
    cluster_id     VARCHAR(128) NOT NULL,
    change_ids     JSONB NOT NULL DEFAULT '[]',
    target_repo    VARCHAR(256),
    shared_files   JSONB NOT NULL DEFAULT '[]',
    width          INT NOT NULL DEFAULT 1,
    status         VARCHAR(32) NOT NULL DEFAULT 'ready',
    created_at     BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wave_clusters_wave ON wave_clusters(wave_id);
CREATE INDEX IF NOT EXISTS idx_wave_clusters_cluster ON wave_clusters(cluster_id);

-- 3. wave_claims
CREATE TABLE IF NOT EXISTS wave_claims (
    id             BIGSERIAL PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL REFERENCES wave_ledger(wave_id) ON DELETE CASCADE,
    cluster_id     VARCHAR(128) NOT NULL,
    agent          VARCHAR(128) NOT NULL,
    role           VARCHAR(64) NOT NULL,
    branch         VARCHAR(128),
    started_at     BIGINT NOT NULL,
    status         VARCHAR(32) NOT NULL DEFAULT 'active',
    released_at    BIGINT
);
CREATE INDEX IF NOT EXISTS idx_wave_claims_wave ON wave_claims(wave_id);
CREATE INDEX IF NOT EXISTS idx_wave_claims_cluster ON wave_claims(cluster_id);

-- 4. wave_escalations
CREATE TABLE IF NOT EXISTS wave_escalations (
    id             BIGSERIAL PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL REFERENCES wave_ledger(wave_id) ON DELETE CASCADE,
    cluster_id     VARCHAR(128),
    change_id      VARCHAR(128),
    category       VARCHAR(64) NOT NULL,
    severity       VARCHAR(32) NOT NULL DEFAULT 'high',
    payload        JSONB NOT NULL,
    on_escalation  VARCHAR(64) NOT NULL DEFAULT 'record-and-continue',
    status         VARCHAR(32) NOT NULL DEFAULT 'open',
    created_at     BIGINT NOT NULL,
    resolved_at    BIGINT,
    resolution     TEXT
);
CREATE INDEX IF NOT EXISTS idx_wave_escalations_wave ON wave_escalations(wave_id);
CREATE INDEX IF NOT EXISTS idx_wave_escalations_cluster ON wave_escalations(cluster_id);

-- 5. wave_reviews
CREATE TABLE IF NOT EXISTS wave_reviews (
    id             BIGSERIAL PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL REFERENCES wave_ledger(wave_id) ON DELETE CASCADE,
    cluster_id     VARCHAR(128),
    change_id      VARCHAR(128) NOT NULL,
    reviewer       VARCHAR(128) NOT NULL,
    verdict        VARCHAR(32) NOT NULL,
    reasons        JSONB NOT NULL DEFAULT '[]',
    round          INT NOT NULL,
    at             BIGINT NOT NULL,
    task_id        VARCHAR(128)
);
CREATE INDEX IF NOT EXISTS idx_wave_reviews_wave ON wave_reviews(wave_id);
CREATE INDEX IF NOT EXISTS idx_wave_reviews_change ON wave_reviews(change_id);

-- 6. task_ledger
CREATE TABLE IF NOT EXISTS task_ledger (
    task_id        VARCHAR(128) PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL REFERENCES wave_ledger(wave_id) ON DELETE CASCADE,
    cluster_id     VARCHAR(128),
    change_id      VARCHAR(128),
    repo           VARCHAR(256) NOT NULL,
    base_sha       VARCHAR(64) NOT NULL,
    branch         VARCHAR(128) NOT NULL,
    file_whitelist JSONB NOT NULL DEFAULT '[]',
    acceptance     JSONB NOT NULL DEFAULT '[]',
    deliverable    VARCHAR(32) NOT NULL DEFAULT 'required',
    status         VARCHAR(32) NOT NULL DEFAULT 'queued',
    attempt        INT NOT NULL DEFAULT 0,
    priority       INT NOT NULL DEFAULT 0,
    evidence_ref   JSONB,
    lease_owner    VARCHAR(128),
    lease_expires_at BIGINT,
    heartbeat_at   BIGINT,
    assign_to      VARCHAR(128),
    assign_reason  TEXT,
    card           JSONB NOT NULL DEFAULT '{}',
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    kind           VARCHAR(32) NOT NULL DEFAULT 'implement',
    needs          JSONB NOT NULL DEFAULT '[]',
    waiting_reason TEXT,
    waiting_since  BIGINT
);
CREATE INDEX IF NOT EXISTS idx_task_ledger_wave_status ON task_ledger(wave_id, status);
CREATE INDEX IF NOT EXISTS idx_task_ledger_change ON task_ledger(change_id);
CREATE INDEX IF NOT EXISTS idx_task_ledger_kind ON task_ledger(wave_id, kind, status);

-- 7. task_claims
CREATE TABLE IF NOT EXISTS task_claims (
    id                 BIGSERIAL PRIMARY KEY,
    task_id            VARCHAR(128) NOT NULL REFERENCES task_ledger(task_id) ON DELETE CASCADE,
    attempt            INT NOT NULL,
    agent              VARCHAR(128) NOT NULL,
    role               VARCHAR(64) NOT NULL DEFAULT 'worker',
    workbench_ref      VARCHAR(256),
    workbench_holder   VARCHAR(128),
    turn_ref           VARCHAR(128),
    status             VARCHAR(32) NOT NULL DEFAULT 'active',
    started_at         BIGINT NOT NULL,
    heartbeat_at       BIGINT,
    lease_expires_at   BIGINT NOT NULL,
    closed_at          BIGINT,
    close_reason       TEXT,
    flotilla_session   VARCHAR(128),
    flotilla_acp_session VARCHAR(128)
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_claims_active
    ON task_claims(task_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_claims_active_workbench
    ON task_claims(workbench_ref) WHERE status = 'active' AND workbench_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_task_claims_task ON task_claims(task_id, started_at);

-- 8. task_events
CREATE TABLE IF NOT EXISTS task_events (
    id             BIGSERIAL PRIMARY KEY,
    task_id        VARCHAR(128) NOT NULL REFERENCES task_ledger(task_id) ON DELETE CASCADE,
    attempt        INT,
    kind           VARCHAR(64) NOT NULL,
    detail         JSONB NOT NULL DEFAULT '{}',
    at             BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, id);

-- 9. session_budget
CREATE TABLE IF NOT EXISTS session_budget (
    session_id     TEXT PRIMARY KEY,  -- TEXT, not VARCHAR(128): real rows reach 130 chars
    task_id        VARCHAR(128),
    parent_id      VARCHAR(128),
    agent          VARCHAR(128),
    opened_at      BIGINT NOT NULL,
    closed_at      BIGINT,
    pack           VARCHAR(128),
    close_reason   TEXT,
    slot_class     TEXT
);
-- facet-slot-classes 1.1: tables created before the column existed grow in
-- place; the sqlite ensure-migration never runs on this backend.
ALTER TABLE session_budget ADD COLUMN IF NOT EXISTS slot_class TEXT;
CREATE INDEX IF NOT EXISTS idx_session_budget_open ON session_budget(closed_at, opened_at);
CREATE INDEX IF NOT EXISTS idx_session_budget_parent ON session_budget(parent_id, closed_at);
CREATE INDEX IF NOT EXISTS idx_session_budget_pack ON session_budget(pack, closed_at);

-- 10. session_budget_refusals
CREATE TABLE IF NOT EXISTS session_budget_refusals (
    id                 BIGSERIAL PRIMARY KEY,
    wave_id            VARCHAR(128),
    session_id         TEXT,  -- TEXT, not VARCHAR(128): real rows reach 130 chars
    task_id            VARCHAR(128),
    parent_id          VARCHAR(128),
    reason             TEXT NOT NULL,
    live               INT NOT NULL,
    opened_in_window   INT NOT NULL,
    children           INT NOT NULL,
    at                 BIGINT NOT NULL,
    pack               VARCHAR(128),
    slot_class         TEXT
);
ALTER TABLE session_budget_refusals ADD COLUMN IF NOT EXISTS slot_class TEXT;
CREATE INDEX IF NOT EXISTS idx_budget_refusals_wave ON session_budget_refusals(wave_id, id);
CREATE INDEX IF NOT EXISTS idx_budget_refusals_at ON session_budget_refusals(at);

-- 11. flotilla_sessions
CREATE TABLE IF NOT EXISTS flotilla_sessions (
    tenant_id         VARCHAR(128) NOT NULL,
    cell_id           VARCHAR(128) NOT NULL,
    task_address      VARCHAR(256) NOT NULL,
    flotilla_session_id VARCHAR(128) NOT NULL,
    acpx_record_id    VARCHAR(128),
    acp_session_id    VARCHAR(128),
    lease_id          VARCHAR(128),
    lease_version     INT NOT NULL DEFAULT 0,
    heartbeat_ts      BIGINT,
    status            VARCHAR(32) NOT NULL DEFAULT 'active',
    event_log_ptr     TEXT,
    record_json       JSONB NOT NULL,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL,
    close_reason      TEXT,
    PRIMARY KEY (tenant_id, cell_id, task_address)
);
CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_tenant ON flotilla_sessions(tenant_id, cell_id);
CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_lease ON flotilla_sessions(lease_id);
CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_status ON flotilla_sessions(status, heartbeat_ts);

-- 12. wave_events
CREATE TABLE IF NOT EXISTS wave_events (
    id             BIGSERIAL PRIMARY KEY,
    wave_id        VARCHAR(128) NOT NULL,
    kind           VARCHAR(64) NOT NULL,
    detail         JSONB NOT NULL DEFAULT '{}',
    at             BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wave_events_at ON wave_events(at, id);

-- 13. pool_paused_changes
CREATE TABLE IF NOT EXISTS pool_paused_changes (
    change_id       VARCHAR(128) PRIMARY KEY,
    paused_at       BIGINT NOT NULL
);

-- 14. pool_pinned_tasks
CREATE TABLE IF NOT EXISTS pool_pinned_tasks (
    task_id         VARCHAR(128) PRIMARY KEY,
    slot_id         INT NOT NULL,
    pinned_at       BIGINT NOT NULL
);

-- 15. pool_promoted_tasks
CREATE TABLE IF NOT EXISTS pool_promoted_tasks (
    task_id         VARCHAR(128) PRIMARY KEY,
    promoted_at     BIGINT NOT NULL
);

-- 16. pool_task_priority
CREATE TABLE IF NOT EXISTS pool_task_priority (
    task_id         VARCHAR(128) PRIMARY KEY,
    priority        INT NOT NULL,
    updated_at      BIGINT NOT NULL
);

-- 17. pool_drained_changes
CREATE TABLE IF NOT EXISTS pool_drained_changes (
    change_id       VARCHAR(128) PRIMARY KEY,
    drained_at      BIGINT NOT NULL
);

-- 18. task_queue
CREATE TABLE IF NOT EXISTS task_queue (
    id              BIGSERIAL PRIMARY KEY,
    task_id         VARCHAR(128) NOT NULL UNIQUE,
    batch_task_id   VARCHAR(128),
    card_ids        JSONB NOT NULL,
    role_family     VARCHAR(64) NOT NULL,
    change_id       VARCHAR(128) NOT NULL,
    priority        INT DEFAULT 0,
    created_at      BIGINT NOT NULL,
    status          VARCHAR(32) NOT NULL DEFAULT 'queued',
    slot_id         INT,
    started_at      BIGINT,
    updated_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_queue_status ON task_queue(status);
CREATE INDEX IF NOT EXISTS idx_task_queue_change ON task_queue(change_id);

-- 19. role_sessions
CREATE TABLE IF NOT EXISTS role_sessions (
    session_id      VARCHAR(128) PRIMARY KEY,
    role            VARCHAR(64) NOT NULL,
    change_id       VARCHAR(128),
    pack            VARCHAR(128),
    harness         VARCHAR(128),
    model           VARCHAR(128),
    cwd             VARCHAR(256),
    turns           INT NOT NULL DEFAULT 0,
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL
);

-- 20. pull_plan
CREATE TABLE IF NOT EXISTS pull_plan (
    plan_key       TEXT PRIMARY KEY,
    mode           TEXT NOT NULL DEFAULT 'pool',
    change_id      TEXT NOT NULL,
    priority       INTEGER NOT NULL DEFAULT 0,
    payload        JSONB NOT NULL DEFAULT '{}',
    at             BIGINT NOT NULL,
    expires_at     BIGINT
);
CREATE INDEX IF NOT EXISTS idx_pull_plan_change ON pull_plan(change_id);

-- 21. pull_claim
CREATE TABLE IF NOT EXISTS pull_claim (
    plan_key       TEXT PRIMARY KEY,
    node_id        TEXT,
    slot_id        TEXT,
    claimed_at     BIGINT,
    heartbeat_at   BIGINT,
    lease_expires_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_pull_claim_node ON pull_claim(node_id);

-- 22. tide_metric_snapshots
CREATE TABLE IF NOT EXISTS tide_metric_snapshots (
    bucket         TEXT PRIMARY KEY,
    taken_at       BIGINT NOT NULL,
    schema         TEXT NOT NULL,
    payload        TEXT NOT NULL
);

-- 23. changes (tide-change-db-first 1.1)
-- change 状态的单一真源（I4）：openspec/changes/<id>/* 只是该行的渲染产物。
-- DDL 与 lib/tide-change-store.js 的 CHANGES_TABLE_DDL / CHANGES_INDEX_DDL 逐字一致（单测钉住）。
CREATE TABLE IF NOT EXISTS changes (
    change_id       VARCHAR(128) PRIMARY KEY,
    phase           VARCHAR(32) NOT NULL DEFAULT 'draft'
                    CHECK (phase IN ('draft', 'planned', 'executing', 'verifying', 'landing', 'landed', 'archived', 'cancelled')),
    blueprint_id    VARCHAR(128),
    intent          TEXT NOT NULL DEFAULT '',
    acceptance      JSONB NOT NULL DEFAULT '[]',
    files_union     JSONB NOT NULL DEFAULT '[]',
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    landed_sha      VARCHAR(64),
    disposition     VARCHAR(32)
                    CHECK (disposition IS NULL OR disposition IN ('keep', 'quarantine', 'superseded', 'cancelled')),
    disposition_reason TEXT,
    superseded_by   VARCHAR(128),
    target_story_hash VARCHAR(64),
    disposition_at  BIGINT
);
CREATE INDEX IF NOT EXISTS idx_changes_phase ON changes(phase);

-- 23b. direction evolution columns for databases created before 2026-12-25
ALTER TABLE changes ADD COLUMN IF NOT EXISTS disposition VARCHAR(32);
ALTER TABLE changes ADD COLUMN IF NOT EXISTS disposition_reason TEXT;
ALTER TABLE changes ADD COLUMN IF NOT EXISTS superseded_by VARCHAR(128);
ALTER TABLE changes ADD COLUMN IF NOT EXISTS target_story_hash VARCHAR(64);
ALTER TABLE changes ADD COLUMN IF NOT EXISTS disposition_at BIGINT;

-- SQLite 兼容视图：存量代码用 `SELECT name FROM sqlite_master WHERE type='table'`
CREATE OR REPLACE VIEW sqlite_master AS
  SELECT table_name AS name, 'table'::text AS type, 'main'::text AS tbl_name
  FROM information_schema.tables WHERE table_schema = 'public';

-- 显式 id 导入（SQLite COPY）后必须把序列推到 max(id)+1，否则第一条新写入撞 pkey。
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'wave_clusters','wave_claims','wave_escalations','wave_reviews',
    'task_claims','task_events','session_budget_refusals','wave_events','task_queue'
  ]) LOOP
    EXECUTE format(
      'SELECT setval(pg_get_serial_sequence(%L, %L), COALESCE((SELECT MAX(id) FROM %I), 0) + 1, false)',
      t, 'id', t
    );
  END LOOP;
END $$;

-- 24. direction_residue_events (tide-direction-residue)
-- 方向变化后残留代码/worktree 的可追溯处置台账（append-only）。
-- 每次 freeze/archive-remove/failed/skipped 动作落一行，关联快照 manifest sha256
-- 与 refs/tide-residue/<changeId>/<ts> 存档 ref。DDL 与 lib/direction-residue-store.js 保持一致。
CREATE TABLE IF NOT EXISTS direction_residue_events (
    id              BIGSERIAL PRIMARY KEY,
    change_id       VARCHAR(128) NOT NULL,
    action          VARCHAR(32) NOT NULL CHECK (action IN ('preserve', 'freeze', 'archive-remove', 'skip')),
    status          VARCHAR(32) NOT NULL,
    worktree_path   TEXT NOT NULL,
    branch          TEXT,
    head_sha        VARCHAR(64),
    dirty           BOOLEAN NOT NULL DEFAULT FALSE,
    dirty_files     INTEGER NOT NULL DEFAULT 0,
    archive_ref     TEXT,
    snapshot_path   TEXT,
    snapshot_sha256 VARCHAR(64),
    plan_file       TEXT,
    reason          TEXT,
    detail          JSONB NOT NULL DEFAULT '{}',
    created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_direction_residue_change ON direction_residue_events(change_id, created_at DESC);

-- 25. tide_alert_acks (tide-alert-store)
-- 监控告警确认状态（与 CLI --ack-alert / /sprint 看板共用；多机共享）。
-- DDL 与 lib/tide-alert-store.js 保持一致；旧 JSON 文件在表为空时自动导入一次。
CREATE TABLE IF NOT EXISTS tide_alert_acks (
    alert_id       TEXT PRIMARY KEY,
    acknowledged_at BIGINT NOT NULL,
    expires_at     BIGINT,
    note           TEXT NOT NULL DEFAULT '',
    actor          TEXT NOT NULL DEFAULT 'operator',
    updated_at     BIGINT NOT NULL
);

-- 26. tide_alert_notifications (tide-alert-notify)
-- 监控告警通知去重账本（与平台通知渠道投递结果共用，多机共享）。
-- DDL 与 lib/tide-alert-notify.js 保持一致；共享库不可用时回退本机 JSON。
CREATE TABLE IF NOT EXISTS tide_alert_notifications (
    alert_id       TEXT PRIMARY KEY,
    fingerprint    TEXT NOT NULL,
    notified_at    BIGINT NOT NULL,
    expires_at     BIGINT NOT NULL,
    channel        TEXT NOT NULL DEFAULT 'webhook',
    success        BOOLEAN NOT NULL DEFAULT FALSE,
    error          TEXT NOT NULL DEFAULT '',
    updated_at     BIGINT NOT NULL
);

-- 27. memory-share-package (1.1) 可寻址分享包：不可变快照 + 回执 + 只增审计 + 外发标记
-- DDL 与 lib/share-package.js 的 SHARE_PACKAGE_STATEMENTS / db.js 迁移 v163 一致。
CREATE TABLE IF NOT EXISTS share_packages (
    id                         TEXT PRIMARY KEY,
    schema                     TEXT NOT NULL DEFAULT 'share-package/1',
    page_id                    TEXT NOT NULL,
    audience                   TEXT NOT NULL DEFAULT 'internal' CHECK (audience IN ('internal', 'external')),
    shared_by                  TEXT NOT NULL,
    source                     TEXT NOT NULL,
    snapshot_title             TEXT,
    snapshot_body              TEXT NOT NULL,
    snapshot_hash              TEXT NOT NULL,
    snapshot_page_generated_at TEXT,
    snapshot_page_updated_at   TEXT,
    expires_at                 TEXT,
    revoked_at                 TEXT,
    created_at                 TEXT NOT NULL,
    metadata_json              TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_packages_page ON share_packages(page_id);
CREATE INDEX IF NOT EXISTS idx_share_packages_created ON share_packages(created_at);

CREATE TABLE IF NOT EXISTS share_receipts (
    receipt_id     TEXT PRIMARY KEY,
    package_id     TEXT NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('sent', 'viewed')),
    recipient      TEXT NOT NULL,
    first_viewed_at TEXT,
    at             TEXT NOT NULL,
    metadata_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_receipts_package ON share_receipts(package_id, at);

CREATE TABLE IF NOT EXISTS share_events (
    event_id     TEXT PRIMARY KEY,
    package_id   TEXT NOT NULL,
    seq          INTEGER NOT NULL,
    type         TEXT NOT NULL CHECK (type IN ('created', 'delivered', 'viewed', 'expired', 'revoked', 'marking_revoked')),
    actor        TEXT,
    recipient    TEXT,
    details_json TEXT,
    at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_events_package ON share_events(package_id, seq);
CREATE INDEX IF NOT EXISTS idx_share_events_at ON share_events(at);

CREATE TABLE IF NOT EXISTS share_page_marks (
    page_id     TEXT PRIMARY KEY,
    external_ok INTEGER NOT NULL DEFAULT 0,
    marked_by   TEXT,
    marked_at   TEXT,
    revoked_at  TEXT,
    revoked_by  TEXT,
    note        TEXT
);
