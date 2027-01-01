// ── Zhiyu room persistence (add-zhiyu-room) ──────────────────────────────────
//
// The room kernel's PostgreSQL schema on the shared 5432 instance (role +
// database + schema logical isolation; no runtime SQLite fallback). Three
// tables — rooms, members (+invites), messages — hold the whole shared state
// of a room; the
// 1:1 cell chat stack is untouched by design (D-A). Messages carry a sender
// member reference, which is the core difference from the single-owner
// chat_messages model.

import crypto from "node:crypto";
import { openZhiyuDatabase } from "../../lib/zhiyu-pg-store.js";

const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString("hex")}`;
// Timestamp columns are BIGINT epoch milliseconds. Callers may pass a number,
// a numeric string, or an ISO date string (the old SQLite store accepted all
// three as TEXT); normalize at the write boundary so PostgreSQL never sees an
// ISO literal in a bigint column.
const toEpochMs = (value, fallback = Date.now()) => {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : fallback;
};
// pg-sync surfaces PostgreSQL unique violations as messages (no SQLSTATE);
// SQLite carries SQLITE_CONSTRAINT* codes. Treat both as "duplicate" so
// idempotent create paths behave identically on the only backend we run.
const isUniqueViolation = (err) => {
  const code = String(err?.code || "");
  return (
    code.startsWith("SQLITE_CONSTRAINT") ||
    code === "23505" ||
    /duplicate key|unique constraint/i.test(String(err?.message || ""))
  );
};

export function createZhiyuStore({ file, backend = null, schema = null, env = process.env, pgUrl = null } = {}) {
  // PostgreSQL only: runtime uses ZHIYU_DATABASE_URL / ZHIYU_PG_URI; test
  // processes are isolated into throwaway schemas on zhiyu_test by
  // lib/zhiyu-pg-store.js (see that file for resolution and cleanup).
  const opened = openZhiyuDatabase({ file, backend, schema, env, pgUrl });
  const db = opened.db;

  // Rooms. reply_cap NULL means "deployment default applies" (the two-level
  // cap config); idle_minutes drives the idle auto-close; source_session
  // records hatch provenance without coupling back to the cell session.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_rooms (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    owner_email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    reply_cap INTEGER,
    idle_minutes INTEGER NOT NULL DEFAULT 15,
    source_session TEXT,
    daily_budget_turns INTEGER,
    day_stamp TEXT,
    day_turns INTEGER NOT NULL DEFAULT 0,
    proactive_greeting INTEGER NOT NULL DEFAULT 0,
    billing_mode TEXT NOT NULL DEFAULT 'billed',
    last_activity_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    ended_at INTEGER
  )`);
  // Pre-existing files lack the column (added 2026-10-27, polish batch 3).
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'proactive_greeting'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN proactive_greeting INTEGER NOT NULL DEFAULT 0`);
  }
  // Showcase rooms (declare-zhiyu-keyless-showcase-rooms): rooms that run on
  // free quota on purpose. 'billed' = keys required (default, unchanged);
  // 'showcase' = a keyless seat may answer and its turn is recorded as an
  // EXPECTED unbilled row instead of a configuration gap.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'billing_mode'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'billed'`);
  }
  // Session scope (zhiyu-room-session-scope): does one seat keep ONE memory for
  // the whole room, or one per speaker?
  //   NULL / 'shared'  — everyone's words accumulate in one context (the
  //                      pre-change behaviour, byte for byte).
  //   'per-sender'     — each speaker gets its own context; the room's message
  //                      stream stays shared (this is NOT a private chat, it is
  //                      a memory boundary).
  // Why it matters: the room opens per CHAT while seats are keyed per PERSON, so
  // without this a customer's words land in the same memory as the next
  // customer's — measured shape on 2026-11-19: `room:<id>:<seat>` had no
  // speaker dimension at all.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'session_scope'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN session_scope TEXT`);
  }
  // Context window (zhiyu-room-session-scope D4): how many history rows a turn
  // sees. NULL = inherit the deployment default. It was a hardcoded 40.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'context_window'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN context_window INTEGER`);
  }
  // Team-account provenance (add-zhiyu-team-account): rooms a team account
  // opened remember which account, so a returning visitor can be sent back to
  // the room they were already in, and an owner can see what their account has
  // spawned. NULL = every room created before accounts existed (unchanged).
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'account_id'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN account_id TEXT`);
  }
  // Room→team binding (bridge-room-conclusions-to-team-decisions): a room MAY
  // declare the fleet it serves. NULL = unbound (every pre-change room): it has
  // no write path to any team and offers no promotion action.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'fleet_id'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN fleet_id TEXT`);
  }
  // Topic/issue centers (zhiyu-topics): a long-lived public room. `room_kind`
  // stays 'chat' for every pre-existing room; only topics carry status/tags/refs.
  // Messages, members, identity links and attachments stay on the SAME tables —
  // a topic is a room with a durable purpose, not a second messaging system.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'room_kind'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN room_kind TEXT NOT NULL DEFAULT 'chat'`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'topic_status'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN topic_status TEXT`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'topic_tags'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN topic_tags TEXT`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = 'topic_refs'`).get()) {
    db.exec(`ALTER TABLE zy_rooms ADD COLUMN topic_refs TEXT`);
  }

  // Reverse trace of the room→decision bridge: which conclusions this room has
  // already promoted, and to which decision item. One row per (room, seq) —
  // repeated promotion overwrites the id, never duplicates the ledger.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_room_decision_promotions (
    room_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    decision_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, seq)
  )`);

  // Members: the authorization carrier (D-D). kind user|facade|agent; ref is
  // the email (user), deployment ref pack:agent:deployer (facade), or
  // registry slug (agent). A facade member rides for its owner on_behalf_of
  // and its presence flips with the take-over state machine (on_duty ↔
  // listening); a user's presence flips active ↔ away.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_room_members (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    on_behalf_of TEXT,
    display TEXT NOT NULL DEFAULT '',
    alias TEXT NOT NULL DEFAULT '',
    history_grant TEXT NOT NULL DEFAULT 'join_from',
    presence TEXT NOT NULL DEFAULT 'active',
    invited_by TEXT NOT NULL DEFAULT '',
    joined_at INTEGER NOT NULL,
    left_at INTEGER,
    state TEXT NOT NULL DEFAULT 'active',
    UNIQUE (room_id, kind, ref)
  )`);

  // Cross-channel identity links (zhiyu-communication)。Scoped by owner_email:
  // an IM identity claimed in one workspace must never upgrade a seat in another
  // tenant's room. channel is namespaced (`im:<platform>`), external_id is the
  // platform's own user id (not a chatKey — one person, many groups).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_identity_links (
    owner_email TEXT NOT NULL,
    channel TEXT NOT NULL,
    external_id TEXT NOT NULL,
    email TEXT NOT NULL,
    display TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner_email, channel, external_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_identity_links_email ON zy_identity_links(owner_email, email)`);

  db.exec(`CREATE TABLE IF NOT EXISTS zy_room_invites (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    on_behalf_of TEXT,
    display TEXT NOT NULL DEFAULT '',
    history_grant TEXT NOT NULL DEFAULT 'join_from',
    invited_by TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'pending',
    idem_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
  )`);
  // At most one pending invite per (room, kind, ref) — partial index so a
  // resolved invite never blocks a re-invite.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_zy_invites_pending
    ON zy_room_invites(room_id, kind, ref) WHERE state = 'pending'`);

  // ── Meeting capture (add-meeting-capture) ─────────────────────────────────
  // A meeting is the CONTAINER for several capture streams, one per attending
  // member. It lives here, not in the platform, because "who is in this room's
  // meeting" is a ROOM fact: eligibility reads zy_room_members, and the meeting's
  // life is bounded by the room's. The platform keeps only a nullable
  // voice_captures.meeting_id, a weak reference (design D1/D3).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_meetings (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    owner_email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    ended_at INTEGER
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_meetings_room ON zy_meetings(room_id, created_at)`);
  // LiveKit room name for this meeting (add-ai-native-meeting 3.1). A meeting and
  // its media room are ONE object: the name is generated at creation so the
  // worker joins by looking up the meeting, not by an env var pointing at a
  // fixed id. NULL on rows created before this column (a meeting with no media
  // room yet) — the worker treats that as "no room to join".
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_meetings') WHERE name = 'livekit_room'`).get()) {
    db.exec(`ALTER TABLE zy_meetings ADD COLUMN livekit_room TEXT`);
  }
  // Recording state (add-ai-native-meeting 4.2). One JSON array of the objects
  // that were actually written for this meeting:
  //   [{memberRef, key, bytes, startedAt, durationMs}]
  // A column rather than a table because the list is bounded by speakers ×
  // segments and is only ever read whole — by the minutes/read surface and by
  // the authorised download. NULL = not recorded (the capability was off, or the
  // meeting predates it), which the reader must tell apart from "recorded but
  // empty": only the former should offer nothing at all.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_meetings') WHERE name = 'recording'`).get()) {
    db.exec(`ALTER TABLE zy_meetings ADD COLUMN recording TEXT`);
  }

  // One row = one attending member's stream. (meeting, member) is unique: a
  // member has ONE stream per meeting (design D3's explicit non-goal is the
  // same person on two devices). `capture_id` is the platform's id for that
  // stream's audio; `state` is joined | finished | abandoned.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_meeting_participants (
    meeting_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    member_ref TEXT NOT NULL,
    capture_id TEXT,
    state TEXT NOT NULL DEFAULT 'joined',
    joined_at INTEGER NOT NULL,
    finished_at INTEGER,
    PRIMARY KEY (meeting_id, member_ref)
  )`);

  // Per-owner answer policies (design D-D): how an invite aimed at the
  // owner's facade(s) resolves when the owner is away — auto_accept | ask
  // (shipped default) | decline. Keyed by owner email; JSON blob keeps room
  // for future policy knobs without migration churn.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_owner_policies (
    email TEXT PRIMARY KEY,
    policies TEXT NOT NULL DEFAULT '{}'
  )`);

  // In-app unread inbox (group 8): invite/call/matter/minutes events user-
  // addressable at the gateway. This is the站内未读 lane; the optional
  // deployment-wide external mirror rides the notify hook opts separately.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_notifications (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    type TEXT NOT NULL,
    room_id TEXT,
    payload TEXT NOT NULL DEFAULT '{}',
    read_at INTEGER,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_notifications_email ON zy_notifications(email, created_at)`);

  // Widget tokens (add-zhiyu-website-embed D-B): one row per issued embed
  // permit for a room. `wtr_<id>.<sec>` — id is the lookup, only the sec's
  // HASH is kept (no plaintext at rest). identify's site-secret likewise
  // travels as a presented bearer and is stored hashed. allowlist JSON.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_widget_tokens (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    sec_hash TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    allowlist TEXT NOT NULL DEFAULT '[]',
    site_secret_hash TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'embed',
    expires_at INTEGER,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
  )`);
  // One-shot identify nonces (design D-B): presented once, stored hashed.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_widget_nonces (
    nonce TEXT PRIMARY KEY,
    token_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);

  // Team accounts (add-zhiyu-team-account): the address a TEAM answers at, one
  // level above a room. Token verification, allowlists and revocation are
  // untouched — a team account is just ANOTHER TARGET a widget token can point
  // at (`zy_widget_tokens.account_id` below). This table holds the account
  // itself: who owns it, which fleet it stands for, whether it is revoked, and
  // the defaults for the rooms it opens.
  //
  // `fleet_id` is deliberately opaque here: the gateway cannot enumerate a
  // cell's fleets (they live in the owner's cell), so the account stores the
  // id the owner named and every fleet resolution goes through the same
  // `sampleFleets(ownerEmail)` seam the summon plan already uses. "Is this
  // fleet real and mine" is a question asked of the cell, never of a stale
  // copy in the gateway's DB.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_team_accounts (
    id TEXT PRIMARY KEY,
    fleet_id TEXT NOT NULL,
    fleet_name TEXT NOT NULL DEFAULT '',
    owner_email TEXT NOT NULL,
    idle_minutes INTEGER,
    reply_cap INTEGER,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS zy_team_accounts_owner ON zy_team_accounts (owner_email)`);

  // Token → target (add-zhiyu-team-account D1): a widget token points at EITHER
  // a room (pre-existing behavior) or a team account. `account_id` NULL is
  // every row that existed before this column — which is why the migration is
  // one nullable ADD: no backfill, no behavior change, and an older gateway
  // reading the table sees exactly the rows it always did.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_widget_tokens') WHERE name = 'account_id'`).get()) {
    db.exec(`ALTER TABLE zy_widget_tokens ADD COLUMN account_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS zy_widget_tokens_account ON zy_widget_tokens (account_id)`);
  // Share-package 1.3 parity: a widget/link token can carry the same deadline
  // semantics as a share package (`expires_at`, epoch ms; NULL = never
  // expires). Same nullable-ADD shape as account_id above, so existing rows
  // keep working and both the sqlite DDL and the pg opener run this one path.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_widget_tokens') WHERE name = 'expires_at'`).get()) {
    db.exec(`ALTER TABLE zy_widget_tokens ADD COLUMN expires_at INTEGER`);
  }

  // Mobile→web hand-off links (openspec: add-zhiyu-mobile-clients 5.1/5.2).
  // The mobile clients do not implement private windows, invites or
  // subscription management; they hand the user a link that opens the web
  // surface. That link is a ONE-TIME permit: `used_at` is written by the redeem
  // UPDATE itself, so two concurrent opens cannot both win (`changes === 1` is
  // the whole check). Only the secret's hash is stored and the token carries
  // nothing else — no email, no room id, no session — so a leaked URL reveals
  // nothing and stops working the moment it is used.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_deeplinks (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    sec_hash TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    used_by TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_deeplinks_room ON zy_deeplinks(room_id, created_at)`);

  // Messages: seq is per-room monotonic (allocated max+1 inside the append
  // transaction) so the SSE replay contract (D-E) is trivially honorrable.
  // kind: human | agent | system | event — system/event rows are the stream
  // for caps changes, joins, calls, take-overs; `event` rows (pass marks …)
  // are observability, clients do not render them as bubbles. visibility is
  // 'shared' or 'private:<memberId>' (the private window).
  // Fleet subscriptions (add-zhiyu-team-memory 刀B): a room ↔ fleet event
  // source declaration — NOT a member form (a team is not one speaker). The
  // ownerEmail records WHO subscribed (ownership was verified at subscribe).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_fleet_subs (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    fleet_id TEXT NOT NULL,
    fleet_name TEXT NOT NULL DEFAULT '',
    owner_email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (room_id, fleet_id)
  )`);
  // Event watermark (fix-zhiyu-room-lifecycle-and-bridge-watermark D1): the
  // "already flowed into this room" marker for the bridge, kept on the
  // subscription row so it shares the subscription's lifetime. A process
  // restart, a replaced sample object or an overlapping tick can therefore no
  // longer re-emit an event that already landed. NULL = never baselined.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_fleet_subs') WHERE name = 'watermark'`).get()) {
    db.exec(`ALTER TABLE zy_fleet_subs ADD COLUMN watermark TEXT`);
  }

  // 座席音色（add-room-voice-and-catalog）：本场空间对这一席的播报音色指定，
  // `{model, voice}` 的 JSON 文本或 NULL（未指定 → 按岗位/部署回落）。它与
  // display/alias 同级——都是「这个座席在本场怎么被呈现」，属房间自己的事实。
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_members') WHERE name = 'voice'`).get()) {
    db.exec(`ALTER TABLE zy_room_members ADD COLUMN voice TEXT`);
  }
  // 邀请也要带音色（add-room-voice-and-catalog）：召唤创建的是 PENDING 邀请，
  // 座席到「接受」那一步才落库；音色若只在邀请对象的内存里，一过重启就丢了。
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_invites') WHERE name = 'voice'`).get()) {
    db.exec(`ALTER TABLE zy_room_invites ADD COLUMN voice TEXT`);
  }

  db.exec(`CREATE TABLE IF NOT EXISTS zy_room_messages (
    room_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    sender_member_id TEXT,
    from_agent INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'shared',
    content TEXT NOT NULL DEFAULT '',
    meta TEXT,
    provenance TEXT,
    reply_to_seq INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, seq)
  )`);
  // Retention sweep source (fix-…-bridge-watermark): "ended rooms' non-dialogue
  // rows older than N days". The primary key already covers (room_id, seq);
  // this one keeps the age filter off a full scan.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_room_messages_kind_created ON zy_room_messages (kind, created_at)`);
  // Request-level idempotency (fix-zhiyu-room-message-idempotency): a client
  // retry reuses its clientMsgId, so at most one row exists per
  // (room, sender, key). Partial index: keyless rows (all legacy callers) are
  // never deduped. NULLs are distinct in SQLite, but the WHERE keeps it explicit.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'client_msg_id'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN client_msg_id TEXT`);
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_zy_room_messages_client_msg
    ON zy_room_messages (room_id, sender_member_id, client_msg_id)
    WHERE client_msg_id IS NOT NULL`);
  // Cross-channel source identity (us-zhiyu-message-dedup): the same source
  // message can arrive through two lanes at once (IM bridge + website embed
  // window) under different sender seats, so the per-sender clientMsgId index
  // cannot see it. `source_message_id` is room-scoped: one source message, one
  // row in the conversation stream, whichever lane delivered it.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'source_message_id'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN source_message_id TEXT`);
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_zy_room_messages_source_msg
    ON zy_room_messages (room_id, source_message_id)
    WHERE source_message_id IS NOT NULL`);

  // Pinned conclusions (zhiyu-topics): an owner turns one message into a
  // durable "结论/重要信息" on a long-lived topic. Columns stay on the message
  // row so every existing reader (SSE, polling, history) sees the same fact
  // without joining a second table.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'pinned'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'pin_kind'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN pin_kind TEXT`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'pinned_at'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN pinned_at INTEGER`);
  }
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_room_messages') WHERE name = 'pinned_by'`).get()) {
    db.exec(`ALTER TABLE zy_room_messages ADD COLUMN pinned_by TEXT`);
  }

  // Topic plugin attachments (zhiyu-topics + open-connector-mt). One row binds
  // a topic to one OpenConnector action (outbound: email/Slack/…; inbound: an
  // external system posts into the topic through a per-plugin webhook token) or
  // both. Credentials never live here — they stay inside OpenConnector; this row
  // only stores the routing/template facts. `inbound_token_hash` is SHA-256, the
  // plaintext token is shown once at mint time (same discipline as widget tokens).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_topic_plugins (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL,
    action_id TEXT NOT NULL,
    connection_name TEXT,
    direction TEXT NOT NULL DEFAULT 'outbound',
    input_template TEXT,
    config TEXT,
    inbound_token_hash TEXT UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_run_at INTEGER,
    last_status TEXT,
    last_direction TEXT,
    last_error TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_topic_plugins_room ON zy_topic_plugins (room_id, created_at)`);
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_topic_plugins') WHERE name = 'last_direction'`).get()) {
    db.exec(`ALTER TABLE zy_topic_plugins ADD COLUMN last_direction TEXT`);
  }

  db.exec(`CREATE TABLE IF NOT EXISTS zy_topic_plugin_runs (
    id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'outbound',
    status TEXT NOT NULL,
    seq INTEGER,
    request TEXT,
    response TEXT,
    error TEXT,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_topic_plugin_runs_plugin ON zy_topic_plugin_runs (plugin_id, created_at)`);

  // Inbound dedupe: a connector/mail bridge retry with the same externalId must
  // not append a second message to the topic.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_topic_inbound (
    plugin_id TEXT NOT NULL,
    external_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    seq INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, external_id)
  )`);

  // Poller cursor for connector triggers (Gmail `on_message_received`, etc.).
  // The trigger config lives in `zy_topic_plugins.config.autoInbound`; the
  // provider's opaque checkpoint is server state and lives here so editing the
  // plugin config never rewinds or corrupts the mail cursor.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_topic_plugin_state (
    plugin_id TEXT PRIMARY KEY,
    checkpoint TEXT,
    last_polled_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  )`);

  // Agent subscriptions on a long-lived topic: when new public messages match
  // `sources`, the subscribed agent seat gets a system directive turn to
  // triage or digest them. This is a subscription/cursor row, NOT a second
  // obligation ledger — the actual work item is the ordinary directive turn
  // and its agent message in the room timeline.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_topic_subscriptions (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    target_ref TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'triage',
    sources TEXT NOT NULL DEFAULT '["inbound","agent"]',
    keywords TEXT NOT NULL DEFAULT '[]',
    batch_size INTEGER NOT NULL DEFAULT 5,
    window_seconds INTEGER NOT NULL DEFAULT 3600,
    instructions TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_run_at INTEGER,
    last_status TEXT,
    last_error TEXT,
    last_handled_seq INTEGER NOT NULL DEFAULT 0
  )`);
  // Keyword allow-list (zhiyu-topics iteration 3): empty = every source
  // message; otherwise only messages containing at least one keyword reach
  // the subscribed agent. Existing DBs get the column by idempotent ALTER.
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('zy_topic_subscriptions') WHERE name = 'keywords'`).get()) {
    db.exec(`ALTER TABLE zy_topic_subscriptions ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]'`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_topic_subs_room ON zy_topic_subscriptions (room_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_topic_subs_enabled ON zy_topic_subscriptions (enabled)`);
  // Per-seat read position (openspec: add-caas-delivery-contract).
  //
  // WHY A SECOND TABLE and not a column on zy_room_messages: read state is
  // per (room, member), not per row — one member reading a message must not
  // mark it read for another. A nullable `read_at` column on the message would
  // encode exactly that wrong model, and it would also require touching the
  // primary key the whole transport depends on. A watermark table keeps the
  // message table immutable.
  //
  // This is a SERVER-SIDE fact: it advances when a seat pulls messages over
  // any transport (SSE increment, polling, guest join), never because a page
  // rendered. `/zhiyu/:roomId` has been non-live on web since 11-17 — tying
  // "consumed" to it would make every receipt lie.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_seat_reads (
    room_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, member_id)
  )`);
  // Small key/value scratch space for "when did the last housekeeping run"
  // markers. It exists so periodic jobs survive pod restarts: production pods
  // here live 20–35 minutes, so any "run N minutes after boot" schedule may
  // never fire (2026-11-10: the retention sweep's 1-hour boot delay would have
  // been reset by every rollout and never run at all).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  // Long-running interaction metrics: cumulative counters survive restarts so
  // the observation face (first-response latency, message volume) is not reset
  // every time a short-lived pod rolls.
  db.exec(`CREATE TABLE IF NOT EXISTS zy_comm_counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
  )`);

  // Room attachments (zhiyu-room-attachments): the bytes belong to the ROOM,
  // never to a member's personal library — a room is a cross-user object and
  // its members' cells are invisible to each other (and absent for guests).
  // `row_seq` is the message row the attachment rides on, and the row's
  // `visibility` is the read authority: there is no second access model here.
  // `location` is relative to the attachment root and is built ONLY from the
  // server-generated id (the original name is a display field, never a path).
  // `status`: ready (text available) | extracting (transcribing) | opaque
  // (this space cannot read that type — NOT a failure) | failed (retryable).
  db.exec(`CREATE TABLE IF NOT EXISTS zy_room_attachments (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    row_seq INTEGER NOT NULL,
    owner_member_id TEXT,
    source_kind TEXT NOT NULL DEFAULT 'member',
    name TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ready',
    extract_chars INTEGER NOT NULL DEFAULT 0,
    extracted_text TEXT,
    error TEXT,
    location TEXT NOT NULL DEFAULT '',
    purged_at INTEGER,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_attachments_room_row ON zy_room_attachments (room_id, row_seq)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_zy_attachments_room_created ON zy_room_attachments (room_id, created_at)`);

  const now = () => Date.now();

  const q = {
    roomById: db.prepare(`SELECT * FROM zy_rooms WHERE id = ?`),
    memberById: db.prepare(`SELECT * FROM zy_room_members WHERE id = ?`),
    memberByRef: db.prepare(
      `SELECT * FROM zy_room_members WHERE room_id = ? AND kind = ? AND ref = ?`,
    ),
    membersByRoom: db.prepare(
      // ORDER BY joined_at, rowid — not `id`: members added in the same
      // millisecond (seedRoom-style loops, batch joins) share joined_at, and
      // `id` is a random text PK, so ordering ties by id made the roster order
      // arbitrary. The commander's host seat is seats[0], so an arbitrary tie
      // made a self-answer settle against a different seat run to run
      // (test-zhiyu-commander flaked advisor↔assessor). rowid is insertion
      // order: the first-added seat is the stable, intended host.
      `SELECT * FROM zy_room_members WHERE room_id = ? ORDER BY joined_at, rowid`,
    ),
    inviteById: db.prepare(`SELECT * FROM zy_room_invites WHERE id = ?`),
    inviteByIdem: db.prepare(`SELECT * FROM zy_room_invites WHERE idem_key = ?`),
    invitePending: db.prepare(
      `SELECT * FROM zy_room_invites WHERE room_id = ? AND kind = ? AND ref = ? AND state = 'pending'`,
    ),
    maxSeq: db.prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM zy_room_messages WHERE room_id = ?`),
    meetingById: db.prepare(`SELECT * FROM zy_meetings WHERE id = ?`),
    meetingByRoom: db.prepare(`SELECT * FROM zy_meetings WHERE room_id = ? ORDER BY created_at DESC`),
    participantByRef: db.prepare(`SELECT * FROM zy_meeting_participants WHERE meeting_id = ? AND member_ref = ?`),
    participantsByMeeting: db.prepare(`SELECT * FROM zy_meeting_participants WHERE meeting_id = ? ORDER BY joined_at, member_ref`),
    openMeetingsByRoom: db.prepare(`SELECT * FROM zy_meetings WHERE room_id = ? AND status = 'open'`),
  };

  const memberPublic = (m) =>
    m && {
      id: m.id,
      roomId: m.room_id,
      kind: m.kind,
      ref: m.ref,
      onBehalfOf: m.on_behalf_of,
      display: m.display,
      alias: m.alias,
      historyGrant: m.history_grant,
      presence: m.presence,
      invitedBy: m.invited_by,
      joinedAt: m.joined_at,
      state: m.state,
      // 座席音色（add-room-voice-and-catalog）：本场对该席的指定，null = 未指定。
      voice: m.voice ? JSON.parse(m.voice) : null,
    };

  const meetingPublic = (m) =>
    m && {
      id: m.id,
      roomId: m.room_id,
      title: m.title,
      ownerEmail: m.owner_email,
      status: m.status,
      // The media room this meeting is (null = a pre-media meeting / not yet opened).
      livekitRoom: m.livekit_room ?? null,
      createdAt: m.created_at,
      endedAt: m.ended_at ?? null,
    };

  const participantPublic = (p) =>
    p && {
      meetingId: p.meeting_id,
      memberId: p.member_id,
      memberRef: p.member_ref,
      captureId: p.capture_id ?? null,
      state: p.state,
      joinedAt: p.joined_at,
      finishedAt: p.finished_at ?? null,
    };

  const parseJsonArray = (raw) => {
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };

  const roomPublic = (r) =>
    r && {
      id: r.id,
      title: r.title,
      ownerEmail: r.owner_email,
      status: r.status,
      // zhiyu-topics: "chat" is every pre-existing room; "topic" is a durable
      // long-lived public space. topicStatus is null for chats.
      kind: r.room_kind === "topic" ? "topic" : "chat",
      topicStatus: r.room_kind === "topic" ? r.topic_status || "open" : null,
      tags: parseJsonArray(r.topic_tags),
      refs: parseJsonArray(r.topic_refs),
      replyCap: r.reply_cap,
      idleMinutes: r.idle_minutes,
      sourceSession: r.source_session,
      dailyBudgetTurns: r.daily_budget_turns,
      dayTurns: r.day_turns,
      proactiveGreeting: Boolean(r.proactive_greeting),
      billingMode: r.billing_mode === "showcase" ? "showcase" : "billed",
      // add-zhiyu-team-account: which team account opened this room (null for
      // every room created through the pre-existing paths). Provenance, not an
      // authority gate — authorization still runs over membership rows.
      accountId: r.account_id ?? null,
      // bridge-room-conclusions-to-team-decisions: the team this room serves.
      // NULL = unbound — the pre-change behaviour for every plain room.
      fleetId: r.fleet_id ?? null,
      // zhiyu-room-session-scope: NULL and "shared" are the same thing — the
      // pre-change behaviour. Only the literal "per-sender" switches memory
      // partitioning, so an unrecognised value degrades to shared rather than
      // silently isolating people.
      sessionScope: r.session_scope === "per-sender" ? "per-sender" : "shared",
      contextWindow: r.context_window ?? null,
      lastActivityAt: r.last_activity_at,
      createdAt: r.created_at,
      endedAt: r.ended_at,
    };

  const invitePublic = (v) =>
    v && {
      id: v.id,
      roomId: v.room_id,
      kind: v.kind,
      ref: v.ref,
      onBehalfOf: v.on_behalf_of,
      display: v.display,
      historyGrant: v.history_grant,
      invitedBy: v.invited_by,
      state: v.state,
      idemKey: v.idem_key,
      createdAt: v.created_at,
      resolvedAt: v.resolved_at,
      // 音色（add-room-voice-and-catalog）：召唤时从岗位声明带过来，接受时落到座席。
      voice: v.voice ? JSON.parse(v.voice) : null,
    };

  const createInviteTx = db.transaction((inv) => {
    const rowId = id("inv");
    db.prepare(
      `INSERT INTO zy_room_invites
        (id, room_id, kind, ref, on_behalf_of, display, history_grant, invited_by, state, idem_key, created_at, voice)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ).run(
      rowId,
      inv.roomId,
      inv.kind,
      inv.ref,
      inv.onBehalfOf ?? null,
      inv.display ?? "",
      inv.historyGrant ?? "join_from",
      inv.invitedBy ?? "",
      inv.idemKey,
      now(),
      inv.voice ? JSON.stringify(inv.voice) : null,
    );
    return q.inviteById.get(rowId);
  });

  const bumpComm = (name, delta = 1) => {
    if (!name || !delta) return;
    db.prepare(
      `INSERT INTO zy_comm_counters (name, value) VALUES (?, ?)
       ON CONFLICT(name) DO UPDATE SET value = zy_comm_counters.value + excluded.value`,
    ).run(name, delta);
  };
  const bumpCommMax = (name, value) => {
    db.prepare(
      `INSERT INTO zy_comm_counters (name, value) VALUES (?, ?)
       ON CONFLICT(name) DO UPDATE SET value = CASE WHEN excluded.value > zy_comm_counters.value THEN excluded.value ELSE zy_comm_counters.value END`,
    ).run(name, value);
  };
  // roomId → timestamp (ms) of the earliest human message still waiting for
  // the first agent answer. In-memory is enough: after a restart an unanswered
  // pre-restart message is stale history, not a live latency sample.
  const pendingHumans = new Map();

  return {
    backend: opened.backend,
    schema: opened.schema ?? null,
    close() {
      db.close();
    },
    // Metrics are deployment-wide by default (the store-level test calls this
    // with no identity). When an email is supplied, every number is narrowed to
    // that caller's OWN rooms (us-zhiyu-room-scope): a member of room B must
    // not be able to count room A's conversations, members or embed seats
    // through an aggregate read.
    commMetrics(email = null) {
      const scopeEmail = email == null ? "" : String(email).trim().toLowerCase();
      if (!scopeEmail) {
        const counters = Object.fromEntries(
          db.prepare(`SELECT name, value FROM zy_comm_counters`).all().map((r) => [r.name, Number(r.value) || 0]),
        );
        const samples = counters.first_response_samples || 0;
        const totalMs = counters.first_response_ms_total || 0;
        const count = (sql) => Number(db.prepare(sql).get()?.n ?? 0);
        return {
          counters,
          firstResponse: {
            samples,
            avgMs: samples > 0 ? Math.round((totalMs / samples) * 100) / 100 : null,
            maxMs: counters.first_response_ms_max || 0,
            totalMs,
            pending: pendingHumans.size,
          },
          counts: {
            rooms: count(`SELECT COUNT(*) AS n FROM zy_rooms`),
            activeRooms: count(`SELECT COUNT(*) AS n FROM zy_rooms WHERE status = 'active'`),
            members: count(`SELECT COUNT(*) AS n FROM zy_room_members`),
            userMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'user'`),
            guestMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'guest'`),
            agentMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'agent'`),
            identityLinks: count(`SELECT COUNT(*) AS n FROM zy_identity_links`),
            topics: count(`SELECT COUNT(*) AS n FROM zy_rooms WHERE room_kind = 'topic'`),
            topicPlugins: count(`SELECT COUNT(*) AS n FROM zy_topic_plugins`),
            topicSubscriptions: count(`SELECT COUNT(*) AS n FROM zy_topic_subscriptions`),
          },
        };
      }
      const visibleSql = `SELECT r.id FROM zy_rooms r
        WHERE r.owner_email = @email
           OR EXISTS (SELECT 1 FROM zy_room_members m
                       WHERE m.room_id = r.id AND m.kind = 'user' AND m.ref = @email AND m.state = 'active')
           OR EXISTS (SELECT 1 FROM zy_room_members m
                       WHERE m.room_id = r.id AND m.kind = 'facade' AND m.on_behalf_of = @email AND m.state = 'active')`;
      const count = (sql) => Number(db.prepare(sql).get({ email: scopeEmail })?.n ?? 0);
      const rows = db
        .prepare(
          `SELECT room_id, kind, from_agent, created_at FROM zy_room_messages
            WHERE room_id IN (${visibleSql}) ORDER BY room_id, seq`,
        )
        .all({ email: scopeEmail });
      let human = 0;
      let agent = 0;
      let samples = 0;
      let totalMs = 0;
      let maxMs = 0;
      const pending = new Map();
      for (const r of rows) {
        const kind = String(r.kind ?? "");
        if (kind === "human") {
          human += 1;
          if (!pending.has(r.room_id)) pending.set(r.room_id, Number(r.created_at) || 0);
        } else if (kind === "agent" || Number(r.from_agent) === 1) {
          agent += 1;
          if (pending.has(r.room_id)) {
            const ms = Math.max(0, (Number(r.created_at) || 0) - pending.get(r.room_id));
            pending.delete(r.room_id);
            samples += 1;
            totalMs += ms;
            maxMs = Math.max(maxMs, ms);
          }
        }
      }
      return {
        counters: {
          messages_total: rows.length,
          human_messages_total: human,
          agent_messages_total: agent,
          first_response_samples: samples,
          first_response_ms_total: totalMs,
          first_response_ms_max: maxMs,
        },
        firstResponse: {
          samples,
          avgMs: samples > 0 ? Math.round((totalMs / samples) * 100) / 100 : null,
          maxMs,
          totalMs,
          pending: pending.size,
        },
        counts: {
          rooms: count(`SELECT COUNT(*) AS n FROM zy_rooms r WHERE r.id IN (${visibleSql})`),
          activeRooms: count(`SELECT COUNT(*) AS n FROM zy_rooms r WHERE r.status = 'active' AND r.id IN (${visibleSql})`),
          members: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE room_id IN (${visibleSql})`),
          userMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'user' AND room_id IN (${visibleSql})`),
          guestMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'guest' AND room_id IN (${visibleSql})`),
          agentMembers: count(`SELECT COUNT(*) AS n FROM zy_room_members WHERE kind = 'agent' AND room_id IN (${visibleSql})`),
          identityLinks: count(
            `SELECT COUNT(*) AS n FROM zy_identity_links WHERE owner_email = @email OR email = @email`,
          ),
          topics: count(`SELECT COUNT(*) AS n FROM zy_rooms r WHERE r.room_kind = 'topic' AND r.id IN (${visibleSql})`),
          topicPlugins: count(`SELECT COUNT(*) AS n FROM zy_topic_plugins WHERE room_id IN (${visibleSql})`),
          topicSubscriptions: count(`SELECT COUNT(*) AS n FROM zy_topic_subscriptions WHERE room_id IN (${visibleSql})`),
        },
      };
    },

    // ── Rooms ────────────────────────────────────────────────────────────────
    roomCreate({ title, ownerEmail, idleMinutes = 15, sourceSession = null, replyCap = null, accountId = null, fleetId = null, kind = "chat", topicStatus = null, tags = [], refs = [] }) {
      const roomId = id("zy");
      const ts = now();
      const isTopic = kind === "topic";
      db.prepare(
        `INSERT INTO zy_rooms
          (id, title, owner_email, status, reply_cap, idle_minutes, source_session, account_id, fleet_id, room_kind, topic_status, topic_tags, topic_refs, last_activity_at, created_at)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        roomId,
        title ?? "",
        ownerEmail,
        replyCap,
        idleMinutes,
        sourceSession,
        accountId,
        fleetId,
        isTopic ? "topic" : "chat",
        isTopic ? topicStatus || "open" : null,
        JSON.stringify(isTopic && Array.isArray(tags) ? tags : []),
        JSON.stringify(isTopic && Array.isArray(refs) ? refs : []),
        ts,
        ts,
      );
      return roomPublic(q.roomById.get(roomId));
    },
    roomGet(roomId) {
      return roomPublic(q.roomById.get(roomId));
    },
    roomListFor(email) {
      // Scope is the ACTIVE seat, not merely a historical row: a member who
      // left or was removed from room A must stop seeing A in their room/topic
      // list (us-zhiyu-room-scope). Owners keep their own rooms.
      return db
        .prepare(
          `SELECT r.* FROM zy_rooms r
           WHERE r.owner_email = @email
              OR EXISTS (SELECT 1 FROM zy_room_members m
                          WHERE m.room_id = r.id AND m.kind = 'user' AND m.ref = @email AND m.state = 'active')
              OR EXISTS (SELECT 1 FROM zy_room_members m
                          WHERE m.room_id = r.id AND m.kind = 'facade' AND m.on_behalf_of = @email AND m.state = 'active')
           ORDER BY r.last_activity_at DESC`,
        )
        .all({ email })
        .map(roomPublic);
    },
    roomTouch(roomId, ts = now()) {
      db.prepare(`UPDATE zy_rooms SET last_activity_at = ? WHERE id = ?`).run(ts, roomId);
    },
    roomSetStatus(roomId, status) {
      const at = now();
      const tx = db.transaction(() => {
        db.prepare(`UPDATE zy_rooms SET status = ?, ended_at = CASE WHEN ? = 'ended' THEN ? ELSE ended_at END WHERE id = ?`).run(
          status,
          status,
          at,
          roomId,
        );
        // A meeting is bounded by its room: once the room is ended, its open
        // meetings are ended too. Otherwise every idle/owner-closed room leaves
        // orphan open meetings behind (2026-12-29 production: 22 of 23 open
        // meetings belonged to already-ended rooms).
        if (status === "ended") {
          db.prepare(`UPDATE zy_meetings SET status = 'ended', ended_at = ? WHERE room_id = ? AND status = 'open'`).run(at, roomId);
        }
      });
      tx();
      return roomPublic(q.roomById.get(roomId));
    },
    roomPatch(roomId, { title, replyCap, idleMinutes, billingMode, sessionScope, contextWindow }) {
      if (title !== undefined) db.prepare(`UPDATE zy_rooms SET title = ? WHERE id = ?`).run(title, roomId);
      if (replyCap !== undefined) db.prepare(`UPDATE zy_rooms SET reply_cap = ? WHERE id = ?`).run(replyCap, roomId);
      if (idleMinutes !== undefined) db.prepare(`UPDATE zy_rooms SET idle_minutes = ? WHERE id = ?`).run(idleMinutes, roomId);
      if (billingMode !== undefined) {
        db.prepare(`UPDATE zy_rooms SET billing_mode = ? WHERE id = ?`).run(billingMode === "showcase" ? "showcase" : "billed", roomId);
      }
      // Session scope (zhiyu-room-session-scope): stored as NULL when shared so
      // "never touched" and "explicitly shared" are the same row shape — the
      // reader treats both identically, and a rollback leaves no trace.
      if (sessionScope !== undefined) {
        db.prepare(`UPDATE zy_rooms SET session_scope = ? WHERE id = ?`).run(
          sessionScope === "per-sender" ? "per-sender" : null,
          roomId,
        );
      }
      if (contextWindow !== undefined) {
        db.prepare(`UPDATE zy_rooms SET context_window = ? WHERE id = ?`).run(contextWindow, roomId);
      }
      return roomPublic(q.roomById.get(roomId));
    },
    // Topic/issue metadata (zhiyu-topics). Only defined fields change; NULL is
    // never written by accident. `topic_status` is one of open|resolved|archived.
    topicPatch(roomId, { title, status, tags, refs }) {
      if (title !== undefined) db.prepare(`UPDATE zy_rooms SET title = ? WHERE id = ?`).run(title, roomId);
      if (status !== undefined) db.prepare(`UPDATE zy_rooms SET topic_status = ? WHERE id = ?`).run(status, roomId);
      if (tags !== undefined) db.prepare(`UPDATE zy_rooms SET topic_tags = ? WHERE id = ?`).run(JSON.stringify(tags), roomId);
      if (refs !== undefined) db.prepare(`UPDATE zy_rooms SET topic_refs = ? WHERE id = ?`).run(JSON.stringify(refs), roomId);
      return roomPublic(q.roomById.get(roomId));
    },
    topicStats(roomId) {
      const counts = db
        .prepare(
          `SELECT COUNT(*) AS messages,
                  CAST(SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END) AS BIGINT) AS pinned
             FROM zy_room_messages WHERE room_id = ?`,
        )
        .get(roomId);
      const last = db
        .prepare(
          `SELECT seq, kind, content, created_at FROM zy_room_messages
            WHERE room_id = ? AND kind IN ('human', 'agent')
            ORDER BY seq DESC LIMIT 1`,
        )
        .get(roomId);
      const plugins = db.prepare(`SELECT COUNT(*) AS n FROM zy_topic_plugins WHERE room_id = ?`).get(roomId)?.n ?? 0;
      return {
        messages: Number(counts?.messages ?? 0),
        pinned: Number(counts?.pinned ?? 0),
        plugins: Number(plugins),
        lastMessage: last
          ? {
              seq: last.seq,
              kind: last.kind,
              preview: String(last.content ?? "")
                .replace(/\*\*/g, "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 140),
              createdAt: last.created_at,
            }
          : null,
      };
    },
    // ── Per-user topic unread state (zhiyu-topics iteration 9) ───────────────
    //
    // Reuses the existing per-seat read cursor (`zy_seat_reads`), so the room
    // stream's `GET /messages` consumption already clears unread for free. Only
    // shared human/agent rows count; system events and the reader's own
    // messages never inflate the badge (agents & connector inbounds do).
    topicReadInfo(roomId, email) {
      const e = String(email ?? "").trim().toLowerCase();
      if (!roomId || !e) return { lastReadSeq: 0, unreadCount: 0 };
      const member = db
        .prepare(
          `SELECT id, joined_at, history_grant FROM zy_room_members
            WHERE room_id = ? AND kind = 'user' AND state = 'active' AND lower(ref) = ?
            LIMIT 1`,
        )
        .get(roomId, e);
      if (!member) return { lastReadSeq: 0, unreadCount: 0 };
      const lastReadSeq = Number(
        db.prepare(`SELECT last_seq FROM zy_seat_reads WHERE room_id = ? AND member_id = ?`).get(roomId, member.id)?.last_seq ?? 0,
      );
      // `history_grant = 'join_from'` (the default) means a seat is only party
      // to the conversation from the moment it joins. Without a baseline, a
      // newly invited member would see the topic's entire history as unread.
      // `full` keeps the old whole-history view; legacy rows with no grant
      // column default to join_from.
      let baselineSeq = 0;
      if (String(member.history_grant ?? "join_from") !== "full") {
        const joinedAt = Number(member.joined_at ?? 0);
        if (Number.isFinite(joinedAt) && joinedAt > 0) {
          baselineSeq = Number(
            db
              .prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM zy_room_messages WHERE room_id = ? AND created_at <= ?`)
              .get(roomId, joinedAt)?.s ?? 0,
          );
        }
      }
      const cursor = Math.max(lastReadSeq, baselineSeq);
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM zy_room_messages
            WHERE room_id = ? AND seq > ? AND visibility = 'shared'
              AND kind IN ('human', 'agent')
              AND COALESCE(sender_member_id, '') != ?`,
        )
        .get(roomId, cursor, member.id);
      return { lastReadSeq, baselineSeq, unreadCount: Number(row?.n ?? 0) };
    },
    topicMarkRead(roomId, email, seq) {
      const e = String(email ?? "").trim().toLowerCase();
      if (!roomId || !e) return null;
      const member = db
        .prepare(
          `SELECT id FROM zy_room_members
            WHERE room_id = ? AND kind = 'user' AND state = 'active' AND lower(ref) = ?
            LIMIT 1`,
        )
        .get(roomId, e);
      if (!member) return null;
      const maxSeq = Number(
        db.prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM zy_room_messages WHERE room_id = ?`).get(roomId)?.s ?? 0,
      );
      const requested = seq === undefined || seq === null ? maxSeq : Math.floor(Number(seq));
      const target = Math.min(Math.max(0, Number.isFinite(requested) ? requested : maxSeq), maxSeq);
      if (target > 0) {
        db.prepare(
          `INSERT INTO zy_seat_reads (room_id, member_id, last_seq, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(room_id, member_id) DO UPDATE
             SET last_seq = CASE WHEN excluded.last_seq > zy_seat_reads.last_seq THEN excluded.last_seq ELSE zy_seat_reads.last_seq END,
                 updated_at = excluded.updated_at`,
        ).run(roomId, member.id, target, now());
      }
      const info = this.topicReadInfo(roomId, e) ?? { lastReadSeq: 0, unreadCount: 0 };
      return { ...info, markedSeq: target };
    },
    // Cross-topic message search for the topic board (zhiyu-topics iteration 3).
    // Returns raw candidate rows ordered so a pinned conclusion wins over a
    // newer ordinary message; the caller builds the snippet + aggregates counts.
    // LIKE wildcards in the user query are escaped so `%`/`_` are literal.
    topicMessageMatches(roomIds, q, { limit = 5000 } = {}) {
      const ids = [...new Set((Array.isArray(roomIds) ? roomIds : []).map(String).filter(Boolean))];
      const needle = String(q ?? "").trim().toLowerCase();
      if (!ids.length || !needle) return [];
      const pattern = `%${needle.replace(/[\\%_]/g, "\\$&")}%`;
      const cap = Math.max(1, Math.min(Number(limit) || 5000, 5000));
      const rows = [];
      for (let i = 0; i < ids.length && rows.length < cap; i += 300) {
        const chunk = ids.slice(i, i + 300);
        const placeholders = chunk.map(() => "?").join(",");
        const part = db
          .prepare(
            `SELECT room_id, seq, kind, content, pinned, pin_kind, created_at
               FROM zy_room_messages
              WHERE room_id IN (${placeholders}) AND kind IN ('human', 'agent')
                AND lower(content) LIKE ? ESCAPE '\\'
              ORDER BY pinned DESC, seq DESC
              LIMIT ?`,
          )
          .all(...chunk, pattern, cap - rows.length);
        rows.push(...part);
      }
      return rows;
    },
    roomSetDailyBudget(roomId, turns) {
      db.prepare(`UPDATE zy_rooms SET daily_budget_turns = ? WHERE id = ?`).run(turns, roomId);
      return roomPublic(q.roomById.get(roomId));
    },
    roomSetProactiveGreeting(roomId, enabled) {
      db.prepare(`UPDATE zy_rooms SET proactive_greeting = ? WHERE id = ?`).run(enabled ? 1 : 0, roomId);
      return roomPublic(q.roomById.get(roomId));
    },
    // ── Room→decision bridge (bridge-room-conclusions-to-team-decisions) ────
    // Reverse trace: the room answers "which conclusion went to which decision".
    // Idempotent per (room, seq) — a repeated promotion keeps one row.
    roomDecisionPromotionRecord({ roomId, seq, decisionId }) {
      db.prepare(
        `INSERT INTO zy_room_decision_promotions (room_id, seq, decision_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, seq) DO UPDATE SET decision_id = excluded.decision_id`,
      ).run(roomId, Number(seq), decisionId, now());
      return this.roomDecisionPromotion(roomId, seq);
    },
    roomDecisionPromotion(roomId, seq) {
      const r = db
        .prepare(`SELECT * FROM zy_room_decision_promotions WHERE room_id = ? AND seq = ?`)
        .get(roomId, Number(seq));
      return r && { roomId: r.room_id, seq: r.seq, decisionId: r.decision_id, createdAt: r.created_at };
    },
    roomDecisionPromotions(roomId) {
      return db
        .prepare(`SELECT * FROM zy_room_decision_promotions WHERE room_id = ? ORDER BY seq`)
        .all(roomId)
        .map((r) => ({ roomId: r.room_id, seq: r.seq, decisionId: r.decision_id, createdAt: r.created_at }));
    },
    roomTransferOwner(roomId, email) {
      db.prepare(`UPDATE zy_rooms SET owner_email = ? WHERE id = ?`).run(email, roomId);
      return roomPublic(q.roomById.get(roomId));
    },
    // Idle auto-close sweep source: active rooms whose inactivity exceeds
    // their own per-room idle_minutes.
    // Daily answer budget (spec: 计费与配额挂钩): one atomic read+increment.
    // The day counter resets on UTC-day roll. Returns the NEW day count; the
    // caller compares it against daily_budget_turns, so the first turn that
    // crosses the ceiling is the one refused — never more.
    roomConsumeTurnBudget(roomId) {
      const consumeTx = db.transaction(() => {
        const r = q.roomById.get(roomId);
        if (!r) return null;
        const today = new Date(now()).toISOString().slice(0, 10);
        const count = (r.day_stamp === today ? r.day_turns : 0) + 1;
        db.prepare(`UPDATE zy_rooms SET day_stamp = ?, day_turns = ? WHERE id = ?`).run(today, count, roomId);
        return count;
      });
      return consumeTx();
    },
    // Peek today's answer count without consuming (day-roll aware).
    roomDayTurnsPeek(roomId) {
      const r = q.roomById.get(roomId);
      if (!r) return 0;
      const today = new Date(now()).toISOString().slice(0, 10);
      return r.day_stamp === today ? r.day_turns : 0;
    },
    // Idle auto-close sweep source: active rooms whose inactivity exceeds their
    // own per-room idle_minutes.
    //
    // `idle_minutes = 0` means NEVER (fix-zhiyu-permanent-rooms D1). The
    // arithmetic below can never satisfy `last_activity + 0 < now` for a real
    // timestamp, but the guard is spelled out anyway: "0 means never" is a
    // documented contract, and a reader must not have to derive it from
    // timestamp arithmetic that happens to work.
    // ── Attachments (zhiyu-room-attachments) ───────────────────────────────
    attachmentAdd({ id: aid, roomId, rowSeq, ownerMemberId = null, sourceKind = "member", name = "", mime = "", bytes = 0, status = "ready", location = "", extractedText = null, extractChars = 0 }) {
      db.prepare(
        `INSERT INTO zy_room_attachments
          (id, room_id, row_seq, owner_member_id, source_kind, name, mime, bytes, status, extract_chars, extracted_text, location, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(aid, roomId, rowSeq, ownerMemberId, sourceKind, name, mime, bytes, status, extractChars, extractedText, location, now());
      return this.attachmentGet(aid);
    },
    attachmentGet(aid) {
      const r = db.prepare(`SELECT * FROM zy_room_attachments WHERE id = ?`).get(aid);
      return r ? this._attachmentPublic(r) : null;
    },
    attachmentOfRow(roomId, rowSeq) {
      const r = db.prepare(`SELECT * FROM zy_room_attachments WHERE room_id = ? AND row_seq = ?`).get(roomId, rowSeq);
      return r ? this._attachmentPublic(r) : null;
    },
    // The ONLY mutation the processing lane needs. Setting a terminal state
    // carries the text with it, so "text present" and "status ready" can never
    // disagree (the same one-statement discipline as the capture lane's D6).
    attachmentSetResult(aid, { status, extractedText = null, error = null }) {
      db.prepare(`UPDATE zy_room_attachments SET status = ?, extracted_text = ?, extract_chars = ?, error = ? WHERE id = ?`).run(
        status,
        extractedText,
        extractedText ? extractedText.length : 0,
        error,
        aid,
      );
      return this.attachmentGet(aid);
    },
    // Sum of a room's live bytes — the per-room quota reads this, so a purged
    // attachment stops counting (its row stays, its bytes do not).
    attachmentRoomBytes(roomId) {
      return db.prepare(`SELECT CAST(COALESCE(SUM(bytes), 0) AS BIGINT) AS n FROM zy_room_attachments WHERE room_id = ? AND purged_at IS NULL`).get(roomId).n;
    },
    attachmentOwnerBytesToday(roomId, ownerMemberId, sinceTs) {
      return db
        .prepare(
          `SELECT CAST(COALESCE(SUM(bytes), 0) AS BIGINT) AS n FROM zy_room_attachments
           WHERE room_id = ? AND owner_member_id = ? AND created_at >= ? AND purged_at IS NULL`,
        )
        .get(roomId, ownerMemberId, sinceTs).n;
    },
    // Retention acts on BYTES, never on rows (spec: 空间历史的有界保留 — a
    // room has no delete-a-message action, so "row gone ⇒ bytes gone" is not
    // an implementable landing point). Purged rows keep their metadata so the
    // card can say 已过期 instead of silently vanishing.
    attachmentsToPurge({ olderThanMs, limit = 200 }) {
      return db
        .prepare(
          `SELECT * FROM zy_room_attachments
           WHERE purged_at IS NULL AND location <> ''
             AND room_id IN (SELECT id FROM zy_rooms WHERE status = 'ended')
             AND created_at < ?
           ORDER BY created_at LIMIT ?`,
        )
        .all(now() - olderThanMs, limit)
        .map((r) => this._attachmentPublic(r));
    },
    attachmentMarkPurged(aid) {
      db.prepare(`UPDATE zy_room_attachments SET purged_at = ?, extracted_text = NULL WHERE id = ?`).run(now(), aid);
    },
    // Orphans: a location whose row is gone entirely (hand-deleted DB, a crash
    // between write and insert). Reported, never guessed at.
    attachmentsAllLocations() {
      return db
        .prepare(`SELECT id, location, purged_at FROM zy_room_attachments WHERE location <> ''`)
        .all()
        .map((r) => ({ id: r.id, location: r.location, purged: Boolean(r.purged_at) }));
    },
    _attachmentPublic(r) {
      return {
        id: r.id,
        roomId: r.room_id,
        rowSeq: r.row_seq,
        ownerMemberId: r.owner_member_id,
        sourceKind: r.source_kind,
        name: r.name,
        mime: r.mime,
        bytes: r.bytes,
        status: r.status,
        extractChars: r.extract_chars,
        // The card model needs "is there text to hand the agent", never the
        // text itself on list reads; the prompt assembler asks for it by id.
        hasText: Boolean(r.extracted_text),
        error: r.error,
        purged: Boolean(r.purged_at),
        createdAt: r.created_at,
      };
    },
    attachmentText(aid) {
      const r = db.prepare(`SELECT extracted_text FROM zy_room_attachments WHERE id = ?`).get(aid);
      return r?.extracted_text ?? null;
    },
    // Disk location, kept OUT of the public projection on purpose: a response
    // body has no business naming a path on the node. Only the byte reader
    // asks for it, and only for an id it already resolved.
    attachmentLocation(aid) {
      const r = db.prepare(`SELECT location, purged_at FROM zy_room_attachments WHERE id = ?`).get(aid);
      return r && !r.purged_at ? r.location : null;
    },
    roomsIdleExpired(nowTs) {
      return db
        .prepare(
          `SELECT * FROM zy_rooms
            WHERE status = 'active' AND idle_minutes > 0
              AND last_activity_at + idle_minutes * 60000 < ?`,
        )
        .all(nowTs)
        .map(roomPublic);
    },

    // ── Per-owner policies (facade invitation answering) ─────────────────────
    ownerPolicyGet(email) {
      const row = db.prepare(`SELECT * FROM zy_owner_policies WHERE email = ?`).get(email);
      return row ? JSON.parse(row.policies) : {};
    },
    ownerPolicySet(email, patch) {
      const merged = { ...this.ownerPolicyGet(email), ...patch };
      db.prepare(
        `INSERT INTO zy_owner_policies (email, policies) VALUES (?, ?)
         ON CONFLICT(email) DO UPDATE SET policies = excluded.policies`,
      ).run(email, JSON.stringify(merged));
      return merged;
    },

    // ── Members ──────────────────────────────────────────────────────────────
    memberAdd({ roomId, kind, ref, onBehalfOf = null, display = "", alias = "", historyGrant = "join_from", invitedBy = "", presence = null, voice = null }) {
      const memberId = id("mem");
      const pres = presence ?? (kind === "facade" ? "on_duty" : "active");
      db.prepare(
        `INSERT INTO zy_room_members
          (id, room_id, kind, ref, on_behalf_of, display, alias, history_grant, presence, invited_by, joined_at, voice)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(memberId, roomId, kind, ref, onBehalfOf, display, alias, historyGrant, pres, invitedBy, now(), voice ? JSON.stringify(voice) : null);
      return memberPublic(q.memberById.get(memberId));
    },
    memberFor(roomId, kind, ref) {
      return memberPublic(q.memberByRef.get(roomId, kind, ref));
    },
    memberById(memberId) {
      return memberPublic(q.memberById.get(memberId));
    },
    // INSERT-if-absent: the (room,kind,ref) uniqueness is the idempotency —
    // returns the live row either way.
    memberEnsure(args) {
      const existing = q.memberByRef.get(args.roomId, args.kind, args.ref);
      if (existing) return memberPublic(existing);
      return this.memberAdd(args);
    },
    // Guest → user merge (website-embed identify): keep the SAME row id so
    // message attribution history carries over byte-for-byte; the room's
    // (kind, ref) uniqueness still guards the seat. If the user principal is
    // already in the room (e.g. same email linked via IM or already joined),
    // fold this guest row into that user row instead of colliding on UNIQUE.
    memberUpgradeToUser(memberId, { email, display }) {
      const emailNorm = String(email ?? "").trim().toLowerCase();
      const member = this.memberById(memberId);
      if (!member || !emailNorm) return this.memberById(memberId);
      const existing = q.memberByRef.get(member.roomId, "user", emailNorm);
      if (existing && existing.id !== member.id) {
        return this.memberMergeInto({ roomId: member.roomId, fromMemberId: member.id, toMemberId: existing.id });
      }
      db.prepare(
        `UPDATE zy_room_members SET kind = 'user', ref = ?, display = CASE WHEN ? <> '' THEN ? ELSE display END, presence = 'active', state = 'active', left_at = NULL WHERE id = ?`,
      ).run(emailNorm, String(display ?? "").trim(), String(display ?? "").trim(), memberId);
      return memberPublic(q.memberById.get(memberId));
    },
    // Fold one seat into another when both rows represent the same human
    // (e.g. a linked IM guest seat meeting an existing site/user seat). The
    // target row keeps its id; messages/attachments/read-position/meeting rows
    // move over so the room's history has ONE principal, not two.
    memberMergeInto({ roomId, fromMemberId, toMemberId }) {
      const from = this.memberById(fromMemberId);
      const to = this.memberById(toMemberId);
      if (!from || !to || from.roomId !== roomId || to.roomId !== roomId || from.id === to.id) return to ?? null;
      const merge = db.transaction(() => {
        db.prepare(`UPDATE zy_room_messages SET sender_member_id = ? WHERE room_id = ? AND sender_member_id = ?`).run(to.id, roomId, from.id);
        db.prepare(`UPDATE zy_room_attachments SET owner_member_id = ? WHERE room_id = ? AND owner_member_id = ?`).run(to.id, roomId, from.id);
        const reads = db
          .prepare(`SELECT last_seq FROM zy_seat_reads WHERE room_id = ? AND member_id IN (?, ?)`)
          .all(roomId, from.id, to.id);
        const maxSeq = reads.reduce((m, r) => Math.max(m, Number(r.last_seq) || 0), 0);
        if (maxSeq > 0) {
          db.prepare(
            `INSERT INTO zy_seat_reads (room_id, member_id, last_seq, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(room_id, member_id) DO UPDATE SET last_seq = CASE WHEN excluded.last_seq > zy_seat_reads.last_seq THEN excluded.last_seq ELSE zy_seat_reads.last_seq END, updated_at = excluded.updated_at`,
          ).run(roomId, to.id, maxSeq, now());
        }
        db.prepare(`DELETE FROM zy_seat_reads WHERE room_id = ? AND member_id = ?`).run(roomId, from.id);
        try {
          db.prepare(`UPDATE zy_meeting_participants SET member_id = ?, member_ref = ? WHERE member_id = ?`).run(to.id, to.ref, from.id);
        } catch (err) {
          // SQLite's `UPDATE OR IGNORE` and PG both mean "leave the conflicting
          // participant row alone"; the duplicate is dropped below either way.
          if (!isUniqueViolation(err)) throw err;
        }
        db.prepare(`DELETE FROM zy_meeting_participants WHERE member_id = ?`).run(from.id);
        db.prepare(`DELETE FROM zy_room_members WHERE id = ?`).run(from.id);
      });
      merge();
      return this.memberById(to.id);
    },
    // Upgrade-or-merge a seat to the user principal `email` in a room. If the
    // user seat already exists, the guest row is folded into it; otherwise the
    // guest row itself becomes the user row (same id → history stays attached).
    memberUnifyWithUser({ roomId, memberId, email, display }) {
      const emailNorm = String(email ?? "").trim().toLowerCase();
      if (!emailNorm) return null;
      const member = this.memberById(memberId);
      if (!member || member.roomId !== roomId) return null;
      const existing = q.memberByRef.get(roomId, "user", emailNorm);
      const target = existing ? memberPublic(existing) : null;
      if (target && target.id !== member.id) return this.memberMergeInto({ roomId, fromMemberId: member.id, toMemberId: target.id });
      if (target) return target;
      const cleanDisplay = String(display ?? "").trim();
      db.prepare(
        `UPDATE zy_room_members
            SET kind = 'user', ref = ?, display = CASE WHEN ? <> '' THEN ? ELSE display END,
                presence = 'active', state = 'active', left_at = NULL
          WHERE id = ?`,
      ).run(emailNorm, cleanDisplay, cleanDisplay, member.id);
      return this.memberById(member.id);
    },

    // ── Cross-channel identity links ────────────────────────────────────────
    // The link is scoped to the workspace owner so an identity claimed by one
    // tenant cannot rewrite seats in another tenant's rooms.
    identityLinkSet({ ownerEmail, email, channel, externalId, display = "" }) {
      const owner = String(ownerEmail ?? "").trim().toLowerCase();
      const target = String(email ?? "").trim().toLowerCase();
      const ch = String(channel ?? "").trim();
      const ext = String(externalId ?? "").trim();
      if (!owner || !target || !ch || !ext) return null;
      const ts = now();
      db.prepare(
        `INSERT INTO zy_identity_links (owner_email, channel, external_id, email, display, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_email, channel, external_id) DO UPDATE SET
           email = excluded.email, display = excluded.display, updated_at = excluded.updated_at`,
      ).run(owner, ch, ext, target, String(display ?? "").trim(), ts, ts);
      return this.identityResolve({ ownerEmail: owner, channel: ch, externalId: ext });
    },
    identityResolve({ ownerEmail, channel, externalId }) {
      const row = db
        .prepare(`SELECT * FROM zy_identity_links WHERE owner_email = ? AND channel = ? AND external_id = ?`)
        .get(String(ownerEmail ?? "").trim().toLowerCase(), String(channel ?? "").trim(), String(externalId ?? "").trim());
      return row
        ? {
            ownerEmail: row.owner_email,
            channel: row.channel,
            externalId: row.external_id,
            email: row.email,
            display: row.display,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          }
        : null;
    },
    identityLinksOf({ ownerEmail, email }) {
      return db
        .prepare(`SELECT * FROM zy_identity_links WHERE owner_email = ? AND email = ? ORDER BY created_at ASC`)
        .all(String(ownerEmail ?? "").trim().toLowerCase(), String(email ?? "").trim().toLowerCase())
        .map((row) => ({
          ownerEmail: row.owner_email,
          channel: row.channel,
          externalId: row.external_id,
          email: row.email,
          display: row.display,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
    },
    identityLinkRemove({ ownerEmail, email, channel, externalId }) {
      return (
        db
          .prepare(`DELETE FROM zy_identity_links WHERE owner_email = ? AND email = ? AND channel = ? AND external_id = ?`)
          .run(
            String(ownerEmail ?? "").trim().toLowerCase(),
            String(email ?? "").trim().toLowerCase(),
            String(channel ?? "").trim(),
            String(externalId ?? "").trim(),
          ).changes > 0
      );
    },
    // (roomId, chatKey) pairs where this owner's rooms have seen IM messages
    // from a platform. Used when an identity link is created, to retrofit the
    // guest seats already sitting in the owner's rooms.
    imChatKeysForPlatform({ ownerEmail, platform }) {
      return db
        .prepare(
          `SELECT DISTINCT m.room_id AS roomId, json_extract(m.meta, '$.im.chatKey') AS chatKey
             FROM zy_room_messages m JOIN zy_rooms r ON r.id = m.room_id
            WHERE r.owner_email = ?
              AND json_extract(m.meta, '$.im.platform') = ?
              AND json_extract(m.meta, '$.im.chatKey') IS NOT NULL`,
        )
        .all(String(ownerEmail ?? "").trim().toLowerCase(), String(platform ?? "").trim())
        .filter((r) => r.chatKey);
    },
    // ── Meeting capture (add-meeting-capture) ────────────────────────────────
    /** Open a meeting in a room. One room may hold many, in sequence. */
    meetingCreate({ roomId, title = "", ownerEmail }) {
      const meetingId = id("zym");
      // The media room name is derived from the meeting id: stable, unique, and
      // not guessable-before-creation. A meeting and its LiveKit room are one
      // object — the worker resolves the room by looking the meeting up.
      const livekitRoom = `mtg-${meetingId}`;
      db.prepare(
        `INSERT INTO zy_meetings (id, room_id, title, owner_email, status, created_at, livekit_room)
         VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      ).run(meetingId, roomId, title, ownerEmail, now(), livekitRoom);
      return meetingPublic(q.meetingById.get(meetingId));
    },
    meetingGet(meetingId) {
      return meetingPublic(q.meetingById.get(meetingId));
    },
    meetingsOf(roomId) {
      return q.meetingByRoom.all(roomId).map(meetingPublic);
    },
    /**
     * Join = claim YOUR stream. Idempotent per (meeting, member): the second
     * join returns the same row, so a double tap cannot create a second stream
     * (design D3 — "one person, one stream" is the model, not a UI detail).
     *
     * The member is resolved by the CALLER from the room's own membership; this
     * function must never accept a ref the room does not know, or "joined"
     * would become a client-side claim.
     */
    meetingJoin({ meetingId, member }) {
      const existing = q.participantByRef.get(meetingId, member.ref);
      if (existing) return { participant: participantPublic(existing), created: false };
      db.prepare(
        `INSERT INTO zy_meeting_participants (meeting_id, member_id, member_ref, capture_id, state, joined_at)
         VALUES (?, ?, ?, NULL, 'joined', ?)`,
      ).run(meetingId, member.id, member.ref, now());
      return { participant: participantPublic(q.participantByRef.get(meetingId, member.ref)), created: true };
    },
    /** Attach the platform capture that carries this stream's audio. */
    meetingSetCapture({ meetingId, memberRef, captureId }) {
      db.prepare(`UPDATE zy_meeting_participants SET capture_id = ? WHERE meeting_id = ? AND member_ref = ?`).run(
        captureId,
        meetingId,
        memberRef,
      );
      return participantPublic(q.participantByRef.get(meetingId, memberRef));
    },
    /** joined → finished | abandoned. Terminal states are not undone. */
    meetingSetStreamState({ meetingId, memberRef, state }) {
      db.prepare(
        `UPDATE zy_meeting_participants
            SET state = ?, finished_at = CASE WHEN ? IN ('finished','abandoned') THEN ? ELSE finished_at END
          WHERE meeting_id = ? AND member_ref = ?`,
      ).run(state, state, now(), meetingId, memberRef);
      return participantPublic(q.participantByRef.get(meetingId, memberRef));
    },
    meetingParticipants(meetingId) {
      return q.participantsByMeeting.all(meetingId).map(participantPublic);
    },
    /** End = stop accepting joins. It does NOT cascade into captures (D6). */
    meetingEnd(meetingId) {
      db.prepare(`UPDATE zy_meetings SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'open'`).run(
        now(),
        meetingId,
      );
      return meetingPublic(q.meetingById.get(meetingId));
    },
    /**
     * End open meetings older than `cutoffTs` (epoch ms). Meetings are live
     * capture sessions; a room that never idles (idle_minutes=0) otherwise
     * keeps a months-old meeting "open" forever. Returns the closed
     * `{ id, roomId }` rows so callers can emit `meeting_ended` events.
     */
    meetingEndStale(cutoffTs) {
      const rows = db.prepare(`SELECT id, room_id FROM zy_meetings WHERE status = 'open' AND created_at < ?`).all(cutoffTs);
      if (!rows.length) return [];
      const at = now();
      const tx = db.transaction(() => {
        const end = db.prepare(`UPDATE zy_meetings SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'open'`);
        for (const row of rows) end.run(at, row.id);
      });
      tx();
      return rows.map((row) => ({ id: row.id, roomId: row.room_id }));
    },
    /**
     * Record one written segment (add-ai-native-meeting 4.2).
     *
     * APPEND-ONLY and idempotent per key: the worker retries an upload when the
     * platform's answer is lost, and a retry must not double-count a file. The
     * object key is the identity, because it names the segment.
     *
     * Returns the full list after the append so the caller can answer with what
     * the platform now believes was recorded — not with what it hoped.
     */
    meetingRecordingAppend(meetingId, entry = {}) {
      const row = q.meetingById.get(meetingId);
      if (!row) return null;
      let list = [];
      try { list = row.recording ? JSON.parse(row.recording) : []; } catch { list = []; }
      if (!Array.isArray(list)) list = [];
      const key = String(entry.key ?? "");
      if (!key) return list;
      const at = list.findIndex((x) => x && x.key === key);
      const next = {
        memberRef: String(entry.memberRef ?? "").toLowerCase() || null,
        key,
        bytes: Number(entry.bytes) || 0,
        durationMs: Number(entry.durationMs) || 0,
        at: now(),
      };
      if (at >= 0) list[at] = { ...list[at], ...next };
      else list.push(next);
      db.prepare(`UPDATE zy_meetings SET recording = ? WHERE id = ?`).run(JSON.stringify(list), meetingId);
      return list;
    },
    /** The segments recorded for this meeting. null = the meeting never recorded. */
    meetingRecording(meetingId) {
      const row = q.meetingById.get(meetingId);
      if (!row) return null;
      if (!row.recording) return null;
      try {
        const list = JSON.parse(row.recording);
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    },
    /** Is there an open meeting in this room that already has this person? */
    meetingOpenForMember({ roomId, memberRef }) {
      const open = q.openMeetingsByRoom.all(roomId);
      for (const m of open) {
        const p = q.participantByRef.get(m.id, memberRef);
        if (p) return { meeting: meetingPublic(m), participant: participantPublic(p) };
      }
      return null;
    },

    membersOf(roomId) {
      return q.membersByRoom.all(roomId).map(memberPublic);
    },
    memberSetState(memberId, state) {
      if (state === "active") {
        db.prepare(`UPDATE zy_room_members SET state = ?, left_at = NULL WHERE id = ?`).run(state, memberId);
      } else {
        db.prepare(`UPDATE zy_room_members SET state = ?, left_at = ? WHERE id = ?`).run(state, now(), memberId);
      }
      return memberPublic(q.memberById.get(memberId));
    },
    memberSetPresence(memberId, presence) {
      db.prepare(`UPDATE zy_room_members SET presence = ? WHERE id = ?`).run(presence, memberId);
      return memberPublic(q.memberById.get(memberId));
    },
    // 座席音色（add-room-voice-and-catalog）：null 清除 = 回落到岗位/部署默认。
    memberSetVoice(memberId, voice) {
      db.prepare(`UPDATE zy_room_members SET voice = ? WHERE id = ?`).run(voice ? JSON.stringify(voice) : null, memberId);
      return memberPublic(q.memberById.get(memberId));
    },

    // ── Invites ──────────────────────────────────────────────────────────────
    // Idempotent on idem_key (retried PRs replay the same row) and one pending
    // per (room, kind, ref): a second distinct invite for the same target
    // hands back the existing pending row instead of duplicating.
    inviteCreate(inv) {
      const dup = q.inviteByIdem.get(inv.idemKey);
      if (dup) return { invite: invitePublic(dup), replay: true };
      try {
        return { invite: invitePublic(createInviteTx(inv)), replay: false };
      } catch (err) {
        if (isUniqueViolation(err)) {
          const pending = q.invitePending.get(inv.roomId, inv.kind, inv.ref);
          if (pending) return { invite: invitePublic(pending), replay: true };
        }
        throw err;
      }
    },
    inviteGet(inviteId) {
      return invitePublic(q.inviteById.get(inviteId));
    },
    invitesForRoom(roomId) {
      return db
        .prepare(`SELECT * FROM zy_room_invites WHERE room_id = ? ORDER BY created_at, id`)
        .all(roomId)
        .map(invitePublic);
    },
    // The invites a principal may act on: aimed at them as a user, or at a
    // facade/agent seat they own (on_behalf_of).
    invitesPendingForPrincipal(email) {
      return db
        .prepare(
          `SELECT * FROM zy_room_invites
           WHERE state = 'pending'
             AND ((kind = 'user' AND ref = ?) OR (kind IN ('facade', 'agent') AND on_behalf_of = ?))
           ORDER BY created_at DESC`,
        )
        .all(email, email)
        .map(invitePublic);
    },
    invitesForTarget(kind, ref, onBehalfOf = null) {
      return db
        .prepare(
          `SELECT * FROM zy_room_invites
           WHERE kind = ? AND ref = ? AND COALESCE(on_behalf_of, '') = COALESCE(?, '')
             AND state = 'pending' ORDER BY created_at DESC`,
        )
        .all(kind, ref, onBehalfOf)
        .map(invitePublic);
    },
    inviteResolve(inviteId, state) {
      db.prepare(`UPDATE zy_room_invites SET state = ?, resolved_at = ? WHERE id = ? AND state = 'pending'`).run(
        state,
        now(),
        inviteId,
      );
      return invitePublic(q.inviteById.get(inviteId));
    },

    // ── Notifications (in-app unread lane) ─────────────────────────────────
    notificationAdd({ email, type, roomId = null, payload = {} }) {
      const nid = id("ntf");
      db.prepare(
        `INSERT INTO zy_notifications (id, email, type, room_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(nid, email, type, roomId, JSON.stringify(payload), now());
      return nid;
    },
    notificationsFor(email, { unreadOnly = false, limit = 100 } = {}) {
      const publicRow = (r) => ({
        id: r.id,
        type: r.type,
        roomId: r.room_id,
        payload: JSON.parse(r.payload),
        readAt: r.read_at,
        createdAt: r.created_at,
      });
      const base = db
        .prepare(
          `SELECT * FROM zy_notifications WHERE email = ? ${unreadOnly ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(email, limit);
      if (unreadOnly) return base.map(publicRow);
      // …plus every unread row the newest-`limit` window missed
      // (add-zhiyu-mobile-clients 6.2). Without this, a badge can point at
      // nothing: 100 read rows newer than one old unread row put the unread row
      // outside the page, so the panel shows a count with no entry to clear it.
      const seen = new Set(base.map((r) => r.id));
      const extra = db
        .prepare(`SELECT * FROM zy_notifications WHERE email = ? AND read_at IS NULL ORDER BY created_at DESC, id DESC`)
        .all(email)
        .filter((r) => !seen.has(r.id));
      return [...base, ...extra]
        .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : -1))
        .map(publicRow);
    },
    notificationUnreadCount(email) {
      return db.prepare(`SELECT COUNT(*) AS n FROM zy_notifications WHERE email = ? AND read_at IS NULL`).get(email).n;
    },
    // Returns the row it just cleared (or null when it was already read / not
    // this user's), so the caller can act on WHAT was read — the broadcast sync
    // needs the payload's broadcastId and must not re-read the row afterwards
    // (a concurrent read would already have cleared it).
    notificationMarkRead(email, nid) {
      const row = db
        .prepare(`SELECT * FROM zy_notifications WHERE id = ? AND email = ? AND read_at IS NULL`)
        .get(nid, email);
      if (!row) return null;
      db.prepare(`UPDATE zy_notifications SET read_at = ? WHERE id = ? AND email = ? AND read_at IS NULL`).run(
        now(),
        nid,
        email,
      );
      return { id: row.id, type: row.type, roomId: row.room_id, payload: JSON.parse(row.payload) };
    },
    // Bulk clear (openspec: polish-web-surfaces, zhiyu-room 通知与触达): viewing
    // the zhiyu page marks the user's whole unread lane read in one statement.
    // Clear the unread lane, optionally RESTRICTED to a set of types.
    //
    // Why the restriction exists (broadcast-reaches-zhiyu): the zhiyu page
    // clears this lane on mount so the nav badge reaches zero deterministically.
    // That is right for "you were invited / the minutes are ready" — browsing
    // the page IS reading them. It is wrong for a broadcast, which the user has
    // not seen yet: clearing it on arrival means the message is gone before it
    // can be read. Callers that pass no types keep the historical
    // clear-everything behaviour, so the three existing producers are untouched.
    notificationMarkAllRead(email, { types = null } = {}) {
      if (Array.isArray(types) && types.length) {
        const holes = types.map(() => "?").join(", ");
        db.prepare(
          `UPDATE zy_notifications SET read_at = ? WHERE email = ? AND read_at IS NULL AND type IN (${holes})`,
        ).run(now(), email, ...types);
        return;
      }
      db.prepare(`UPDATE zy_notifications SET read_at = ? WHERE email = ? AND read_at IS NULL`).run(now(), email);
    },
    // Clear the notifications a specific room produced for a user of a given
    // type — used when an invite is accepted/declined so its notice clears too.
    notificationMarkReadBy(email, { type, roomId = null }) {
      db.prepare(
        `UPDATE zy_notifications SET read_at = ? WHERE email = ? AND type = ? AND room_id IS ? AND read_at IS NULL`,
      ).run(now(), email, type, roomId);
    },

    // ── Widget tokens (website embed) ────────────────────────────────────────
    widgetTokenCreate({ rowId = null, roomId = "", accountId = null, secHash, fingerprint, allowlist = [], siteSecretHash, kind = "embed", expiresAt = null }) {
      const tid = rowId ?? id("wti");
      const exp = expiresAt === undefined || expiresAt === null || expiresAt === "" ? null : Number(expiresAt);
      db.prepare(
        `INSERT INTO zy_widget_tokens (id, room_id, account_id, sec_hash, fingerprint, allowlist, site_secret_hash, kind, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(tid, roomId, accountId, secHash, fingerprint, JSON.stringify(allowlist), siteSecretHash, kind, Number.isFinite(exp) ? exp : null, now());
      return this.widgetTokenGet(tid);
    },
    widgetTokenGet(tid) {
      const r = db.prepare(`SELECT * FROM zy_widget_tokens WHERE id = ?`).get(tid);
      return r && {
        id: r.id,
        roomId: r.room_id,
        accountId: r.account_id ?? null,
        secHash: r.sec_hash,
        fingerprint: r.fingerprint,
        allowlist: JSON.parse(r.allowlist),
        siteSecretHash: r.site_secret_hash,
        kind: r.kind,
        expiresAt: r.expires_at ?? null,
        revokedAt: r.revoked_at,
        createdAt: r.created_at,
      };
    },
    widgetTokensForRoom(roomId) {
      return db
        .prepare(`SELECT * FROM zy_widget_tokens WHERE room_id = ? ORDER BY created_at DESC`)
        .all(roomId)
        .map((r) => ({
          id: r.id,
          roomId: r.room_id,
          accountId: r.account_id ?? null,
          secHash: r.sec_hash,
          fingerprint: r.fingerprint,
          allowlist: JSON.parse(r.allowlist),
          siteSecretHash: r.site_secret_hash,
          kind: r.kind,
          expiresAt: r.expires_at ?? null,
          createdAt: r.created_at,
          revokedAt: r.revoked_at,
        }));
    },
    widgetTokensForAccount(accountId) {
      return db
        .prepare(`SELECT * FROM zy_widget_tokens WHERE account_id = ? ORDER BY created_at DESC`)
        .all(accountId)
        .map((r) => ({
          id: r.id,
          roomId: r.room_id,
          accountId: r.account_id,
          secHash: r.sec_hash,
          fingerprint: r.fingerprint,
          allowlist: JSON.parse(r.allowlist),
          siteSecretHash: r.site_secret_hash,
          kind: r.kind,
          expiresAt: r.expires_at ?? null,
          createdAt: r.created_at,
          revokedAt: r.revoked_at,
        }));
    },
    widgetTokenSetAllowlist(tid, allowlist) {
      db.prepare(`UPDATE zy_widget_tokens SET allowlist = ? WHERE id = ? AND revoked_at IS NULL`).run(JSON.stringify(allowlist), tid);
      return this.widgetTokenGet(tid);
    },
    widgetTokenRevoke(tid) {
      db.prepare(`UPDATE zy_widget_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(now(), tid);
    },
    widgetTokenRotateSecret(tid, siteSecretHash) {
      db.prepare(`UPDATE zy_widget_tokens SET site_secret_hash = ? WHERE id = ? AND revoked_at IS NULL`).run(siteSecretHash, tid);
      return this.widgetTokenGet(tid);
    },
    widgetNonceBurn(nonce, tokenId) {
      // Single-use: returned true only the first time a nonce is seen.
      try {
        db.prepare(`INSERT INTO zy_widget_nonces (nonce, token_id, created_at) VALUES (?, ?, ?)`).run(nonce, tokenId, now());
        return true;
      } catch {
        return false;
      }
    },
    widgetNoncePurgeOlderThan(thresholdTs) {
      db.prepare(`DELETE FROM zy_widget_nonces WHERE created_at < ?`).run(thresholdTs);
    },

    // ── Team accounts (add-zhiyu-team-account) ───────────────────────────────
    teamAccountCreate({ id: aid = null, fleetId, fleetName = "", ownerEmail, idleMinutes = null, replyCap = null }) {
      const accId = aid ?? id("fd");
      db.prepare(
        `INSERT INTO zy_team_accounts (id, fleet_id, fleet_name, owner_email, idle_minutes, reply_cap, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(accId, fleetId, fleetName, ownerEmail, idleMinutes, replyCap, now());
      return this.teamAccountGet(accId);
    },
    teamAccountGet(aid) {
      const r = db.prepare(`SELECT * FROM zy_team_accounts WHERE id = ?`).get(aid);
      return r && this._teamAccountPublic(r);
    },
    teamAccountsForOwner(email) {
      return db
        .prepare(`SELECT * FROM zy_team_accounts WHERE owner_email = ? ORDER BY created_at DESC`)
        .all(email)
        .map((r) => this._teamAccountPublic(r));
    },
    // Idempotent: revoking an already-revoked account is a no-op, not an error
    // (a management face may double-fire on a slow double-click).
    teamAccountRevoke(aid) {
      db.prepare(`UPDATE zy_team_accounts SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(now(), aid);
      return this.teamAccountGet(aid);
    },
    teamAccountPatch(aid, { idleMinutes, replyCap, fleetName }) {
      if (idleMinutes !== undefined) db.prepare(`UPDATE zy_team_accounts SET idle_minutes = ? WHERE id = ?`).run(idleMinutes, aid);
      if (replyCap !== undefined) db.prepare(`UPDATE zy_team_accounts SET reply_cap = ? WHERE id = ?`).run(replyCap, aid);
      if (fleetName !== undefined) db.prepare(`UPDATE zy_team_accounts SET fleet_name = ? WHERE id = ?`).run(fleetName, aid);
      return this.teamAccountGet(aid);
    },
    // Which room did this account most recently open for this visitor? The
    // guest pass carries (accountId, ref); on a return visit we look for the
    // member row that pass already created inside an account-opened room, so a
    // conversation is not restarted in a fresh room on every page load.
    accountRoomForVisitor(accountId, ref) {
      const r = db
        .prepare(
          `SELECT room_id FROM zy_room_members
            WHERE kind = 'guest' AND ref = ? AND room_id IN (SELECT id FROM zy_rooms WHERE account_id = ?)
            ORDER BY joined_at DESC LIMIT 1`,
        )
        .get(ref, accountId);
      return r?.room_id ?? null;
    },
    // Every room this account opened (newest first). The IM lane uses it to
    // find the room a given group already lives in — one chat is one room, and
    // the derived title is the key (no join table needed).
    roomsOfAccount(accountId) {
      return db
        .prepare(`SELECT * FROM zy_rooms WHERE account_id = ? ORDER BY last_activity_at DESC`)
        .all(accountId)
        .map(roomPublic);
    },
    _teamAccountPublic(r) {
      return {
        id: r.id,
        fleetId: r.fleet_id,
        fleetName: r.fleet_name,
        ownerEmail: r.owner_email,
        idleMinutes: r.idle_minutes,
        replyCap: r.reply_cap,
        createdAt: r.created_at,
        revokedAt: r.revoked_at ?? null,
      };
    },

    // ── Mobile→web hand-off links (add-zhiyu-mobile-clients 5.1/5.2) ────────
    deepLinkCreate({ id: did, roomId, purpose, secHash, createdBy, expiresAt }) {
      db.prepare(
        `INSERT INTO zy_deeplinks (id, room_id, purpose, sec_hash, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(did, roomId, purpose, secHash, createdBy, now(), expiresAt);
      return this.deepLinkGet(did);
    },
    deepLinkGet(did) {
      const r = db.prepare(`SELECT * FROM zy_deeplinks WHERE id = ?`).get(did);
      return (
        r && {
          id: r.id,
          roomId: r.room_id,
          purpose: r.purpose,
          secHash: r.sec_hash,
          createdBy: r.created_by,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
          usedAt: r.used_at,
          usedBy: r.used_by,
        }
      );
    },
    /**
     * Burn the link and return its row — or null if it was already used or has
     * expired.
     *
     * The single-use property is the UPDATE's own WHERE clause, not a read
     * followed by a write: two opens racing on the same link produce exactly
     * one `changes === 1` and one winner (5.2). A read-then-write would let both
     * see `used_at IS NULL` and both proceed.
     */
    deepLinkRedeem(did, { usedBy = null } = {}) {
      const row = this.deepLinkGet(did);
      if (!row) return null;
      const res = db
        .prepare(`UPDATE zy_deeplinks SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
        .run(now(), usedBy, did, now());
      return res.changes === 1 ? row : null;
    },
    deepLinksForRoom(roomId) {
      return db
        .prepare(`SELECT * FROM zy_deeplinks WHERE room_id = ? ORDER BY created_at DESC`)
        .all(roomId)
        .map((r) => ({
          id: r.id,
          roomId: r.room_id,
          purpose: r.purpose,
          createdBy: r.created_by,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
          usedAt: r.used_at,
          usedBy: r.used_by,
        }));
    },

    // ── Fleet subscriptions (add-zhiyu-team-memory 刀B) ─────────────────────
    fleetSubAdd({ roomId, fleetId, fleetName, ownerEmail }) {
      const existing = db.prepare(`SELECT * FROM zy_fleet_subs WHERE room_id = ? AND fleet_id = ?`).get(roomId, fleetId);
      if (existing) return this._fleetSubPublic(existing); // idempotent
      const row = {
        id: `fs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        room_id: roomId,
        fleet_id: fleetId,
        fleet_name: fleetName,
        owner_email: ownerEmail,
        created_at: now(),
      };
      db.prepare(
        `INSERT INTO zy_fleet_subs (id, room_id, fleet_id, fleet_name, owner_email, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(row.id, row.room_id, row.fleet_id, row.fleet_name, row.owner_email, row.created_at);
      return this._fleetSubPublic(row);
    },
    fleetSubsOf(roomId) {
      return db
        .prepare(`SELECT * FROM zy_fleet_subs WHERE room_id = ? ORDER BY created_at`)
        .all(roomId)
        .map((r) => this._fleetSubPublic(r));
    },
    fleetSubsAll() {
      // Room status rides along (D4): the bridge gates on it, and a subscription
      // view without its room's state is how "events into an ended room"
      // happened in the first place.
      return db
        .prepare(
          `SELECT s.*, r.status AS room_status FROM zy_fleet_subs s
           LEFT JOIN zy_rooms r ON r.id = s.room_id
           ORDER BY s.created_at`,
        )
        .all()
        .map((r) => this._fleetSubPublic(r));
    },
    fleetSubRemove(roomId, subId) {
      const row = db.prepare(`SELECT * FROM zy_fleet_subs WHERE room_id = ? AND id = ?`).get(roomId, subId);
      if (!row) return null;
      db.prepare(`DELETE FROM zy_fleet_subs WHERE room_id = ? AND id = ?`).run(roomId, subId);
      return this._fleetSubPublic(row);
    },
    // Consume one sampling round for one subscription (D2). `consume(current)`
    // receives the persisted watermark (or null on first sight) and returns
    // `{ rows:[{kind,content,meta}], next }` — the rows that are genuinely new
    // (rendered + rate-limited by the caller) and the watermark to persist.
    // Rows and watermark move inside one transaction, and the watermark update
    // is conditional on the value we read, so a racing writer rolls back
    // instead of double-writing the same event.
    fleetSubConsume(roomId, fleetId, consume) {
      const tx = db.transaction(() => {
        const row = db
          .prepare(`SELECT id, watermark FROM zy_fleet_subs WHERE room_id = ? AND fleet_id = ?`)
          .get(roomId, fleetId);
        if (!row) return { ok: false, reason: "no-sub" };
        let current = null;
        if (row.watermark) {
          try {
            current = JSON.parse(row.watermark);
          } catch {
            current = null; // unreadable watermark = never baselined, never fatal
          }
        }
        const decision = consume(current);
        if (!decision) return { ok: true, written: 0, watermark: current };
        const rows = decision.rows ?? [];
        for (const r of rows) {
          const seq = q.maxSeq.get(roomId).m + 1;
          db.prepare(
            `INSERT INTO zy_room_messages
             (room_id, seq, kind, sender_member_id, from_agent, visibility, content, meta, provenance, reply_to_seq, created_at)
             VALUES (?, ?, ?, NULL, 0, 'shared', ?, ?, 'fleet-room-bridge', NULL, ?)`,
          ).run(roomId, seq, r.kind ?? "system", r.content ?? "", r.meta ? JSON.stringify(r.meta) : null, toEpochMs(r.createdAt, now()));
        }
        const next = decision.next ?? current;
        const nextJson = next === null ? null : JSON.stringify(next);
        const changed = db
          .prepare(`UPDATE zy_fleet_subs SET watermark = ? WHERE id = ? AND COALESCE(watermark, '') = ?`)
          .run(nextJson, row.id, row.watermark ?? "").changes;
        if (!changed) {
          const err = new Error("watermark race");
          err.code = "WATERMARK_RACE";
          throw err;
        }
        return { ok: true, written: rows.length, watermark: next };
      });
      try {
        return tx();
      } catch (err) {
        if (err?.code === "WATERMARK_RACE") return { ok: false, reason: "race" };
        throw err;
      }
    },
    _fleetSubPublic(r) {
      return {
        id: r.id,
        roomId: r.room_id,
        fleetId: r.fleet_id,
        fleetName: r.fleet_name,
        ownerEmail: r.owner_email,
        createdAt: r.created_at,
        roomStatus: r.room_status ?? null,
        watermark: r.watermark ?? null,
      };
    },

    // ── Messages ────────────────────────────────────────────────────────────
    // seq allocation is max+1 inside the same write statement's transaction —
    // the sync PG bridge runs transactions single-writer, so two appends can
    // never interleave a seq.
    messageAppend({ roomId, kind, senderMemberId = null, fromAgent = 0, visibility = "shared", content = "", meta = null, provenance = null, replyToSeq = null, createdAt = null, clientMsgId = null, sourceMessageId = null }) {
      const ts = toEpochMs(createdAt, now());
      const sourceId = sourceMessageId != null ? String(sourceMessageId).trim().slice(0, 200) || null : null;
      const appendTx = db.transaction(() => {
        // A client retry reuses clientMsgId: return the first row instead of
        // appending a second one (and re-dispatching / re-billing its turn).
        if (clientMsgId != null) {
          const existing = db
            .prepare(
              `SELECT seq FROM zy_room_messages
               WHERE room_id = ? AND sender_member_id IS ? AND client_msg_id = ?`,
            )
            .get(roomId, senderMemberId, clientMsgId);
          if (existing) return { seq: existing.seq, duplicate: true };
        }
        // Same source message through another ingress lane: the room keeps the
        // first row (its meta.source.channel is the lane that truly carried it)
        // instead of appending a second copy.
        if (sourceId != null) {
          const existing = db
            .prepare(`SELECT seq FROM zy_room_messages WHERE room_id = ? AND source_message_id = ?`)
            .get(roomId, sourceId);
          if (existing) return { seq: existing.seq, duplicate: true };
        }
        const seq = q.maxSeq.get(roomId).m + 1;
        db.prepare(
          `INSERT INTO zy_room_messages
            (room_id, seq, kind, sender_member_id, from_agent, visibility, content, meta, provenance, reply_to_seq, created_at, client_msg_id, source_message_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          roomId,
          seq,
          kind,
          senderMemberId,
          fromAgent ? 1 : 0,
          visibility,
          content,
          meta ? JSON.stringify(meta) : null,
          provenance,
          replyToSeq,
          ts,
          clientMsgId,
          sourceId,
        );
        return { seq, duplicate: false };
      });
      const { seq, duplicate } = appendTx();
      this.roomTouch(roomId);
      if (!duplicate) {
        // In-app notification lane for topic messages (zhiyu-topics iteration 10):
        // every shared human/agent post in a topic reaches the other active user
        // seats through the existing `zy_notifications` inbox. Chat rooms keep
        // their historical notification producers untouched.
        try {
          const room = q.roomById.get(roomId);
          if (room && room.room_kind === "topic" && visibility === "shared" && (kind === "human" || kind === "agent")) {
            const sender = senderMemberId ? q.memberById.get(senderMemberId) : null;
            const senderEmail = sender?.kind === "user" ? String(sender.ref || "").trim().toLowerCase() : "";
            const recipients = new Set(
              db
                .prepare(`SELECT ref FROM zy_room_members WHERE room_id = ? AND kind = 'user' AND state = 'active'`)
                .all(roomId)
                .map((m) => String(m.ref || "").trim().toLowerCase())
                .filter(Boolean),
            );
            const ownerEmail = String(room.owner_email || "").trim().toLowerCase();
            if (ownerEmail) recipients.add(ownerEmail);
            if (senderEmail) recipients.delete(senderEmail);
            const fromLabel =
              sender?.display || sender?.ref || (kind === "agent" ? "agent" : room.owner_email || "human");
            const preview = String(content ?? "")
              .replace(/\*\*/g, "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 160);
            const payload = JSON.stringify({
              roomTitle: room.title || room.id,
              topicId: room.id,
              seq,
              from: fromLabel,
              kind,
              preview,
              source: meta?.source?.channel || null,
            });
            const insertNotification = db.prepare(
              `INSERT INTO zy_notifications (id, email, type, room_id, payload, created_at) VALUES (?, ?, 'topic_message', ?, ?, ?)`,
            );
            const at = Date.now();
            for (const email of recipients) insertNotification.run(id("ntf"), email, roomId, payload, at);
          }
        } catch (err) {
          // Notifications are an ambient lane; a failure here must never break
          // message delivery.
          console.warn(`[zhiyu] topic notification failed for ${roomId}: ${err?.message || err}`);
        }

        bumpComm("messages_total");
        if (kind === "human") {
          bumpComm("human_messages_total");
          if (!pendingHumans.has(roomId)) pendingHumans.set(roomId, ts);
        } else if (kind === "agent" || fromAgent) {
          bumpComm("agent_messages_total");
          const pendingAt = pendingHumans.get(roomId);
          if (pendingAt !== undefined) {
            pendingHumans.delete(roomId);
            const latency = Math.max(0, ts - pendingAt);
            bumpComm("first_response_samples");
            bumpComm("first_response_ms_total", latency);
            bumpCommMax("first_response_ms_max", latency);
          }
        }
      }
      return { seq, row: this.messageAt(roomId, seq), duplicate };
    },
    messageAt(roomId, seq) {
      const m = db.prepare(`SELECT * FROM zy_room_messages WHERE room_id = ? AND seq = ?`).get(roomId, seq);
      return m && this._messagePublic(m);
    },
    // Cross-channel dedup lookup (us-zhiyu-message-dedup): ingest lanes call
    // this BEFORE creating a seat or dispatching a turn, so an echo arriving
    // through the other lane is acknowledged against the existing row.
    messageBySourceMessageId(roomId, sourceMessageId) {
      const sourceId = String(sourceMessageId ?? "").trim();
      if (!sourceId) return null;
      const m = db
        .prepare(`SELECT * FROM zy_room_messages WHERE room_id = ? AND source_message_id = ?`)
        .get(roomId, sourceId);
      return m ? this._messagePublic(m) : null;
    },
    // Merge a patch into the row's `meta` (zhiyu-room-attachments: the
    // attachment reference lands on the row it rides, so every reader finds it
    // the same way — no second lookup table to keep in step).
    messagePatchMeta(roomId, seq, patch) {
      const m = db.prepare(`SELECT meta FROM zy_room_messages WHERE room_id = ? AND seq = ?`).get(roomId, seq);
      if (!m) return null;
      let base = {};
      try {
        base = m.meta ? JSON.parse(m.meta) : {};
      } catch {
        base = {};
      }
      db.prepare(`UPDATE zy_room_messages SET meta = ? WHERE room_id = ? AND seq = ?`).run(
        JSON.stringify({ ...base, ...patch }),
        roomId,
        seq,
      );
      return this.messageAt(roomId, seq);
    },
    // Pinned conclusions on a topic. A message stays the source of truth; the
    // pin columns only mark it, so unpinning loses nothing.
    messagePin(roomId, seq, { pinned = true, kind = "conclusion", by = "" } = {}) {
      const existing = db.prepare(`SELECT seq FROM zy_room_messages WHERE room_id = ? AND seq = ?`).get(roomId, Number(seq));
      if (!existing) return null;
      if (pinned) {
        db.prepare(
          `UPDATE zy_room_messages
              SET pinned = 1, pin_kind = ?, pinned_at = ?, pinned_by = ?
            WHERE room_id = ? AND seq = ?`,
        ).run(kind === "important" ? "important" : "conclusion", now(), String(by || ""), roomId, Number(seq));
      } else {
        db.prepare(
          `UPDATE zy_room_messages SET pinned = 0, pin_kind = NULL, pinned_at = NULL, pinned_by = NULL
            WHERE room_id = ? AND seq = ?`,
        ).run(roomId, Number(seq));
      }
      return this.messageAt(roomId, seq);
    },
    pinnedMessages(roomId) {
      return db
        .prepare(
          `SELECT * FROM zy_room_messages
            WHERE room_id = ? AND pinned = 1
            ORDER BY COALESCE(pinned_at, created_at) ASC, seq ASC`,
        )
        .all(roomId)
        .map((m) => this._messagePublic(m));
    },

    // ── Topic plugins (zhiyu-topics + open-connector-mt) ────────────────────
    // Credentials stay inside OpenConnector; here we only keep routing,
    // templates, run logs, and a hashed inbound token.
    pluginCreate({
      roomId,
      name = "",
      provider,
      actionId,
      connectionName = null,
      direction = "outbound",
      inputTemplate = null,
      config = null,
      inboundTokenHash = null,
      createdBy = "",
    }) {
      const pluginId = id("zyp");
      const ts = now();
      db.prepare(
        `INSERT INTO zy_topic_plugins
          (id, room_id, name, provider, action_id, connection_name, direction, input_template, config, inbound_token_hash, enabled, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(
        pluginId,
        roomId,
        String(name ?? "").trim().slice(0, 120),
        String(provider ?? "").trim().slice(0, 80),
        String(actionId ?? "").trim().slice(0, 200),
        connectionName ? String(connectionName).trim().slice(0, 120) : null,
        direction === "inbound" || direction === "both" ? direction : "outbound",
        inputTemplate === null || inputTemplate === undefined
          ? null
          : typeof inputTemplate === "string"
            ? inputTemplate
            : JSON.stringify(inputTemplate),
        config === null || config === undefined
          ? null
          : typeof config === "string"
            ? config
            : JSON.stringify(config),
        inboundTokenHash || null,
        String(createdBy ?? "").trim(),
        ts,
        ts,
      );
      return this.pluginGet(pluginId);
    },
    pluginGet(pluginId) {
      return this.pluginPublic(db.prepare(`SELECT * FROM zy_topic_plugins WHERE id = ?`).get(pluginId));
    },
    pluginRaw(pluginId) {
      return db.prepare(`SELECT * FROM zy_topic_plugins WHERE id = ?`).get(pluginId) || null;
    },
    pluginsOf(roomId) {
      return db
        .prepare(`SELECT * FROM zy_topic_plugins WHERE room_id = ? ORDER BY created_at ASC, rowid ASC`)
        .all(roomId)
        .map((r) => this.pluginPublic(r));
    },
    pluginUpdate(pluginId, patch = {}) {
      const cur = db.prepare(`SELECT * FROM zy_topic_plugins WHERE id = ?`).get(pluginId);
      if (!cur) return null;
      const pick = (key, fallback) => (patch[key] === undefined ? fallback : patch[key]);
      const inputTemplate = pick("inputTemplate", cur.input_template);
      const config = pick("config", cur.config);
      const direction = pick("direction", cur.direction);
      db.prepare(
        `UPDATE zy_topic_plugins
            SET name = ?, connection_name = ?, direction = ?, input_template = ?, config = ?,
                inbound_token_hash = ?, enabled = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        String(pick("name", cur.name) ?? "").trim().slice(0, 120),
        pick("connectionName", cur.connection_name) ? String(pick("connectionName", cur.connection_name)).trim().slice(0, 120) : null,
        direction === "inbound" || direction === "both" ? direction : "outbound",
        inputTemplate === null || inputTemplate === undefined
          ? null
          : typeof inputTemplate === "string"
            ? inputTemplate
            : JSON.stringify(inputTemplate),
        config === null || config === undefined
          ? null
          : typeof config === "string"
            ? config
            : JSON.stringify(config),
        patch.inboundTokenHash !== undefined ? patch.inboundTokenHash : cur.inbound_token_hash,
        patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0,
        now(),
        pluginId,
      );
      return this.pluginGet(pluginId);
    },
    pluginDelete(pluginId) {
      const tx = db.transaction(() => {
        db.prepare(`DELETE FROM zy_topic_plugin_runs WHERE plugin_id = ?`).run(pluginId);
        db.prepare(`DELETE FROM zy_topic_inbound WHERE plugin_id = ?`).run(pluginId);
        db.prepare(`DELETE FROM zy_topic_plugin_state WHERE plugin_id = ?`).run(pluginId);
        return db.prepare(`DELETE FROM zy_topic_plugins WHERE id = ?`).run(pluginId).changes > 0;
      });
      return tx();
    },
    pluginStateGet(pluginId) {
      const r = db.prepare(`SELECT * FROM zy_topic_plugin_state WHERE plugin_id = ?`).get(String(pluginId));
      if (!r) return null;
      let checkpoint = null;
      if (r.checkpoint) {
        try {
          checkpoint = JSON.parse(r.checkpoint);
        } catch {
          checkpoint = r.checkpoint;
        }
      }
      return {
        pluginId: r.plugin_id,
        checkpoint,
        lastPolledAt: r.last_polled_at,
        lastError: r.last_error,
        updatedAt: r.updated_at,
      };
    },
    pluginStateSet(pluginId, { checkpoint, lastPolledAt = null, lastError = null } = {}) {
      const existing = db.prepare(`SELECT checkpoint FROM zy_topic_plugin_state WHERE plugin_id = ?`).get(String(pluginId));
      const checkpointJson =
        checkpoint === undefined
          ? (existing?.checkpoint ?? null)
          : checkpoint === null
            ? null
            : typeof checkpoint === "string"
              ? checkpoint
              : JSON.stringify(checkpoint);
      db.prepare(
        `INSERT INTO zy_topic_plugin_state (plugin_id, checkpoint, last_polled_at, last_error, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           checkpoint = excluded.checkpoint,
           last_polled_at = excluded.last_polled_at,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      ).run(
        String(pluginId),
        checkpointJson,
        lastPolledAt === null || lastPolledAt === undefined ? null : Number(lastPolledAt),
        lastError ? String(lastError).slice(0, 500) : null,
        now(),
      );
      return this.pluginStateGet(pluginId);
    },
    pluginsEnabledInbound() {
      return db
        .prepare(`SELECT * FROM zy_topic_plugins WHERE enabled = 1 AND direction IN ('inbound', 'both') ORDER BY created_at ASC, rowid ASC`)
        .all();
    },
    pluginByTokenHash(hash) {
      if (!hash) return null;
      return db.prepare(`SELECT * FROM zy_topic_plugins WHERE inbound_token_hash = ?`).get(String(hash)) || null;
    },
    pluginMarkRun(pluginId, { status, error = null, direction = null } = {}) {
      db.prepare(
        `UPDATE zy_topic_plugins
            SET last_run_at = ?, last_status = ?, last_direction = COALESCE(?, last_direction), last_error = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        now(),
        status ? String(status).slice(0, 32) : null,
        direction === "inbound" || direction === "outbound" ? direction : null,
        error ? String(error).slice(0, 500) : null,
        now(),
        pluginId,
      );
    },
    pluginRunAdd({ pluginId, roomId, direction = "outbound", status, seq = null, request = null, response = null, error = null }) {
      const runId = id("zypr");
      const clip = (v, n) => {
        if (v === null || v === undefined) return null;
        const s = typeof v === "string" ? v : JSON.stringify(v);
        return s.length > n ? `${s.slice(0, n)}…` : s;
      };
      db.prepare(
        `INSERT INTO zy_topic_plugin_runs (id, plugin_id, room_id, direction, status, seq, request, response, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        runId,
        pluginId,
        roomId,
        direction === "inbound" ? "inbound" : "outbound",
        String(status ?? "failed").slice(0, 32),
        seq === null || seq === undefined ? null : Number(seq),
        clip(request, 8000),
        clip(response, 8000),
        clip(error, 1000),
        now(),
      );
      return this.pluginRunGet(runId);
    },
    pluginRunGet(runId) {
      const r = db.prepare(`SELECT * FROM zy_topic_plugin_runs WHERE id = ?`).get(runId);
      return r ? this._pluginRunPublic(r) : null;
    },
    pluginRunsOf(pluginId, limit = 20) {
      const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
      return db
        .prepare(`SELECT * FROM zy_topic_plugin_runs WHERE plugin_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(pluginId, n)
        .map((r) => this._pluginRunPublic(r));
    },
    inboundGet(pluginId, externalId) {
      const r = db
        .prepare(`SELECT * FROM zy_topic_inbound WHERE plugin_id = ? AND external_id = ?`)
        .get(pluginId, String(externalId));
      return r ? { pluginId: r.plugin_id, externalId: r.external_id, roomId: r.room_id, seq: r.seq, createdAt: r.created_at } : null;
    },
    inboundAdd({ pluginId, externalId, roomId, seq = null }) {
      const res = db
        .prepare(`INSERT OR IGNORE INTO zy_topic_inbound (plugin_id, external_id, room_id, seq, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(pluginId, String(externalId), roomId, seq, now());
      return res.changes > 0;
    },

    // ── Topic agent subscriptions ───────────────────────────────────────────
    // A subscription binds a topic to an active agent seat and a cursor
    // (`last_handled_seq`). The sweep turns unseen public messages into one
    // system directive turn; there is no second message/obligation ledger.
    subscriptionCreate({
      roomId,
      name = "",
      targetRef,
      mode = "triage",
      sources = ["inbound", "agent"],
      keywords = [],
      batchSize = 5,
      windowSeconds = 3600,
      instructions = "",
      createdBy = "",
      lastHandledSeq = 0,
    }) {
      const subId = id("zys");
      const ts = now();
      db.prepare(
        `INSERT INTO zy_topic_subscriptions
          (id, room_id, name, target_ref, mode, sources, keywords, batch_size, window_seconds, instructions, enabled, created_by, created_at, updated_at, last_handled_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(
        subId,
        roomId,
        String(name ?? "").trim().slice(0, 120),
        String(targetRef ?? "").trim().slice(0, 200),
        mode === "digest" ? "digest" : "triage",
        JSON.stringify(Array.isArray(sources) ? sources : ["inbound", "agent"]),
        JSON.stringify(Array.isArray(keywords) ? keywords : []),
        Math.max(1, Math.min(Number(batchSize) || 5, 50)),
        Math.max(30, Math.min(Number(windowSeconds) || 3600, 86_400)),
        String(instructions ?? "").trim().slice(0, 2000),
        String(createdBy ?? "").trim(),
        ts,
        ts,
        Math.max(0, Number(lastHandledSeq) || 0),
      );
      return this.subscriptionGet(subId);
    },
    subscriptionRaw(subId) {
      return db.prepare(`SELECT * FROM zy_topic_subscriptions WHERE id = ?`).get(String(subId)) || null;
    },
    subscriptionGet(subId) {
      return this.subscriptionPublic(this.subscriptionRaw(subId));
    },
    subscriptionsOf(roomId) {
      return db
        .prepare(`SELECT * FROM zy_topic_subscriptions WHERE room_id = ? ORDER BY created_at ASC, rowid ASC`)
        .all(roomId)
        .map((r) => this.subscriptionPublic(r));
    },
    subscriptionsEnabled() {
      return db
        .prepare(`SELECT * FROM zy_topic_subscriptions WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC`)
        .all()
        .map((r) => this.subscriptionPublic(r));
    },
    subscriptionUpdate(subId, patch = {}) {
      const cur = db.prepare(`SELECT * FROM zy_topic_subscriptions WHERE id = ?`).get(String(subId));
      if (!cur) return null;
      const pick = (key, fallback) => (patch[key] === undefined ? fallback : patch[key]);
      const mode = pick("mode", cur.mode) === "digest" ? "digest" : "triage";
      const sources = pick("sources", cur.sources);
      let sourcesJson;
      if (Array.isArray(sources)) sourcesJson = JSON.stringify(sources);
      else if (typeof sources === "string") {
        try {
          sourcesJson = JSON.stringify(JSON.parse(sources));
        } catch {
          sourcesJson = cur.sources;
        }
      } else sourcesJson = cur.sources;
      const keywords = pick("keywords", cur.keywords);
      let keywordsJson;
      if (Array.isArray(keywords)) keywordsJson = JSON.stringify(keywords);
      else if (typeof keywords === "string") {
        try {
          keywordsJson = JSON.stringify(JSON.parse(keywords));
        } catch {
          keywordsJson = cur.keywords || "[]";
        }
      } else keywordsJson = cur.keywords || "[]";
      const batchSize = Math.max(1, Math.min(Number(pick("batchSize", cur.batch_size)) || 5, 50));
      const windowSeconds = Math.max(30, Math.min(Number(pick("windowSeconds", cur.window_seconds)) || 3600, 86_400));
      db.prepare(
        `UPDATE zy_topic_subscriptions
            SET name = ?, target_ref = ?, mode = ?, sources = ?, keywords = ?, batch_size = ?, window_seconds = ?,
                instructions = ?, enabled = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        String(pick("name", cur.name) ?? "").trim().slice(0, 120),
        String(pick("targetRef", cur.target_ref) ?? "").trim().slice(0, 200),
        mode,
        sourcesJson,
        keywordsJson,
        batchSize,
        windowSeconds,
        String(pick("instructions", cur.instructions) ?? "").trim().slice(0, 2000),
        patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0,
        now(),
        String(subId),
      );
      return this.subscriptionGet(subId);
    },
    subscriptionDelete(subId) {
      return db.prepare(`DELETE FROM zy_topic_subscriptions WHERE id = ?`).run(String(subId)).changes > 0;
    },
    subscriptionMarkRun(subId, { status, error = null, handledSeq = null, at = null } = {}) {
      db.prepare(
        `UPDATE zy_topic_subscriptions
            SET last_run_at = ?, last_status = ?, last_error = ?, last_handled_seq = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        at === null || at === undefined ? now() : Number(at),
        status ? String(status).slice(0, 32) : null,
        error ? String(error).slice(0, 500) : null,
        handledSeq === null || handledSeq === undefined ? db.prepare(`SELECT last_handled_seq FROM zy_topic_subscriptions WHERE id = ?`).get(String(subId))?.last_handled_seq ?? 0 : Number(handledSeq),
        now(),
        String(subId),
      );
      return this.subscriptionGet(subId);
    },
    subscriptionPublic(r) {
      if (!r) return null;
      let sources = [];
      let keywords = [];
      try {
        sources = r.sources ? JSON.parse(r.sources) : [];
      } catch {
        sources = [];
      }
      try {
        keywords = r.keywords ? JSON.parse(r.keywords) : [];
      } catch {
        keywords = [];
      }
      return {
        id: r.id,
        roomId: r.room_id,
        name: r.name,
        targetRef: r.target_ref,
        mode: r.mode === "digest" ? "digest" : "triage",
        sources: Array.isArray(sources) ? sources : [],
        keywords: Array.isArray(keywords) ? keywords.map(String) : [],
        batchSize: r.batch_size,
        windowSeconds: r.window_seconds,
        instructions: r.instructions,
        enabled: Boolean(r.enabled),
        createdBy: r.created_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        lastRunAt: r.last_run_at,
        lastStatus: r.last_status,
        lastError: r.last_error,
        lastHandledSeq: r.last_handled_seq,
      };
    },
    pluginPublic(r) {
      return r
        ? {
            id: r.id,
            roomId: r.room_id,
            name: r.name,
            provider: r.provider,
            actionId: r.action_id,
            connectionName: r.connection_name,
            direction: r.direction,
            inputTemplate: r.input_template ? JSON.parse(r.input_template) : null,
            config: r.config ? JSON.parse(r.config) : null,
            hasInboundToken: Boolean(r.inbound_token_hash),
            enabled: Boolean(r.enabled),
            createdBy: r.created_by,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            lastRunAt: r.last_run_at,
            lastStatus: r.last_status,
            lastDirection: r.last_direction ?? null,
            lastError: r.last_error,
          }
        : null;
    },
    _pluginRunPublic(r) {
      const parse = (v) => {
        if (!v) return null;
        try {
          return JSON.parse(v);
        } catch {
          return v;
        }
      };
      return {
        id: r.id,
        pluginId: r.plugin_id,
        roomId: r.room_id,
        direction: r.direction,
        status: r.status,
        seq: r.seq,
        request: parse(r.request),
        response: parse(r.response),
        error: r.error,
        createdAt: r.created_at,
      };
    },
    messagesAfter(roomId, afterSeq = 0, { viewerMemberId = null, limit = 500 } = {}) {
      const rows = db
        .prepare(
          `SELECT * FROM zy_room_messages
           WHERE room_id = ? AND seq > ?
             AND (visibility = 'shared' OR visibility = ?)
           ORDER BY seq LIMIT ?`,
        )
        .all(roomId, afterSeq, viewerMemberId ? `private:${viewerMemberId}` : null, limit);
      return rows.map((m) => this._messagePublic(m));
    },
    // ── Per-seat read position (add-caas-delivery-contract) ──────────────────
    //
    // `last_seq` only ever moves forward (monotonic): a client that replays an
    // older window must not rewind the position, or a delivery marked consumed
    // would flip back. The UPDATE ... WHERE last_seq < ? does that in one
    // statement, so concurrent pulls cannot regress it either.
    seatReadAdvance(roomId, memberId, seq) {
      if (!roomId || !memberId || !Number.isFinite(Number(seq))) return 0;
      const n = Number(seq);
      db.prepare(
        `INSERT INTO zy_seat_reads (room_id, member_id, last_seq, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, member_id) DO UPDATE
           SET last_seq = CASE WHEN excluded.last_seq > zy_seat_reads.last_seq THEN excluded.last_seq ELSE zy_seat_reads.last_seq END,
               updated_at = excluded.updated_at`,
      ).run(roomId, memberId, n, now());
      return db.prepare(`SELECT last_seq FROM zy_seat_reads WHERE room_id = ? AND member_id = ?`).get(roomId, memberId)?.last_seq ?? 0;
    },
    seatReadPosition(roomId, memberId) {
      return db.prepare(`SELECT last_seq FROM zy_seat_reads WHERE room_id = ? AND member_id = ?`).get(roomId, memberId)?.last_seq ?? 0;
    },
    // Which delivery rows (bridge report lines) a seat has already consumed?
    // Reads the seq of every system row carrying a delivery receipt and compares
    // it to the seat's position. Used by the receipt reconciler, not by the
    // transport — the transport only advances the position.
    seatConsumedDeliveries(roomId, memberId) {
      const pos = db.prepare(`SELECT last_seq FROM zy_seat_reads WHERE room_id = ? AND member_id = ?`).get(roomId, memberId)?.last_seq ?? -1;
      const rows = db
        .prepare(
          `SELECT seq, meta FROM zy_room_messages
           WHERE room_id = ? AND json_extract(meta, '$.delivery') IS NOT NULL`,
        )
        .all(roomId);
      const out = [];
      for (const r of rows) {
        let meta = null;
        try {
          meta = r.meta ? JSON.parse(r.meta) : null;
        } catch {
          meta = null;
        }
        if (!meta?.delivery) continue;
        out.push({ seq: r.seq, idem: meta.delivery.idem, consumed: r.seq <= pos, delivery: meta.delivery });
      }
      return out;
    },
    // Backward window (fix-…-bridge-watermark D6): `seq < beforeSeq`, newest
    // last. Visibility filtering is identical to messagesAfter, so paging can
    // neither leak someone else's private row nor hide the caller's own.
    messagesBefore(roomId, beforeSeq, { viewerMemberId = null, limit = 200 } = {}) {
      const rows = db
        .prepare(
          `SELECT * FROM zy_room_messages
           WHERE room_id = ? AND seq < ?
             AND (visibility = 'shared' OR visibility = ?)
           ORDER BY seq DESC LIMIT ?`,
        )
        .all(roomId, beforeSeq, viewerMemberId ? `private:${viewerMemberId}` : null, limit);
      return rows.reverse().map((m) => this._messagePublic(m));
    },
    // First-screen window: the last `n` visible rows, still ascending.
    messagesTail(roomId, n = 200, opts = {}) {
      return this.messagesBefore(roomId, Number.MAX_SAFE_INTEGER, { ...opts, limit: n });
    },
    // Retention (spec: 空间历史的有界保留). Only ENDED rooms' non-dialogue rows
    // age out — human/agent rows and every private row are product assets that
    // need an explicit delete, never a timeout. dryRun counts without touching.
    pruneRoomSystemRows({ olderThanMs, dryRun = false, batch = 2000 } = {}) {
      const threshold = now() - olderThanMs;
      const where = `room_id IN (SELECT id FROM zy_rooms WHERE status = 'ended')
                       AND kind IN ('system', 'event')
                       AND created_at < ?`;
      const matched = db.prepare(`SELECT COUNT(*) AS n FROM zy_room_messages WHERE ${where}`).get(threshold).n;
      if (dryRun) return { matched, deleted: 0, dryRun: true };
      const del = db.prepare(
        `DELETE FROM zy_room_messages WHERE rowid IN (
           SELECT rowid FROM zy_room_messages WHERE ${where} LIMIT ?
         )`,
      );
      let deleted = 0;
      // Bounded batches: one giant delete would hold the single writer for the
      // whole sweep and stall room traffic behind it.
      for (;;) {
        const n = del.run(threshold, batch).changes;
        deleted += n;
        if (n < batch) break;
      }
      return { matched, deleted, dryRun: false };
    },
    // Housekeeping marker (see zy_meta above). Used by the retention sweep so
    // "last run" survives pod restarts instead of being anchored to boot time.
    metaGet(key) {
      const row = db.prepare(`SELECT value FROM zy_meta WHERE key = ?`).get(key);
      return row ? row.value : null;
    },
    metaSet(key, value) {
      db.prepare(
        `INSERT INTO zy_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(key, String(value), now());
      return String(value);
    },
    // One retention tick: run only when the last run is older than
    // `minIntervalMs` (or never ran). Persisting the marker — rather than
    // scheduling "N minutes after boot" — is what makes the sweep survive the
    // frequent rollouts; a pod that lives 25 minutes still contributes its tick.
    retentionTick({ olderThanMs, minIntervalMs = 20 * 60 * 60 * 1000, key = "retention_last_run" } = {}) {
      const last = Number(this.metaGet(key) ?? 0) || 0;
      const nowTs = now();
      if (last && nowTs - last < minIntervalMs) {
        return { ran: false, sinceLastMs: nowTs - last };
      }
      const out = this.pruneRoomSystemRows({ olderThanMs });
      this.metaSet(key, String(nowTs));
      return { ran: true, ...out };
    },
    _messagePublic(m) {
      return {
        roomId: m.room_id,
        seq: m.seq,
        kind: m.kind,
        senderMemberId: m.sender_member_id,
        fromAgent: Boolean(m.from_agent),
        visibility: m.visibility,
        content: m.content,
        meta: m.meta ? JSON.parse(m.meta) : null,
        provenance: m.provenance,
        replyToSeq: m.reply_to_seq,
        pinned: Boolean(m.pinned),
        pinKind: m.pin_kind ?? null,
        pinnedAt: m.pinned_at ?? null,
        pinnedBy: m.pinned_by ?? null,
        createdAt: m.created_at,
      };
    },
  };
}
