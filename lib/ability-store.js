// ── Ability registry store (PostgreSQL / SQLite fixture compatible) ─────────
//
// Tables live in the existing `packs` schema (same DB handle as pack store):
//   abilities          current pointer: latest / stable + display metadata
//   ability_versions   immutable published versions (manifest JSON + digest)
//   ability_channels   named channel pointers (stable / canary / …)
//   ability_mounts     resolved runtime snapshots for resident & spawn agents
//   ability_mount_events audit trail of mount + refresh changes
//   ability_relations  append-only ability lineage (split/merge/rename/replace/deprecate)
//   ability_spawn_executions immutable spawn snapshots (mount + effective runtime + task)
//
// Pure schema/semver logic lives in packages/facet-kernel/src/ability.js; this
// module is the persistence + resolution host.

import { randomUUID } from "node:crypto";
import {
  abilityDigest,
  compareSemver,
  isValidSemver,
  parseSemver,
  resolveAbilityBindings,
  validateAbilityManifest,
  diffAbilityManifests,
} from "../packages/facet-kernel/src/ability.js";
import { evaluateAbilityPromotion, normalizePromotionPolicy } from "./ability-promotion.js";

// Ordinary work sessions run without an ability mount, but their spawn
// executions still belong in the same observation ledger as mounted spawns.
// The sentinel satisfies mount_id NOT NULL without inventing a mount row; a
// SHA-256 of the canonical empty ability set keeps the snapshot digest honest.
export const NO_ABILITY_MOUNT_ID = "no-ability-mount";
export const EMPTY_ABILITY_SET_DIGEST = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";

function parseJson(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  try { return JSON.parse(String(value)); } catch { return null; }
}

function normalizeAbilityEntries(abilityList) {
  const seen = new Set();
  const entries = [];
  for (const item of Array.isArray(abilityList) ? abilityList : []) {
    let id = "";
    let version = null;
    let digest = null;
    if (typeof item === "string") {
      id = item.trim();
    } else if (item && typeof item === "object") {
      id = typeof item.id === "string" ? item.id.trim() : "";
      version = typeof item.version === "string" && item.version.trim() ? item.version.trim() : null;
      digest = typeof item.digest === "string" && item.digest.trim() ? item.digest.trim() : null;
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, version, digest });
  }
  return entries;
}

function readAbilityEntries(row, abilityIds) {
  const raw = parseJson(row?.ability_entries);
  const parsed = normalizeAbilityEntries(raw);
  if (parsed.length > 0) return parsed;
  return (Array.isArray(abilityIds) ? abilityIds : []).map((id) => ({ id, version: null, digest: null }));
}

export class AbilityStoreError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = "AbilityStoreError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function initSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS abilities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    i18n TEXT,
    owner TEXT,
    domain TEXT,
    latest_version TEXT NOT NULL,
    stable_version TEXT,
    digest TEXT NOT NULL,
    deprecated INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_versions (
    ability_id TEXT NOT NULL,
    version TEXT NOT NULL,
    digest TEXT NOT NULL,
    manifest TEXT NOT NULL,
    published_at TEXT NOT NULL,
    published_by TEXT,
    PRIMARY KEY (ability_id, version)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_channels (
    ability_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (ability_id, channel)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_channel_events (
    id TEXT PRIMARY KEY,
    ability_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    from_version TEXT,
    to_version TEXT NOT NULL,
    reason TEXT,
    actor TEXT,
    at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_rollouts (
    ability_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    version TEXT NOT NULL,
    baseline_version TEXT NOT NULL,
    percentage INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (ability_id, channel)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_mounts (
    id TEXT PRIMARY KEY,
    agent_id TEXT,
    mode TEXT NOT NULL,
    refs TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    digest TEXT NOT NULL,
    mounted_at TEXT NOT NULL,
    last_refreshed_at TEXT,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_mount_events (
    id TEXT PRIMARY KEY,
    mount_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    from_digest TEXT,
    to_digest TEXT,
    at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_relations (
    id TEXT PRIMARY KEY,
    from_ability_id TEXT NOT NULL,
    from_version TEXT NOT NULL,
    from_digest TEXT NOT NULL,
    to_ability_id TEXT,
    to_version TEXT,
    to_digest TEXT,
    relation TEXT NOT NULL,
    reason TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_spawn_executions (
    id TEXT PRIMARY KEY,
    mount_id TEXT NOT NULL,
    agent_id TEXT,
    task_id TEXT,
    session_id TEXT,
    harness TEXT,
    model TEXT,
    mode TEXT NOT NULL,
    ability_count INTEGER NOT NULL,
    ability_set_digest TEXT NOT NULL,
    abilities TEXT NOT NULL,
    runtime TEXT NOT NULL,
    task TEXT,
    outcome TEXT,
    duration_ms INTEGER,
    tokens INTEGER,
    cost_usd REAL,
    turn_count INTEGER,
    finished_at TEXT,
    error TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_contract_events (
    id TEXT PRIMARY KEY,
    mount_id TEXT,
    agent_id TEXT,
    session_id TEXT,
    task_id TEXT,
    harness TEXT,
    mode TEXT,
    digest TEXT,
    ability_ids TEXT NOT NULL,
    ability_entries TEXT,
    contract TEXT,
    ok INTEGER NOT NULL,
    violations TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ability_grants (
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    permissions TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (scope_type, scope_id)
  )`);
  const abilityColumns = db.prepare("PRAGMA table_info(abilities)").all().map((col) => col?.name);
  if (!abilityColumns.includes("i18n")) {
    db.exec("ALTER TABLE abilities ADD COLUMN i18n TEXT");
  }
  const contractEventColumns = db.prepare("PRAGMA table_info(ability_contract_events)").all().map((col) => col?.name);
  if (!contractEventColumns.includes("ability_entries")) {
    db.exec("ALTER TABLE ability_contract_events ADD COLUMN ability_entries TEXT");
  }
  const executionColumns = db.prepare("PRAGMA table_info(ability_spawn_executions)").all().map((col) => col?.name);
  for (const [column, type] of [
    ["outcome", "TEXT"],
    ["duration_ms", "INTEGER"],
    ["tokens", "INTEGER"],
    ["cost_usd", "REAL"],
    ["turn_count", "INTEGER"],
    ["finished_at", "TEXT"],
    ["error", "TEXT"],
  ]) {
    if (!executionColumns.includes(column)) {
      db.exec(`ALTER TABLE ability_spawn_executions ADD COLUMN ${column} ${type}`);
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS ability_contract_events_created_idx ON ability_contract_events (created_at, id)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_contract_events_mount_idx ON ability_contract_events (mount_id, created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_channel_events_idx ON ability_channel_events (ability_id, channel, at)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_relations_from_idx ON ability_relations (from_ability_id, from_version)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_relations_to_idx ON ability_relations (to_ability_id, to_version)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_spawn_executions_task_idx ON ability_spawn_executions (task_id, created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS ability_spawn_executions_session_idx ON ability_spawn_executions (session_id, created_at)");
}

const ABILITY_RELATIONS = new Set(["split", "merge", "rename", "replace", "deprecate", "archive", "retire"]);
const LIFECYCLE_RELATION_BY_STATUS = { deprecated: "deprecate", archived: "archive", retired: "retire" };
const LIFECYCLE_STATUS_BY_RELATION = { deprecate: "deprecated", archive: "archived", retire: "retired" };
const LIFECYCLE_PRIORITY = { active: 0, deprecated: 1, archived: 2, retired: 3 };

/** 除 active 外的一切生命周期状态都意味着「不要再新挂这个版本」。 */
function lifecycleIsDeprecated(status) {
  return Boolean(status) && status !== "active";
}
const OPTIONAL_TARGET_RELATIONS = new Set(["deprecate", "archive", "retire"]);
const CHANNEL_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const RESERVED_CHANNELS = new Set(["latest"]);

function normalizeRelationRef(input, label) {
  let abilityId = null;
  let version = null;
  if (typeof input === "string") {
    const at = input.lastIndexOf("@");
    if (at > 0) {
      abilityId = input.slice(0, at).trim();
      version = input.slice(at + 1).trim();
    }
  } else if (input && typeof input === "object") {
    abilityId = String(input.abilityId ?? input.id ?? input.ability_id ?? "").trim() || null;
    version = String(input.version ?? "").trim() || null;
  }
  if (!abilityId || !version) {
    throw new AbilityStoreError("ABILITY_RELATION_INVALID", `${label} must identify an exact ability version (abilityId + version)`, { status: 400 });
  }
  return { abilityId, version };
}

export function createAbilityStore({ db, now = () => new Date().toISOString(), newId = () => randomUUID() } = {}) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("createAbilityStore requires a database handle");
  initSchema(db);

  function getVersionRow(abilityId, version) {
    const row = db.prepare("SELECT ability_id, version, digest, manifest, published_at, published_by FROM ability_versions WHERE ability_id = ? AND version = ?").get(abilityId, version);
    if (!row) return null;
    return {
      abilityId: row.ability_id,
      version: row.version,
      digest: row.digest,
      manifest: parseJson(row.manifest),
      publishedAt: row.published_at,
      publishedBy: row.published_by ?? null,
    };
  }

  function listVersionRows(abilityId) {
    return db.prepare("SELECT ability_id, version, digest, manifest, published_at, published_by FROM ability_versions WHERE ability_id = ? ORDER BY published_at DESC").all(abilityId).map((row) => ({
      abilityId: row.ability_id,
      version: row.version,
      digest: row.digest,
      manifest: parseJson(row.manifest),
      publishedAt: row.published_at,
      publishedBy: row.published_by ?? null,
    }));
  }

  /**
   * Derive a version lifecycle from append-only relations. Precedence is
   * retired > archived > deprecated > active; on equal precedence the latest
   * relation wins. A version without any lifecycle relation falls back to
   * `manifest.deprecated === true` → deprecated. Manifests are never rewritten.
   */
  function lifecycleForRow(row) {
    const relations = db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
      FROM ability_relations
      WHERE from_ability_id = ? AND from_version = ? AND relation IN ('deprecate', 'archive', 'retire')
      ORDER BY created_at ASC, id ASC`).all(row.abilityId, row.version);
    let best = null;
    for (const rel of relations) {
      const status = LIFECYCLE_STATUS_BY_RELATION[rel.relation];
      if (!status) continue;
      if (!best || LIFECYCLE_PRIORITY[status] >= LIFECYCLE_PRIORITY[best.status]) {
        best = { status, relation: rel };
      }
    }
    if (best) {
      const rel = best.relation;
      return {
        status: best.status,
        replacedBy: rel.to_ability_id && rel.to_version ? { abilityId: rel.to_ability_id, version: rel.to_version } : null,
        reason: rel.reason ?? null,
        at: rel.created_at ?? null,
        relationId: rel.id ?? null,
      };
    }
    if (row.manifest?.deprecated === true) {
      return { status: "deprecated", replacedBy: null, reason: null, at: row.publishedAt ?? null, relationId: null };
    }
    return { status: "active", replacedBy: null, reason: null, at: null, relationId: null };
  }

  function getVersionLifecycle(abilityId, version) {
    const row = getVersionRow(String(abilityId ?? "").trim(), String(version ?? "").trim());
    if (!row) return null;
    return lifecycleForRow(row);
  }

  function publish({ manifest, publishedBy = null, channel = "stable" } = {}) {
    const check = validateAbilityManifest(manifest);
    if (!check.ok) throw new AbilityStoreError("ABILITY_INVALID", "Invalid ability manifest", { status: 400, details: check.errors });
    const abilityId = manifest.id;
    const version = manifest.version;
    const digest = abilityDigest(manifest);
    const ts = now();
    const existing = getVersionRow(abilityId, version);
    if (existing) {
      if (existing.digest === digest) {
        return { ok: true, unchanged: true, abilityId, version, digest, manifest: existing.manifest, publishedAt: existing.publishedAt, compatibility: existing.manifest?.compatibility ?? null };
      }
      throw new AbilityStoreError("ABILITY_VERSION_IMMUTABLE", `ability '${abilityId}@${version}' is already published with a different digest; publish a new version instead`, { status: 409 });
    }
    const cleanChannel = String(channel || "stable").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(cleanChannel)) throw new AbilityStoreError("ABILITY_CHANNEL_INVALID", "channel must match [a-z][a-z0-9_-]{0,31}", { status: 400 });

    const prevMajors = [...new Set(
      db.prepare("SELECT version FROM ability_versions WHERE ability_id = ?").all(abilityId)
        .map((row) => parseSemver(row.version)?.major)
        .filter((major) => typeof major === "number"),
    )].sort((a, b) => a - b);
    const nextMajor = parseSemver(version).major;
    if (prevMajors.length > 0 && nextMajor > Math.max(...prevMajors) && manifest.compatibility?.breaking !== true) {
      throw new AbilityStoreError(
        "ABILITY_BREAKING_CHANGE_UNDECLARED",
        `publishing '${abilityId}@${version}' crosses a major version (previous majors: ${prevMajors.join(", ")}); declare compatibility.breaking=true`,
        { status: 400, details: { prevMajors, nextVersion: version } },
      );
    }

    db.prepare("INSERT INTO ability_versions (ability_id, version, digest, manifest, published_at, published_by) VALUES (?, ?, ?, ?, ?, ?)").run(
      abilityId, version, digest, JSON.stringify(manifest), ts, publishedBy,
    );

    const prev = db.prepare("SELECT latest_version, stable_version, created_at FROM abilities WHERE id = ?").get(abilityId);
    const isPrerelease = parseSemver(version).prerelease.length > 0;
    let latestVersion = version;
    if (prev?.latest_version && isValidSemver(prev.latest_version) && compareSemver(version, prev.latest_version) < 0) {
      latestVersion = prev.latest_version;
    }
    let stableVersion = prev?.stable_version ?? null;
    if (cleanChannel === "stable" && !isPrerelease && (!stableVersion || compareSemver(version, stableVersion) > 0)) {
      stableVersion = version;
    }
    const deprecated = manifest.deprecated === true ? 1 : 0;
    const i18nJson = manifest.i18n && typeof manifest.i18n === "object" && !Array.isArray(manifest.i18n)
      ? JSON.stringify(manifest.i18n)
      : null;
    if (prev) {
      db.prepare("UPDATE abilities SET name = ?, description = ?, i18n = ?, owner = ?, domain = ?, latest_version = ?, stable_version = ?, digest = ?, deprecated = ?, updated_at = ? WHERE id = ?").run(
        manifest.name, manifest.description, i18nJson, manifest.owner ?? null, manifest.domain ?? null, latestVersion, stableVersion, digest, deprecated, ts, abilityId,
      );
    } else {
      db.prepare("INSERT INTO abilities (id, name, description, i18n, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        abilityId, manifest.name, manifest.description, i18nJson, manifest.owner ?? null, manifest.domain ?? null, latestVersion, stableVersion, digest, deprecated, ts, ts,
      );
    }
    // A prerelease never moves the stable channel pointer.
    if (!(cleanChannel === "stable" && isPrerelease)) {
      db.prepare("INSERT INTO ability_channels (ability_id, channel, version, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(ability_id, channel) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at").run(
        abilityId, cleanChannel, version, ts,
      );
    }
    return { ok: true, unchanged: false, abilityId, version, digest, manifest, publishedAt: ts, channel: cleanChannel, compatibility: manifest.compatibility ?? null };
  }

  function parseStoredI18n(raw) {
    const parsed = parseJson(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  }

  function listAbilities() {
    const rows = db.prepare("SELECT id, name, description, i18n, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at FROM abilities ORDER BY id").all();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      i18n: parseStoredI18n(r.i18n) ?? undefined,
      owner: r.owner ?? null,
      domain: r.domain ?? null,
      latestVersion: r.latest_version,
      stableVersion: r.stable_version ?? null,
      digest: r.digest,
      // 生命周期关系是 deprecated 的单一出处；版本 metadata 列只作兼容信号（旧数据没有关系行）。
      deprecated: Boolean(r.deprecated) || lifecycleIsDeprecated(getVersionLifecycle(r.id, r.latest_version)?.status),
      lifecycle: getVersionLifecycle(r.id, r.latest_version)?.status ?? "active",
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  function getAbility(abilityId, { version = null } = {}) {
    const meta = db.prepare("SELECT id, name, description, i18n, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at FROM abilities WHERE id = ?").get(abilityId);
    if (!meta) return null;
    const want = version || meta.stable_version || meta.latest_version;
    const row = getVersionRow(abilityId, want);
    if (!row) return null;
    const channels = {};
    for (const c of db.prepare("SELECT channel, version FROM ability_channels WHERE ability_id = ?").all(abilityId)) channels[c.channel] = c.version;
    const currentLifecycle = lifecycleForRow(row);
    return {
      id: meta.id,
      name: meta.name,
      description: meta.description,
      i18n: parseStoredI18n(meta.i18n) ?? (row.manifest?.i18n && typeof row.manifest.i18n === "object" ? row.manifest.i18n : undefined),
      owner: meta.owner ?? null,
      domain: meta.domain ?? null,
      latestVersion: meta.latest_version,
      stableVersion: meta.stable_version ?? null,
      channels,
      // 同上：show 返回的 deprecated 必须与 lifecycle 一致，不允许两个字段互相打脸。
      deprecated: Boolean(meta.deprecated) || lifecycleIsDeprecated(currentLifecycle.status),
      createdAt: meta.created_at,
      updatedAt: meta.updated_at,
      version: row.version,
      digest: row.digest,
      publishedAt: row.publishedAt,
      publishedBy: row.publishedBy,
      lifecycle: currentLifecycle.status,
      replacedBy: currentLifecycle.replacedBy,
      manifest: row.manifest,
      versions: listVersionRows(abilityId).map((r) => {
        const lifecycle = lifecycleForRow(r);
        return {
          version: r.version,
          digest: r.digest,
          publishedAt: r.publishedAt,
          lifecycle: lifecycle.status,
          replacedBy: lifecycle.replacedBy,
        };
      }),
    };
  }

  function mapChannelEventRow(row) {
    return {
      id: row.id,
      abilityId: row.ability_id,
      channel: row.channel,
      fromVersion: row.from_version ?? null,
      toVersion: row.to_version,
      reason: row.reason ?? null,
      actor: row.actor ?? null,
      at: row.at,
    };
  }

  /**
   * Explicitly move a named channel pointer to an already-published immutable
   * version (promote a canary to stable, roll back stable to a known-good
   * version). The pointer is mutable metadata; the versions themselves stay
   * immutable and every move appends an audit row. Consumers refresh mounts at
   * the next turn boundary, so no republish or pack edit is required.
   */
  function validateChannelTarget({ abilityId, channel, version } = {}) {
    const id = String(abilityId ?? "").trim();
    const cleanChannel = String(channel ?? "").trim().toLowerCase();
    const cleanVersion = String(version ?? "").trim();
    if (!id) throw new AbilityStoreError("ABILITY_ID_REQUIRED", "abilityId is required", { status: 400 });
    if (!CHANNEL_RE.test(cleanChannel) || RESERVED_CHANNELS.has(cleanChannel)) {
      throw new AbilityStoreError("ABILITY_CHANNEL_INVALID", "channel must match [a-z][a-z0-9_-]{0,31} and not be a reserved name", { status: 400 });
    }
    const meta = db.prepare("SELECT id, stable_version FROM abilities WHERE id = ?").get(id);
    if (!meta) throw new AbilityStoreError("ABILITY_NOT_FOUND", `ability '${id}' not found`, { status: 404 });
    const versionRow = getVersionRow(id, cleanVersion);
    if (!versionRow) throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${id}@${cleanVersion}' not found`, { status: 404 });
    const targetLifecycle = lifecycleForRow(versionRow);
    if (targetLifecycle.status !== "active") {
      throw new AbilityStoreError("ABILITY_VERSION_UNAVAILABLE", `ability '${id}@${cleanVersion}' is ${targetLifecycle.status} and cannot be assigned to a channel`, { status: 409 });
    }
    if (cleanChannel === "stable" && parseSemver(cleanVersion).prerelease.length > 0) {
      throw new AbilityStoreError("ABILITY_CHANNEL_PRERELEASE", "the stable channel cannot point at a prerelease version", { status: 400 });
    }
    const current = db.prepare("SELECT version FROM ability_channels WHERE ability_id = ? AND channel = ?").get(id, cleanChannel);
    const fromVersion = current?.version ?? (cleanChannel === "stable" ? meta.stable_version ?? null : null);
    return { id, cleanChannel, cleanVersion, meta, versionRow, fromVersion };
  }

  /**
   * Explicitly move a named channel pointer to an already-published immutable
   * version (promote a canary to stable, roll back stable to a known-good
   * version). The pointer is mutable metadata; the versions themselves stay
   * immutable and every move appends an audit row. Consumers refresh mounts at
   * the next turn boundary, so no republish or pack edit is required.
   */
  function setChannel({ abilityId, channel, version, reason = null, actor = null } = {}) {
    const { id, cleanChannel, cleanVersion, fromVersion } = validateChannelTarget({ abilityId, channel, version });
    if (fromVersion === cleanVersion) {
      return { ok: true, unchanged: true, abilityId: id, channel: cleanChannel, fromVersion, version: cleanVersion, ability: getAbility(id) };
    }
    const ts = now();
    db.prepare("INSERT INTO ability_channels (ability_id, channel, version, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(ability_id, channel) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at").run(
      id, cleanChannel, cleanVersion, ts,
    );
    if (cleanChannel === "stable") {
      db.prepare("UPDATE abilities SET stable_version = ?, updated_at = ? WHERE id = ?").run(cleanVersion, ts, id);
    }
    // Moving a channel pointer replaces any percentage rollout overlay for it.
    db.prepare("DELETE FROM ability_rollouts WHERE ability_id = ? AND channel = ?").run(id, cleanChannel);
    const event = mapChannelEventRow({
      id: newId(), ability_id: id, channel: cleanChannel, from_version: fromVersion, to_version: cleanVersion,
      reason: reason == null ? null : String(reason), actor: actor == null ? null : String(actor), at: ts,
    });
    db.prepare("INSERT INTO ability_channel_events (id, ability_id, channel, from_version, to_version, reason, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      event.id, event.abilityId, event.channel, event.fromVersion, event.toVersion, event.reason, event.actor, event.at,
    );
    return { ok: true, unchanged: false, abilityId: id, channel: cleanChannel, fromVersion, version: cleanVersion, event, ability: getAbility(id) };
  }

  /**
   * Read-only impact preview for a channel pointer move: resolves every recorded
   * mount against the candidate channel state without writing channels, mounts
   * or audit rows. Returns which consumer mounts would change version/digest,
   * which stay unchanged, and which would fail to resolve (fail-closed).
   */
  function previewChannelMove({ abilityId, channel, version } = {}) {
    const { id, cleanChannel, cleanVersion, fromVersion } = validateChannelTarget({ abilityId, channel, version });
    const unchanged = fromVersion === cleanVersion;
    const rows = db.prepare("SELECT id, agent_id, mode, refs, snapshot, digest FROM ability_mounts ORDER BY id ASC").all();
    const affected = [];
    const blocked = [];
    let totalConsumers = 0;
    let unchangedCount = 0;
    for (const row of rows) {
      const refs = parseJson(row.refs);
      if (!Array.isArray(refs) || refs.length === 0) continue;
      const referencesAbility = refs.some((ref) => (typeof ref === "string" ? ref : ref?.id) === id);
      if (!referencesAbility) continue;
      totalConsumers += 1;
      const snapshot = parseJson(row.snapshot) ?? {};
      const beforeAbility = (Array.isArray(snapshot.abilities) ? snapshot.abilities : []).find((a) => a?.id === id) ?? null;
      const before = beforeAbility ? { version: beforeAbility.version ?? null, digest: beforeAbility.digest ?? null } : { version: null, digest: null };
      const { versionsById, channelsById, lifecycleById, rolloutsById } = versionsCatalogFor(refs);
      channelsById[id] = { ...(channelsById[id] || {}), [cleanChannel]: cleanVersion };
      if (rolloutsById[id]) {
        const { [cleanChannel]: _movedChannelRollout, ...restRollouts } = rolloutsById[id];
        rolloutsById[id] = restRollouts;
      }
      const resolved = resolveAbilityBindings({
        bindings: refs,
        versionsById,
        channelsById,
        lifecycleById,
        rolloutsById,
        cohortKey: row.agent_id ?? null,
        agentId: row.agent_id ?? null,
        mode: row.mode,
        now: now(),
      });
      if (!resolved.ok) {
        blocked.push({
          mountId: row.id,
          agentId: row.agent_id ?? null,
          mode: row.mode,
          before,
          errors: resolved.errors,
        });
        continue;
      }
      const afterAbility = (resolved.snapshot.abilities || []).find((a) => a?.id === id) ?? null;
      const after = afterAbility ? { version: afterAbility.version ?? null, digest: afterAbility.digest ?? null } : { version: null, digest: null };
      const changed = !beforeAbility || Boolean(afterAbility) && (after.version !== before.version || after.digest !== before.digest);
      if (changed) {
        affected.push({
          mountId: row.id,
          agentId: row.agent_id ?? null,
          mode: row.mode,
          before,
          after,
          digestChanged: resolved.snapshot.digest !== row.digest,
        });
      } else {
        unchangedCount += 1;
      }
    }
    return {
      schema: "ability-channel-impact/1",
      abilityId: id,
      channel: cleanChannel,
      fromVersion,
      toVersion: cleanVersion,
      unchanged,
      mounts: {
        totalConsumers,
        affectedCount: affected.length,
        unchangedCount,
        blockedCount: blocked.length,
        affected,
        blocked,
      },
    };
  }

  /** Read-only promotion-gate evaluation for a candidate channel move. */
  function evaluateChannelPromotion({ abilityId, channel = "stable", version, policy = null, windowDays = null, now = null, confirm = false } = {}) {
    const { id, cleanChannel, cleanVersion, fromVersion } = validateChannelTarget({ abilityId, channel, version });
    const rawPolicy = { ...(policy && typeof policy === "object" ? policy : {}) };
    if (windowDays != null && rawPolicy.windowDays == null) rawPolicy.windowDays = windowDays;
    const normalizedPolicy = normalizePromotionPolicy(rawPolicy);
    const diff = fromVersion ? getAbilityDiff(id, fromVersion, cleanVersion) : null;
    const health = getAbilityHealth({ abilityId: id, windowDays: normalizedPolicy.windowDays, ...(now ? { now } : {}) });
    const evaluation = evaluateAbilityPromotion({
      abilityId: id,
      channel: cleanChannel,
      fromVersion,
      toVersion: cleanVersion,
      diff,
      health,
      policy: normalizedPolicy,
      confirm: confirm === true,
    });
    return { ...evaluation, diff };
  }

  /**
   * Move a channel pointer through the promotion gate. Blockers fail closed
   * (409 abilty_promotion_blocked); high-risk diffs require `confirm: true`
   * (409 ability_promotion_confirm_required).
   */
  function promoteChannel({ abilityId, channel = "stable", version, policy = null, confirm = false, reason = null, actor = null, windowDays = null, now = null } = {}) {
    const evaluation = evaluateChannelPromotion({ abilityId, channel, version, policy, windowDays, now, confirm });
    if (evaluation.decision === "blocked") {
      throw new AbilityStoreError("ABILITY_PROMOTION_BLOCKED", "channel promotion blocked by promotion gate", {
        status: 409,
        details: { evaluation },
      });
    }
    if (evaluation.decision === "confirmation_required") {
      throw new AbilityStoreError("ABILITY_PROMOTION_CONFIRM_REQUIRED", "channel promotion requires explicit confirmation for high-risk changes", {
        status: 409,
        details: { evaluation },
      });
    }
    const result = setChannel({ abilityId: evaluation.abilityId, channel: evaluation.channel, version: evaluation.toVersion, reason, actor });
    return { ...result, promotion: evaluation };
  }

  function channelVersion(abilityId, channel) {
    const id = String(abilityId ?? "").trim();
    const ch = String(channel ?? "stable").trim().toLowerCase();
    if (!CHANNEL_RE.test(ch) || RESERVED_CHANNELS.has(ch)) {
      throw new AbilityStoreError("ABILITY_CHANNEL_INVALID", "channel must match [a-z][a-z0-9_-]{0,31} and not be a reserved name", { status: 400 });
    }
    const row = db.prepare("SELECT version FROM ability_channels WHERE ability_id = ? AND channel = ?").get(id, ch);
    if (row?.version) return row.version;
    if (ch === "stable") return stableVersionFor(id);
    return null;
  }

  function mapRolloutRow(row) {
    return {
      schema: "ability-rollout/1",
      abilityId: row.ability_id,
      channel: row.channel,
      version: row.version,
      baselineVersion: row.baseline_version,
      percentage: Number(row.percentage),
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    };
  }

  function listRollouts({ abilityId = null } = {}) {
    const id = abilityId == null ? null : String(abilityId).trim();
    const rows = id
      ? db.prepare("SELECT ability_id, channel, version, baseline_version, percentage, updated_at, updated_by FROM ability_rollouts WHERE ability_id = ? ORDER BY channel ASC").all(id)
      : db.prepare("SELECT ability_id, channel, version, baseline_version, percentage, updated_at, updated_by FROM ability_rollouts ORDER BY ability_id ASC, channel ASC").all();
    return rows.map(mapRolloutRow);
  }

  function getRollout({ abilityId, channel = "stable" } = {}) {
    const row = db.prepare("SELECT ability_id, channel, version, baseline_version, percentage, updated_at, updated_by FROM ability_rollouts WHERE ability_id = ? AND channel = ?").get(String(abilityId ?? "").trim(), String(channel ?? "stable").trim().toLowerCase());
    return row ? mapRolloutRow(row) : null;
  }

  /** Set a deterministic percentage rollout overlay for a channel: cohorts whose
   *  bucket < percentage receive `version`, the rest stay on `baselineVersion`. */
  function setRollout({ abilityId, channel = "stable", version, percentage, baselineVersion = null, updatedBy = null } = {}) {
    const { id, cleanChannel, cleanVersion } = validateChannelTarget({ abilityId, channel, version });
    const pct = Number(percentage);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      throw new AbilityStoreError("ABILITY_ROLLOUT_INVALID", "percentage must be an integer between 0 and 100", { status: 400 });
    }
    const baseline = baselineVersion == null || String(baselineVersion).trim() === ""
      ? channelVersion(id, cleanChannel) ?? (typeof metaForAbility(id)?.stable_version === "string" ? metaForAbility(id).stable_version : null)
      : String(baselineVersion).trim();
    if (!baseline) {
      throw new AbilityStoreError("ABILITY_ROLLOUT_INVALID", "baselineVersion is required when the channel has no current version", { status: 400 });
    }
    if (baseline === cleanVersion) {
      throw new AbilityStoreError("ABILITY_ROLLOUT_INVALID", "baselineVersion must differ from the rollout version", { status: 400 });
    }
    validateChannelTarget({ abilityId: id, channel: cleanChannel, version: baseline });
    const ts = now();
    db.prepare(`INSERT INTO ability_rollouts (ability_id, channel, version, baseline_version, percentage, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ability_id, channel) DO UPDATE SET version = excluded.version, baseline_version = excluded.baseline_version,
      percentage = excluded.percentage, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(
      id, cleanChannel, cleanVersion, baseline, pct, ts, updatedBy == null ? null : String(updatedBy),
    );
    return { ok: true, rollout: getRollout({ abilityId: id, channel: cleanChannel }) };
  }

  function metaForAbility(id) {
    return db.prepare("SELECT stable_version FROM abilities WHERE id = ?").get(id) ?? null;
  }

  function clearRollout({ abilityId, channel = "stable" } = {}) {
    const id = String(abilityId ?? "").trim();
    if (!id) throw new AbilityStoreError("ABILITY_ID_REQUIRED", "abilityId is required", { status: 400 });
    const cleanChannel = String(channel ?? "stable").trim().toLowerCase();
    if (!CHANNEL_RE.test(cleanChannel) || RESERVED_CHANNELS.has(cleanChannel)) {
      throw new AbilityStoreError("ABILITY_CHANNEL_INVALID", "channel must match [a-z][a-z0-9_-]{0,31} and not be a reserved name", { status: 400 });
    }
    const result = db.prepare("DELETE FROM ability_rollouts WHERE ability_id = ? AND channel = ?").run(id, cleanChannel);
    const cleared = Number(result?.changes ?? result?.rowCount ?? 0) > 0;
    return { ok: true, cleared, abilityId: id, channel: cleanChannel };
  }

  function rollbackCandidates(abilityId, channel, currentVersion) {
    const rows = db.prepare(`SELECT from_version, to_version, reason FROM ability_channel_events
      WHERE ability_id = ? AND channel = ? AND from_version IS NOT NULL AND from_version <> to_version
      ORDER BY at DESC, id DESC LIMIT 100`).all(abilityId, channel);
    // A version that was already rolled back from is known-bad and must not be
    // selected again as a rollback target (prevents rollback oscillation).
    const knownBad = new Set();
    for (const row of rows) {
      if (row.from_version && /^rollback\b/i.test(String(row.reason ?? ""))) knownBad.add(row.from_version);
    }
    const out = [];
    for (const row of rows) {
      const version = row.from_version;
      if (!version || version === currentVersion || knownBad.has(version) || out.includes(version)) continue;
      out.push(version);
    }
    return out;
  }

  /** Roll a channel pointer back to the most recent known-good predecessor. */
  function rollbackChannel({ abilityId, channel = "stable", toVersion = null, reason = null, actor = null } = {}) {
    const id = String(abilityId ?? "").trim();
    const ch = String(channel ?? "stable").trim().toLowerCase();
    const current = channelVersion(id, ch);
    if (!current) throw new AbilityStoreError("ABILITY_CHANNEL_NOT_SET", `channel '${id}/${ch}' has no current version`, { status: 404 });
    const candidates = toVersion ? [String(toVersion).trim()] : rollbackCandidates(id, ch, current);
    let target = null;
    for (const candidate of candidates) {
      try {
        validateChannelTarget({ abilityId: id, channel: ch, version: candidate });
        target = candidate;
        break;
      } catch {
        // Skip inactive/unknown history entries until a usable predecessor is found.
      }
    }
    if (!target) {
      throw new AbilityStoreError("ABILITY_ROLLBACK_TARGET_NOT_FOUND", `no active rollback target found for '${id}/${ch}'`, { status: 404 });
    }
    if (target === current) {
      return { ok: true, unchanged: true, abilityId: id, channel: ch, fromVersion: current, version: current, rolledBackFrom: current, ability: getAbility(id) };
    }
    const rawReason = reason == null ? `rollback from ${current}` : String(reason);
    const rollbackReason = /^rollback\b/i.test(rawReason) ? rawReason : `rollback: ${rawReason}`;
    const result = setChannel({
      abilityId: id,
      channel: ch,
      version: target,
      reason: rollbackReason,
      actor: actor == null ? "ability-channel-guard" : String(actor),
    });
    return { ...result, rolledBackFrom: current };
  }

  /** Evaluate whether the current pointer of a channel is healthy under a policy. */
  function evaluateChannelGuard({ abilityId, channel = "stable", policy = null, now = null } = {}) {
    const id = String(abilityId ?? "").trim();
    const ch = String(channel ?? "stable").trim().toLowerCase();
    const version = channelVersion(id, ch);
    if (!version) throw new AbilityStoreError("ABILITY_CHANNEL_NOT_SET", `channel '${id}/${ch}' has no current version`, { status: 404 });
    const normalizedPolicy = normalizePromotionPolicy({ ...(policy && typeof policy === "object" ? policy : {}), requireHighRiskConfirmation: false });
    const health = getAbilityHealth({ abilityId: id, windowDays: normalizedPolicy.windowDays, ...(now ? { now } : {}) });
    const evaluation = evaluateAbilityPromotion({
      abilityId: id,
      channel: ch,
      fromVersion: null,
      toVersion: version,
      diff: null,
      health,
      policy: normalizedPolicy,
      confirm: true,
    });
    return {
      schema: "ability-channel-guard/1",
      abilityId: id,
      channel: ch,
      version,
      healthy: evaluation.decision === "allow",
      degraded: evaluation.decision !== "allow",
      blockers: evaluation.blockers,
      signals: evaluation.signals,
      policy: normalizedPolicy,
    };
  }

  /** Guard a channel; when degraded (and apply=true via caller) roll back to
   *  the last known-good predecessor. Pure evaluation + explicit action. */
  function autoRollbackChannel({ abilityId, channel = "stable", policy = null, now = null, reason = null, actor = null } = {}) {
    const guard = evaluateChannelGuard({ abilityId, channel, policy, now });
    if (guard.healthy) {
      return { schema: "ability-rollback/1", rolledBack: false, reason: "healthy", guard, rollback: null };
    }
    if (guard.version == null) {
      return { schema: "ability-rollback/1", rolledBack: false, reason: "no_rollback_target", guard, rollback: null };
    }
    try {
      const rollback = rollbackChannel({
        abilityId: guard.abilityId,
        channel: guard.channel,
        reason: reason == null ? `auto rollback: ${guard.blockers.map((b) => b.code).join(", ")}` : reason,
        actor: actor == null ? "ability-channel-guard" : actor,
      });
      return { schema: "ability-rollback/1", rolledBack: !rollback.unchanged, reason: rollback.unchanged ? "already_at_target" : "degraded", guard, rollback };
    } catch (err) {
      if (err?.code === "ABILITY_ROLLBACK_TARGET_NOT_FOUND") {
        return { schema: "ability-rollback/1", rolledBack: false, reason: "no_rollback_target", guard, rollback: null, error: err.message };
      }
      throw err;
    }
  }

  function getAbilityDiff(abilityId, fromVersion, toVersion) {
    const id = String(abilityId ?? "").trim();
    const from = String(fromVersion ?? "").trim();
    const to = String(toVersion ?? "").trim();
    const fromRow = getVersionRow(id, from);
    if (!fromRow) throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${id}@${from || "?"}' not found`, { status: 404, details: { abilityId: id, version: from || null } });
    const toRow = getVersionRow(id, to);
    if (!toRow) throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${id}@${to || "?"}' not found`, { status: 404, details: { abilityId: id, version: to || null } });
    return diffAbilityManifests(fromRow.manifest, toRow.manifest);
  }

  function listChannelEvents({ abilityId = null, channel = null, limit = 100 } = {}) {
    const where = [];
    const params = [];
    if (abilityId) { where.push("ability_id = ?"); params.push(String(abilityId)); }
    if (channel) { where.push("channel = ?"); params.push(String(channel).toLowerCase()); }
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
    const sql = `SELECT id, ability_id, channel, from_version, to_version, reason, actor, at FROM ability_channel_events${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?`;
    return db.prepare(sql).all(...params, cap).map(mapChannelEventRow);
  }

  function stableVersionFor(abilityId) {
    const row = db.prepare("SELECT stable_version FROM abilities WHERE id = ?").get(abilityId);
    return row?.stable_version ?? null;
  }

  function decorateMountStale(mount) {
    const staleAbilities = [];
    for (const ability of mount.abilities) {
      const currentStable = stableVersionFor(ability.id);
      if (currentStable && currentStable !== ability.version) {
        staleAbilities.push({ id: ability.id, mountedVersion: ability.version, currentStableVersion: currentStable });
      }
    }
    return { ...mount, stale: staleAbilities.length > 0, staleAbilities };
  }

  function mapMountSummary(row) {
    const snapshot = parseJson(row.snapshot) ?? {};
    const abilities = Array.isArray(snapshot.abilities) ? snapshot.abilities.map((a) => ({ id: a.id, version: a.version, digest: a.digest })) : [];
    return decorateMountStale({
      mountId: row.id,
      agentId: row.agent_id ?? null,
      mode: row.mode,
      digest: row.digest,
      mountedAt: row.mounted_at,
      lastRefreshedAt: row.last_refreshed_at ?? null,
      updatedAt: row.updated_at,
      abilities,
    });
  }

  function mountMatches(mount, { abilityId = null, agentId = null, mode = null, version = null } = {}) {
    if (abilityId || version) {
      const hit = mount.abilities.some((a) => (!abilityId || a.id === abilityId) && (!version || a.version === version));
      if (!hit) return false;
    }
    if (agentId && mount.agentId !== agentId) return false;
    if (mode && mount.mode !== mode) return false;
    return true;
  }

  function matchingMounts(filters = {}) {
    const rows = db.prepare("SELECT id, agent_id, mode, snapshot, digest, mounted_at, last_refreshed_at, updated_at FROM ability_mounts ORDER BY updated_at DESC, id DESC").all();
    return rows.map(mapMountSummary).filter((mount) => mountMatches(mount, filters));
  }

  /** List recorded mounts, filtered by ability/agent/mode/version and paginated. */
  function listMounts({ abilityId = null, agentId = null, mode = null, version = null, limit = 100, offset = 0 } = {}) {
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
    const skip = Math.max(0, Math.floor(Number(offset) || 0));
    return matchingMounts({ abilityId, agentId, mode, version }).slice(skip, skip + cap);
  }

  function countMounts({ abilityId = null, agentId = null, mode = null, version = null } = {}) {
    return matchingMounts({ abilityId, agentId, mode, version }).length;
  }

  function getVersion(abilityId, version) {
    const row = getVersionRow(abilityId, version);
    if (!row) return null;
    const lifecycle = lifecycleForRow(row);
    return { ...row, lifecycle: lifecycle.status, replacedBy: lifecycle.replacedBy, schema: "ability-version/1" };
  }

  function versionsCatalogFor(bindings) {
    const versionsById = {};
    const channelsById = {};
    const lifecycleById = {};
    const rolloutsById = {};
    for (const ref of Array.isArray(bindings) ? bindings : []) {
      const id = typeof ref === "string" ? ref : ref?.id;
      if (!id || versionsById[id]) continue;
      const rows = listVersionRows(id);
      versionsById[id] = rows.map((r) => r.manifest).filter(Boolean);
      for (const r of rows) {
        const lifecycle = lifecycleForRow(r);
        lifecycleById[`${id}@${r.version}`] = { status: lifecycle.status, replacedBy: lifecycle.replacedBy };
      }
      const ch = {};
      for (const c of db.prepare("SELECT channel, version FROM ability_channels WHERE ability_id = ?").all(id)) ch[c.channel] = c.version;
      channelsById[id] = ch;
      const ro = {};
      for (const r of db.prepare("SELECT channel, version, baseline_version, percentage FROM ability_rollouts WHERE ability_id = ?").all(id)) {
        ro[r.channel] = { version: r.version, baselineVersion: r.baseline_version, percentage: Number(r.percentage) };
      }
      rolloutsById[id] = ro;
    }
    return { versionsById, channelsById, lifecycleById, rolloutsById };
  }

  function recordMount({ snapshot, agentId = null, mode = "spawn", kind = "mounted" } = {}) {
    const id = newId();
    const ts = now();
    db.prepare("INSERT INTO ability_mounts (id, agent_id, mode, refs, snapshot, digest, mounted_at, last_refreshed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, agentId, mode, JSON.stringify(snapshot.refs ?? []), JSON.stringify(snapshot), snapshot.digest, ts, ts, ts,
    );
    db.prepare("INSERT INTO ability_mount_events (id, mount_id, kind, from_digest, to_digest, at) VALUES (?, ?, ?, ?, ?, ?)").run(
      newId(), id, kind, null, snapshot.digest, ts,
    );
    return { id, ...snapshot, mountedAt: ts, lastRefreshedAt: ts };
  }

  function resolve({ bindings = null, packId = null, agentId = null, mode = "spawn", record = true } = {}) {
    let refs = bindings;
    if ((!refs || (Array.isArray(refs) && refs.length === 0)) && packId) {
      const packManifest = latestPackManifest(packId);
      if (!packManifest) throw new AbilityStoreError("ABILITY_PACK_NOT_FOUND", `pack '${packId}' has no published version`, { status: 404 });
      refs = packManifest.abilityRefs;
      if (!Array.isArray(refs) || refs.length === 0) throw new AbilityStoreError("ABILITY_PACK_UNBOUND", `pack '${packId}' declares no abilityRefs`, { status: 404 });
    }
    if (!Array.isArray(refs) || refs.length === 0) throw new AbilityStoreError("ABILITY_REFS_REQUIRED", "bindings or packId with abilityRefs is required", { status: 400 });
    const { versionsById, channelsById, lifecycleById, rolloutsById } = versionsCatalogFor(refs);
    const resolved = resolveAbilityBindings({ bindings: refs, versionsById, channelsById, lifecycleById, rolloutsById, cohortKey: agentId, agentId, mode, now: now() });
    if (!resolved.ok) throw new AbilityStoreError("ABILITY_RESOLVE_FAILED", "Unable to resolve ability bindings", { status: 404, details: resolved.errors });
    const snapshot = resolved.snapshot;
    if (record) {
      const mount = recordMount({ snapshot, agentId, mode });
      return { mountId: mount.id, changed: true, snapshot, mount };
    }
    return { mountId: null, changed: true, snapshot };
  }

  function resolvePack(packIdOrName, { agentId = null, mode = "spawn", record = true } = {}) {
    return resolve({ packId: packIdOrName, agentId, mode, record });
  }

  function getMount(mountId) {
    const row = db.prepare("SELECT id, agent_id, mode, refs, snapshot, digest, mounted_at, last_refreshed_at, updated_at FROM ability_mounts WHERE id = ?").get(mountId);
    if (!row) return null;
    return {
      mountId: row.id,
      agentId: row.agent_id ?? null,
      mode: row.mode,
      refs: parseJson(row.refs) ?? [],
      snapshot: parseJson(row.snapshot),
      digest: row.digest,
      mountedAt: row.mounted_at,
      lastRefreshedAt: row.last_refreshed_at,
      updatedAt: row.updated_at,
      events: db.prepare("SELECT id, kind, from_digest, to_digest, at FROM ability_mount_events WHERE mount_id = ? ORDER BY at ASC").all(mountId).map((e) => ({
        id: e.id, kind: e.kind, fromDigest: e.from_digest ?? null, toDigest: e.to_digest ?? null, at: e.at,
      })),
    };
  }

  function resolveMountState(old) {
    const { versionsById, channelsById, lifecycleById, rolloutsById } = versionsCatalogFor(old.refs);
    const resolved = resolveAbilityBindings({ bindings: old.refs, versionsById, channelsById, lifecycleById, rolloutsById, cohortKey: old.agentId, agentId: old.agentId, mode: old.mode, now: now() });
    if (!resolved.ok) {
      // Only deprecated-only resolution failures may retain a resident snapshot;
      // archived/retired versions are hard failures.
      const deprecatedOnly = Array.isArray(resolved.errors) && resolved.errors.length > 0
        && resolved.errors.every((e) => e?.lifecycle?.status === "deprecated");
      const oldAbilities = Array.isArray(old.snapshot?.abilities) ? old.snapshot.abilities : [];
      const oldHardRetired = oldAbilities.some((a) => {
        const lc = lifecycleById?.[`${a.id}@${a.version}`];
        return lc && (lc.status === "archived" || lc.status === "retired");
      });
      if (deprecatedOnly && !oldHardRetired) {
        const targets = resolved.errors.map((e) => `${e.abilityId ?? e.id}@${e.version}`).join(", ");
        return {
          retained: true,
          changed: false,
          snapshot: old.snapshot,
          warning: `retained previous snapshot: ${targets} deprecated`,
        };
      }
      throw new AbilityStoreError("ABILITY_RESOLVE_FAILED", "Unable to refresh ability mount", { status: 404, details: resolved.errors });
    }
    const snapshot = resolved.snapshot;
    return { retained: false, changed: snapshot.digest !== old.digest, snapshot, warning: null };
  }

  function refreshMount(mountId) {
    const old = getMount(mountId);
    if (!old) throw new AbilityStoreError("ABILITY_MOUNT_NOT_FOUND", `ability mount '${mountId}' not found`, { status: 404 });
    const state = resolveMountState(old);
    const ts = now();
    if (state.retained) {
      db.prepare("UPDATE ability_mounts SET last_refreshed_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, mountId);
      db.prepare("INSERT INTO ability_mount_events (id, mount_id, kind, from_digest, to_digest, at) VALUES (?, ?, ?, ?, ?, ?)").run(
        newId(), mountId, "retained", old.digest, old.digest, ts,
      );
      return { mountId, retained: true, changed: false, warning: state.warning, previousDigest: old.digest, digest: old.digest, snapshot: old.snapshot, mount: getMount(mountId) };
    }
    const snapshot = state.snapshot;
    const changed = state.changed;
    if (changed) {
      db.prepare("UPDATE ability_mounts SET snapshot = ?, digest = ?, last_refreshed_at = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(snapshot), snapshot.digest, ts, ts, mountId,
      );
    } else {
      db.prepare("UPDATE ability_mounts SET last_refreshed_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, mountId);
    }
    db.prepare("INSERT INTO ability_mount_events (id, mount_id, kind, from_digest, to_digest, at) VALUES (?, ?, ?, ?, ?, ?)").run(
      newId(), mountId, changed ? "refreshed" : "unchanged", old.digest, snapshot.digest, ts,
    );
    return { mountId, changed, previousDigest: old.digest, digest: snapshot.digest, snapshot, mount: getMount(mountId) };
  }

  function refreshMounts({ abilityId = null, agentId = null, dryRun = false, limit = 500 } = {}) {
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 500)));
    const matches = matchingMounts({ abilityId, agentId }).slice(0, cap);
    const results = [];
    const failed = [];
    let changed = 0;
    let unchanged = 0;
    let retained = 0;
    for (const summary of matches) {
      try {
        if (dryRun) {
          const old = getMount(summary.mountId);
          const state = resolveMountState(old);
          if (state.retained) retained += 1;
          else if (state.changed) changed += 1;
          else unchanged += 1;
          results.push({
            mountId: summary.mountId,
            changed: Boolean(state.changed && !state.retained),
            retained: Boolean(state.retained),
            previousDigest: old.digest,
            digest: state.retained ? old.digest : state.snapshot.digest,
          });
        } else {
          const result = refreshMount(summary.mountId);
          if (result.retained) retained += 1;
          else if (result.changed) changed += 1;
          else unchanged += 1;
          results.push({
            mountId: result.mountId,
            changed: result.changed,
            retained: Boolean(result.retained),
            previousDigest: result.previousDigest,
            digest: result.digest,
            ...(result.warning ? { warning: result.warning } : {}),
          });
        }
      } catch (err) {
        failed.push({ mountId: summary.mountId, error: err?.message || String(err), code: err?.code || null });
      }
    }
    return { total: matches.length, changed, unchanged, retained, failed, results };
  }

  function mapRelationRow(row) {
    return {
      id: row.id,
      from: { abilityId: row.from_ability_id, version: row.from_version, digest: row.from_digest },
      to: row.to_ability_id
        ? { abilityId: row.to_ability_id, version: row.to_version, digest: row.to_digest }
        : null,
      relation: row.relation,
      reason: row.reason ?? null,
      createdBy: row.created_by ?? null,
      createdAt: row.created_at,
    };
  }

  function recordRelation({ from, to = null, relation, reason = null, createdBy = null } = {}) {
    const cleanRelation = String(relation || "").trim().toLowerCase();
    if (!ABILITY_RELATIONS.has(cleanRelation)) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", `relation must be one of: ${[...ABILITY_RELATIONS].join(", ")}`, { status: 400 });
    }
    const fromRef = normalizeRelationRef(from, "from");
    const fromRow = getVersionRow(fromRef.abilityId, fromRef.version);
    if (!fromRow) {
      throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${fromRef.abilityId}@${fromRef.version}' not found`, { status: 404 });
    }
    let toRow = null;
    if (to) {
      const toRef = normalizeRelationRef(to, "to");
      if (toRef.abilityId === fromRef.abilityId && toRef.version === fromRef.version) {
        throw new AbilityStoreError("ABILITY_RELATION_INVALID", "relation must connect two different ability versions", { status: 400 });
      }
      toRow = getVersionRow(toRef.abilityId, toRef.version);
      if (!toRow) {
        throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${toRef.abilityId}@${toRef.version}' not found`, { status: 404 });
      }
    } else if (!OPTIONAL_TARGET_RELATIONS.has(cleanRelation)) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", `${cleanRelation} relation requires a target ability version`, { status: 400 });
    }

    const existing = toRow
      ? db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
          FROM ability_relations
          WHERE from_ability_id = ? AND from_version = ? AND to_ability_id = ? AND to_version = ? AND relation = ?`).get(
        fromRef.abilityId, fromRef.version, toRow.abilityId, toRow.version, cleanRelation,
      )
      : db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
          FROM ability_relations
          WHERE from_ability_id = ? AND from_version = ? AND to_ability_id IS NULL AND relation = ?`).get(
        fromRef.abilityId, fromRef.version, cleanRelation,
      );
    if (existing) return { ok: true, unchanged: true, relation: mapRelationRow(existing) };

    const id = newId();
    const ts = now();
    db.prepare(`INSERT INTO ability_relations
      (id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      fromRef.abilityId, fromRef.version, fromRow.digest,
      toRow?.abilityId ?? null, toRow?.version ?? null, toRow?.digest ?? null,
      cleanRelation, reason ?? null, createdBy ?? null, ts,
    );
    return { ok: true, unchanged: false, relation: mapRelationRow({
      id,
      from_ability_id: fromRef.abilityId,
      from_version: fromRef.version,
      from_digest: fromRow.digest,
      to_ability_id: toRow?.abilityId ?? null,
      to_version: toRow?.version ?? null,
      to_digest: toRow?.digest ?? null,
      relation: cleanRelation,
      reason: reason ?? null,
      created_by: createdBy ?? null,
      created_at: ts,
    }) };
  }

  function listRelations({ abilityId = null, version = null, direction = "both", relation = null, limit = 500 } = {}) {
    const dir = String(direction || "both").toLowerCase();
    if (!["from", "to", "both"].includes(dir)) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", "direction must be one of: from, to, both", { status: 400 });
    }
    if (version && !abilityId) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", "version filter requires abilityId", { status: 400 });
    }
    if (relation && !ABILITY_RELATIONS.has(String(relation))) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", `relation must be one of: ${[...ABILITY_RELATIONS].join(", ")}`, { status: 400 });
    }
    const where = [];
    const params = [];
    if (abilityId) {
      if (dir === "from") {
        where.push("from_ability_id = ?");
        params.push(abilityId);
        if (version) { where.push("from_version = ?"); params.push(version); }
      } else if (dir === "to") {
        where.push("to_ability_id = ?");
        params.push(abilityId);
        if (version) { where.push("to_version = ?"); params.push(version); }
      } else if (version) {
        where.push("((from_ability_id = ? AND from_version = ?) OR (to_ability_id = ? AND to_version = ?))");
        params.push(abilityId, version, abilityId, version);
      } else {
        where.push("(from_ability_id = ? OR to_ability_id = ?)");
        params.push(abilityId, abilityId);
      }
    }
    if (relation) { where.push("relation = ?"); params.push(String(relation)); }
    const cap = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 500)));
    const sql = `SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
      FROM ability_relations${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
      ORDER BY created_at ASC, id ASC LIMIT ?`;
    return db.prepare(sql).all(...params, cap).map(mapRelationRow);
  }

  /**
   * Move a version's lifecycle state by appending an immutable relation event
   * (`deprecate` / `archive` / `retire`). Manifests are never rewritten, so
   * published digests stay stable. `replacedBy` accepts `{ abilityId, version }`
   * or an `"id@version"` string and must point at an existing version.
   */
  function setVersionLifecycle({ abilityId, version, status, replacedBy = null, reason = null, actor = null } = {}) {
    const id = String(abilityId ?? "").trim();
    const ver = String(version ?? "").trim();
    const cleanStatus = String(status ?? "").trim().toLowerCase();
    const relation = LIFECYCLE_RELATION_BY_STATUS[cleanStatus];
    if (!relation) {
      throw new AbilityStoreError("ABILITY_LIFECYCLE_INVALID", "status must be one of: deprecated, archived, retired", { status: 400 });
    }
    const row = getVersionRow(id, ver);
    if (!row) {
      throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${id}@${ver}' not found`, { status: 404 });
    }
    const to = replacedBy === null || replacedBy === undefined || replacedBy === ""
      ? null
      : normalizeRelationRef(replacedBy, "replacedBy");
    const recorded = recordRelation({
      from: { abilityId: id, version: ver },
      to,
      relation,
      reason: reason == null ? null : String(reason),
      createdBy: actor == null ? null : String(actor),
    });
    return {
      ok: true,
      unchanged: recorded.unchanged,
      abilityId: id,
      version: ver,
      relation: recorded.relation,
      lifecycle: getVersionLifecycle(id, ver),
      ability: getAbility(id, { version: ver }),
    };
  }

  function mapExecutionRow(row) {
    return {
      schema: "ability-spawn-execution/1",
      executionId: row.id,
      mountId: row.mount_id,
      agentId: row.agent_id ?? null,
      taskId: row.task_id ?? null,
      sessionId: row.session_id ?? null,
      harness: row.harness ?? null,
      model: row.model ?? null,
      mode: row.mode,
      abilityCount: Number(row.ability_count),
      abilitySetDigest: row.ability_set_digest,
      abilities: parseJson(row.abilities) ?? [],
      runtime: parseJson(row.runtime) ?? {},
      task: parseJson(row.task),
      outcome: row.outcome ?? null,
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      tokens: row.tokens == null ? null : Number(row.tokens),
      costUsd: row.cost_usd == null ? null : Number(row.cost_usd),
      turnCount: row.turn_count == null ? null : Number(row.turn_count),
      finishedAt: row.finished_at ?? null,
      error: row.error ?? null,
      createdAt: row.created_at,
    };
  }

  const OUTCOMES = new Set(["success", "failed", "cancelled", "unknown"]);

  function normalizeOutcomeFields({ outcome, durationMs, tokens, costUsd, turnCount, finishedAt = null, error = null } = {}) {
    const cleanOutcome = String(outcome ?? "unknown").trim().toLowerCase();
    if (!OUTCOMES.has(cleanOutcome)) {
      throw new AbilityStoreError("ABILITY_OUTCOME_INVALID", "outcome must be one of: success, failed, cancelled, unknown", { status: 400 });
    }
    const optionalNonNegative = (value, label, { integer = false } = {}) => {
      if (value === undefined || value === null || value === "") return null;
      const num = Number(value);
      if (!Number.isFinite(num) || num < 0 || (integer && !Number.isInteger(num))) {
        throw new AbilityStoreError("ABILITY_OUTCOME_INVALID", `${label} must be a non-negative${integer ? " integer" : " number"}`, { status: 400 });
      }
      return num;
    };
    return {
      outcome: cleanOutcome,
      durationMs: optionalNonNegative(durationMs, "durationMs", { integer: true }),
      tokens: optionalNonNegative(tokens, "tokens", { integer: true }),
      costUsd: optionalNonNegative(costUsd, "costUsd"),
      turnCount: optionalNonNegative(turnCount, "turnCount", { integer: true }),
      finishedAt: finishedAt == null || finishedAt === "" ? null : String(finishedAt),
      error: error == null || error === "" ? null : String(error),
    };
  }

  function recordSpawnExecution({ mountId, agentId = null, taskId = null, sessionId = null, harness = null, model = null, mode = "spawn", runtime = null, task = null, createdAt = null } = {}) {
    if (!mountId) throw new AbilityStoreError("ABILITY_MOUNT_REQUIRED", "mountId is required to record a spawn execution", { status: 400 });
    let abilities = [];
    let digest = null;
    if (mountId === NO_ABILITY_MOUNT_ID) {
      digest = EMPTY_ABILITY_SET_DIGEST;
    } else {
      const mount = getMount(mountId);
      if (!mount) throw new AbilityStoreError("ABILITY_MOUNT_NOT_FOUND", `ability mount '${mountId}' not found`, { status: 404 });
      const snapshotAbilities = Array.isArray(mount.snapshot?.abilities) ? mount.snapshot.abilities : [];
      abilities = snapshotAbilities.map((a) => ({ id: a.id, version: a.version, digest: a.digest }));
      digest = mount.digest || mount.snapshot?.digest || null;
      if (!digest) throw new AbilityStoreError("ABILITY_MOUNT_INVALID", `ability mount '${mountId}' has no digest`, { status: 500 });
    }
    const id = newId();
    const ts = createdAt || now();
    db.prepare(`INSERT INTO ability_spawn_executions
      (id, mount_id, agent_id, task_id, session_id, harness, model, mode, ability_count, ability_set_digest, abilities, runtime, task, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, mountId, agentId, taskId, sessionId, harness, model, mode,
      abilities.length, digest, JSON.stringify(abilities),
      JSON.stringify(runtime && typeof runtime === "object" ? runtime : {}),
      task != null ? JSON.stringify(task) : null,
      ts,
    );
    return getSpawnExecution(id);
  }

  const EXECUTION_SELECT = `SELECT id, mount_id, agent_id, task_id, session_id, harness, model, mode,
    ability_count, ability_set_digest, abilities, runtime, task,
    outcome, duration_ms, tokens, cost_usd, turn_count, finished_at, error, created_at
    FROM ability_spawn_executions`;

  function getSpawnExecution(executionId) {
    const row = db.prepare(`${EXECUTION_SELECT} WHERE id = ?`).get(executionId);
    return row ? mapExecutionRow(row) : null;
  }

  function listSpawnExecutions({ limit = 100, taskId = null, mountId = null } = {}) {
    const where = [];
    const params = [];
    if (taskId) { where.push("task_id = ?"); params.push(taskId); }
    if (mountId) { where.push("mount_id = ?"); params.push(mountId); }
    const cap = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 100)));
    const sql = `${EXECUTION_SELECT}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
      ORDER BY created_at DESC, id DESC LIMIT ?`;
    return db.prepare(sql).all(...params, cap).map(mapExecutionRow);
  }

  /** Record (or overwrite) the observed turn outcome/cost of a spawn execution.
   *  Missing metrics stay null — callers must never invent tokens/cost. */
  function recordSpawnOutcome(executionId, fields = {}) {
    const existing = getSpawnExecution(executionId);
    if (!existing) throw new AbilityStoreError("ABILITY_EXECUTION_NOT_FOUND", `ability spawn execution '${executionId}' not found`, { status: 404 });
    const normalized = normalizeOutcomeFields(fields);
    const ts = normalized.finishedAt || now();
    db.prepare(`UPDATE ability_spawn_executions SET outcome = ?, duration_ms = ?, tokens = ?, cost_usd = ?,
      turn_count = ?, finished_at = ?, error = ? WHERE id = ?`).run(
      normalized.outcome, normalized.durationMs, normalized.tokens, normalized.costUsd,
      normalized.turnCount, ts, normalized.error, executionId,
    );
    return getSpawnExecution(executionId);
  }

  function normalizePermissions(permissions) {
    if (!Array.isArray(permissions)) {
      throw new AbilityStoreError("ABILITY_GRANT_INVALID", "permissions must be an array of strings", { status: 400 });
    }
    const out = [];
    const seen = new Set();
    for (const item of permissions) {
      if (typeof item !== "string") {
        throw new AbilityStoreError("ABILITY_GRANT_INVALID", "permissions must be an array of strings", { status: 400 });
      }
      const clean = item.trim();
      if (!clean) continue;
      if (clean.length > 128) {
        throw new AbilityStoreError("ABILITY_GRANT_INVALID", "permission entries must be <= 128 characters", { status: 400 });
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out.sort();
  }

  function normalizeGrantScope(scopeType, scopeId) {
    const type = String(scopeType || "").trim().toLowerCase();
    const id = String(scopeId || "").trim();
    if (!["agent", "pack"].includes(type) || !id) {
      throw new AbilityStoreError("ABILITY_GRANT_SCOPE_INVALID", "grant scope must be an agent or pack with a non-empty id", { status: 400 });
    }
    return { scopeType: type, scopeId: id };
  }

  function mapGrantRow(row) {
    return {
      scopeType: row.scope_type,
      scopeId: row.scope_id,
      permissions: parseJson(row.permissions) ?? [],
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    };
  }

  function setGrant({ agentId = null, packId = null, scopeType = null, scopeId = null, permissions, updatedBy = null, updatedAt = null } = {}) {
    let scope;
    if (scopeType || scopeId) scope = normalizeGrantScope(scopeType, scopeId);
    else if (agentId && !packId) scope = { scopeType: "agent", scopeId: String(agentId).trim() };
    else if (packId && !agentId) scope = { scopeType: "pack", scopeId: String(packId).trim() };
    else throw new AbilityStoreError("ABILITY_GRANT_SCOPE_INVALID", "provide exactly one of agentId or packId", { status: 400 });
    if (!scope.scopeId) throw new AbilityStoreError("ABILITY_GRANT_SCOPE_INVALID", "grant scope id is required", { status: 400 });
    const clean = normalizePermissions(permissions);
    const ts = updatedAt || now();
    db.prepare(`INSERT INTO ability_grants (scope_type, scope_id, permissions, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope_type, scope_id) DO UPDATE SET
      permissions = excluded.permissions, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(
      scope.scopeType, scope.scopeId, JSON.stringify(clean), ts, updatedBy,
    );
    return { scopeType: scope.scopeType, scopeId: scope.scopeId, permissions: clean, updatedAt: ts, updatedBy: updatedBy ?? null };
  }

  function getGrant({ agentId = null, packId = null, scopeType = null, scopeId = null } = {}) {
    let scope;
    if (scopeType || scopeId) scope = normalizeGrantScope(scopeType, scopeId);
    else if (agentId && !packId) scope = { scopeType: "agent", scopeId: String(agentId).trim() };
    else if (packId && !agentId) scope = { scopeType: "pack", scopeId: String(packId).trim() };
    else throw new AbilityStoreError("ABILITY_GRANT_SCOPE_INVALID", "provide exactly one of agentId or packId", { status: 400 });
    const row = db.prepare("SELECT scope_type, scope_id, permissions, updated_at, updated_by FROM ability_grants WHERE scope_type = ? AND scope_id = ?").get(scope.scopeType, scope.scopeId);
    return row ? mapGrantRow(row) : null;
  }

  function listGrants({ scopeType = null, scopeId = null } = {}) {
    const where = [];
    const params = [];
    if (scopeType) { where.push("scope_type = ?"); params.push(String(scopeType).toLowerCase()); }
    if (scopeId) { where.push("scope_id = ?"); params.push(String(scopeId)); }
    const rows = db.prepare(`SELECT scope_type, scope_id, permissions, updated_at, updated_by FROM ability_grants${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY scope_type ASC, scope_id ASC`).all(...params);
    return rows.map(mapGrantRow);
  }

  function getGrantedPermissions({ agentId = null, packId = null } = {}) {
    const parts = [];
    let matches = 0;
    for (const [type, id] of [["agent", agentId], ["pack", packId]]) {
      if (!id) continue;
      const row = db.prepare("SELECT permissions FROM ability_grants WHERE scope_type = ? AND scope_id = ?").get(type, String(id).trim());
      if (!row) continue;
      matches += 1;
      const list = parseJson(row.permissions);
      if (Array.isArray(list)) parts.push(...list.filter((item) => typeof item === "string"));
    }
    if (!matches) return null;
    return [...new Set(parts)].sort();
  }

  function recordContractEvent({
    mountId = null,
    agentId = null,
    sessionId = null,
    taskId = null,
    harness = null,
    mode = null,
    digest = null,
    abilities = null,
    contract = null,
    ok = null,
    violations = null,
    error = null,
    createdAt = null,
  } = {}) {
    const summary = contract && typeof contract === "object" && !Array.isArray(contract) ? contract : null;
    if (!summary && !Array.isArray(violations) && typeof ok !== "boolean") {
      throw new AbilityStoreError("ABILITY_CONTRACT_EVENT_INVALID", "contract event requires contract, violations, or ok", { status: 400 });
    }
    const cleanViolations = Array.isArray(violations)
      ? violations
      : Array.isArray(summary?.violations) ? summary.violations : [];
    const isOk = typeof ok === "boolean" ? ok : typeof summary?.ok === "boolean" ? summary.ok : cleanViolations.length === 0;
    const abilityList = Array.isArray(abilities)
      ? abilities
      : Array.isArray(summary?.abilities) ? summary.abilities : [];
    const abilityEntries = normalizeAbilityEntries(abilityList);
    const abilityIds = abilityEntries.map((entry) => entry.id);
    const id = newId();
    const ts = createdAt || now();
    db.prepare(`INSERT INTO ability_contract_events
      (id, mount_id, agent_id, session_id, task_id, harness, mode, digest, ability_ids, ability_entries, contract, ok, violations, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      mountId || null,
      agentId || null,
      sessionId || null,
      taskId || null,
      harness || null,
      mode || null,
      digest || null,
      JSON.stringify(abilityIds),
      JSON.stringify(abilityEntries),
      summary ? JSON.stringify(summary) : null,
      isOk ? 1 : 0,
      JSON.stringify(cleanViolations),
      error != null ? String(error) : null,
      ts,
    );
    return {
      id,
      mountId: mountId || null,
      agentId: agentId || null,
      sessionId: sessionId || null,
      taskId: taskId || null,
      harness: harness || null,
      mode: mode || null,
      digest: digest || null,
      abilities: abilityIds,
      abilityEntries,
      contract: summary,
      ok: isOk,
      violations: cleanViolations,
      error: error != null ? String(error) : null,
      createdAt: ts,
    };
  }

  function mapContractEventRow(row) {
    const abilityIds = parseJson(row.ability_ids);
    const abilityEntries = readAbilityEntries(row, abilityIds);
    const violations = parseJson(row.violations);
    const contract = parseJson(row.contract);
    return {
      id: row.id,
      mountId: row.mount_id ?? null,
      agentId: row.agent_id ?? null,
      sessionId: row.session_id ?? null,
      taskId: row.task_id ?? null,
      harness: row.harness ?? null,
      mode: row.mode ?? null,
      digest: row.digest ?? null,
      abilities: Array.isArray(abilityIds) ? abilityIds : abilityEntries.map((entry) => entry.id),
      abilityEntries,
      contract: contract ?? null,
      ok: Boolean(row.ok),
      violations: Array.isArray(violations) ? violations : [],
      error: row.error ?? null,
      createdAt: row.created_at,
    };
  }

  function listContractEvents({ abilityId = null, version = null, ok = null, code = null, mountId = null, limit = 100 } = {}) {
    const cap = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 100)));
    const targetAbility = typeof abilityId === "string" ? abilityId.trim() : "";
    const targetVersion = typeof version === "string" ? version.trim() : "";
    const rows = db.prepare(`SELECT id, mount_id, agent_id, session_id, task_id, harness, mode, digest,
      ability_ids, ability_entries, contract, ok, violations, error, created_at FROM ability_contract_events
      ORDER BY created_at DESC, id DESC`).all();
    const out = [];
    for (const row of rows) {
      const event = mapContractEventRow(row);
      if (mountId && event.mountId !== mountId) continue;
      if (targetAbility && targetVersion) {
        if (!event.abilityEntries.some((entry) => entry.id === targetAbility && entry.version === targetVersion)) continue;
      } else if (targetAbility) {
        if (!event.abilities.includes(targetAbility)) continue;
      } else if (targetVersion) {
        if (!event.abilityEntries.some((entry) => entry.version === targetVersion)) continue;
      }
      if (typeof ok === "boolean" && event.ok !== ok) continue;
      if (code && !event.violations.some((violation) => violation?.code === code)) continue;
      out.push(event);
      if (out.length >= cap) break;
    }
    return out;
  }

  function getStats({ now: nowIso = new Date().toISOString() } = {}) {
    const parsedNow = Date.parse(nowIso);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
    const windowStartMs = nowMs - 30 * 24 * 60 * 60 * 1000;

    const abilityRows = db.prepare("SELECT domain, deprecated FROM abilities").all();
    const byDomain = {};
    let deprecated = 0;
    for (const row of abilityRows) {
      if (Number(row.deprecated)) deprecated += 1;
      const domain = row.domain == null || String(row.domain).trim() === "" ? "unassigned" : String(row.domain).trim();
      byDomain[domain] = (byDomain[domain] || 0) + 1;
    }

    const versionCount = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_versions").get()?.n || 0);

    const channelRows = db.prepare("SELECT channel, COUNT(*) AS n FROM ability_channels GROUP BY channel").all();
    const byChannel = {};
    let channelTotal = 0;
    for (const row of channelRows) {
      const count = Number(row.n || 0);
      byChannel[row.channel] = count;
      channelTotal += count;
    }

    const stableRows = db.prepare("SELECT id, stable_version FROM abilities").all();
    const stableByAbility = new Map(stableRows.map((row) => [row.id, row.stable_version ?? null]));
    const mountRows = db.prepare("SELECT mode, snapshot FROM ability_mounts").all();
    let resident = 0;
    let spawn = 0;
    let stale = 0;
    const mountCounts = new Map();
    for (const row of mountRows) {
      if (row.mode === "resident") resident += 1;
      else if (row.mode === "spawn") spawn += 1;
      const snapshot = parseJson(row.snapshot);
      const seen = new Set();
      let mountStale = false;
      for (const ability of Array.isArray(snapshot?.abilities) ? snapshot.abilities : []) {
        const id = typeof ability?.id === "string" ? ability.id : null;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        mountCounts.set(id, (mountCounts.get(id) || 0) + 1);
        const stableVersion = stableByAbility.get(id);
        if (stableVersion && ability.version && stableVersion !== ability.version) mountStale = true;
      }
      if (mountStale) stale += 1;
    }
    const byAbility = [...mountCounts.entries()]
      .map(([id, mounts]) => ({ id, mounts }))
      .sort((a, b) => b.mounts - a.mounts || a.id.localeCompare(b.id));

    const executionRows = db.prepare("SELECT harness, created_at FROM ability_spawn_executions").all();
    let last30d = 0;
    const byHarness = {};
    for (const row of executionRows) {
      const createdAt = Date.parse(row.created_at);
      if (Number.isFinite(createdAt) && createdAt >= windowStartMs) last30d += 1;
      const harness = row.harness == null || String(row.harness).trim() === "" ? "unknown" : String(row.harness).trim();
      byHarness[harness] = (byHarness[harness] || 0) + 1;
    }

    const channelEvents = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_channel_events").get()?.n || 0);
    const relations = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_relations").get()?.n || 0);

    const mountEventRows = db.prepare("SELECT kind, COUNT(*) AS n FROM ability_mount_events GROUP BY kind").all();
    const mountEventsByKind = {};
    let mountEventsTotal = 0;
    for (const row of mountEventRows) {
      const count = Number(row.n || 0);
      mountEventsByKind[row.kind] = count;
      mountEventsTotal += count;
    }

    const contractRows = db.prepare("SELECT ok, violations FROM ability_contract_events").all();
    let contractOk = 0;
    let contractBlocked = 0;
    let contractViolations = 0;
    const contractByCode = {};
    for (const row of contractRows) {
      if (Number(row.ok)) contractOk += 1;
      else contractBlocked += 1;
      const violations = parseJson(row.violations);
      for (const violation of Array.isArray(violations) ? violations : []) {
        contractViolations += 1;
        const code = typeof violation?.code === "string" && violation.code ? violation.code : "unknown";
        contractByCode[code] = (contractByCode[code] || 0) + 1;
      }
    }

    const grantRows = db.prepare("SELECT scope_type, COUNT(*) AS n FROM ability_grants GROUP BY scope_type").all();
    let grantsTotal = 0;
    const grantsByScope = {};
    for (const row of grantRows) {
      const count = Number(row.n || 0);
      grantsByScope[row.scope_type] = count;
      grantsTotal += count;
    }

    return {
      abilities: { total: abilityRows.length, deprecated, byDomain },
      versions: { total: versionCount },
      channels: { total: channelTotal, byChannel },
      mounts: { total: mountRows.length, resident, spawn, stale, byAbility },
      mountEvents: { total: mountEventsTotal, byKind: mountEventsByKind },
      executions: { total: executionRows.length, last30d, byHarness },
      contract: {
        events: contractRows.length,
        ok: contractOk,
        blocked: contractBlocked,
        violations: contractViolations,
        byCode: contractByCode,
      },
      grants: { total: grantsTotal, byScope: grantsByScope },
      channelEvents,
      relations,
    };
  }

  /**
   * Read-only per-ability rollout health: per-version mount adoption, spawn
   * executions and version-attributed contract outcomes, plus ability-wide
   * contract totals (legacy unattributed events counted separately), and the
   * current channel pointers. It never writes and never judges rollouts for the operator; it
   * produces deterministic counts/rates over an explicit time window.
   */
  function getAbilityHealth({ abilityId, now: nowIso = new Date().toISOString(), windowDays = 30 } = {}) {
    const id = String(abilityId ?? "").trim();
    if (!id) throw new AbilityStoreError("ABILITY_ID_REQUIRED", "abilityId is required", { status: 400 });
    const days = Number(windowDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new AbilityStoreError("ABILITY_HEALTH_WINDOW_INVALID", "windowDays must be an integer between 1 and 365", { status: 400, details: { windowDays } });
    }
    const ability = getAbility(id);
    if (!ability) throw new AbilityStoreError("ABILITY_NOT_FOUND", `ability '${id}' not found`, { status: 404 });
    const parsedNow = Date.parse(nowIso);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
    const generatedAt = new Date(nowMs).toISOString();
    const windowStartMs = nowMs - days * 24 * 60 * 60 * 1000;
    const withinWindow = (iso) => {
      const ms = Date.parse(iso);
      return Number.isFinite(ms) && ms >= windowStartMs && ms <= nowMs;
    };
    const compareIso = (a, b) => {
      const am = Date.parse(a);
      const bm = Date.parse(b);
      if (!Number.isFinite(am)) return b ?? null;
      if (!Number.isFinite(bm)) return a ?? null;
      return am >= bm ? a : b;
    };

    const createContractBucket = () => ({
      events: 0,
      window: 0,
      windowOk: 0,
      windowBlocked: 0,
      windowViolations: 0,
      ok: 0,
      blocked: 0,
      violations: 0,
      byCode: {},
      okRate: null,
      blockedRate: null,
      windowOkRate: null,
      windowBlockedRate: null,
      windowViolationRate: null,
      lastAt: null,
    });
    const createOutcomeBucket = () => ({
      total: 0,
      withOutcome: 0,
      success: 0,
      failed: 0,
      cancelled: 0,
      unknown: 0,
      durationMs: { observed: 0, total: 0, avg: null },
      tokens: { observed: 0, total: 0, avg: null },
      costUsd: { observed: 0, total: 0, avg: null },
      turns: { observed: 0, total: 0, avg: null },
      successRate: null,
      failureRate: null,
      lastAt: null,
    });
    const addOutcomeRow = (bucket, row) => {
      bucket.total += 1;
      const outcome = typeof row.outcome === "string" && row.outcome ? row.outcome : null;
      if (!outcome) return;
      bucket.withOutcome += 1;
      if (outcome === "success") bucket.success += 1;
      else if (outcome === "failed") bucket.failed += 1;
      else if (outcome === "cancelled") bucket.cancelled += 1;
      else bucket.unknown += 1;
      bucket.lastAt = compareIso(row.finished_at || row.created_at, bucket.lastAt);
      const addMetric = (metric, value) => {
        if (value == null || !Number.isFinite(Number(value))) return;
        metric.observed += 1;
        metric.total += Number(value);
      };
      addMetric(bucket.durationMs, row.duration_ms);
      addMetric(bucket.tokens, row.tokens);
      addMetric(bucket.costUsd, row.cost_usd);
      addMetric(bucket.turns, row.turn_count);
    };
    const finalizeOutcomeBucket = (bucket) => {
      const finalizeMetric = (metric, round) => ({
        ...metric,
        total: Number(metric.total.toFixed(round === 0 ? 0 : 4)),
        avg: metric.observed > 0 ? Number((metric.total / metric.observed).toFixed(round === 0 ? 0 : 4)) : null,
      });
      return {
        ...bucket,
        durationMs: finalizeMetric(bucket.durationMs, 0),
        tokens: finalizeMetric(bucket.tokens, 0),
        costUsd: finalizeMetric(bucket.costUsd, 4),
        turns: finalizeMetric(bucket.turns, 2),
        successRate: bucket.withOutcome > 0 ? Number((bucket.success / bucket.withOutcome).toFixed(4)) : null,
        failureRate: bucket.withOutcome > 0 ? Number((bucket.failed / bucket.withOutcome).toFixed(4)) : null,
      };
    };
    const versionStats = new Map();
    for (const entry of ability.versions) {
      versionStats.set(entry.version, {
        version: entry.version,
        digest: entry.digest ?? null,
        publishedAt: entry.publishedAt ?? null,
        lifecycle: entry.lifecycle ?? "active",
        replacedBy: entry.replacedBy ?? null,
        channels: [],
        mounts: { total: 0, resident: 0, spawn: 0 },
        executions: { total: 0, window: 0, lastAt: null },
        outcomes: createOutcomeBucket(),
        contract: createContractBucket(),
      });
    }
    for (const [channel, version] of Object.entries(ability.channels || {}).sort(([a], [b]) => a.localeCompare(b))) {
      const stat = versionStats.get(version);
      if (stat) stat.channels.push(channel);
    }

    const mountRows = db.prepare("SELECT mode, snapshot FROM ability_mounts").all();
    const mountsByVersion = {};
    let mountsTotal = 0;
    let residentMounts = 0;
    let spawnMounts = 0;
    let staleMounts = 0;
    for (const row of mountRows) {
      const snapshot = parseJson(row.snapshot);
      const mounted = (Array.isArray(snapshot?.abilities) ? snapshot.abilities : []).find((entry) => entry?.id === id);
      if (!mounted) continue;
      mountsTotal += 1;
      if (row.mode === "resident") residentMounts += 1;
      else if (row.mode === "spawn") spawnMounts += 1;
      const version = typeof mounted.version === "string" && mounted.version ? mounted.version : "unknown";
      mountsByVersion[version] = (mountsByVersion[version] || 0) + 1;
      if (ability.stableVersion && version !== ability.stableVersion) staleMounts += 1;
      const stat = versionStats.get(version);
      if (stat) {
        stat.mounts.total += 1;
        if (row.mode === "resident") stat.mounts.resident += 1;
        else if (row.mode === "spawn") stat.mounts.spawn += 1;
      }
    }

    const executionRows = db.prepare(`SELECT harness, abilities, created_at, outcome, duration_ms, tokens, cost_usd, turn_count, finished_at
      FROM ability_spawn_executions`).all();
    const executionsByVersion = {};
    const executionsByHarness = {};
    const overallOutcomes = createOutcomeBucket();
    let executionsTotal = 0;
    let executionsWindow = 0;
    let lastExecutionAt = null;
    for (const row of executionRows) {
      const entries = parseJson(row.abilities);
      const matched = (Array.isArray(entries) ? entries : []).find((entry) => (typeof entry === "string" ? entry : entry?.id) === id);
      if (!matched) continue;
      executionsTotal += 1;
      const harness = row.harness == null || String(row.harness).trim() === "" ? "unknown" : String(row.harness).trim();
      executionsByHarness[harness] = (executionsByHarness[harness] || 0) + 1;
      lastExecutionAt = compareIso(row.created_at, lastExecutionAt);
      const inWindow = withinWindow(row.created_at);
      if (inWindow) executionsWindow += 1;
      const version = typeof matched === "object" && typeof matched.version === "string" && matched.version ? matched.version : "unknown";
      executionsByVersion[version] = (executionsByVersion[version] || 0) + 1;
      addOutcomeRow(overallOutcomes, row);
      const stat = versionStats.get(version);
      if (stat) {
        stat.executions.total += 1;
        if (inWindow) stat.executions.window += 1;
        stat.executions.lastAt = compareIso(row.created_at, stat.executions.lastAt);
        addOutcomeRow(stat.outcomes, row);
      }
    }

    const contractStats = createContractBucket();
    let contractUnattributed = 0;
    const contractRows = db.prepare("SELECT ability_ids, ability_entries, ok, violations, created_at FROM ability_contract_events").all();
    for (const row of contractRows) {
      const ids = parseJson(row.ability_ids);
      if (!Array.isArray(ids) || !ids.includes(id)) continue;
      const entries = readAbilityEntries(row, ids);
      const matchedEntry = entries.find((entry) => entry.id === id);
      const isOk = Number(row.ok) ? 1 : 0;
      const violations = parseJson(row.violations);
      const violationList = Array.isArray(violations) ? violations : [];
      const inWindow = withinWindow(row.created_at);
      const applyBucket = (bucket) => {
        bucket.events += 1;
        if (inWindow) {
          bucket.window += 1;
          if (isOk) bucket.windowOk += 1;
          else bucket.windowBlocked += 1;
        }
        if (isOk) bucket.ok += 1;
        else bucket.blocked += 1;
        bucket.lastAt = compareIso(row.created_at, bucket.lastAt);
        for (const violation of violationList) {
          bucket.violations += 1;
          if (inWindow) bucket.windowViolations += 1;
          const code = typeof violation?.code === "string" && violation.code ? violation.code : "unknown";
          bucket.byCode[code] = (bucket.byCode[code] || 0) + 1;
        }
      };
      applyBucket(contractStats);
      const attributedVersion = matchedEntry && typeof matchedEntry.version === "string" && matchedEntry.version ? matchedEntry.version : null;
      const stat = attributedVersion ? versionStats.get(attributedVersion) : null;
      if (stat) applyBucket(stat.contract);
      else contractUnattributed += 1;
    }

    const finalizeContractBucket = (bucket) => {
      const events = bucket.events;
      const windowEvents = bucket.window;
      return {
        ...bucket,
        okRate: events > 0 ? Number((bucket.ok / events).toFixed(4)) : null,
        blockedRate: events > 0 ? Number((bucket.blocked / events).toFixed(4)) : null,
        windowOkRate: windowEvents > 0 ? Number((bucket.windowOk / windowEvents).toFixed(4)) : null,
        windowBlockedRate: windowEvents > 0 ? Number((bucket.windowBlocked / windowEvents).toFixed(4)) : null,
        windowViolationRate: windowEvents > 0 ? Number((bucket.windowViolations / windowEvents).toFixed(4)) : null,
      };
    };
    for (const stat of versionStats.values()) {
      stat.contract = finalizeContractBucket(stat.contract);
      stat.outcomes = finalizeOutcomeBucket(stat.outcomes);
    }
    const finalContract = { ...finalizeContractBucket(contractStats), unattributed: contractUnattributed };
    const sortedVersions = [...versionStats.values()];
    return {
      schema: "ability-health/1",
      abilityId: id,
      generatedAt,
      windowDays: days,
      stableVersion: ability.stableVersion ?? null,
      latestVersion: ability.latestVersion ?? null,
      channels: { ...ability.channels },
      versions: sortedVersions,
      mounts: {
        total: mountsTotal,
        resident: residentMounts,
        spawn: spawnMounts,
        stale: staleMounts,
        byVersion: mountsByVersion,
      },
      executions: {
        total: executionsTotal,
        window: executionsWindow,
        lastAt: lastExecutionAt,
        byHarness: executionsByHarness,
        byVersion: executionsByVersion,
      },
      outcomes: finalizeOutcomeBucket(overallOutcomes),
      contract: finalContract,
      lastActivityAt: compareIso(lastExecutionAt, finalContract.lastAt),
    };
  }

  function latestPackManifest(packIdOrName) {
    const row = db.prepare(`SELECT pv.manifest AS manifest
      FROM pack_versions pv JOIN packs p ON p.id = pv.pack_id
      WHERE p.id = ? OR pv.name = ?
      ORDER BY CASE WHEN p.visibility = 'public' THEN 0 ELSE 1 END,
               COALESCE(p.unlisted, 0) ASC,
               pv.published_at DESC, pv.version DESC LIMIT 1`).get(packIdOrName, packIdOrName);
    return parseJson(row?.manifest);
  }

  return {
    publish,
    listAbilities,
    getAbility,
    setChannel,
    previewChannelMove,
    evaluateChannelPromotion,
    promoteChannel,
    rollbackChannel,
    evaluateChannelGuard,
    autoRollbackChannel,
    listRollouts,
    getRollout,
    setRollout,
    clearRollout,
    getAbilityDiff,
    listChannelEvents,
    listMounts,
    countMounts,
    getVersion,
    getVersionLifecycle,
    setVersionLifecycle,
    resolve,
    resolvePack,
    getMount,
    refreshMount,
    refreshMounts,
    recordRelation,
    listRelations,
    recordSpawnExecution,
    recordSpawnOutcome,
    getSpawnExecution,
    listSpawnExecutions,
    recordContractEvent,
    listContractEvents,
    setGrant,
    getGrant,
    listGrants,
    getGrantedPermissions,
    getStats,
    getAbilityHealth,
    latestPackManifest,
  };
}

export { resolveAbilityBindings };
