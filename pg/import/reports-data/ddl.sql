-- Platform SQLite -> shared PG DDL (role=platform, db=platform). Auto-generated; do not edit by hand.
-- FTS5 virtual tables and their shadow tables are intentionally not migrated.

DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_blueprints" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_blueprints" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_clusters" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_fleets" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_knowledge" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_knowledge" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_packs" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_taskflows" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_trace" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_1da519d4c1c0bf89_work" CASCADE;
CREATE SCHEMA "cell_1da519d4c1c0bf89_work" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939_clusters" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939_fleets" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939_packs" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939_taskflows" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_27152391f2df1939_trace" CASCADE;
CREATE SCHEMA "cell_27152391f2df1939_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_clusters" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_fleets" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_packs" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_taskflows" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_trace" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_2b043ce050ca134c_work" CASCADE;
CREATE SCHEMA "cell_2b043ce050ca134c_work" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3_clusters" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3_fleets" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3_packs" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3_taskflows" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_30ad0e2df75282d3_trace" CASCADE;
CREATE SCHEMA "cell_30ad0e2df75282d3_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3640816628fa5152" CASCADE;
CREATE SCHEMA "cell_3640816628fa5152" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3640816628fa5152_clusters" CASCADE;
CREATE SCHEMA "cell_3640816628fa5152_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3640816628fa5152_fleets" CASCADE;
CREATE SCHEMA "cell_3640816628fa5152_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3640816628fa5152_packs" CASCADE;
CREATE SCHEMA "cell_3640816628fa5152_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3640816628fa5152_trace" CASCADE;
CREATE SCHEMA "cell_3640816628fa5152_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3776a051c121aff0" CASCADE;
CREATE SCHEMA "cell_3776a051c121aff0" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3776a051c121aff0_clusters" CASCADE;
CREATE SCHEMA "cell_3776a051c121aff0_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3776a051c121aff0_fleets" CASCADE;
CREATE SCHEMA "cell_3776a051c121aff0_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3776a051c121aff0_packs" CASCADE;
CREATE SCHEMA "cell_3776a051c121aff0_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3776a051c121aff0_trace" CASCADE;
CREATE SCHEMA "cell_3776a051c121aff0_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68_clusters" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68_fleets" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68_packs" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68_taskflows" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_3fdc7b8e8ac03b68_trace" CASCADE;
CREATE SCHEMA "cell_3fdc7b8e8ac03b68_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_clusters" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_fleets" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_packs" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_taskflows" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_trace" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_420a3344ecc07204_work" CASCADE;
CREATE SCHEMA "cell_420a3344ecc07204_work" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_clusters" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_fleets" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_packs" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_taskflows" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_trace" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_582c630c244bf00a_work" CASCADE;
CREATE SCHEMA "cell_582c630c244bf00a_work" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_blueprints" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_blueprints" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_clusters" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_fleets" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_packs" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_taskflows" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_trace" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_6db2b1b4b490223b_work" CASCADE;
CREATE SCHEMA "cell_6db2b1b4b490223b_work" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e_clusters" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e_fleets" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e_packs" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e_taskflows" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e_taskflows" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_a2dd97af5c0b575e_trace" CASCADE;
CREATE SCHEMA "cell_a2dd97af5c0b575e_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_d817e7abb301f774" CASCADE;
CREATE SCHEMA "cell_d817e7abb301f774" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_d817e7abb301f774_clusters" CASCADE;
CREATE SCHEMA "cell_d817e7abb301f774_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_d817e7abb301f774_fleets" CASCADE;
CREATE SCHEMA "cell_d817e7abb301f774_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_d817e7abb301f774_packs" CASCADE;
CREATE SCHEMA "cell_d817e7abb301f774_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_d817e7abb301f774_trace" CASCADE;
CREATE SCHEMA "cell_d817e7abb301f774_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_de2c2b9077615859" CASCADE;
CREATE SCHEMA "cell_de2c2b9077615859" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_de2c2b9077615859_clusters" CASCADE;
CREATE SCHEMA "cell_de2c2b9077615859_clusters" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_de2c2b9077615859_fleets" CASCADE;
CREATE SCHEMA "cell_de2c2b9077615859_fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_de2c2b9077615859_packs" CASCADE;
CREATE SCHEMA "cell_de2c2b9077615859_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "cell_de2c2b9077615859_trace" CASCADE;
CREATE SCHEMA "cell_de2c2b9077615859_trace" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "fleets" CASCADE;
CREATE SCHEMA "fleets" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "main" CASCADE;
CREATE SCHEMA "main" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "main_cells_packs" CASCADE;
CREATE SCHEMA "main_cells_packs" AUTHORIZATION platform;
DROP SCHEMA IF EXISTS "main_packs" CASCADE;
CREATE SCHEMA "main_packs" AUTHORIZATION platform;

-- cells/1da519d4c1c0bf89/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."export_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "actor" TEXT,
  "export_id" TEXT NOT NULL,
  "kinds" TEXT,
  "since" TEXT,
  "until" TEXT,
  "label" TEXT,
  "status" TEXT NOT NULL,
  "bytes" BIGINT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."pack_installs" (
  "owner_kind" TEXT,
  "owner_id" TEXT,
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("owner_kind", "owner_id", "pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."speaker_attributions" (
  "id" TEXT,
  "capture_id" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "cluster" TEXT NOT NULL,
  "start_ms" BIGINT NOT NULL,
  "end_ms" BIGINT,
  "member" TEXT,
  "certainty" TEXT NOT NULL,
  "basis" TEXT NOT NULL,
  "conflict" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."speaker_binding_events" (
  "id" BIGINT,
  "capture_id" TEXT NOT NULL,
  "cluster" TEXT NOT NULL,
  "op" TEXT NOT NULL,
  "from_member" TEXT,
  "to_member" TEXT,
  "actor" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."speaker_bindings" (
  "capture_id" TEXT,
  "cluster" TEXT,
  "member" TEXT NOT NULL,
  "bound_by" TEXT NOT NULL,
  "bound_at" BIGINT NOT NULL,
  PRIMARY KEY ("capture_id", "cluster")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."voice_capture_chunks" (
  "capture_id" TEXT,
  "seq" BIGINT,
  "start_ms" BIGINT NOT NULL,
  "duration_ms" BIGINT,
  "status" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "attempts" BIGINT NOT NULL,
  "error_code" TEXT,
  "audio" BYTEA,
  "bytes" BIGINT NOT NULL,
  "mime" TEXT,
  "created_at" BIGINT NOT NULL,
  "transcribed_at" BIGINT,
  "transcribing_at" BIGINT,
  "speaker" TEXT,
  "end_ms" BIGINT,
  "segments_json" TEXT,
  PRIMARY KEY ("capture_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."voice_captures" (
  "id" TEXT,
  "owner" TEXT NOT NULL,
  "cell_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "minutes_budget" DOUBLE PRECISION NOT NULL,
  "usd_budget" DOUBLE PRECISION NOT NULL,
  "minutes_used" DOUBLE PRECISION NOT NULL,
  "usd_used" DOUBLE PRECISION NOT NULL,
  "merged_text" TEXT,
  "original_text" TEXT,
  "corrected_at" BIGINT,
  "room_id" TEXT,
  "retain_audio_ms" BIGINT NOT NULL,
  "meeting_id" TEXT,
  "speaker_mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/data/blueprints.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_blueprints"."blueprints" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "one_line" TEXT NOT NULL,
  "out_of_scope" TEXT NOT NULL,
  "content_json" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "diff_summary" TEXT,
  "cast_pack_id" TEXT,
  "cast_pack_version" BIGINT,
  "trial_report_json" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "source_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "default_model" TEXT,
  "orchestration" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "delegation_policy" TEXT,
  "knowledge_profile" TEXT,
  "input_policy" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "updated_at" BIGINT NOT NULL,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "usage_input_max" BIGINT,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."session_budget" (
  "session_id" TEXT,
  "task_id" TEXT,
  "parent_id" TEXT,
  "agent" TEXT,
  "opened_at" BIGINT NOT NULL,
  "closed_at" BIGINT,
  PRIMARY KEY ("session_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."session_budget_refusals" (
  "id" BIGINT,
  "wave_id" TEXT,
  "session_id" TEXT,
  "task_id" TEXT,
  "parent_id" TEXT,
  "reason" TEXT NOT NULL,
  "live" BIGINT NOT NULL,
  "opened_in_window" BIGINT NOT NULL,
  "children" BIGINT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."task_claims" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "attempt" BIGINT NOT NULL,
  "agent" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "workbench_ref" TEXT,
  "workbench_holder" TEXT,
  "turn_ref" TEXT,
  "status" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT NOT NULL,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "flotilla_session" TEXT,
  "flotilla_acp_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."task_events" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "attempt" BIGINT,
  "kind" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."task_ledger" (
  "task_id" TEXT,
  "wave_id" TEXT NOT NULL,
  "cluster_id" TEXT,
  "change_id" TEXT,
  "repo" TEXT NOT NULL,
  "base_sha" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "file_whitelist" TEXT NOT NULL,
  "acceptance" TEXT NOT NULL,
  "deliverable" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "attempt" BIGINT NOT NULL,
  "priority" BIGINT NOT NULL,
  "evidence_ref" TEXT,
  "lease_owner" TEXT,
  "lease_expires_at" BIGINT,
  "heartbeat_at" BIGINT,
  "assign_to" TEXT,
  "assign_reason" TEXT,
  "card" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "needs" TEXT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."team_call_usage" (
  "cell_id" TEXT,
  "handle" TEXT,
  "day" TEXT,
  "calls" BIGINT NOT NULL,
  "tokens" BIGINT NOT NULL,
  "usd_micros" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("cell_id", "handle", "day")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."team_calls" (
  "id" TEXT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "caller" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "depth" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "error_code" TEXT,
  "tokens" BIGINT NOT NULL,
  "usd_micros" BIGINT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_claims" (
  "id" BIGINT,
  "wave_id" TEXT NOT NULL,
  "cluster_id" TEXT NOT NULL,
  "agent" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "branch" TEXT,
  "started_at" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "released_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_clusters" (
  "id" BIGINT,
  "wave_id" TEXT NOT NULL,
  "cluster_id" TEXT NOT NULL,
  "change_ids" TEXT NOT NULL,
  "target_repo" TEXT,
  "shared_files" TEXT NOT NULL,
  "width" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_escalations" (
  "id" BIGINT,
  "wave_id" TEXT NOT NULL,
  "cluster_id" TEXT,
  "change_id" TEXT,
  "category" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "on_escalation" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "resolution" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_events" (
  "id" BIGINT,
  "wave_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_ledger" (
  "wave_id" TEXT,
  "started_at" BIGINT NOT NULL,
  "capacity" BIGINT NOT NULL,
  "wip_limit" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "escalation_config" TEXT NOT NULL,
  "closed_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "fleet_id" TEXT,
  PRIMARY KEY ("wave_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_fleets"."wave_reviews" (
  "id" BIGINT,
  "wave_id" TEXT NOT NULL,
  "cluster_id" TEXT,
  "change_id" TEXT NOT NULL,
  "reviewer" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "reasons" TEXT NOT NULL,
  "round" BIGINT NOT NULL,
  "at" BIGINT NOT NULL,
  "task_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  "sub2api_email" TEXT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "owner" TEXT,
  PRIMARY KEY ("flow_id")
);

-- cells/1da519d4c1c0bf89/data/facet-work/work/work.sqlite
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_work"."leases" (
  "kind" TEXT,
  "key" TEXT,
  "holder" TEXT NOT NULL,
  "acquired_at" BIGINT NOT NULL,
  "renewed_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "generation" BIGINT NOT NULL,
  PRIMARY KEY ("kind", "key")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_work"."records" (
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "task_id" TEXT,
  "at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("seq")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_work"."tasks" (
  "id" TEXT,
  "space" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/knowledge.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_knowledge"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/1da519d4c1c0bf89/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_1da519d4c1c0bf89_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT,
  "session_id" TEXT,
  "seq" BIGINT,
  "ts" BIGINT,
  "method" TEXT,
  "event_type" TEXT,
  "payload" TEXT,
  PRIMARY KEY ("id")
);

-- cells/27152391f2df1939/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/27152391f2df1939/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/27152391f2df1939/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "ref" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/27152391f2df1939/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/27152391f2df1939/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("flow_id")
);

-- cells/27152391f2df1939/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_27152391f2df1939_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/2b043ce050ca134c/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/2b043ce050ca134c/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/2b043ce050ca134c/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  "source_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/2b043ce050ca134c/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/2b043ce050ca134c/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "owner" TEXT,
  PRIMARY KEY ("flow_id")
);

-- cells/2b043ce050ca134c/data/facet-work/work/work.sqlite
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_work"."leases" (
  "kind" TEXT,
  "key" TEXT,
  "holder" TEXT NOT NULL,
  "acquired_at" BIGINT NOT NULL,
  "renewed_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "generation" BIGINT NOT NULL,
  PRIMARY KEY ("kind", "key")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_work"."records" (
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "task_id" TEXT,
  "at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("seq")
);
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_work"."tasks" (
  "id" TEXT,
  "space" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/2b043ce050ca134c/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_2b043ce050ca134c_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/30ad0e2df75282d3/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/30ad0e2df75282d3/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/30ad0e2df75282d3/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "ref" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/30ad0e2df75282d3/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/30ad0e2df75282d3/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("flow_id")
);

-- cells/30ad0e2df75282d3/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_30ad0e2df75282d3_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3640816628fa5152/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."custody_drills" (
  "id" BIGINT,
  "backup_id" TEXT,
  "at" BIGINT NOT NULL,
  "ok" BIGINT NOT NULL,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "files" BIGINT NOT NULL,
  "detail" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/3640816628fa5152/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3640816628fa5152/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/3640816628fa5152/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3640816628fa5152/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_3640816628fa5152_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3776a051c121aff0/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/3776a051c121aff0/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3776a051c121aff0/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/3776a051c121aff0/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3776a051c121aff0/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_3776a051c121aff0_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3fdc7b8e8ac03b68/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/3fdc7b8e8ac03b68/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/3fdc7b8e8ac03b68/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/3fdc7b8e8ac03b68/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/3fdc7b8e8ac03b68/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("flow_id")
);

-- cells/3fdc7b8e8ac03b68/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_3fdc7b8e8ac03b68_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/420a3344ecc07204/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."pack_installs" (
  "owner_kind" TEXT,
  "owner_id" TEXT,
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("owner_kind", "owner_id", "pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/420a3344ecc07204/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/420a3344ecc07204/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "default_model" TEXT,
  "orchestration" TEXT,
  "delegation_policy" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "knowledge_profile" TEXT,
  "input_policy" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "usage_input_max" BIGINT,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/420a3344ecc07204/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/420a3344ecc07204/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "owner" TEXT,
  PRIMARY KEY ("flow_id")
);

-- cells/420a3344ecc07204/data/facet-work/work/work.sqlite
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_work"."leases" (
  "kind" TEXT,
  "key" TEXT,
  "holder" TEXT NOT NULL,
  "acquired_at" BIGINT NOT NULL,
  "renewed_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "generation" BIGINT NOT NULL,
  PRIMARY KEY ("kind", "key")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_work"."records" (
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "task_id" TEXT,
  "at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("seq")
);
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_work"."tasks" (
  "id" TEXT,
  "space" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/420a3344ecc07204/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_420a3344ecc07204_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/582c630c244bf00a/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."pack_installs" (
  "owner_kind" TEXT,
  "owner_id" TEXT,
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("owner_kind", "owner_id", "pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/582c630c244bf00a/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/582c630c244bf00a/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "ref" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/582c630c244bf00a/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/582c630c244bf00a/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("flow_id")
);

-- cells/582c630c244bf00a/data/facet-work/work/work.sqlite
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_work"."leases" (
  "kind" TEXT,
  "key" TEXT,
  "holder" TEXT NOT NULL,
  "acquired_at" BIGINT NOT NULL,
  "renewed_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "generation" BIGINT NOT NULL,
  PRIMARY KEY ("kind", "key")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_work"."records" (
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "task_id" TEXT,
  "at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("seq")
);
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_work"."tasks" (
  "id" TEXT,
  "space" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/582c630c244bf00a/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_582c630c244bf00a_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  "forked_from" TEXT,
  "forked_from_session" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."custody_drills" (
  "id" BIGINT,
  "backup_id" TEXT,
  "at" BIGINT NOT NULL,
  "ok" BIGINT NOT NULL,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "files" BIGINT NOT NULL,
  "detail" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."pack_installs" (
  "owner_kind" TEXT,
  "owner_id" TEXT,
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("owner_kind", "owner_id", "pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/data/blueprints.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_blueprints"."blueprints" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "one_line" TEXT NOT NULL,
  "out_of_scope" TEXT NOT NULL,
  "content_json" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "diff_summary" TEXT,
  "cast_pack_id" TEXT,
  "cast_pack_version" BIGINT,
  "trial_report_json" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "default_model" TEXT,
  "orchestration" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "delegation_policy" TEXT,
  "knowledge_profile" TEXT,
  "input_policy" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "usage_input_max" BIGINT,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/6db2b1b4b490223b/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "owner" TEXT,
  PRIMARY KEY ("flow_id")
);

-- cells/6db2b1b4b490223b/data/facet-work/work/work.sqlite
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_work"."leases" (
  "kind" TEXT,
  "key" TEXT,
  "holder" TEXT NOT NULL,
  "acquired_at" BIGINT NOT NULL,
  "renewed_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "generation" BIGINT NOT NULL,
  PRIMARY KEY ("kind", "key")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_work"."records" (
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "task_id" TEXT,
  "at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("seq")
);
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_work"."tasks" (
  "id" TEXT,
  "space" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/6db2b1b4b490223b/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_6db2b1b4b490223b_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/a2dd97af5c0b575e/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."cron_overrides" (
  "job_id" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("job_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."custody_backup_settings" (
  "id" BIGINT,
  "enabled" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."custody_backups" (
  "id" TEXT,
  "started_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  "status" TEXT NOT NULL,
  "object_key" TEXT,
  "bytes" BIGINT,
  "digest" TEXT,
  "entries" BIGINT,
  "error" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."data_policies" (
  "kind" TEXT,
  "window_days" BIGINT NOT NULL,
  "keep_last" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("kind")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."retention_audit" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "actor" TEXT,
  "kind" TEXT NOT NULL,
  "scope" TEXT,
  "sessions" BIGINT NOT NULL,
  "messages" BIGINT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "note" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."subagent_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "parent_session_id" TEXT,
  "parent_turn_id" TEXT,
  "child_session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "model" TEXT,
  "attribution_source" TEXT NOT NULL,
  "prompt_tokens" BIGINT NOT NULL,
  "completion_tokens" BIGINT NOT NULL,
  "total_tokens" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- cells/a2dd97af5c0b575e/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("id")
);

-- cells/a2dd97af5c0b575e/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "source_ref" TEXT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "ref" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  "artifact_refs" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/a2dd97af5c0b575e/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/a2dd97af5c0b575e/data/data/task-flows.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_taskflows"."flow_card_comments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_taskflows"."task_card_deps" (
  "task_id" TEXT,
  "blocked_by" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id", "blocked_by")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_taskflows"."task_costs" (
  "task_id" TEXT,
  "usd" DOUBLE PRECISION,
  "value_usd" DOUBLE PRECISION,
  "basis" TEXT NOT NULL,
  "source" TEXT,
  "window_start" BIGINT,
  "window_end" BIGINT,
  "reason" TEXT,
  "input_tokens" BIGINT,
  "output_tokens" BIGINT,
  "cache_read_tokens" BIGINT,
  "cache_write_tokens" BIGINT,
  "tokens_total" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("task_id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_taskflows"."task_flow_reassignments" (
  "id" BIGINT,
  "task_id" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  "from_flow" TEXT,
  "from_station" TEXT,
  "to_flow" TEXT,
  "to_station" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_taskflows"."task_flows" (
  "flow_id" TEXT,
  "name" TEXT NOT NULL,
  "stations" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("flow_id")
);

-- cells/a2dd97af5c0b575e/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_a2dd97af5c0b575e_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/broadcasts.db
CREATE TABLE IF NOT EXISTS "main"."broadcast_receipts" (
  "broadcast_id" TEXT,
  "cell_id" TEXT,
  "ok_count" BIGINT NOT NULL,
  "fail_count" BIGINT NOT NULL,
  "reported_at" TEXT NOT NULL,
  PRIMARY KEY ("broadcast_id", "cell_id")
);
CREATE TABLE IF NOT EXISTS "main"."broadcast_seq" (
  "id" BIGINT,
  "last" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."broadcasts" (
  "id" TEXT,
  "seq" BIGINT NOT NULL,
  "actor" TEXT NOT NULL,
  "audience_json" TEXT NOT NULL,
  "recipients_json" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "hit_count" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "fail_count" BIGINT NOT NULL,
  "wake" TEXT NOT NULL,
  "wake_count" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/cells-registry.db
CREATE TABLE IF NOT EXISTS "main"."bot_index" (
  "key" TEXT,
  "kind" TEXT NOT NULL,
  "cell_id" TEXT NOT NULL,
  "owner_email" TEXT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "main"."cell_registry" (
  "cell_id" TEXT,
  "schema_version" BIGINT NOT NULL,
  "owner_email" TEXT,
  "state" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "workload_json" TEXT NOT NULL,
  "last_user_traffic_at" BIGINT,
  "last_duty_run_at" BIGINT,
  "last_bound_at" BIGINT,
  "destroy_reason" TEXT,
  "destroy_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "last_gate_refusal_json" TEXT,
  "last_footprint_bytes" BIGINT,
  "crash_count" BIGINT,
  "last_crash_json" TEXT,
  "bind_failure_count" BIGINT,
  "last_bind_failure_json" TEXT,
  "last_footprint_at" BIGINT,
  PRIMARY KEY ("cell_id")
);
CREATE TABLE IF NOT EXISTS "main"."cell_uid" (
  "cell_id" TEXT,
  "uid" BIGINT NOT NULL,
  PRIMARY KEY ("cell_id")
);
CREATE TABLE IF NOT EXISTS "main"."env_snapshot_events" (
  "id" BIGINT,
  "env_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT,
  "sha" TEXT,
  "target" TEXT,
  "result" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/d817e7abb301f774/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/d817e7abb301f774/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/d817e7abb301f774/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/d817e7abb301f774/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/d817e7abb301f774/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_d817e7abb301f774_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/de2c2b9077615859/data/data/app.db
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- cells/de2c2b9077615859/data/data/clusters.db
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_clusters"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/de2c2b9077615859/data/data/fleets.db
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."budget_exhausted_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "job_id" TEXT,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."budget_warning_log" (
  "id" BIGINT,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "ratio" DOUBLE PRECISION,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "delegation_policy" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "input_policy" TEXT,
  "orchestration" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "knowledge_profile" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_input_max" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."model_budget" (
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "limit_tokens" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."model_budget_scope" (
  "owner" TEXT NOT NULL,
  "fleet" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "used" BIGINT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_fleets"."turn_claims" (
  "turn_ref" TEXT,
  "driver" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "turn_id" TEXT NOT NULL,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "session_id" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "started_at" BIGINT NOT NULL,
  "heartbeat_at" BIGINT,
  "lease_expires_at" BIGINT,
  "closed_at" BIGINT,
  "close_reason" TEXT,
  "cancelled_by" TEXT,
  "runtime_fingerprint" TEXT,
  "runtime_fingerprint_parts" TEXT,
  "bench_run_id" TEXT,
  PRIMARY KEY ("turn_ref")
);

-- cells/de2c2b9077615859/data/data/packs.db
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/de2c2b9077615859/data/trace.db
CREATE TABLE IF NOT EXISTS "cell_de2c2b9077615859_trace"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/packs.db
CREATE TABLE IF NOT EXISTS "main_cells_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."pack_verification_runs" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT,
  "kind" TEXT NOT NULL,
  "passed" BIGINT NOT NULL,
  "total" BIGINT,
  "source" TEXT NOT NULL,
  "evidence_ref" TEXT,
  "ran_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  "sub2api_email" TEXT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_cells_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- cells/share-tokens.db
CREATE TABLE IF NOT EXISTS "main"."shares" (
  "token" TEXT,
  "email" TEXT NOT NULL,
  "groups" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT,
  "revoked" BIGINT NOT NULL,
  PRIMARY KEY ("token")
);

-- cells/zhiyu.db
CREATE TABLE IF NOT EXISTS "main"."zy_deeplinks" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL,
  "used_at" BIGINT,
  "used_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_fleet_subs" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "watermark" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_meeting_participants" (
  "meeting_id" TEXT,
  "member_id" TEXT NOT NULL,
  "member_ref" TEXT,
  "capture_id" TEXT,
  "state" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "finished_at" BIGINT,
  PRIMARY KEY ("meeting_id", "member_ref")
);
CREATE TABLE IF NOT EXISTS "main"."zy_meetings" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "livekit_room" TEXT,
  "recording" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_meta" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "main"."zy_notifications" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "room_id" TEXT,
  "payload" TEXT NOT NULL,
  "read_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_owner_policies" (
  "email" TEXT,
  "policies" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."zy_room_attachments" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "row_seq" BIGINT NOT NULL,
  "owner_member_id" TEXT,
  "source_kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "extract_chars" BIGINT NOT NULL,
  "extracted_text" TEXT,
  "error" TEXT,
  "location" TEXT NOT NULL,
  "purged_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_room_decision_promotions" (
  "room_id" TEXT,
  "seq" BIGINT,
  "decision_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "main"."zy_room_invites" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_room_members" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "on_behalf_of" TEXT,
  "display" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "history_grant" TEXT NOT NULL,
  "presence" TEXT NOT NULL,
  "invited_by" TEXT NOT NULL,
  "joined_at" BIGINT NOT NULL,
  "left_at" BIGINT,
  "state" TEXT NOT NULL,
  "voice" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_room_messages" (
  "room_id" TEXT,
  "seq" BIGINT,
  "kind" TEXT NOT NULL,
  "sender_member_id" TEXT,
  "from_agent" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" TEXT,
  "provenance" TEXT,
  "reply_to_seq" BIGINT,
  "created_at" BIGINT NOT NULL,
  "client_msg_id" TEXT,
  PRIMARY KEY ("room_id", "seq")
);
CREATE TABLE IF NOT EXISTS "main"."zy_rooms" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reply_cap" BIGINT,
  "idle_minutes" BIGINT NOT NULL,
  "source_session" TEXT,
  "daily_budget_turns" BIGINT,
  "day_stamp" TEXT,
  "day_turns" BIGINT NOT NULL,
  "last_activity_at" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "proactive_greeting" BIGINT NOT NULL,
  "billing_mode" TEXT NOT NULL,
  "account_id" TEXT,
  "session_scope" TEXT,
  "context_window" BIGINT,
  "fleet_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_seat_reads" (
  "room_id" TEXT,
  "member_id" TEXT,
  "last_seq" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("room_id", "member_id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_team_accounts" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "fleet_name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "idle_minutes" BIGINT,
  "reply_cap" BIGINT,
  "created_at" BIGINT NOT NULL,
  "revoked_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."zy_widget_nonces" (
  "nonce" TEXT,
  "token_id" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("nonce")
);
CREATE TABLE IF NOT EXISTS "main"."zy_widget_tokens" (
  "id" TEXT,
  "room_id" TEXT NOT NULL,
  "sec_hash" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "allowlist" TEXT NOT NULL,
  "site_secret_hash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "revoked_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "account_id" TEXT,
  PRIMARY KEY ("id")
);

-- data/app.db
CREATE TABLE IF NOT EXISTS "main"."action_audit" (
  "id" BIGINT,
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "executor_info" TEXT,
  "duration_ms" BIGINT,
  "error_text" TEXT,
  "result_summary" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "mandate_ref" TEXT,
  "mandate_domain" TEXT,
  "mandate_mode" TEXT,
  "disclose_level" TEXT,
  "reversible_until" BIGINT,
  "content_digest" TEXT,
  "revoked_at" TEXT,
  "principal" TEXT,
  "audience" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."action_proposals" (
  "proposal_id" TEXT,
  "line" TEXT NOT NULL,
  "action_id" TEXT NOT NULL,
  "args_digest" TEXT NOT NULL,
  "args_json" TEXT,
  "risk" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "impact_text" TEXT NOT NULL,
  "proposer_session" TEXT,
  "proposer_email" TEXT,
  "approver_email" TEXT,
  "approved_at" TEXT,
  "expired_at" TEXT,
  "state" TEXT NOT NULL,
  "result_summary" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("proposal_id")
);
CREATE TABLE IF NOT EXISTS "main"."bench_stores" (
  "id" TEXT,
  "home" TEXT NOT NULL,
  "adapter_system" TEXT,
  "base_url" TEXT NOT NULL,
  "token_env_ref" TEXT NOT NULL,
  "conformance_status" TEXT,
  "created_by" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."bot_channels" (
  "name" TEXT,
  "bot_id" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  PRIMARY KEY ("name")
);
CREATE TABLE IF NOT EXISTS "main"."bot_chats" (
  "bot_id" TEXT,
  "chat_key" TEXT,
  "sender_name" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("bot_id", "chat_key")
);
CREATE TABLE IF NOT EXISTS "main"."bot_event_dedupe" (
  "binding_id" TEXT,
  "platform_message_id" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("binding_id", "platform_message_id")
);
CREATE TABLE IF NOT EXISTS "main"."bot_relay_log" (
  "ts" TEXT NOT NULL,
  "channel" TEXT,
  "bot_id" TEXT,
  "text_chars" BIGINT,
  "outcome" TEXT NOT NULL,
  "error" TEXT,
  "owner_email" TEXT,
  "initiator" TEXT
);
CREATE TABLE IF NOT EXISTS "main"."bot_reply_windows" (
  "chat_key" TEXT,
  "url" TEXT NOT NULL,
  "noted_at" BIGINT NOT NULL,
  PRIMARY KEY ("chat_key")
);
CREATE TABLE IF NOT EXISTS "main"."bots" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "secret" TEXT NOT NULL,
  "credentials" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "owner_email" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "zhi_room_id" TEXT,
  "zhi_bridge_cursor" BIGINT NOT NULL,
  "persona" TEXT,
  "allow_tools" BIGINT NOT NULL,
  "allowed_senders" TEXT,
  "zhi_account_id" TEXT,
  "zhi_outbound_bot_id" TEXT,
  "transport" TEXT,
  "fd_bot_binding_id" TEXT,
  "fd_bot_callback_url" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."channel_identity" (
  "platform" TEXT,
  "chat_key" TEXT,
  "room_id" TEXT,
  "conversation_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "unbound_at" BIGINT,
  PRIMARY KEY ("platform", "chat_key")
);
CREATE TABLE IF NOT EXISTS "main"."chart_bindings" (
  "id" TEXT,
  "lineage_key" TEXT NOT NULL,
  "server" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" TEXT NOT NULL,
  "map" TEXT NOT NULL,
  "concept" TEXT,
  "frequency" TEXT NOT NULL,
  "unit" TEXT,
  "refresh_rule" TEXT,
  "origin" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "stale_reason" TEXT,
  "stale_since" TEXT,
  "last_ok_at" TEXT,
  "consecutive_failures" BIGINT NOT NULL,
  "backoff_until" TEXT,
  "gate_fingerprint" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."chart_point_revisions" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "kind" TEXT NOT NULL,
  "observed_at" TEXT,
  PRIMARY KEY ("binding_id", "series", "period", "observed_at")
);
CREATE TABLE IF NOT EXISTS "main"."chart_refreshes" (
  "id" TEXT,
  "binding_id" TEXT NOT NULL,
  "fetched_at" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "added" BIGINT NOT NULL,
  "revised" BIGINT NOT NULL,
  "resourced" BIGINT NOT NULL,
  "unchanged" BIGINT NOT NULL,
  "missing" BIGINT NOT NULL,
  "anomalies" BIGINT NOT NULL,
  "anomalies_detail" TEXT,
  "gate" TEXT,
  "error" TEXT,
  "duration_ms" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."chart_series_points" (
  "binding_id" TEXT,
  "series" TEXT,
  "period" TEXT,
  "value" DOUBLE PRECISION,
  "source" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "revision_count" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("binding_id", "series", "period")
);
CREATE TABLE IF NOT EXISTS "main"."chat_messages" (
  "id" BIGINT,
  "session_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "blocks" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."chat_sessions" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "path" TEXT,
  "agent_preset" TEXT,
  "workspace" TEXT,
  "owner" TEXT,
  "project_id" TEXT,
  "pinned_at" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."collection_documents" (
  "collection_id" TEXT,
  "document_id" TEXT,
  "added_at" TEXT NOT NULL,
  PRIMARY KEY ("collection_id", "document_id")
);
CREATE TABLE IF NOT EXISTS "main"."collections" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "created_at" TEXT NOT NULL,
  "project_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."connector_binding_ledger" (
  "email" TEXT,
  "pack_id" TEXT,
  "pack_version" TEXT,
  "binding_key" TEXT,
  "provider" TEXT NOT NULL,
  "operations" TEXT NOT NULL,
  "connection_id" TEXT,
  "status" TEXT NOT NULL,
  "optional" BIGINT NOT NULL,
  "granted_at" TEXT,
  "updated_at" TEXT NOT NULL,
  "role" TEXT,
  PRIMARY KEY ("email", "pack_id", "binding_key")
);
CREATE TABLE IF NOT EXISTS "main"."connector_role_mappings" (
  "email" TEXT,
  "role" TEXT,
  "provider" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "role")
);
CREATE TABLE IF NOT EXISTS "main"."conversation_threads" (
  "surface" TEXT,
  "thread_key" TEXT,
  "owner_kind" TEXT NOT NULL,
  "owner_ref" TEXT,
  "window_json" TEXT,
  "history_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("surface", "thread_key")
);
CREATE TABLE IF NOT EXISTS "main"."custom_skills" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "content" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "origin_pack_id" TEXT,
  "origin_pack_version" BIGINT,
  "files" TEXT,
  "frontmatter" TEXT,
  "origin_meta" TEXT,
  "evolution_lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."doc_index" (
  "doc_id" TEXT,
  "index_data" TEXT NOT NULL,
  "index_version" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id")
);
CREATE TABLE IF NOT EXISTS "main"."document_chunk_vectors" (
  "doc_id" TEXT,
  "loc" BIGINT,
  "model" TEXT NOT NULL,
  "dim" BIGINT NOT NULL,
  "vector" BYTEA NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("doc_id", "loc")
);
CREATE TABLE IF NOT EXISTS "main"."documents" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "added_at" TEXT NOT NULL,
  "error" TEXT,
  "source_text" TEXT,
  "owner" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."extension_configs" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "config_json" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "locked" BIGINT NOT NULL,
  "permissions" TEXT,
  "required_groups" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."input_requests" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "session_id" TEXT,
  "fleet_id" TEXT,
  "member_id" TEXT,
  "turn_id" TEXT,
  "card" TEXT NOT NULL,
  "policy" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "answer" TEXT,
  "answered_by" TEXT,
  "answered_at" BIGINT,
  "expires_at" BIGINT NOT NULL,
  "escalated_decision_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."installed_packs" (
  "pack_id" TEXT,
  "name" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "manifest" TEXT NOT NULL,
  "report" TEXT NOT NULL,
  "installed_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("pack_id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_attestations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "computation" TEXT,
  "digest" TEXT,
  "verdict" TEXT NOT NULL,
  "reason" TEXT,
  "computed_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_citations" (
  "id" BIGINT,
  "concept_id" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "via" TEXT NOT NULL,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_digests" (
  "id" BIGINT,
  "ran_at" TEXT NOT NULL,
  "ok" BIGINT NOT NULL,
  "delivered" BIGINT NOT NULL,
  "summary_json" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_feeds" (
  "id" TEXT,
  "owner_scope" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "slice_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "disabled_at" TEXT,
  "expires_at" TEXT,
  "last_used_at" TEXT,
  "read_count" BIGINT NOT NULL,
  "slice_hash" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_links" (
  "from_id" TEXT,
  "to_id" TEXT,
  "resolved" BIGINT NOT NULL,
  PRIMARY KEY ("from_id", "to_id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_pages" (
  "id" TEXT,
  "rel" TEXT NOT NULL,
  "type" TEXT,
  "title" TEXT,
  "description" TEXT,
  "status" TEXT NOT NULL,
  "trust" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "generated_by" TEXT,
  "generated_at" TEXT,
  "verified_by" TEXT,
  "verified_at" TEXT,
  "superseded_by" TEXT,
  "body" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_search_events" (
  "id" BIGINT,
  "query" TEXT NOT NULL,
  "concept_hits" BIGINT NOT NULL,
  "at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."knowledge_vectors" (
  "id" TEXT,
  "loc" BIGINT,
  "vector" BYTEA NOT NULL,
  "model" TEXT,
  "dim" BIGINT,
  PRIMARY KEY ("id", "loc")
);
CREATE TABLE IF NOT EXISTS "main"."local_fleet_deployments" (
  "agent_path" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "enabled" BIGINT NOT NULL,
  "config_overrides" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  PRIMARY KEY ("agent_path")
);
CREATE TABLE IF NOT EXISTS "main"."marketing_events" (
  "id" BIGINT,
  "name" TEXT NOT NULL,
  "path" TEXT,
  "source" TEXT,
  "at_ms" BIGINT NOT NULL,
  "created_at" TEXT,
  "order_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."notifications" (
  "id" TEXT,
  "broadcast_id" TEXT,
  "recipient_kind" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "ref_json" TEXT,
  "action_json" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "acted_at" TEXT,
  "acted_by" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."outbound_ledger" (
  "id" TEXT,
  "channel" TEXT NOT NULL,
  "principal" TEXT,
  "audience" TEXT,
  "disclose_level" TEXT,
  "mandate_ref" TEXT,
  "precedent_refs" TEXT,
  "content_digest" TEXT NOT NULL,
  "reversible_until" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."pack_drafts" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "entries" TEXT NOT NULL,
  "published_pack_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."pack_install_check_attempts" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "mode" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."pack_install_checks" (
  "id" BIGINT,
  "at" BIGINT NOT NULL,
  "pack_id" TEXT,
  "version" BIGINT,
  "mode" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "missing_json" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."pack_usage_events" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "user_email" TEXT,
  "session_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" BIGINT NOT NULL,
  "room_id" TEXT,
  "conversation_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."persona_candidates" (
  "id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_ref" TEXT NOT NULL,
  "agent_id" TEXT,
  "current_persona" TEXT,
  "amended_persona" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."projects" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "backing_path" TEXT NOT NULL,
  "owner" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."resources" (
  "id" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "session_id" TEXT,
  "session_title" TEXT,
  "message_id" BIGINT,
  "payload" TEXT,
  "file_path" TEXT,
  "file_size" BIGINT,
  "file_mime" TEXT,
  "content_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "last_seen_at" TEXT,
  "seeded" BIGINT NOT NULL,
  "binding_refs" TEXT,
  "binding_candidates" TEXT,
  "tier" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "memory_ref_path" TEXT,
  "tags_origin" TEXT NOT NULL,
  "tier_origin" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."schema_migrations" (
  "version" BIGINT,
  "applied_at" TEXT NOT NULL,
  PRIMARY KEY ("version")
);
CREATE TABLE IF NOT EXISTS "main"."server_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "field")
);
CREATE TABLE IF NOT EXISTS "main"."skill_candidates" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "supersedes" TEXT,
  "status" TEXT NOT NULL,
  "eval_report" TEXT,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "source_doc_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."surface_candidates" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "surface_id" TEXT NOT NULL,
  "surface_spec" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "proposed_by" TEXT,
  "created_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "lineage" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."thread_bridges" (
  "chatwoot_account" TEXT,
  "conversation_id" TEXT,
  "platform" TEXT NOT NULL,
  "chat_key" TEXT NOT NULL,
  "bot_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("chatwoot_account", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "main"."thread_messages" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."thread_ownership_events" (
  "id" BIGINT,
  "surface" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  "from_kind" TEXT,
  "to_kind" TEXT NOT NULL,
  "to_ref" TEXT,
  "actor" TEXT,
  "reason" TEXT,
  "at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."tool_credential_overrides" (
  "email" TEXT,
  "server_name" TEXT,
  "tool_name" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "server_name", "tool_name", "field")
);
CREATE TABLE IF NOT EXISTS "main"."trace_events" (
  "id" BIGINT,
  "turn_id" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "ts" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "event_type" TEXT,
  "payload" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."user_chatwoot_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "login_email" TEXT,
  "login_password" TEXT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "chatwoot_user_id" BIGINT,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_ciyuan_account" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "key_id" BIGINT,
  "key_name" TEXT,
  "group_id" BIGINT,
  "ciyuan_email_masked" TEXT,
  "minted_at" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_connector_credentials" (
  "email" TEXT,
  "kind" TEXT,
  "slot" TEXT,
  "token" TEXT NOT NULL,
  "pat_id" TEXT,
  "purpose" TEXT,
  "source_account" TEXT,
  "stale" BIGINT NOT NULL,
  "active" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "kind", "slot")
);
CREATE TABLE IF NOT EXISTS "main"."user_credentials" (
  "email" TEXT,
  "scope" TEXT,
  "field" TEXT,
  "value_encrypted" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "scope", "field")
);
CREATE TABLE IF NOT EXISTS "main"."user_facet_market_devices" (
  "email" TEXT,
  "device_id" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "private_key" TEXT NOT NULL,
  "facet_email" TEXT,
  "stale" BIGINT NOT NULL,
  "token" TEXT,
  "token_exp" BIGINT,
  "paired_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_line_credentials" (
  "email" TEXT,
  "line" TEXT,
  "token" TEXT NOT NULL,
  "token_exp" BIGINT,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "refresh_token" TEXT,
  PRIMARY KEY ("email", "line")
);
CREATE TABLE IF NOT EXISTS "main"."user_mcp_bindings" (
  "email" TEXT,
  "name" TEXT,
  "enabled" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email", "name")
);
CREATE TABLE IF NOT EXISTS "main"."user_model_bindings" (
  "email" TEXT,
  "provider_id" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_paper_trading_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "stale" BIGINT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_preferences" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "main"."user_presets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "persona" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "mcp_servers" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "icon" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "examples" TEXT,
  "mcp_tools" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main"."user_registry_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "expires_at" TEXT,
  "stale" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main"."user_search_credentials" (
  "email" TEXT,
  "token" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("email")
);

-- data/blueprints.db
CREATE TABLE IF NOT EXISTS "main"."blueprints" (
  "id" TEXT,
  "owner_email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "one_line" TEXT NOT NULL,
  "out_of_scope" TEXT NOT NULL,
  "content_json" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "diff_summary" TEXT,
  "cast_pack_id" TEXT,
  "cast_pack_version" BIGINT,
  "trial_report_json" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);

-- data/clusters.db
CREATE TABLE IF NOT EXISTS "main"."dynamic_clusters" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "tags" TEXT,
  "agents" TEXT NOT NULL,
  "activate_all" BIGINT NOT NULL,
  "bind_to_session" BIGINT NOT NULL,
  "session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  "last_used_at" BIGINT NOT NULL,
  "total_executions" BIGINT NOT NULL,
  "total_tokens_used" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- data/fleets.db
CREATE TABLE IF NOT EXISTS "fleets"."cell_settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("key")
);
CREATE TABLE IF NOT EXISTS "fleets"."competence_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "page_ref" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "disputed_by" TEXT,
  "dispute_basis" TEXT,
  "evidence" TEXT NOT NULL,
  "accepted_by" TEXT,
  "accepted_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."decision_escalations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "decision_id" TEXT NOT NULL,
  "merged" BIGINT NOT NULL,
  "source_session_id" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."decision_items" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "options" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "suggested_deadline" TEXT,
  "recommendation" TEXT,
  "state" TEXT NOT NULL,
  "resolution" TEXT,
  "source_session_id" TEXT,
  "submitted_at" BIGINT NOT NULL,
  "resolved_at" BIGINT,
  "delivered_at" BIGINT,
  "delivered_session_id" TEXT,
  "item_type" TEXT,
  "detail" TEXT,
  "route" TEXT NOT NULL,
  "resolved_by" TEXT,
  "resolved_by_model" TEXT,
  "ruling_evidence" TEXT,
  "executed_at" BIGINT,
  "executed_session_id" TEXT,
  "category" TEXT,
  "topic_key" TEXT,
  "escalations" BIGINT NOT NULL,
  "last_escalated_at" BIGINT,
  "domain" TEXT,
  "precedent_grade" TEXT,
  "auditor_verdict" TEXT,
  "auditor_note" TEXT,
  "revocable_until" BIGINT,
  "revoked_at" BIGINT,
  "run_id" TEXT,
  "turn_id" TEXT,
  "source_ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fitness_runs" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT,
  "mode" TEXT NOT NULL,
  "window_start" BIGINT NOT NULL,
  "window_end" BIGINT NOT NULL,
  "budget" TEXT,
  "criteria" TEXT NOT NULL,
  "arms" TEXT NOT NULL,
  "readings" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "missing" TEXT NOT NULL,
  "verdict" TEXT,
  "judged_by" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_credentials" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_digest_subscriptions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "last_run_at" BIGINT,
  "last_sent_at" BIGINT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_iterations" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "decision_id" TEXT,
  "state" TEXT NOT NULL,
  "axis" TEXT,
  "note" TEXT NOT NULL,
  "notes" TEXT,
  "published_version" BIGINT,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_members" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "parent_id" TEXT,
  "target_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "kpi_slots" TEXT NOT NULL,
  "cadence" TEXT,
  "sort_key" BIGINT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "model" TEXT,
  "fallback_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "carrier" TEXT,
  "pack_id" TEXT,
  "input_policy" TEXT,
  "voice" TEXT,
  "concurrency" BIGINT,
  "workbench" TEXT,
  "bound_task_id" TEXT,
  "harness" TEXT,
  "ref" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_row_audit" (
  "id" BIGINT,
  "ts" BIGINT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "changed_columns" TEXT NOT NULL,
  "orchestration_old" TEXT,
  "orchestration_new" TEXT,
  "actor" TEXT,
  "via" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleet_runs" (
  "run_id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "root_source" TEXT NOT NULL,
  "root_member_id" TEXT NOT NULL,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT,
  "status" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "stopped_at" BIGINT,
  "stop_reason" TEXT,
  PRIMARY KEY ("run_id")
);
CREATE TABLE IF NOT EXISTS "fleets"."fleets" (
  "id" TEXT,
  "name" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "decision_policy" TEXT,
  "source_template" TEXT,
  "default_model" TEXT,
  "effort" TEXT,
  "context_budget" BIGINT,
  "orchestration" TEXT,
  "delegation_policy" TEXT,
  "knowledge_profile" TEXT,
  "input_policy" TEXT,
  "console_slug" TEXT,
  "console_published_at" BIGINT,
  "internal" BIGINT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."guidance_patches" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "base_version" BIGINT NOT NULL,
  "organ" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "author_kind" TEXT NOT NULL,
  "author_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "decided_by" TEXT,
  "decision_reason" TEXT,
  "created_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."member_reports" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "session_id" TEXT,
  "metrics" TEXT NOT NULL,
  "resources" TEXT NOT NULL,
  "blockers" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "run_id" TEXT,
  "turn_id" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."member_turn_daily" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "carrier" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "day" TEXT NOT NULL,
  "turns" BIGINT NOT NULL,
  "ok_count" BIGINT NOT NULL,
  "failed_count" BIGINT NOT NULL,
  "skipped_count" BIGINT NOT NULL,
  "usage_input" BIGINT NOT NULL,
  "usage_cached_input" BIGINT NOT NULL,
  "usage_cache_write" BIGINT NOT NULL,
  "usage_reasoning" BIGINT NOT NULL,
  "usage_output" BIGINT NOT NULL,
  "queue_wait_ms_sum" BIGINT NOT NULL,
  "queue_wait_ms_max" BIGINT,
  "ttft_ms_sum" BIGINT NOT NULL,
  "ttft_ms_max" BIGINT,
  "spin_up_ms_sum" BIGINT NOT NULL,
  "spin_up_ms_max" BIGINT,
  "cost_input_usd" DOUBLE PRECISION NOT NULL,
  "cost_output_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_write_usd" DOUBLE PRECISION NOT NULL,
  "cost_cache_read_usd" DOUBLE PRECISION NOT NULL,
  "pricing_at" BIGINT,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."member_turn_events" (
  "id" BIGINT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "error_kind" TEXT,
  "error" TEXT,
  "model" TEXT,
  "started_at" BIGINT NOT NULL,
  "ended_at" BIGINT NOT NULL,
  "session_id" TEXT,
  "turn_id" TEXT,
  "run_id" TEXT,
  "parent_turn_id" TEXT,
  "edge_kind" TEXT,
  "usage_input" BIGINT,
  "usage_output" BIGINT,
  "trace_turn_id" TEXT,
  "detail" TEXT,
  "preset_id" TEXT,
  "preset_source" TEXT,
  "provider" TEXT,
  "effort" TEXT,
  "carrier" TEXT,
  "carrier_instance" TEXT,
  "lane_id" TEXT,
  "depth" BIGINT,
  "wave" BIGINT,
  "usage_cached_input" BIGINT,
  "usage_cache_write" BIGINT,
  "usage_reasoning" BIGINT,
  "queue_wait_ms" BIGINT,
  "spin_up_ms" BIGINT,
  "ttft_ms" BIGINT,
  "pricing_at" BIGINT,
  "cost_input_usd" DOUBLE PRECISION,
  "cost_output_usd" DOUBLE PRECISION,
  "cost_cache_write_usd" DOUBLE PRECISION,
  "cost_cache_read_usd" DOUBLE PRECISION,
  "usage_input_max" BIGINT,
  "runtime_fingerprint" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."precedent_candidates" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "domain" TEXT,
  "rule_text" TEXT NOT NULL,
  "rule_key" TEXT NOT NULL,
  "source_decision_id" TEXT,
  "status" TEXT NOT NULL,
  "proposed_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "decided_by" TEXT,
  "reject_reason" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."role_objectives" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "window_kind" TEXT NOT NULL,
  "target_value" DOUBLE PRECISION,
  "unit" TEXT,
  "source_ref" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."role_states" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "genome_pack_id" TEXT,
  "genome_version" BIGINT,
  "genome_adopted_at" BIGINT,
  "organs" TEXT NOT NULL,
  "status" TEXT,
  "status_basis" TEXT,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."role_versions" (
  "id" TEXT,
  "fleet_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "source" TEXT NOT NULL,
  "organs" TEXT NOT NULL,
  "patch_id" TEXT,
  "actor" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."team_call_approvals" (
  "cell_id" TEXT,
  "handle" TEXT,
  "caller" TEXT,
  "status" TEXT NOT NULL,
  "requested_at" BIGINT NOT NULL,
  "decided_at" BIGINT,
  "decided_by" TEXT,
  "expires_at" BIGINT,
  PRIMARY KEY ("cell_id", "handle", "caller")
);
CREATE TABLE IF NOT EXISTS "fleets"."team_card_events" (
  "id" BIGINT,
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "fleets"."team_cards" (
  "cell_id" TEXT NOT NULL,
  "handle" TEXT NOT NULL,
  "fleet_id" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "callers" TEXT NOT NULL,
  "quota_calls_per_day" BIGINT NOT NULL,
  "quota_tokens_per_day" BIGINT NOT NULL,
  "quota_usd_per_day" BIGINT NOT NULL,
  "reception" TEXT,
  "published_by" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL
);

-- data/packs.db
CREATE TABLE IF NOT EXISTS "main_packs"."agent_runners" (
  "id" TEXT,
  "base_url" TEXT NOT NULL,
  "port_base" BIGINT NOT NULL,
  "port_span" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."billing_snapshots" (
  "id" BIGINT,
  "email" TEXT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "balance_usd" DOUBLE PRECISION NOT NULL,
  "sampled_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."deployment_keys" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "key_ref" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "deployer" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployer")
);
CREATE TABLE IF NOT EXISTS "main_packs"."deployment_secrets" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "name" TEXT,
  "secret_ref" TEXT NOT NULL,
  "secret_value" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "name")
);
CREATE TABLE IF NOT EXISTS "main_packs"."market_purchases" (
  "id" TEXT,
  "buyer_email" TEXT NOT NULL,
  "pack_id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_days" BIGINT,
  "price_usd" DOUBLE PRECISION NOT NULL,
  "share_rate" DOUBLE PRECISION NOT NULL,
  "vendor_slug" TEXT NOT NULL,
  "vendor_earned_usd" DOUBLE PRECISION NOT NULL,
  "platform_earned_usd" DOUBLE PRECISION NOT NULL,
  "charge_usd" DOUBLE PRECISION NOT NULL,
  "credit_usd" DOUBLE PRECISION NOT NULL,
  "credit_vendor_slug" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "ref_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "idem_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "settled_at" BIGINT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."matters" (
  "id" TEXT,
  "pack_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "deployer" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "visitor_hint" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "timeline" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  "scope_key" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."pack_deployments" (
  "pack_id" TEXT,
  "agent_id" TEXT,
  "version" BIGINT NOT NULL,
  "agent_path" TEXT NOT NULL,
  "skill_paths" TEXT NOT NULL,
  "deployed_by" TEXT,
  "deployed_at" BIGINT NOT NULL,
  PRIMARY KEY ("pack_id", "agent_id", "deployed_by")
);
CREATE TABLE IF NOT EXISTS "main_packs"."pack_host_settlements" (
  "usage_id" TEXT,
  "agent_path" TEXT NOT NULL,
  "minutes" BIGINT NOT NULL,
  "amount_usd" DOUBLE PRECISION NOT NULL,
  "deployer" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("usage_id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."pack_versions" (
  "pack_id" TEXT,
  "version" BIGINT,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "manifest" TEXT NOT NULL,
  "author_email" TEXT NOT NULL,
  "published_at" BIGINT NOT NULL,
  "vendor" TEXT,
  "price_usd" DOUBLE PRECISION,
  "price_kind" TEXT,
  "period_days" BIGINT,
  PRIMARY KEY ("pack_id", "version")
);
CREATE TABLE IF NOT EXISTS "main_packs"."packs" (
  "id" TEXT,
  "author_email" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "unlisted" BIGINT NOT NULL,
  "visibility" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "featured" BIGINT NOT NULL,
  "domains" TEXT,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."sub2api_accounts" (
  "email" TEXT,
  "user_id" BIGINT NOT NULL,
  "password" TEXT,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("email")
);
CREATE TABLE IF NOT EXISTS "main_packs"."subscriptions" (
  "pack_id" TEXT,
  "email" TEXT,
  "version" BIGINT NOT NULL,
  "subscribed_at" BIGINT NOT NULL,
  "unsubscribed_at" BIGINT,
  PRIMARY KEY ("pack_id", "email")
);
CREATE TABLE IF NOT EXISTS "main_packs"."vendor_audit" (
  "id" BIGINT,
  "vendor_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."vendor_members" (
  "vendor_id" TEXT,
  "email" TEXT,
  "role" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  PRIMARY KEY ("vendor_id", "email")
);
CREATE TABLE IF NOT EXISTS "main_packs"."vendor_onboarding" (
  "id" TEXT,
  "vendor_id" TEXT NOT NULL,
  "server_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "material" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "axis" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "main_packs"."vendor_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "contact" TEXT NOT NULL,
  "quota_tier" TEXT NOT NULL,
  "payout_ref" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" BIGINT NOT NULL,
  "updated_at" BIGINT NOT NULL,
  PRIMARY KEY ("id")
);
