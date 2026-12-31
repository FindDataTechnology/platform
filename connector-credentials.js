// connector-credentials.js — per-user connector PATs, with explicit custody.
//
// Two custody backends share one logical account set per identity:
//   local  — this device's vault (connector-credential-vault.js, file 0600).
//            Local-first default for a single-user/auth-off machine; the token
//            never enters the server database or the cloud.
//   cloud  — the deployment's user_connector_credentials table (encrypted at
//            rest by lib/credential-crypto.js). Existing behavior for hosted
//            identities and explicit "sync to cloud" opt-in.
//
// The browser never receives a token: projections are token-free and include
// only `custody` so the UI can say where each account lives. Exactly one
// account per identity is active across BOTH backends; switching, replacing
// and deleting keep the other backend in sync (a local account never gets a
// mirrored explore-binding copy in the database).

import * as db from "./db.js";
import * as vault from "./connector-credential-vault.js";
import { ownerKey, MACHINE_OWNER_KEY } from "./registry-credentials.js";

export const CONNECTOR_CREDENTIAL_REF = "connector";

// Shared with registry-credentials (same identity model, same auth-off
// degradation); re-exported so consumers of this module never need both.
export { ownerKey, MACHINE_OWNER_KEY };

export function isConnectorRef(config) {
  return config?.credentialRef === CONNECTOR_CREDENTIAL_REF;
}

const UNCONNECTED = {
  connected: false,
  stale: false,
  updatedAt: null,
};

function normalizeSlot(slot) {
  const raw = slot == null ? "" : String(slot).trim();
  const name = raw === "" ? "default" : raw;
  if (name.length > 64) return null;
  // eslint-disable-next-line no-control-regex
  if (new RegExp("[\\u0000-\\u001f\\u007f]").test(name)) return null;
  return name;
}

export function normalizeCustody(value) {
  return value === "local" || value === "cloud" ? value : null;
}

/**
 * Default custody for a new account:
 *   - explicit FACET_CONNECTOR_CUSTODY_DEFAULT wins (local|cloud);
 *   - the auth-off machine owner (desktop/local install) defaults to local;
 *   - identified hosted users keep cloud custody (the only cross-device store).
 */
export function defaultCustody(email) {
  const forced = normalizeCustody(process.env.FACET_CONNECTOR_CUSTODY_DEFAULT);
  if (forced) return forced;
  const key = ownerKey(email);
  return key === MACHINE_OWNER_KEY || key === "owner@local" ? "local" : "cloud";
}

// Token-free projection of one account. No expiresAt by design: the PAT is
// opaque and has no expiry — "not live" is absence or 401-staleness.
function projectRow(row, custody) {
  if (!row) return { ...UNCONNECTED };
  return {
    slot: row.slot,
    // "connected" means live: a stale row still exists (so the UI can say
    // reconnect instead of connect) but is not usable for injection.
    connected: !row.stale,
    stale: row.stale,
    active: !!row.active,
    updatedAt: row.updatedAt,
    custody: custody || row.custody || "cloud",
  };
}

function cloudRow(key, slot) {
  try {
    return db.getConnectorCredential(key, slot);
  } catch {
    return null;
  }
}

function cloudActive(key) {
  try {
    return db.getActiveConnectorCredential(key);
  } catch {
    return null;
  }
}

function cloudList(key) {
  try {
    return db.listConnectorCredentials(key);
  } catch {
    return [];
  }
}

function activeRow(key) {
  const local = vault.getActive(key);
  if (local) return { ...local, custody: "local" };
  const cloud = cloudActive(key);
  return cloud ? { ...cloud, custody: "cloud" } : null;
}

function mergedRows(key) {
  const bySlot = new Map();
  for (const row of cloudList(key)) {
    bySlot.set(row.slot, { ...row, custody: "cloud" });
  }
  for (const row of vault.list(key)) {
    bySlot.set(row.slot, { ...row, custody: "local" });
  }
  return [...bySlot.values()].sort((a, b) => String(a.slot).localeCompare(String(b.slot)));
}

// Token-free projection for every API/UI consumer. shape: "single" (legacy
// status card: the active account as a flat object) or "list" (account rows).
export function status(email) {
  const key = ownerKey(email);
  const row = activeRow(key);
  return projectRow(row, row?.custody);
}

export function list(email) {
  const key = ownerKey(email);
  return mergedRows(key).map((row) => ({
    ...projectRow(row, row.custody),
    // The route layer needs the PAT id for best-effort revocation; this module
    // is server-side only, so patId may appear here (the HTTP projection below
    // strips it before anything reaches the browser).
    patId: row.patId ?? null,
  }));
}

// The browser-facing projection: like list() but with the PAT id stripped —
// it's a server-side revocation handle, not UI data.
export function listForClient(email) {
  return list(email).map(({ patId, ...rest }) => rest);
}

// Secret-bearing lookup for the route layer (same-slot replacement revocation,
// disconnect cleanup). Never expose this over HTTP.
export function secretFor(email, slot = "default") {
  const key = ownerKey(email);
  const name = normalizeSlot(slot);
  if (!key || !name) return null;
  const local = vault.get(key, name);
  if (local) return { ...local, custody: "local" };
  const cloud = cloudRow(key, name);
  return cloud ? { ...cloud, custody: "cloud" } : null;
}

/**
 * Store (or replace) one account's PAT.
 *
 * `custody` is "local" (device vault) or "cloud" (user database); omitted uses
 * defaultCustody(email). Storing into one backend removes the same slot from
 * the other so a replaced credential cannot linger under another custody.
 */
export function store({ email, slot = "default", token, patId = null, custody = null }) {
  if (typeof token !== "string" || !token.trim()) return null;
  const key = ownerKey(email);
  const name = normalizeSlot(slot);
  if (!name) return null;
  const mode = normalizeCustody(custody) || defaultCustody(email);
  const before = mergedRows(key);
  const wasActive = before.some((row) => row.slot === name && row.active);
  const hasAnyActive = before.some((row) => row.active);
  const active = wasActive || !hasAnyActive;
  const value = token.trim();

  if (mode === "local") {
    const stored = vault.store({ email: key, slot: name, token: value, patId, active });
    if (!stored) return null;
    // Avoid a duplicate same-slot cloud row (or a second active row there).
    try {
      db.deleteConnectorCredential(key, name);
    } catch {
      // DB unavailable: the local vault still owns the account.
    }
    if (active) {
      try {
        db.clearConnectorCredentialActive(key);
      } catch {
        // best effort
      }
    }
    mirrorExploreBinding(key);
    return projectRow(stored, "local");
  }

  // Cloud custody.
  const stored = db.setConnectorCredential({ email: key, slot: name, token: value, patId });
  if (!stored) return null;
  try {
    vault.deleteAccount(key, name);
  } catch {
    // best effort
  }
  if (!active) {
    // A local active account already exists (or a cloud active row does):
    // db.store only sees the cloud table, so undo its auto-activation of this
    // new row without touching an already-active cloud row.
    if (cloudRow(key, name)?.active) {
      try {
        db.clearConnectorCredentialActive(key);
      } catch {
        // best effort
      }
    }
  } else {
    try {
      db.setConnectorCredentialActive(key, name);
      vault.clearActive(key);
    } catch {
      // best effort
    }
  }
  mirrorExploreBinding(key);
  const current = cloudRow(key, name);
  return projectRow(current || stored, "cloud");
}

// Mirror the active account's token into the built-in explore binding. For a
// cloud account this keeps the existing DB mirror; for a local account the
// token stays in the local vault and is served by liveToken()/injectionRows(),
// so any old DB binding copy is deleted instead of updated.
function mirrorExploreBinding(key) {
  try {
    const active = activeRow(key);
    if (!active || active.stale) {
      if (active && active.stale) db.markConnectorBindingStale(key, db.CONNECTOR_EXPLORE_BINDING);
      else db.deleteConnectorBinding(key, db.CONNECTOR_EXPLORE_BINDING);
      return;
    }
    if (active.custody === "local") {
      db.deleteConnectorBinding(key, db.CONNECTOR_EXPLORE_BINDING);
      return;
    }
    db.setConnectorBinding({
      email: key,
      slot: db.CONNECTOR_EXPLORE_BINDING,
      token: active.token,
      patId: active.patId ?? null,
      purpose: "内置自由探索",
      sourceAccount: active.slot,
    });
  } catch {
    // DB unavailable: a local-custody credential is still fully usable from the
    // vault; cloud-custody rows already live in the DB that just refused.
  }
}

// Move an existing account between custody backends without re-pasting the
// PAT (same token, same patId, same active flag). Returns the moved projection,
// or null when the account/mode is invalid.
export function moveCustody(email, slot, custody) {
  const key = ownerKey(email);
  const name = normalizeSlot(slot);
  const mode = normalizeCustody(custody);
  if (!name || !mode) return null;
  const row = mergedRows(key).find((candidate) => candidate.slot === name);
  if (!row) return null;
  const secret = secretFor(email, name);
  if (!secret?.token) return null;
  return store({ email: key, slot: name, token: secret.token, patId: secret.patId ?? null, custody: mode });
}

export function setActive(email, slot) {
  const key = ownerKey(email);
  const name = normalizeSlot(slot);
  if (!name) return false;
  const target = mergedRows(key).find((row) => row.slot === name);
  if (!target || target.stale) return false;
  let changed = false;
  if (target.custody === "local") {
    changed = vault.setActive(key, name);
    if (changed) {
      try {
        db.clearConnectorCredentialActive(key);
      } catch {
        // best effort
      }
    }
  } else {
    changed = db.setConnectorCredentialActive(key, name);
    if (changed) {
      try {
        vault.clearActive(key);
      } catch {
        // best effort
      }
    }
  }
  if (changed) mirrorExploreBinding(key);
  return changed;
}

export function disconnect(email, slot = "default") {
  const key = ownerKey(email);
  const name = normalizeSlot(slot);
  if (!name) return false;
  const localRemoved = vault.deleteAccount(key, name);
  const cloudRemoved = db.deleteConnectorCredential(key, name);
  const removed = localRemoved || cloudRemoved;
  // The binding is a mirror: once the account is gone the binding must not keep
  // injecting its token.
  if (removed) mirrorExploreBinding(key);
  return removed;
}

// 401 from a connector MCP tool: the active PAT was revoked (or
// revoked-after-paste). Returns true when the state actually changed, so the
// caller re-applies the profile exactly once per invalidation. Only the active
// account can be the one injected, so only it flips — in its own custody.
export function markInvalid(email) {
  const key = ownerKey(email);
  const active = activeRow(key);
  if (!active) return false;
  const changed =
    active.custody === "local"
      ? vault.markActiveStale(key)
      : db.markConnectorCredentialStale(key);
  if (changed) db.markConnectorBindingStale(key, db.CONNECTOR_EXPLORE_BINDING);
  return changed;
}

// The token to inject into the effective profile, or null when there is none
// usable (no active account, absent, or 401-stale). Null means "omit this
// server".
export function liveToken(email) {
  const key = ownerKey(email);
  const active = activeRow(key);
  if (!active || active.stale) return null;
  return active.token;
}