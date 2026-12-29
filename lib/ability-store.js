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
} from "../packages/facet-kernel/src/ability.js";

function parseJson(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  try { return JSON.parse(String(value)); } catch { return null; }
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
    created_at TEXT NOT NULL
  )`);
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
const CHANNEL_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const RESERVED_CHANNELS = new Set(["latest"]);

function normalizeLifecycleStatus(raw) {
  const status = String(raw ?? "").trim().toLowerCase();
  if (!LIFECYCLE_RELATION_BY_STATUS[status]) {
    throw new AbilityStoreError(
      "ABILITY_LIFECYCLE_INVALID",
      `lifecycle status must be one of: ${Object.keys(LIFECYCLE_RELATION_BY_STATUS).join(", ")}`,
      { status: 400 },
    );
  }
  return status;
}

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
        return { ok: true, unchanged: true, abilityId, version, digest, manifest: existing.manifest, publishedAt: existing.publishedAt };
      }
      throw new AbilityStoreError("ABILITY_VERSION_IMMUTABLE", `ability '${abilityId}@${version}' is already published with a different digest; publish a new version instead`, { status: 409 });
    }
    const previousRows = listVersionRows(abilityId);
    if (previousRows.length > 0) {
      const prevMajors = [...new Set(previousRows.map((r) => parseSemver(r.version).major))];
      const nextMajor = parseSemver(version).major;
      const highestPrevMajor = Math.max(...prevMajors);
      if (nextMajor > highestPrevMajor && manifest.compatibility?.breaking !== true) {
        throw new AbilityStoreError(
          "ABILITY_BREAKING_CHANGE_UNDECLARED",
          `ability '${abilityId}@${version}' starts a new major line (${nextMajor}); declare compatibility.breaking=true to publish it`,
          { status: 400, details: { previousMajors: prevMajors, nextVersion: version } },
        );
      }
    }
    const cleanChannel = String(channel || "stable").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(cleanChannel)) throw new AbilityStoreError("ABILITY_CHANNEL_INVALID", "channel must match [a-z][a-z0-9_-]{0,31}", { status: 400 });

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
    if (prev) {
      db.prepare("UPDATE abilities SET name = ?, description = ?, owner = ?, domain = ?, latest_version = ?, stable_version = ?, digest = ?, deprecated = ?, updated_at = ? WHERE id = ?").run(
        manifest.name, manifest.description, manifest.owner ?? null, manifest.domain ?? null, latestVersion, stableVersion, digest, deprecated, ts, abilityId,
      );
    } else {
      db.prepare("INSERT INTO abilities (id, name, description, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        abilityId, manifest.name, manifest.description, manifest.owner ?? null, manifest.domain ?? null, latestVersion, stableVersion, digest, deprecated, ts, ts,
      );
    }
    // A prerelease never moves the stable channel pointer.
    if (!(cleanChannel === "stable" && isPrerelease)) {
      db.prepare("INSERT INTO ability_channels (ability_id, channel, version, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(ability_id, channel) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at").run(
        abilityId, cleanChannel, version, ts,
      );
    }
    return { ok: true, unchanged: false, abilityId, version, digest, manifest, publishedAt: ts, channel: cleanChannel, ...(manifest.compatibility ? { compatibility: manifest.compatibility } : {}) };
  }

  function listAbilities() {
    const rows = db.prepare("SELECT id, name, description, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at FROM abilities ORDER BY id").all();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      owner: r.owner ?? null,
      domain: r.domain ?? null,
      latestVersion: r.latest_version,
      stableVersion: r.stable_version ?? null,
      digest: r.digest,
      deprecated: Boolean(r.deprecated),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  function getVersionLifecycle(abilityId, version) {
    const row = getVersionRow(abilityId, version);
    if (!row) throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${abilityId}@${version}' not found`, { status: 404 });
    const rows = db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
      FROM ability_relations
      WHERE from_ability_id = ? AND from_version = ? AND relation IN ('deprecate', 'archive', 'retire')
      ORDER BY created_at ASC, id ASC`).all(abilityId, version);
    let chosen = null;
    for (const rel of rows) {
      const status = LIFECYCLE_STATUS_BY_RELATION[rel.relation];
      if (!status) continue;
      if (!chosen || LIFECYCLE_PRIORITY[status] >= LIFECYCLE_PRIORITY[chosen.status]) {
        chosen = { row: rel, status };
      }
    }
    if (chosen) {
      return {
        abilityId,
        version,
        status: chosen.status,
        replacedBy: chosen.row.to_ability_id ? { abilityId: chosen.row.to_ability_id, version: chosen.row.to_version } : null,
        reason: chosen.row.reason ?? null,
        at: chosen.row.created_at,
        relationId: chosen.row.id,
      };
    }
    if (row.manifest?.deprecated === true) {
      return { abilityId, version, status: "deprecated", replacedBy: null, reason: null, at: null, relationId: null };
    }
    return { abilityId, version, status: "active", replacedBy: null, reason: null, at: null, relationId: null };
  }

  function getAbility(abilityId, { version = null } = {}) {
    const meta = db.prepare("SELECT id, name, description, owner, domain, latest_version, stable_version, digest, deprecated, created_at, updated_at FROM abilities WHERE id = ?").get(abilityId);
    if (!meta) return null;
    const want = version || meta.stable_version || meta.latest_version;
    const row = getVersionRow(abilityId, want);
    if (!row) return null;
    const channels = {};
    for (const c of db.prepare("SELECT channel, version FROM ability_channels WHERE ability_id = ?").all(abilityId)) channels[c.channel] = c.version;
    return {
      id: meta.id,
      name: meta.name,
      description: meta.description,
      owner: meta.owner ?? null,
      domain: meta.domain ?? null,
      latestVersion: meta.latest_version,
      stableVersion: meta.stable_version ?? null,
      channels,
      deprecated: Boolean(meta.deprecated),
      createdAt: meta.created_at,
      updatedAt: meta.updated_at,
      version: row.version,
      digest: row.digest,
      publishedAt: row.publishedAt,
      publishedBy: row.publishedBy,
      manifest: row.manifest,
      lifecycle: getVersionLifecycle(abilityId, row.version),
      versions: listVersionRows(abilityId).map((r) => ({
        version: r.version,
        digest: r.digest,
        publishedAt: r.publishedAt,
        lifecycle: getVersionLifecycle(abilityId, r.version),
      })),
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
  function setChannel({ abilityId, channel, version, reason = null, actor = null } = {}) {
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
    const lifecycle = getVersionLifecycle(id, cleanVersion);
    if (lifecycle.status !== "active") {
      throw new AbilityStoreError(
        "ABILITY_VERSION_UNAVAILABLE",
        `ability '${id}@${cleanVersion}' is ${lifecycle.status} and cannot be assigned to channel '${cleanChannel}'`,
        { status: 409, details: lifecycle },
      );
    }
    if (cleanChannel === "stable" && parseSemver(cleanVersion).prerelease.length > 0) {
      throw new AbilityStoreError("ABILITY_CHANNEL_PRERELEASE", "the stable channel cannot point at a prerelease version", { status: 400 });
    }
    const current = db.prepare("SELECT version FROM ability_channels WHERE ability_id = ? AND channel = ?").get(id, cleanChannel);
    const fromVersion = current?.version ?? (cleanChannel === "stable" ? meta.stable_version ?? null : null);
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
    const event = mapChannelEventRow({
      id: newId(), ability_id: id, channel: cleanChannel, from_version: fromVersion, to_version: cleanVersion,
      reason: reason == null ? null : String(reason), actor: actor == null ? null : String(actor), at: ts,
    });
    db.prepare("INSERT INTO ability_channel_events (id, ability_id, channel, from_version, to_version, reason, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      event.id, event.abilityId, event.channel, event.fromVersion, event.toVersion, event.reason, event.actor, event.at,
    );
    return { ok: true, unchanged: false, abilityId: id, channel: cleanChannel, fromVersion, version: cleanVersion, event, ability: getAbility(id) };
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
    return { ...row, schema: "ability-version/1", lifecycle: getVersionLifecycle(abilityId, version) };
  }

  function versionsCatalogFor(bindings) {
    const versionsById = {};
    const channelsById = {};
    const lifecycleById = {};
    for (const ref of Array.isArray(bindings) ? bindings : []) {
      const id = typeof ref === "string" ? ref : ref?.id;
      if (!id || versionsById[id]) continue;
      const rows = listVersionRows(id);
      versionsById[id] = rows.map((r) => r.manifest).filter(Boolean);
      for (const r of rows) lifecycleById[`${id}@${r.version}`] = getVersionLifecycle(id, r.version);
      const ch = {};
      for (const c of db.prepare("SELECT channel, version FROM ability_channels WHERE ability_id = ?").all(id)) ch[c.channel] = c.version;
      channelsById[id] = ch;
    }
    return { versionsById, channelsById, lifecycleById };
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
    const { versionsById, channelsById, lifecycleById } = versionsCatalogFor(refs);
    const resolved = resolveAbilityBindings({ bindings: refs, versionsById, channelsById, lifecycleById, agentId, mode, now: now() });
    if (!resolved.ok) {
      const lifecycleBlocked = resolved.errors.some((e) => e.lifecycle);
      throw new AbilityStoreError(
        lifecycleBlocked ? "ABILITY_VERSION_UNAVAILABLE" : "ABILITY_RESOLVE_FAILED",
        lifecycleBlocked ? "Unable to resolve ability bindings: matching version is not active" : "Unable to resolve ability bindings",
        { status: lifecycleBlocked ? 409 : 404, details: resolved.errors },
      );
    }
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
    const { versionsById, channelsById, lifecycleById } = versionsCatalogFor(old.refs);
    const resolved = resolveAbilityBindings({ bindings: old.refs, versionsById, channelsById, lifecycleById, agentId: old.agentId, mode: old.mode, now: now() });
    if (!resolved.ok) {
      const blocked = resolved.errors.filter((e) => e.lifecycle);
      const onlyDeprecated = resolved.errors.length > 0
        && blocked.length === resolved.errors.length
        && blocked.every((e) => e.lifecycle === "deprecated");
      if (onlyDeprecated) {
        return {
          ok: true,
          retained: true,
          changed: false,
          snapshot: old.snapshot,
          warning: { code: "ABILITY_DEPRECATED_RETAINED", message: "matching versions are deprecated; keeping the existing mount snapshot", errors: resolved.errors },
        };
      }
      throw new AbilityStoreError("ABILITY_RESOLVE_FAILED", "Unable to refresh ability mount", { status: 404, details: resolved.errors });
    }
    return {
      ok: true,
      retained: false,
      changed: resolved.snapshot.digest !== old.digest,
      snapshot: resolved.snapshot,
      warning: null,
    };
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
      return {
        mountId,
        changed: false,
        retained: true,
        previousDigest: old.digest,
        digest: old.digest,
        snapshot: old.snapshot,
        mount: getMount(mountId),
        warning: state.warning,
      };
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
    return { mountId, changed, retained: false, previousDigest: old.digest, digest: snapshot.digest, snapshot, mount: getMount(mountId) };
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
    if (cleanRelation === "archive" || cleanRelation === "retire") {
      if (to) {
        throw new AbilityStoreError("ABILITY_RELATION_INVALID", `${cleanRelation} relation must not include a target ability`, { status: 400 });
      }
    } else if (cleanRelation === "deprecate") {
      // Optional target: the replacement version consumers should migrate to.
      if (to) {
        const toRef = normalizeRelationRef(to, "to");
        if (toRef.abilityId === fromRef.abilityId && toRef.version === fromRef.version) {
          throw new AbilityStoreError("ABILITY_RELATION_INVALID", "deprecate replacement must be a different ability version", { status: 400 });
        }
        toRow = getVersionRow(toRef.abilityId, toRef.version);
        if (!toRow) {
          throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${toRef.abilityId}@${toRef.version}' not found`, { status: 404 });
        }
      }
    } else {
      if (!to) {
        throw new AbilityStoreError("ABILITY_RELATION_INVALID", `${cleanRelation} relation requires a target ability version`, { status: 400 });
      }
      const toRef = normalizeRelationRef(to, "to");
      if (toRef.abilityId === fromRef.abilityId && toRef.version === fromRef.version) {
        throw new AbilityStoreError("ABILITY_RELATION_INVALID", "relation must connect two different ability versions", { status: 400 });
      }
      toRow = getVersionRow(toRef.abilityId, toRef.version);
      if (!toRow) {
        throw new AbilityStoreError("ABILITY_VERSION_NOT_FOUND", `ability '${toRef.abilityId}@${toRef.version}' not found`, { status: 404 });
      }
    }

    const existing = toRow
      ? db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
          FROM ability_relations
          WHERE from_ability_id = ? AND from_version = ? AND to_ability_id = ? AND to_version = ? AND relation = ?`).get(
        fromRef.abilityId, fromRef.version, toRow.abilityId, toRow.version, cleanRelation,
      )
      : db.prepare(`SELECT id, from_ability_id, from_version, from_digest, to_ability_id, to_version, to_digest, relation, reason, created_by, created_at
          FROM ability_relations
          WHERE from_ability_id = ? AND from_version = ? AND to_ability_id IS NULL AND relation = ?`).get(fromRef.abilityId, fromRef.version, cleanRelation);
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

  function setVersionLifecycle({ abilityId, version, status, replacedBy = null, reason = null, actor = null } = {}) {
    const cleanStatus = normalizeLifecycleStatus(status);
    if (cleanStatus !== "deprecated" && replacedBy) {
      throw new AbilityStoreError("ABILITY_RELATION_INVALID", "replacedBy is only valid when status is deprecated", { status: 400 });
    }
    const relation = LIFECYCLE_RELATION_BY_STATUS[cleanStatus];
    let resolvedReplacement = replacedBy;
    if (typeof replacedBy === "string" && replacedBy.trim() && !replacedBy.includes("@")) {
      resolvedReplacement = { abilityId, version: replacedBy.trim() };
    }
    const result = recordRelation({
      from: { abilityId, version },
      to: cleanStatus === "deprecated" ? resolvedReplacement : null,
      relation,
      reason,
      createdBy: actor,
    });
    return { ...result, lifecycle: getVersionLifecycle(abilityId, version) };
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
      createdAt: row.created_at,
    };
  }

  function recordSpawnExecution({ mountId, agentId = null, taskId = null, sessionId = null, harness = null, model = null, mode = "spawn", runtime = null, task = null, createdAt = null } = {}) {
    if (!mountId) throw new AbilityStoreError("ABILITY_MOUNT_REQUIRED", "mountId is required to record a spawn execution", { status: 400 });
    const mount = getMount(mountId);
    if (!mount) throw new AbilityStoreError("ABILITY_MOUNT_NOT_FOUND", `ability mount '${mountId}' not found`, { status: 404 });
    const snapshotAbilities = Array.isArray(mount.snapshot?.abilities) ? mount.snapshot.abilities : [];
    const abilities = snapshotAbilities.map((a) => ({ id: a.id, version: a.version, digest: a.digest }));
    const digest = mount.digest || mount.snapshot?.digest || null;
    if (!digest) throw new AbilityStoreError("ABILITY_MOUNT_INVALID", `ability mount '${mountId}' has no digest`, { status: 500 });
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

  function getSpawnExecution(executionId) {
    const row = db.prepare(`SELECT id, mount_id, agent_id, task_id, session_id, harness, model, mode,
      ability_count, ability_set_digest, abilities, runtime, task, created_at
      FROM ability_spawn_executions WHERE id = ?`).get(executionId);
    return row ? mapExecutionRow(row) : null;
  }

  function listSpawnExecutions({ limit = 100, taskId = null, mountId = null } = {}) {
    const where = [];
    const params = [];
    if (taskId) { where.push("task_id = ?"); params.push(taskId); }
    if (mountId) { where.push("mount_id = ?"); params.push(mountId); }
    const cap = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 100)));
    const sql = `SELECT id, mount_id, agent_id, task_id, session_id, harness, model, mode,
      ability_count, ability_set_digest, abilities, runtime, task, created_at
      FROM ability_spawn_executions${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
      ORDER BY created_at DESC, id DESC LIMIT ?`;
    return db.prepare(sql).all(...params, cap).map(mapExecutionRow);
  }

  function getStats({ now: nowValue = null } = {}) {
    const nowIso = nowValue || now();
    const cutoff = new Date(new Date(nowIso).getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const abilitiesTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM abilities").get()?.n ?? 0);
    const deprecatedTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM abilities WHERE deprecated = 1").get()?.n ?? 0);
    const byDomain = {};
    for (const row of db.prepare("SELECT COALESCE(NULLIF(domain, ''), 'unassigned') AS domain, COUNT(*) AS n FROM abilities GROUP BY COALESCE(NULLIF(domain, ''), 'unassigned')").all()) {
      byDomain[row.domain] = Number(row.n);
    }
    const versionsTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_versions").get()?.n ?? 0);
    const channelsTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_channels").get()?.n ?? 0);
    const byChannel = {};
    for (const row of db.prepare("SELECT channel, COUNT(*) AS n FROM ability_channels GROUP BY channel").all()) {
      byChannel[row.channel] = Number(row.n);
    }
    const mountRows = db.prepare("SELECT mode, snapshot FROM ability_mounts").all();
    let resident = 0;
    let spawn = 0;
    const byAbilityCounts = {};
    for (const row of mountRows) {
      if (row.mode === "resident") resident += 1;
      else spawn += 1;
      const snapshot = parseJson(row.snapshot) ?? {};
      const seen = new Set();
      for (const ability of Array.isArray(snapshot.abilities) ? snapshot.abilities : []) {
        if (!ability?.id || seen.has(ability.id)) continue;
        seen.add(ability.id);
        byAbilityCounts[ability.id] = (byAbilityCounts[ability.id] || 0) + 1;
      }
    }
    const byAbility = Object.entries(byAbilityCounts)
      .map(([id, mounts]) => ({ id, mounts }))
      .sort((a, b) => b.mounts - a.mounts || a.id.localeCompare(b.id));
    const executionsTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_spawn_executions").get()?.n ?? 0);
    const executionsLast30d = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_spawn_executions WHERE created_at >= ?").get(cutoff)?.n ?? 0);
    const byHarness = {};
    for (const row of db.prepare("SELECT COALESCE(NULLIF(harness, ''), 'unknown') AS harness, COUNT(*) AS n FROM ability_spawn_executions GROUP BY COALESCE(NULLIF(harness, ''), 'unknown')").all()) {
      byHarness[row.harness] = Number(row.n);
    }
    const channelEvents = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_channel_events").get()?.n ?? 0);
    const relations = Number(db.prepare("SELECT COUNT(*) AS n FROM ability_relations").get()?.n ?? 0);
    return {
      abilities: { total: abilitiesTotal, deprecated: deprecatedTotal, byDomain },
      versions: { total: versionsTotal },
      channels: { total: channelsTotal, byChannel },
      mounts: { total: mountRows.length, resident, spawn, byAbility },
      executions: { total: executionsTotal, last30d: executionsLast30d, byHarness },
      channelEvents,
      relations,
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
    getVersionLifecycle,
    setVersionLifecycle,
    setChannel,
    listChannelEvents,
    listMounts,
    countMounts,
    getVersion,
    resolve,
    resolvePack,
    getMount,
    refreshMount,
    refreshMounts,
    getStats,
    recordRelation,
    listRelations,
    recordSpawnExecution,
    getSpawnExecution,
    listSpawnExecutions,
    latestPackManifest,
  };
}

export { resolveAbilityBindings };
