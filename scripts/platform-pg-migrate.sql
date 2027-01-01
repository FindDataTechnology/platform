-- platform-pg-migrate.sql — 壹座 Platform 共享 PG 幂等基线 DDL
-- role=platform db=platform；schema 隔离：main / trace / fleets / clusters /
-- blueprints / task_flows；cell 级 schema（cell_<id> 等）由运行时按 CELL_ID
-- 推导，首次连接时 CREATE SCHEMA IF NOT EXISTS 落地。
-- 幂等：可重复执行；表/索引均 IF NOT EXISTS。FTS5 在 PG 侧退化为普通表 +
-- pg_trgm trigram 索引（见正文索引与 search_path 下的 LIKE/ILIKE 读面）。

-- pg_trgm 扩展由管理员在集群侧预装（README §1 已装扩展），此处不重复 CREATE EXTENSION。

-- ── schema: main ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS main;
CREATE TABLE IF NOT EXISTS main.input_requests (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  session_id TEXT,
  fleet_id TEXT,
  member_id TEXT,
  turn_id TEXT,
  card TEXT NOT NULL,
  policy TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  answer TEXT,
  answered_by TEXT,
  answered_at BIGINT,
  expires_at BIGINT NOT NULL,
  escalated_decision_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_input_requests_pending ON main.input_requests(state, expires_at);
CREATE INDEX IF NOT EXISTS idx_input_requests_session ON main.input_requests(session_id, state);
CREATE INDEX IF NOT EXISTS idx_input_requests_owner ON main.input_requests(owner_email, state);
CREATE INDEX IF NOT EXISTS idx_input_requests_turn ON main.input_requests(session_id, turn_id);
CREATE TABLE IF NOT EXISTS main.action_audit (
  id BIGSERIAL PRIMARY KEY,
  proposal_id TEXT NULL,
  line TEXT NOT NULL,
  action_id TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  args_json TEXT,
  risk TEXT NOT NULL,
  target TEXT NOT NULL,
  impact_text TEXT NOT NULL,
  executor_info TEXT,
  duration_ms BIGINT,
  error_text TEXT,
  result_summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  mandate_ref TEXT,
  mandate_domain TEXT,
  mandate_mode TEXT,
  disclose_level TEXT,
  reversible_until BIGINT,
  content_digest TEXT,
  revoked_at TEXT,
  principal TEXT,
  audience TEXT
);
CREATE TABLE IF NOT EXISTS main.action_proposals (
  proposal_id TEXT PRIMARY KEY,
  line TEXT NOT NULL,
  action_id TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  args_json TEXT,
  risk TEXT NOT NULL,
  target TEXT NOT NULL,
  impact_text TEXT NOT NULL,
  proposer_session TEXT,
  proposer_email TEXT,
  approver_email TEXT,
  approved_at TEXT,
  expired_at TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  result_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.bench_stores (
  id TEXT PRIMARY KEY,
  home TEXT NOT NULL DEFAULT 'customer',
  adapter_system TEXT,
  base_url TEXT NOT NULL,
  token_env_ref TEXT NOT NULL,
  conformance_status TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.bot_channels (
  name TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  owner_email TEXT
);
CREATE TABLE IF NOT EXISTS main.bot_chats (
  bot_id TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  sender_name TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (bot_id, chat_key)
);
CREATE TABLE IF NOT EXISTS main.bot_event_dedupe (
  binding_id TEXT NOT NULL,
  platform_message_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (binding_id, platform_message_id)
);
CREATE TABLE IF NOT EXISTS main.bot_relay_log (
  ts TEXT NOT NULL,
  channel TEXT,
  bot_id TEXT,
  text_chars BIGINT,
  outcome TEXT NOT NULL,
  error TEXT,
  owner_email TEXT,
  initiator TEXT
);
CREATE TABLE IF NOT EXISTS main.bot_reply_windows (
  chat_key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  noted_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.bots (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  secret TEXT NOT NULL,
  credentials TEXT NOT NULL,
  created_at TEXT NOT NULL,
  owner_email TEXT,
  effort TEXT,
  context_budget BIGINT,
  zhi_room_id TEXT,
  zhi_bridge_cursor BIGINT NOT NULL DEFAULT 0,
  persona TEXT,
  allow_tools BIGINT NOT NULL DEFAULT 0,
  allowed_senders TEXT,
  zhi_account_id TEXT,
  zhi_outbound_bot_id TEXT,
  transport TEXT,
  fd_bot_binding_id TEXT,
  fd_bot_callback_url TEXT
);
CREATE TABLE IF NOT EXISTS main.channel_identity (
  platform TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  room_id TEXT,
  conversation_id TEXT,
  created_at BIGINT NOT NULL,
  unbound_at BIGINT,
  PRIMARY KEY (platform, chat_key)
);
CREATE TABLE IF NOT EXISTS main.chart_bindings (
  id TEXT PRIMARY KEY,
  lineage_key TEXT NOT NULL,
  server TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  map TEXT NOT NULL,
  concept TEXT,
  frequency TEXT NOT NULL,
  unit TEXT,
  refresh_rule TEXT,
  origin TEXT NOT NULL,
  stale BIGINT NOT NULL DEFAULT 0,
  stale_reason TEXT,
  stale_since TEXT,
  last_ok_at TEXT,
  consecutive_failures BIGINT NOT NULL DEFAULT 0,
  backoff_until TEXT,
  gate_fingerprint TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.chart_point_revisions (
  binding_id TEXT NOT NULL,
  series TEXT NOT NULL,
  period TEXT NOT NULL,
  value DOUBLE PRECISION,
  source TEXT,
  kind TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (binding_id, series, period, observed_at)
);
CREATE TABLE IF NOT EXISTS main.chart_refreshes (
  id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  trigger TEXT NOT NULL,
  outcome TEXT NOT NULL,
  added BIGINT NOT NULL DEFAULT 0,
  revised BIGINT NOT NULL DEFAULT 0,
  resourced BIGINT NOT NULL DEFAULT 0,
  unchanged BIGINT NOT NULL DEFAULT 0,
  missing BIGINT NOT NULL DEFAULT 0,
  anomalies BIGINT NOT NULL DEFAULT 0,
  anomalies_detail TEXT,
  gate TEXT,
  error TEXT,
  duration_ms BIGINT
);
CREATE TABLE IF NOT EXISTS main.chart_series_points (
  binding_id TEXT NOT NULL,
  series TEXT NOT NULL,
  period TEXT NOT NULL,
  value DOUBLE PRECISION,
  source TEXT,
  first_seen_at TEXT NOT NULL,
  revision_count BIGINT NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (binding_id, series, period)
);
CREATE TABLE IF NOT EXISTS main.chat_messages (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  seq BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  blocks TEXT,
  meta TEXT
);
-- Existing installs predate the meta column (SQLite migration v157); the
-- CREATE above only helps fresh databases, so add it idempotently too.
ALTER TABLE main.chat_messages ADD COLUMN IF NOT EXISTS meta TEXT;
-- Durable IM outbox + comm interaction counters (SQLite migration v158).
CREATE TABLE IF NOT EXISTS main.zhiyu_im_outbox (
  id BIGSERIAL PRIMARY KEY,
  bot_id TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  room_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  chunk_index BIGINT NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts BIGINT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  next_attempt_at TEXT,
  delivered_at TEXT,
  UNIQUE (bot_id, chat_key, room_id, seq, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_zhiyu_im_outbox_bot_state ON main.zhiyu_im_outbox (bot_id, state, seq, chunk_index);
CREATE TABLE IF NOT EXISTS main.comm_metric_counters (
  name TEXT PRIMARY KEY,
  value BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.comm_metric_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'New chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  path TEXT,
  agent_preset TEXT,
  workspace TEXT,
  owner TEXT,
  project_id TEXT,
  pinned_at TEXT,
  forked_from TEXT,
  forked_from_session TEXT
);
CREATE TABLE IF NOT EXISTS main.collection_documents (
  collection_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (collection_id, document_id)
);
CREATE TABLE IF NOT EXISTS main.collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL,
  project_id TEXT
);
CREATE TABLE IF NOT EXISTS main.connector_binding_ledger (
  email TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  pack_version TEXT,
  binding_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  operations TEXT NOT NULL,
  connection_id TEXT,
  status TEXT NOT NULL,
  optional BIGINT NOT NULL DEFAULT 0,
  granted_at TEXT,
  updated_at TEXT NOT NULL,
  role TEXT,
  PRIMARY KEY (email, pack_id, binding_key)
);
CREATE TABLE IF NOT EXISTS main.connector_role_mappings (
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  provider TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, role)
);
CREATE TABLE IF NOT EXISTS main.conversation_threads (
  surface TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  owner_kind TEXT NOT NULL DEFAULT 'unassigned',
  owner_ref TEXT,
  window_json TEXT,
  history_ref TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (surface, thread_key)
);
CREATE TABLE IF NOT EXISTS main.custom_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  content TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  origin_pack_id TEXT,
  origin_pack_version BIGINT,
  files TEXT,
  frontmatter TEXT,
  origin_meta TEXT,
  evolution_lineage TEXT
);
CREATE TABLE IF NOT EXISTS main.deployment_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.doc_index (
  doc_id TEXT PRIMARY KEY,
  index_data TEXT NOT NULL,
  index_version BIGINT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.document_chunk_vectors (
  doc_id TEXT NOT NULL,
  loc BIGINT NOT NULL,
  model TEXT NOT NULL,
  dim BIGINT NOT NULL,
  vector BYTEA NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, loc)
);
CREATE TABLE IF NOT EXISTS main.documents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  added_at TEXT NOT NULL,
  error TEXT,
  source_text TEXT,
  owner TEXT
);
CREATE TABLE IF NOT EXISTS main.extension_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  config_json TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  origin TEXT NOT NULL DEFAULT 'user',
  locked BIGINT NOT NULL DEFAULT 0,
  permissions TEXT,
  required_groups TEXT
);
CREATE TABLE IF NOT EXISTS main.installed_packs (
  pack_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version BIGINT NOT NULL,
  manifest TEXT NOT NULL,
  report TEXT NOT NULL DEFAULT '[]',
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'market'
);
CREATE TABLE IF NOT EXISTS main.knowledge_attestations (
  id BIGSERIAL PRIMARY KEY,
  concept_id TEXT NOT NULL,
  computation TEXT,
  digest TEXT,
  verdict TEXT NOT NULL,
  reason TEXT,
  computed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.knowledge_citations (
  id BIGSERIAL PRIMARY KEY,
  concept_id TEXT NOT NULL,
  at TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('search', 'cite', 'ignore')),
  ref TEXT
);
CREATE TABLE IF NOT EXISTS main.knowledge_digests (
  id BIGSERIAL PRIMARY KEY,
  ran_at TEXT NOT NULL,
  ok BIGINT NOT NULL,
  delivered BIGINT NOT NULL DEFAULT 0,
  summary_json TEXT
);
CREATE TABLE IF NOT EXISTS main.knowledge_feeds (
  id TEXT PRIMARY KEY,
  owner_scope TEXT NOT NULL,
  label TEXT NOT NULL,
  slice_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  disabled_at TEXT,
  expires_at TEXT,
  last_used_at TEXT,
  read_count BIGINT NOT NULL DEFAULT 0,
  slice_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.knowledge_links (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  resolved BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (from_id, to_id)
);
CREATE TABLE IF NOT EXISTS main.knowledge_pages (
  id TEXT PRIMARY KEY,
  rel TEXT NOT NULL,
  type TEXT,
  title TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'stable',
  trust TEXT NOT NULL DEFAULT 'unverified',
  stale BIGINT NOT NULL DEFAULT 0,
  generated_by TEXT,
  generated_at TEXT,
  verified_by TEXT,
  verified_at TEXT,
  superseded_by TEXT,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.knowledge_search_events (
  id BIGSERIAL PRIMARY KEY,
  query TEXT NOT NULL,
  concept_hits BIGINT NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.knowledge_vectors (
  id TEXT NOT NULL,
  loc BIGINT NOT NULL,
  vector BYTEA NOT NULL,
  model TEXT,
  dim BIGINT,
  PRIMARY KEY (id, loc)
);
CREATE TABLE IF NOT EXISTS main.local_fleet_deployments (
  agent_path TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  config_overrides TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  UNIQUE (pack_id, agent_id)
);
CREATE TABLE IF NOT EXISTS main.marketing_events (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT,
  source TEXT,
  at_ms BIGINT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  order_ref TEXT
);
CREATE TABLE IF NOT EXISTS main.marketing_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.marketing_leads (
  id TEXT PRIMARY KEY,
  name TEXT,
  signal_ref TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'following_up', 'closed')),
  campaign_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_updated_at TEXT
);
CREATE TABLE IF NOT EXISTS main.marketing_lead_campaign_links (
  link_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  assigned_at TEXT NOT NULL,
  unassigned_at TEXT,
  moved_from_campaign_id TEXT,
  moved_to_campaign_id TEXT,
  reason TEXT
);
CREATE TABLE IF NOT EXISTS main.marketing_inquiries (
  receipt_no TEXT PRIMARY KEY,
  message TEXT NOT NULL,
  contact TEXT,
  source_page TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted_to_lead')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_updated_at TEXT,
  status_note TEXT
);
CREATE TABLE IF NOT EXISTS main.marketing_inquiry_events (
  event_id TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL,
  seq INTEGER NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.notifications (
  id TEXT PRIMARY KEY,
  broadcast_id TEXT,
  recipient_kind TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  source TEXT NOT NULL,
  ref_json TEXT,
  action_json TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'unread',
  created_at TEXT NOT NULL,
  acted_at TEXT,
  acted_by TEXT
);
CREATE TABLE IF NOT EXISTS main.outbound_ledger (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  principal TEXT,
  audience TEXT,
  disclose_level TEXT,
  mandate_ref TEXT,
  precedent_refs TEXT,
  content_digest TEXT NOT NULL,
  reversible_until BIGINT,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.pack_drafts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  entries TEXT NOT NULL DEFAULT '{}',
  published_pack_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.pack_install_check_attempts (
  id BIGSERIAL PRIMARY KEY,
  at BIGINT NOT NULL,
  mode TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.pack_install_checks (
  id BIGSERIAL PRIMARY KEY,
  at BIGINT NOT NULL,
  pack_id TEXT,
  version BIGINT,
  mode TEXT NOT NULL,
  verdict TEXT NOT NULL,
  missing_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS main.pack_installs (
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL DEFAULT '',
  pack_id TEXT NOT NULL,
  name TEXT NOT NULL,
  version BIGINT NOT NULL,
  manifest TEXT NOT NULL,
  report TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'market',
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_kind, owner_id, pack_id)
);
CREATE TABLE IF NOT EXISTS main.pack_usage_events (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  user_email TEXT,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  pack_id TEXT,
  outcome TEXT NOT NULL,
  duration_ms BIGINT NOT NULL,
  room_id TEXT,
  conversation_id TEXT
);
CREATE TABLE IF NOT EXISTS main.persona_candidates (
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  agent_id TEXT,
  current_persona TEXT,
  amended_persona TEXT NOT NULL,
  evidence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  eval_report TEXT,
  proposed_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  lineage TEXT,
  source_doc_id TEXT
);
CREATE TABLE IF NOT EXISTS main.projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  backing_path TEXT NOT NULL,
  owner TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.resources (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  session_id TEXT,
  session_title TEXT,
  message_id BIGINT,
  payload TEXT,
  file_path TEXT,
  file_size BIGINT,
  file_mime TEXT,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT,
  seeded BIGINT NOT NULL DEFAULT 0,
  binding_refs TEXT,
  binding_candidates TEXT,
  tier TEXT NOT NULL DEFAULT 'draft',
  tags TEXT NOT NULL DEFAULT '[]',
  memory_ref_path TEXT,
  tags_origin TEXT NOT NULL DEFAULT '',
  tier_origin TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS main.schema_migrations (
  version BIGINT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.server_credential_overrides (
  email TEXT NOT NULL,
  server_name TEXT NOT NULL,
  field TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, server_name, field)
);
CREATE TABLE IF NOT EXISTS main.skill_candidates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  evidence TEXT NOT NULL,
  supersedes TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  eval_report TEXT,
  proposed_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  source_doc_id TEXT
);
CREATE TABLE IF NOT EXISTS main.subagent_usage_events (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  parent_session_id TEXT,
  parent_turn_id TEXT,
  child_session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  pack_id TEXT,
  outcome TEXT NOT NULL,
  model TEXT,
  attribution_source TEXT NOT NULL,
  prompt_tokens BIGINT NOT NULL DEFAULT 0,
  completion_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS main.surface_candidates (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  surface_spec TEXT NOT NULL,
  evidence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  proposed_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  lineage TEXT
);
CREATE TABLE IF NOT EXISTS main.thread_messages (
  id BIGSERIAL PRIMARY KEY,
  surface TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.thread_ownership_events (
  id BIGSERIAL PRIMARY KEY,
  surface TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  from_kind TEXT,
  to_kind TEXT NOT NULL,
  to_ref TEXT,
  actor TEXT,
  reason TEXT,
  at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.tool_credential_overrides (
  email TEXT NOT NULL,
  server_name TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  field TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, server_name, tool_name, field)
);
CREATE TABLE IF NOT EXISTS main.user_ciyuan_account (
  email TEXT NOT NULL PRIMARY KEY,
  token TEXT NOT NULL,
  key_id BIGINT,
  key_name TEXT,
  group_id BIGINT,
  ciyuan_email_masked TEXT,
  minted_at TEXT NOT NULL,
  stale BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.user_connector_credentials (
  email TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'account',
  slot TEXT NOT NULL,
  token TEXT NOT NULL,
  pat_id TEXT,
  purpose TEXT,
  source_account TEXT,
  stale BIGINT NOT NULL DEFAULT 0,
  active BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, kind, slot)
);
CREATE TABLE IF NOT EXISTS main.user_credentials (
  email TEXT NOT NULL,
  scope TEXT NOT NULL,
  field TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, scope, field)
);
CREATE TABLE IF NOT EXISTS main.user_facet_market_devices (
  email TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  facet_email TEXT,
  stale BIGINT NOT NULL DEFAULT 0,
  token TEXT,
  token_exp BIGINT,
  paired_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.user_line_credentials (
  email TEXT NOT NULL,
  line TEXT NOT NULL,
  token TEXT NOT NULL,
  token_exp BIGINT,
  stale BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  refresh_token TEXT,
  PRIMARY KEY (email, line)
);
CREATE TABLE IF NOT EXISTS main.user_mcp_bindings (
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled BIGINT NOT NULL CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, name)
);
CREATE TABLE IF NOT EXISTS main.user_model_bindings (
  email TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email)
);
CREATE TABLE IF NOT EXISTS main.user_paper_trading_credentials (
  email TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  stale BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.user_preferences (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.user_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  persona TEXT NOT NULL,
  skills TEXT NOT NULL DEFAULT '[]',
  mcp_servers TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  icon TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  examples TEXT,
  mcp_tools TEXT DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS main.user_registry_credentials (
  email TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at TEXT,
  stale BIGINT NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'sso',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.user_search_credentials (
  email TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS main.document_chunks (
  text TEXT,
  doc_id TEXT,
  name TEXT,
  loc BIGINT
);
CREATE TABLE IF NOT EXISTS main.document_chunks_v2 (
  text TEXT,
  doc_id TEXT,
  name TEXT,
  loc BIGINT
);
CREATE TABLE IF NOT EXISTS main.knowledge_fts (
  text TEXT,
  id TEXT,
  title TEXT
);
CREATE TABLE IF NOT EXISTS main.knowledge_fts_v2 (
  text TEXT,
  id TEXT,
  title TEXT
);


-- ── schema: kf（微信客服归档通道；server/archive/kf/db.js）──────────────
CREATE SCHEMA IF NOT EXISTS kf;
CREATE TABLE IF NOT EXISTS kf.kf_cursor (
  id TEXT PRIMARY KEY,
  cursor TEXT NOT NULL DEFAULT '',
  last_checked_at BIGINT NOT NULL DEFAULT 0,
  last_msg_at BIGINT NOT NULL DEFAULT 0,
  last_success_at BIGINT NOT NULL DEFAULT 0,
  history_from BIGINT NOT NULL DEFAULT 0,
  truncations BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kf.kf_conversation (
  conversation_id TEXT PRIMARY KEY,
  open_kfid TEXT NOT NULL DEFAULT '',
  external_userid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  first_msg_at BIGINT,
  last_msg_at BIGINT,
  msg_count BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kf_conv_last ON kf.kf_conversation(last_msg_at DESC);
CREATE TABLE IF NOT EXISTS kf.kf_message (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  msg_id TEXT NOT NULL,
  open_kfid TEXT NOT NULL DEFAULT '',
  external_userid TEXT NOT NULL DEFAULT '',
  servicer_userid TEXT NOT NULL DEFAULT '',
  sent_at BIGINT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'unknown',
  msg_type TEXT NOT NULL DEFAULT 'unknown',
  text TEXT NOT NULL DEFAULT '',
  media_id TEXT,
  media_type TEXT,
  event_type TEXT,
  raw_json TEXT,
  ingested_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kf_msg_conv ON kf.kf_message(conversation_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_kf_msg_sent ON kf.kf_message(sent_at DESC);
CREATE TABLE IF NOT EXISTS kf.kf_customer (
  external_userid TEXT PRIMARY KEY,
  nickname TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  gender BIGINT NOT NULL DEFAULT 0,
  unionid TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  attempts BIGINT NOT NULL DEFAULT 0,
  last_error TEXT,
  fetched_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_kf_customer_state ON kf.kf_customer(state);
CREATE TABLE IF NOT EXISTS kf.kf_media (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'unknown',
  bytes BIGINT NOT NULL DEFAULT 0,
  path TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts BIGINT NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at BIGINT NOT NULL,
  kind TEXT,
  extract_state TEXT NOT NULL DEFAULT '',
  extract_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_kf_media_state ON kf.kf_media(state);
CREATE TABLE IF NOT EXISTS kf.kf_attachment_text (
  message_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'unknown',
  text TEXT NOT NULL,
  chars BIGINT NOT NULL DEFAULT 0,
  truncated BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL
);

-- ── schema: trace ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS trace;
CREATE TABLE IF NOT EXISTS trace.trace_events (
  id BIGSERIAL PRIMARY KEY,
  turn_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  ts BIGINT NOT NULL,
  method TEXT NOT NULL,
  event_type TEXT,
  payload TEXT NOT NULL
);

-- ── schema: fleets ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS fleets;
CREATE TABLE IF NOT EXISTS fleets.turn_claims (
  turn_ref TEXT PRIMARY KEY,
  driver TEXT NOT NULL,
  source TEXT NOT NULL,
  run_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  fleet_id TEXT,
  member_id TEXT,
  session_id TEXT,
  carrier TEXT,
  carrier_instance TEXT,
  started_at BIGINT NOT NULL,
  heartbeat_at BIGINT,
  lease_expires_at BIGINT,
  closed_at BIGINT,
  close_reason TEXT,
  cancelled_by TEXT,
  runtime_fingerprint TEXT,
  runtime_fingerprint_parts TEXT,
  bench_run_id TEXT,
  artifact_refs TEXT
);
CREATE INDEX IF NOT EXISTS idx_turn_claims_open ON fleets.turn_claims(closed_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_run ON fleets.turn_claims(run_id, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_source ON fleets.turn_claims(source, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_member ON fleets.turn_claims(member_id, started_at);
CREATE TABLE IF NOT EXISTS fleets.cell_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.competence_candidates (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  page_ref TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'candidate',
  disputed_by TEXT,
  dispute_basis TEXT,
  evidence TEXT NOT NULL DEFAULT '{}',
  accepted_by TEXT,
  accepted_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.decision_escalations (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  merged BIGINT NOT NULL DEFAULT 0,
  source_session_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.decision_items (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'normal',
  suggested_deadline TEXT,
  recommendation TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  source_session_id TEXT,
  submitted_at BIGINT NOT NULL,
  resolved_at BIGINT,
  delivered_at BIGINT,
  delivered_session_id TEXT,
  item_type TEXT,
  detail TEXT,
  route TEXT NOT NULL DEFAULT 'owner',
  resolved_by TEXT,
  resolved_by_model TEXT,
  ruling_evidence TEXT,
  executed_at BIGINT,
  executed_session_id TEXT,
  category TEXT,
  topic_key TEXT,
  escalations BIGINT NOT NULL DEFAULT 0,
  last_escalated_at BIGINT,
  source_ref TEXT,
  run_id TEXT,
  turn_id TEXT,
  domain TEXT,
  precedent_grade TEXT,
  auditor_verdict TEXT,
  auditor_note TEXT,
  revocable_until BIGINT,
  revoked_at BIGINT
);
CREATE TABLE IF NOT EXISTS fleets.fitness_runs (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  pack_id TEXT,
  mode TEXT NOT NULL DEFAULT 'three-arm',
  window_start BIGINT NOT NULL,
  window_end BIGINT NOT NULL,
  budget TEXT,
  criteria TEXT NOT NULL DEFAULT '[]',
  arms TEXT NOT NULL DEFAULT '[]',
  readings TEXT NOT NULL DEFAULT '{}',
  evidence TEXT NOT NULL DEFAULT '{}',
  missing TEXT NOT NULL DEFAULT '[]',
  verdict TEXT,
  judged_by TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.fleet_credentials (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE(fleet_id, kind)
);
CREATE TABLE IF NOT EXISTS fleets.fleet_digest_subscriptions (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  cadence TEXT NOT NULL,
  last_run_at BIGINT,
  last_sent_at BIGINT,
  created_at BIGINT NOT NULL,
  UNIQUE (fleet_id, owner_email, cadence)
);
CREATE TABLE IF NOT EXISTS fleets.fleet_edges (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_ref TEXT,
  to_ref TEXT,
  sort_key BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS fleets.fleet_iterations (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  decision_id TEXT,
  state TEXT NOT NULL,
  axis TEXT,
  note TEXT NOT NULL DEFAULT '',
  notes TEXT,
  published_version BIGINT,
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.fleet_members (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  title TEXT NOT NULL,
  parent_id TEXT,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  kpi_slots TEXT NOT NULL DEFAULT '[]',
  cadence TEXT,
  sort_key BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  model TEXT,
  fallback_model TEXT,
  effort TEXT,
  context_budget BIGINT,
  carrier TEXT,
  pack_id TEXT,
  ref TEXT,
  input_policy TEXT,
  voice TEXT,
  concurrency BIGINT,
  workbench TEXT,
  bound_task_id TEXT,
  harness TEXT,
  rbac TEXT,
  knowledge TEXT,
  memory TEXT,
  notification TEXT,
  source_removed BIGINT DEFAULT 0,
  origin TEXT DEFAULT 'source'
);
-- 建队期编译的每岗 RBAC（team-builder us-tb-rbac-by-preference）。
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS rbac TEXT;
-- 建队期逐岗知库权限声明（team-builder us-tb-member-knowledge-role）。
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS knowledge TEXT;
-- 建队期逐岗记忆机制 + 章程声明（team-builder us-tb-member-memory-choice）。
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS memory TEXT;
-- 建队期逐岗消息通知机制声明（team-builder us-tb-member-notify-choice）。
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS notification TEXT;
CREATE TABLE IF NOT EXISTS fleets.fleet_memory_decisions (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  action TEXT,
  resource TEXT,
  verdict TEXT,
  reason TEXT,
  record TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fleet_memory_decisions_member
  ON fleets.fleet_memory_decisions(fleet_id, member_id, created_at);
CREATE TABLE IF NOT EXISTS fleets.fleet_rbac_decisions (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  action TEXT,
  resource TEXT,
  verdict TEXT,
  decision BIGINT,
  reason TEXT,
  policy_id TEXT,
  principal_kind TEXT,
  principal_id TEXT,
  channel TEXT,
  record TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fleet_rbac_decisions_member
  ON fleets.fleet_rbac_decisions(fleet_id, member_id, created_at);
-- 团队交互轨迹（team-builder us-tb-interaction-trace-store）：结构化留存与导出审计。
CREATE TABLE IF NOT EXISTS fleets.fleet_interaction_traces (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  member_id TEXT,
  role TEXT,
  source TEXT,
  verdict TEXT,
  started_at BIGINT,
  ended_at BIGINT,
  created_at BIGINT NOT NULL,
  turn_id TEXT UNIQUE,
  record TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fleet_interaction_traces_session
  ON fleets.fleet_interaction_traces(fleet_id, session_id, started_at);
CREATE INDEX IF NOT EXISTS idx_fleet_interaction_traces_time
  ON fleets.fleet_interaction_traces(fleet_id, started_at, created_at);
CREATE TABLE IF NOT EXISTS fleets.fleet_audit_trail (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts BIGINT NOT NULL,
  actor TEXT,
  via TEXT,
  action TEXT NOT NULL,
  category TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  member_title TEXT,
  field TEXT NOT NULL,
  before_value TEXT,
  after_value TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_fleet_audit_trail_fleet
  ON fleets.fleet_audit_trail(fleet_id, seq);
CREATE INDEX IF NOT EXISTS idx_fleet_audit_trail_member
  ON fleets.fleet_audit_trail(fleet_id, entity_id, seq);
-- Workspace 成员角色（yizuo us-yz-member-roles）：owner 分配的 viewer/operator。
CREATE TABLE IF NOT EXISTS fleets.fleet_member_roles (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  assigned_by TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fleet_member_roles_email
  ON fleets.fleet_member_roles(fleet_id, email);

CREATE TABLE IF NOT EXISTS fleets.fleet_interaction_trace_exports (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  actor TEXT,
  actor_kind TEXT,
  member_id TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  filters TEXT,
  record_count BIGINT,
  bytes BIGINT
);
CREATE INDEX IF NOT EXISTS idx_fleet_interaction_trace_exports_fleet
  ON fleets.fleet_interaction_trace_exports(fleet_id, at);
-- 团队使用情况自迭代（team-builder us-tb-self-iteration-usage）：周期记录与复验。
CREATE TABLE IF NOT EXISTS fleets.fleet_usage_iterations (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  cycle_key TEXT,
  state TEXT NOT NULL,
  decision_id TEXT,
  member_id TEXT,
  kind TEXT,
  summary TEXT,
  evidence TEXT NOT NULL,
  proposal TEXT,
  baseline TEXT,
  verification TEXT,
  applied_at BIGINT,
  verified_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fleet_usage_iterations_fleet
  ON fleets.fleet_usage_iterations(fleet_id, created_at);
CREATE TABLE IF NOT EXISTS fleets.fleet_row_audit (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  fleet_id TEXT NOT NULL,
  changed_columns TEXT NOT NULL,
  orchestration_old TEXT,
  orchestration_new TEXT,
  actor TEXT,
  via TEXT
);
-- 审计触发器：PG 重放 SQLite fleets_audit_after_update。AFTER UPDATE 逐行写审计行；
-- strftime('%s','now') 改为 epoch 毫秒；IS NOT 用 IS NOT DISTINCT FROM 保留 NULL 相等语义。
CREATE OR REPLACE FUNCTION fleets.fleets_audit_after_update_fn()
RETURNS TRIGGER AS $fleets_audit_fn$
DECLARE
  changed_columns TEXT;
BEGIN
  changed_columns := '[' || trim(
    CASE WHEN NEW.name IS NOT DISTINCT FROM OLD.name THEN '' ELSE '"name",' END ||
    CASE WHEN NEW.state IS NOT DISTINCT FROM OLD.state THEN '' ELSE '"state",' END ||
    CASE WHEN NEW.decision_policy IS NOT DISTINCT FROM OLD.decision_policy THEN '' ELSE '"decision_policy",' END ||
    CASE WHEN NEW.source_template IS NOT DISTINCT FROM OLD.source_template THEN '' ELSE '"source_template",' END ||
    CASE WHEN NEW.default_model IS NOT DISTINCT FROM OLD.default_model THEN '' ELSE '"default_model",' END ||
    CASE WHEN NEW.orchestration IS NOT DISTINCT FROM OLD.orchestration THEN '' ELSE '"orchestration",' END
  , ',') || ']';
  INSERT INTO fleets.fleet_row_audit (ts, fleet_id, changed_columns, orchestration_old, orchestration_new)
  VALUES (floor(EXTRACT(EPOCH FROM now()) * 1000)::BIGINT, NEW.id, changed_columns, OLD.orchestration, NEW.orchestration);
  RETURN NEW;
END
$fleets_audit_fn$ LANGUAGE plpgsql;

-- 函数 owner 固定为 replay 角色 platform：cell 基线迁移由 role=platform 执行。
-- 早期 admin（app superuser）建过一份 owner=app 的函数，导致 platform 无法
-- CREATE TRIGGER（must be owner of function）；显式归正，避免下次干净重放再踩。

CREATE TABLE IF NOT EXISTS fleets.fleet_runs (
  run_id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  root_source TEXT NOT NULL,
  root_member_id TEXT NOT NULL,
  started_at BIGINT NOT NULL,
  ended_at BIGINT,
  status TEXT NOT NULL DEFAULT 'open',
  turns BIGINT NOT NULL DEFAULT 0,
  ok_count BIGINT NOT NULL DEFAULT 0,
  failed_count BIGINT NOT NULL DEFAULT 0,
  usage_input BIGINT,
  usage_output BIGINT,
  stopped_at BIGINT,
  stop_reason TEXT
);
CREATE TABLE IF NOT EXISTS fleets.fleets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  decision_policy TEXT,
  source_template TEXT,
  delegation_policy TEXT,
  default_model TEXT,
  effort TEXT,
  context_budget BIGINT,
  input_policy TEXT,
  orchestration TEXT,
  console_slug TEXT,
  console_published_at BIGINT,
  internal BIGINT NOT NULL DEFAULT 0,
  workspace TEXT,
  knowledge_grants TEXT,
  memory_grants TEXT,
  knowledge_profile TEXT,
  source_pack_id TEXT,
  source_pack_version BIGINT
);
-- 触发器必须在 fleets.fleets 建表之后（空库重放时表尚未存在，CREATE TRIGGER 会报
-- relation "fleets.fleets" does not exist）。
DROP TRIGGER IF EXISTS fleets_audit_after_update ON fleets.fleets;
CREATE TRIGGER fleets_audit_after_update
  AFTER UPDATE ON fleets.fleets
  FOR EACH ROW EXECUTE FUNCTION fleets.fleets_audit_after_update_fn();

CREATE TABLE IF NOT EXISTS fleets.guidance_patches (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  base_version BIGINT NOT NULL,
  organ TEXT NOT NULL,
  content TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT,
  decision_reason TEXT,
  created_at BIGINT NOT NULL,
  decided_at BIGINT
);
CREATE TABLE IF NOT EXISTS fleets.member_reports (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  session_id TEXT,
  metrics TEXT NOT NULL DEFAULT '{}',
  resources TEXT NOT NULL DEFAULT '[]',
  blockers TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'self',
  created_at BIGINT NOT NULL,
  run_id TEXT,
  turn_id TEXT
);
CREATE TABLE IF NOT EXISTS fleets.member_turn_daily (
  id BIGSERIAL PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  carrier TEXT,
  provider TEXT,
  model TEXT,
  day TEXT NOT NULL,
  turns BIGINT NOT NULL DEFAULT 0,
  ok_count BIGINT NOT NULL DEFAULT 0,
  failed_count BIGINT NOT NULL DEFAULT 0,
  skipped_count BIGINT NOT NULL DEFAULT 0,
  usage_input BIGINT NOT NULL DEFAULT 0,
  usage_cached_input BIGINT NOT NULL DEFAULT 0,
  usage_cache_write BIGINT NOT NULL DEFAULT 0,
  usage_reasoning BIGINT NOT NULL DEFAULT 0,
  usage_output BIGINT NOT NULL DEFAULT 0,
  queue_wait_ms_sum BIGINT NOT NULL DEFAULT 0,
  queue_wait_ms_max BIGINT,
  ttft_ms_sum BIGINT NOT NULL DEFAULT 0,
  ttft_ms_max BIGINT,
  spin_up_ms_sum BIGINT NOT NULL DEFAULT 0,
  spin_up_ms_max BIGINT,
  cost_input_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost_output_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost_cache_write_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost_cache_read_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  pricing_at BIGINT,
  updated_at BIGINT NOT NULL,
  CONSTRAINT idx_turn_daily_unique UNIQUE (fleet_id, member_id, carrier, provider, model, day)
);
CREATE TABLE IF NOT EXISTS fleets.member_turn_events (
  id BIGSERIAL PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  error_kind TEXT,
  error TEXT,
  model TEXT,
  started_at BIGINT NOT NULL,
  ended_at BIGINT NOT NULL,
  session_id TEXT,
  turn_id TEXT,
  run_id TEXT,
  parent_turn_id TEXT,
  edge_kind TEXT,
  usage_input BIGINT,
  usage_output BIGINT,
  trace_turn_id TEXT,
  detail TEXT,
  preset_id TEXT,
  preset_source TEXT,
  provider TEXT,
  effort TEXT,
  carrier TEXT,
  carrier_instance TEXT,
  lane_id TEXT,
  depth BIGINT,
  wave BIGINT,
  usage_cached_input BIGINT,
  usage_input_max BIGINT,
  usage_cache_write BIGINT,
  usage_reasoning BIGINT,
  queue_wait_ms BIGINT,
  spin_up_ms BIGINT,
  ttft_ms BIGINT,
  pricing_at BIGINT,
  cost_input_usd DOUBLE PRECISION,
  cost_output_usd DOUBLE PRECISION,
  cost_cache_write_usd DOUBLE PRECISION,
  cost_cache_read_usd DOUBLE PRECISION,
  runtime_fingerprint TEXT
);
CREATE TABLE IF NOT EXISTS fleets.precedent_candidates (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  domain TEXT,
  rule_text TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  source_decision_id TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  proposed_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  reject_reason TEXT
);
CREATE TABLE IF NOT EXISTS fleets.role_objectives (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  label TEXT NOT NULL,
  window_kind TEXT NOT NULL DEFAULT 'month',
  target_value DOUBLE PRECISION,
  unit TEXT,
  source_ref TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.role_states (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  genome_pack_id TEXT,
  genome_version BIGINT,
  genome_adopted_at BIGINT,
  organs TEXT NOT NULL DEFAULT '{}',
  status TEXT,
  status_basis TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE(fleet_id, member_id)
);
CREATE TABLE IF NOT EXISTS fleets.role_versions (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  version BIGINT NOT NULL,
  source TEXT NOT NULL,
  organs TEXT NOT NULL,
  patch_id TEXT,
  actor TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE(fleet_id, member_id, version)
);
CREATE TABLE IF NOT EXISTS fleets.team_call_approvals (
  cell_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  caller TEXT NOT NULL,
  status TEXT NOT NULL,
  requested_at BIGINT NOT NULL,
  decided_at BIGINT,
  decided_by TEXT,
  expires_at BIGINT,
  PRIMARY KEY (cell_id, handle, caller)
);
CREATE TABLE IF NOT EXISTS fleets.team_card_events (
  id BIGSERIAL PRIMARY KEY,
  cell_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleets.team_cards (
  cell_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  fleet_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private',
  callers TEXT NOT NULL DEFAULT '[]',
  quota_calls_per_day BIGINT NOT NULL,
  quota_tokens_per_day BIGINT NOT NULL,
  quota_usd_per_day BIGINT NOT NULL,
  reception TEXT,
  published_by TEXT NOT NULL DEFAULT '',
  published_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE(cell_id, handle)
);

-- ── schema: clusters ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS clusters;
CREATE TABLE IF NOT EXISTS clusters.dynamic_clusters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  agents TEXT NOT NULL DEFAULT '[]',
  activate_all BIGINT NOT NULL DEFAULT 1,
  bind_to_session BIGINT NOT NULL DEFAULT 0,
  session_id TEXT,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT NOT NULL,
  total_executions BIGINT NOT NULL DEFAULT 0,
  total_tokens_used BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  owner_email TEXT
);
CREATE TABLE IF NOT EXISTS clusters.capability_domain_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  members TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'stopped',
  duty TEXT,
  owner_email TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clusters.capability_domain_team_changes (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  action TEXT NOT NULL,
  operator TEXT NOT NULL,
  reason TEXT NOT NULL,
  member_id TEXT,
  role TEXT,
  domain TEXT,
  at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);

-- ── schema: blueprints ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS blueprints;
CREATE TABLE IF NOT EXISTS blueprints.blueprints (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  name TEXT NOT NULL,
  one_line TEXT NOT NULL DEFAULT '',
  out_of_scope TEXT NOT NULL DEFAULT '',
  content_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  version BIGINT NOT NULL DEFAULT 1,
  approved_by TEXT,
  approved_at TEXT,
  diff_summary TEXT,
  cast_pack_id TEXT,
  cast_pack_version BIGINT,
  trial_report_json TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- ── schema: task_flows ──────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS task_flows;
CREATE TABLE IF NOT EXISTS task_flows.flow_card_comments (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL,
  author TEXT,
  body TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_flows.task_card_deps (
  task_id TEXT NOT NULL,
  blocked_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (task_id, blocked_by)
);
CREATE TABLE IF NOT EXISTS task_flows.task_costs (
  task_id TEXT PRIMARY KEY,
  usd DOUBLE PRECISION,
  value_usd DOUBLE PRECISION,
  basis TEXT NOT NULL,
  source TEXT,
  window_start BIGINT,
  window_end BIGINT,
  reason TEXT,
  input_tokens BIGINT,
  output_tokens BIGINT,
  cache_read_tokens BIGINT,
  cache_write_tokens BIGINT,
  tokens_total BIGINT,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_flows.task_flow_reassignments (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  from_flow TEXT,
  from_station TEXT,
  to_flow TEXT,
  to_station TEXT,
  actor TEXT,
  reason TEXT
);
CREATE TABLE IF NOT EXISTS task_flows.task_flows (
  flow_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stations TEXT NOT NULL DEFAULT '[]',
  owner TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- ── 列级对账：基线快照之后由迁移链补的列，幂等 ADD COLUMN ──
-- 导入流以 SQLite 最终 schema 为准，继续用 ADD COLUMN IF NOT EXISTS 补齐其余列。
ALTER TABLE main.chat_sessions ADD COLUMN IF NOT EXISTS forked_from TEXT;
ALTER TABLE main.chat_sessions ADD COLUMN IF NOT EXISTS forked_from_session TEXT;

-- ── 重叠表列级对账：facet 旧库可能已建了精简版 fleets.*（来自 facet-pg-migrate.sql）──
-- 平台基线 CREATE TABLE IF NOT EXISTS 会跳过已有表，这里把平台列补齐后再建索引/触发器。
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS fleet_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS member_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS question TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS options TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS severity TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS suggested_deadline TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS recommendation TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS resolution TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS source_session_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS submitted_at BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS resolved_at BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS delivered_at BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS delivered_session_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS item_type TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS detail TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS route TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS resolved_by TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS resolved_by_model TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS ruling_evidence TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS executed_at BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS executed_session_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS topic_key TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS escalations BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS last_escalated_at BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS source_ref TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS run_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS turn_id TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS domain TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS precedent_grade TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS auditor_verdict TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS auditor_note TEXT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS revocable_until BIGINT;
ALTER TABLE fleets.decision_items ADD COLUMN IF NOT EXISTS revoked_at BIGINT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS fleet_id TEXT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS from_ref TEXT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS to_ref TEXT;
ALTER TABLE fleets.fleet_edges ADD COLUMN IF NOT EXISTS sort_key BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS fleet_id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS parent_id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS target_kind TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS target_id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS kpi_slots TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS cadence TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS sort_key BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS created_at BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS updated_at BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS fallback_model TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS effort TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS context_budget BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS carrier TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS pack_id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS ref TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS input_policy TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS voice TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS concurrency BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS workbench TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS bound_task_id TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS harness TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS rbac TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS knowledge TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS memory TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS notification TEXT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS source_removed BIGINT;
ALTER TABLE fleets.fleet_members ADD COLUMN IF NOT EXISTS origin TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS owner_email TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS created_at BIGINT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS updated_at BIGINT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS decision_policy TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS source_template TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS delegation_policy TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS default_model TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS effort TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS context_budget BIGINT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS input_policy TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS orchestration TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS console_slug TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS console_published_at BIGINT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS internal BIGINT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS workspace TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS knowledge_grants TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS memory_grants TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS knowledge_profile TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS source_pack_id TEXT;
ALTER TABLE fleets.fleets ADD COLUMN IF NOT EXISTS source_pack_version BIGINT;

-- ── indexes ──────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_action_audit_audience ON main.action_audit(audience);
CREATE INDEX IF NOT EXISTS idx_action_audit_created ON main.action_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_action_audit_domain ON main.action_audit(mandate_domain);
CREATE INDEX IF NOT EXISTS idx_action_audit_line ON main.action_audit(line);
CREATE INDEX IF NOT EXISTS idx_action_audit_reversible ON main.action_audit(reversible_until);
CREATE INDEX IF NOT EXISTS idx_action_proposals_created ON main.action_proposals(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_action_proposals_line ON main.action_proposals(line);
CREATE INDEX IF NOT EXISTS idx_action_proposals_state ON main.action_proposals(state);
CREATE INDEX IF NOT EXISTS idx_bench_stores_home ON main.bench_stores(home);
CREATE INDEX IF NOT EXISTS idx_bot_channels_owner ON main.bot_channels(owner_email);
CREATE INDEX IF NOT EXISTS idx_bot_relay_log_owner ON main.bot_relay_log(owner_email);
CREATE INDEX IF NOT EXISTS idx_bot_relay_log_ts ON main.bot_relay_log(ts);
CREATE INDEX IF NOT EXISTS idx_bot_reply_windows_at ON main.bot_reply_windows(noted_at);
CREATE INDEX IF NOT EXISTS idx_bots_fd_bot_binding ON main.bots(fd_bot_binding_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chart_bindings_lineage ON main.chart_bindings(lineage_key);
CREATE INDEX IF NOT EXISTS idx_chart_point_revisions_seen ON main.chart_point_revisions(observed_at);
CREATE INDEX IF NOT EXISTS idx_chart_refreshes_binding ON main.chart_refreshes(binding_id, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_chart_refreshes_fetched ON main.chart_refreshes(fetched_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON main.chat_messages(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_forked_from ON main.chat_sessions(forked_from_session);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_owner ON main.chat_sessions(owner);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_pinned ON main.chat_sessions(pinned_at);
CREATE INDEX IF NOT EXISTS idx_connector_binding_ledger_status ON main.connector_binding_ledger(email, status);
CREATE INDEX IF NOT EXISTS idx_dcv_doc ON main.document_chunk_vectors(doc_id);
CREATE INDEX IF NOT EXISTS idx_documents_owner ON main.documents(owner);
CREATE INDEX IF NOT EXISTS idx_knowledge_attestations_concept ON main.knowledge_attestations(concept_id, computed_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_citations_at ON main.knowledge_citations(at);
CREATE INDEX IF NOT EXISTS idx_knowledge_citations_concept ON main.knowledge_citations(concept_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_digests_ok ON main.knowledge_digests(ok, ran_at);
CREATE INDEX IF NOT EXISTS idx_knowledge_links_to ON main.knowledge_links(to_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_search_events_at ON main.knowledge_search_events(at);
CREATE INDEX IF NOT EXISTS idx_local_fleet_deployments_pack ON main.local_fleet_deployments(pack_id);
CREATE INDEX IF NOT EXISTS idx_marketing_events_at ON main.marketing_events(at_ms);
CREATE INDEX IF NOT EXISTS idx_marketing_events_name ON main.marketing_events(name);
CREATE INDEX IF NOT EXISTS idx_marketing_leads_campaign ON main.marketing_leads(campaign_id);
CREATE INDEX IF NOT EXISTS idx_marketing_leads_status ON main.marketing_leads(status);
CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_lead ON main.marketing_lead_campaign_links(lead_id, seq);
CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_campaign ON main.marketing_lead_campaign_links(campaign_id, assigned_at);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_status ON main.marketing_inquiries(status);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_created ON main.marketing_inquiries(created_at);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiry_events_receipt ON main.marketing_inquiry_events(receipt_no, seq);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_broadcast_recipient ON main.notifications (broadcast_id, recipient_id) WHERE broadcast_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notif_recipient ON main.notifications (recipient_kind, recipient_id, state);
CREATE INDEX IF NOT EXISTS idx_outbound_audience ON main.outbound_ledger (audience, created_at);
CREATE INDEX IF NOT EXISTS idx_outbound_principal ON main.outbound_ledger (principal, created_at);
CREATE INDEX IF NOT EXISTS outbound_ledger_by_audience ON main.outbound_ledger (audience, created_at);
CREATE INDEX IF NOT EXISTS outbound_ledger_by_principal ON main.outbound_ledger (principal, created_at);
CREATE INDEX IF NOT EXISTS idx_pack_install_attempts_at ON main.pack_install_check_attempts(at);
CREATE INDEX IF NOT EXISTS idx_pack_install_checks_at ON main.pack_install_checks(at);
CREATE INDEX IF NOT EXISTS idx_pack_installs_owner ON main.pack_installs(owner_kind, owner_id);
CREATE INDEX IF NOT EXISTS idx_pack_usage_ts ON main.pack_usage_events(ts);
CREATE INDEX IF NOT EXISTS idx_persona_candidates_status ON main.persona_candidates(status);
CREATE INDEX IF NOT EXISTS idx_persona_candidates_target ON main.persona_candidates(target_kind, target_ref, agent_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_backing_path ON main.projects(backing_path);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resources_hash ON main.resources(content_hash);
CREATE INDEX IF NOT EXISTS idx_resources_type ON main.resources(type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_server_cred_overrides_email ON main.server_credential_overrides (email, server_name);
CREATE INDEX IF NOT EXISTS idx_skill_candidates_status ON main.skill_candidates(status);
CREATE INDEX IF NOT EXISTS idx_subagent_usage_parent ON main.subagent_usage_events(parent_session_id, parent_turn_id);
CREATE INDEX IF NOT EXISTS idx_subagent_usage_ts ON main.subagent_usage_events(ts);
CREATE INDEX IF NOT EXISTS idx_surface_candidates_active ON main.surface_candidates(pack_id, surface_id, status);
CREATE INDEX IF NOT EXISTS idx_thread_messages_tail ON main.thread_messages(surface, thread_key, id);
CREATE INDEX IF NOT EXISTS idx_thread_events_key ON main.thread_ownership_events(surface, thread_key, at);
CREATE INDEX IF NOT EXISTS idx_tool_cred_overrides_email ON main.tool_credential_overrides (email, server_name, tool_name);
CREATE INDEX IF NOT EXISTS idx_user_mcp_bindings_email ON main.user_mcp_bindings(email);
CREATE INDEX IF NOT EXISTS idx_decision_escalations_decision ON fleets.decision_escalations(decision_id);
CREATE INDEX IF NOT EXISTS idx_decision_escalations_member ON fleets.decision_escalations(member_id, created_at);
CREATE INDEX IF NOT EXISTS idx_decision_items_domain ON fleets.decision_items(domain);
CREATE INDEX IF NOT EXISTS idx_decision_items_fleet_state ON fleets.decision_items(fleet_id, state);
CREATE INDEX IF NOT EXISTS idx_decision_items_grade ON fleets.decision_items(precedent_grade);
CREATE INDEX IF NOT EXISTS idx_decision_items_member ON fleets.decision_items(member_id, state);
CREATE INDEX IF NOT EXISTS idx_decision_items_route ON fleets.decision_items(fleet_id, route, state);
CREATE INDEX IF NOT EXISTS idx_decision_items_run ON fleets.decision_items(run_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_items_source_ref ON fleets.decision_items(fleet_id, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_facet_decision_items_fleet ON fleets.decision_items(fleet_id, state);
CREATE INDEX IF NOT EXISTS idx_fitness_runs_fleet ON fleets.fitness_runs(fleet_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fleet_credentials_kind ON fleets.fleet_credentials(kind);
CREATE INDEX IF NOT EXISTS idx_fleet_edges_fleet ON fleets.fleet_edges(fleet_id, sort_key);
CREATE INDEX IF NOT EXISTS idx_fleet_iterations_fleet ON fleets.fleet_iterations(fleet_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fleet_members_fleet ON fleets.fleet_members(fleet_id);
CREATE INDEX IF NOT EXISTS idx_fleet_members_target ON fleets.fleet_members(target_kind, target_id);
CREATE INDEX IF NOT EXISTS idx_fleet_runs_fleet ON fleets.fleet_runs(fleet_id, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fleets_console_slug ON fleets.fleets(console_slug) WHERE console_slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_member_reports_member ON fleets.member_reports(member_id, created_at);
CREATE INDEX IF NOT EXISTS idx_member_reports_run ON fleets.member_reports(run_id);
CREATE INDEX IF NOT EXISTS idx_turn_daily_day ON fleets.member_turn_daily(day);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turn_daily_unique ON fleets.member_turn_daily(fleet_id, member_id, carrier, provider, model, day);
CREATE INDEX IF NOT EXISTS idx_turn_events_carrier ON fleets.member_turn_events(carrier, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_events_fleet ON fleets.member_turn_events(fleet_id, status, id);
CREATE INDEX IF NOT EXISTS idx_turn_events_member ON fleets.member_turn_events(member_id, id);
CREATE INDEX IF NOT EXISTS idx_turn_events_member_ended ON fleets.member_turn_events(member_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_turn_events_model ON fleets.member_turn_events(model, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_events_run ON fleets.member_turn_events(run_id, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turn_events_turn_id ON fleets.member_turn_events(turn_id);
CREATE INDEX IF NOT EXISTS idx_precedent_candidates_fleet ON fleets.precedent_candidates(fleet_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_precedent_candidates_key ON fleets.precedent_candidates(fleet_id, rule_key);
CREATE INDEX IF NOT EXISTS idx_team_approvals_status ON fleets.team_call_approvals(cell_id, handle, status);
CREATE INDEX IF NOT EXISTS idx_team_cards_fleet ON fleets.team_cards(cell_id, fleet_id);
CREATE INDEX IF NOT EXISTS idx_clusters_last_used ON clusters.dynamic_clusters(last_used_at);
CREATE INDEX IF NOT EXISTS idx_clusters_status ON clusters.dynamic_clusters(status);
CREATE INDEX IF NOT EXISTS idx_capability_domain_teams_owner ON clusters.capability_domain_teams(owner_email, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ux_capability_domain_team_changes_team_seq ON clusters.capability_domain_team_changes(team_id, seq);
CREATE INDEX IF NOT EXISTS idx_flow_card_comments_task ON task_flows.flow_card_comments(task_id, at);
CREATE INDEX IF NOT EXISTS idx_task_card_deps_blocked_by ON task_flows.task_card_deps(blocked_by);
CREATE INDEX IF NOT EXISTS idx_task_flow_reassign_task ON task_flows.task_flow_reassignments(task_id, at);
CREATE INDEX IF NOT EXISTS blueprints_owner_idx ON blueprints.blueprints(owner_email, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_trace_turn ON trace.trace_events(turn_id);
CREATE INDEX IF NOT EXISTS idx_trace_ts ON trace.trace_events(ts);
-- FTS 替代：文档块 / 知识页 trigram 索引（pg_trgm GIN）。
-- 前提：平台库已装 pg_trgm（管理员在 platform 库执行 CREATE EXTENSION IF NOT EXISTS pg_trgm;）。
-- 读面在 PG 上退化为 LIKE/ILIKE 扫描；trigram GIN 支撑 ≥3 字子串的 ILIKE 走索引。
CREATE INDEX IF NOT EXISTS idx_document_chunks_text_trgm ON main.document_chunks USING gin (text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_document_chunks_v2_text_trgm ON main.document_chunks_v2 USING gin (text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_knowledge_fts_text_trgm ON main.knowledge_fts USING gin (text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_knowledge_fts_v2_text_trgm ON main.knowledge_fts_v2 USING gin (text gin_trgm_ops);

-- 幂等对账：早期草稿已建、id 主键缺默认/identity 的 BIGSERIAL 表补 identity。
-- 仅当 id 列既非 identity 也无默认值时执行；重复执行安全。
DO $reconcile$
DECLARE
  target record;
  const_tables constant text[] := ARRAY[
    'main.action_audit', 'main.chat_messages', 'main.knowledge_attestations',
    'main.knowledge_citations', 'main.knowledge_digests', 'main.knowledge_search_events',
    'main.marketing_events', 'main.pack_install_check_attempts', 'main.pack_install_checks',
    'main.pack_usage_events', 'main.subagent_usage_events', 'main.thread_messages',
    'main.thread_ownership_events',
    'trace.trace_events',
    'fleets.fleet_row_audit', 'fleets.member_turn_daily', 'fleets.member_turn_events',
    'fleets.team_card_events',
    'task_flows.flow_card_comments', 'task_flows.task_flow_reassignments'
  ];
  rel text;
BEGIN
  FOREACH rel IN ARRAY const_tables LOOP
    SELECT n.nspname, c.relname INTO target
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = split_part(rel, '.', 1)
      AND c.relname = split_part(rel, '.', 2);
    IF FOUND AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = target.nspname AND table_name = target.relname
        AND column_name = 'id' AND is_identity = 'NO' AND column_default IS NULL
    ) THEN
      EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY',
        target.nspname, target.relname);
    END IF;
  END LOOP;
END
$reconcile$;
