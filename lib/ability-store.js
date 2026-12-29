// ── Ability registry store (PostgreSQL / SQLite fixture compatible) ─────────
//
// Tables live in the existing `packs` schema (same DB handle as pack store):
//   abilities          current pointer: latest / stable + display metadata
//   ability_versions   immutable published versions (manifest JSON + digest)
//   ability_channels   named channel pointers (stable / canary / …)
//   ability_mounts     resolved runtime snapshots for resident & spawn agents
//   ability_mount_events audit trail of mount + refresh changes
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
    return { ok: true, unchanged: false, abilityId, version, digest, manifest, publishedAt: ts, channel: cleanChannel };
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
      versions: listVersionRows(abilityId).map((r) => ({ version: r.version, digest: r.digest, publishedAt: r.publishedAt })),
    };
  }

  function getVersion(abilityId, version) {
    const row = getVersionRow(abilityId, version);
    if (!row) return null;
    return { ...row, schema: "ability-version/1" };
  }

  function versionsCatalogFor(bindings) {
    const versionsById = {};
    const channelsById = {};
    for (const ref of Array.isArray(bindings) ? bindings : []) {
      const id = typeof ref === "string" ? ref : ref?.id;
      if (!id || versionsById[id]) continue;
      versionsById[id] = listVersionRows(id).map((r) => r.manifest).filter(Boolean);
      const ch = {};
      for (const c of db.prepare("SELECT channel, version FROM ability_channels WHERE ability_id = ?").all(id)) ch[c.channel] = c.version;
      channelsById[id] = ch;
    }
    return { versionsById, channelsById };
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
    const { versionsById, channelsById } = versionsCatalogFor(refs);
    const resolved = resolveAbilityBindings({ bindings: refs, versionsById, channelsById, agentId, mode, now: now() });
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

  function refreshMount(mountId) {
    const old = getMount(mountId);
    if (!old) throw new AbilityStoreError("ABILITY_MOUNT_NOT_FOUND", `ability mount '${mountId}' not found`, { status: 404 });
    const { versionsById, channelsById } = versionsCatalogFor(old.refs);
    const resolved = resolveAbilityBindings({ bindings: old.refs, versionsById, channelsById, agentId: old.agentId, mode: old.mode, now: now() });
    if (!resolved.ok) throw new AbilityStoreError("ABILITY_RESOLVE_FAILED", "Unable to refresh ability mount", { status: 404, details: resolved.errors });
    const snapshot = resolved.snapshot;
    const ts = now();
    const changed = snapshot.digest !== old.digest;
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
    getVersion,
    resolve,
    resolvePack,
    getMount,
    refreshMount,
    latestPackManifest,
  };
}

export { resolveAbilityBindings };
