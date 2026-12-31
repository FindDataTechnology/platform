// connector-credential-vault.js — device-local vault for connector accounts.
//
// Most FACET users run on their own machine and want connector credentials to
// stay there. This vault is the local-first custody option: one owner-scoped
// JSON file under `~/.facet/connector-credentials.json` (mode 0600, directory
// 0700), never synced to a server database unless the user explicitly chooses
// cloud custody at store time.
//
// Tokens are sealed with the same local credential key as the database rows
// when that key is primed; an unprimed key fails closed rather than writing a
// plaintext token. Reads are token-free unless the caller asks for the secret
// through the credential module. The browser never sees this file or its path.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  encryptCredentialSync,
  readCredentialMaybeEncryptedSync,
  isCredentialKeyPrimed,
} from "./lib/credential-crypto.js";

export const CONNECTOR_VAULT_SCHEMA = "facet-connector-vault/1";

export function connectorVaultPath(env = process.env) {
  const override = typeof env.FACET_CONNECTOR_VAULT_PATH === "string" ? env.FACET_CONNECTOR_VAULT_PATH.trim() : "";
  if (override) return path.resolve(override);
  const home = typeof env.FACET_HOME === "string" && env.FACET_HOME.trim() ? env.FACET_HOME.trim() : os.homedir();
  return path.join(home, ".facet", "connector-credentials.json");
}

function normalizeSlot(slot) {
  const raw = slot == null ? "" : String(slot).trim();
  const name = raw === "" ? "default" : raw;
  if (name.length > 64) return null;
  // eslint-disable-next-line no-control-regex
  if (new RegExp("[\\u0000-\\u001f\\u007f]").test(name)) return null;
  return name;
}

function emptyDoc() {
  return { schema: CONNECTOR_VAULT_SCHEMA, owners: [] };
}

function isDoc(value) {
  return (
    value &&
    typeof value === "object" &&
    value.schema === CONNECTOR_VAULT_SCHEMA &&
    Array.isArray(value.owners)
  );
}

function readDoc(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, doc: emptyDoc() };
    return { ok: false, error: error?.code || "vault_unreadable" };
  }
  try {
    const parsed = JSON.parse(text);
    if (!isDoc(parsed)) return { ok: false, error: "vault_invalid" };
    return { ok: true, doc: parsed };
  } catch {
    return { ok: false, error: "vault_invalid" };
  }
}

function writeDoc(file, doc) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // best effort on platforms without POSIX modes
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // best effort
  }
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // best effort
  }
}

function backupCorrupt(file) {
  try {
    if (!fs.existsSync(file)) return;
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
  } catch {
    // best effort; the next write replaces it
  }
}

function findOwner(doc, key, create = false) {
  let owner = doc.owners.find((entry) => entry && entry.owner === key);
  if (!owner && create) {
    owner = { owner: key, active: null, accounts: [] };
    doc.owners.push(owner);
  }
  return owner || null;
}

function sealToken(token) {
  if (!isCredentialKeyPrimed()) return null;
  try {
    return encryptCredentialSync(token);
  } catch {
    return null;
  }
}

function openToken(sealed) {
  if (typeof sealed !== "string" || !sealed) return null;
  try {
    return readCredentialMaybeEncryptedSync(sealed);
  } catch {
    return null;
  }
}

function project(row, { withToken = false } = {}) {
  if (!row) return null;
  const base = {
    slot: row.slot,
    patId: row.patId ?? null,
    stale: !!row.stale,
    active: !!row.active,
    updatedAt: row.updatedAt ?? null,
    custody: "local",
  };
  if (!withToken) return base;
  return { ...base, token: openToken(row.token) };
}

function ownerRows(doc, key) {
  const owner = findOwner(doc, key);
  if (!owner || !Array.isArray(owner.accounts)) return [];
  return owner.accounts.map((row) => ({
    ...project(row),
    _sealed: row.token,
  }));
}

/** Token-free account list for one owner. */
export function list(email) {
  const key = String(email ?? "");
  if (!key) return [];
  const file = connectorVaultPath();
  const result = readDoc(file);
  if (!result.ok) return [];
  const owner = findOwner(result.doc, key);
  if (!owner || !Array.isArray(owner.accounts)) return [];
  return owner.accounts
    .map((row) => project(row))
    .sort((a, b) => String(a.slot).localeCompare(String(b.slot)));
}

/** Secret-bearing row for server-side callers only. */
export function get(email, slot = "default") {
  const key = String(email ?? "");
  const name = normalizeSlot(slot);
  if (!key || !name) return null;
  const result = readDoc(connectorVaultPath());
  if (!result.ok) return null;
  const owner = findOwner(result.doc, key);
  if (!owner) return null;
  const row = owner.accounts.find((entry) => entry && entry.slot === name);
  if (!row) return null;
  const projected = project(row, { withToken: true });
  return projected && projected.token ? projected : null;
}

export function getActive(email) {
  const key = String(email ?? "");
  if (!key) return null;
  const result = readDoc(connectorVaultPath());
  if (!result.ok) return null;
  const owner = findOwner(result.doc, key);
  if (!owner) return null;
  const row = owner.accounts.find((entry) => entry && entry.active);
  if (!row) return null;
  const projected = project(row, { withToken: true });
  return projected && projected.token ? projected : null;
}

export function hasVaultFile() {
  try {
    return fs.existsSync(connectorVaultPath());
  } catch {
    return false;
  }
}

/**
 * Store/replace one local account. `active` is decided by the caller so the
 * mixed local+cloud account set keeps a single logical active account.
 */
export function store({ email, slot = "default", token, patId = null, active = false }) {
  const key = String(email ?? "");
  const name = normalizeSlot(slot);
  if (!key || !name || typeof token !== "string" || !token.trim()) return null;
  const sealed = sealToken(token.trim());
  if (!sealed) return null;
  const file = connectorVaultPath();
  let result = readDoc(file);
  if (!result.ok) {
    // Never silently clobber an unreadable vault: keep a backup beside it.
    backupCorrupt(file);
    result = { ok: true, doc: emptyDoc() };
  }
  const doc = result.doc;
  const owner = findOwner(doc, key, true);
  const existing = owner.accounts.find((entry) => entry && entry.slot === name);
  const updatedAt = new Date().toISOString();
  if (existing) {
    existing.token = sealed;
    existing.patId = patId ?? null;
    existing.stale = false;
    existing.active = !!active;
    existing.updatedAt = updatedAt;
  } else {
    owner.accounts.push({
      slot: name,
      token: sealed,
      patId: patId ?? null,
      stale: false,
      active: !!active,
      updatedAt,
    });
  }
  if (active) {
    for (const entry of owner.accounts) {
      if (entry.slot !== name) entry.active = false;
    }
    owner.active = name;
  } else if (owner.active === name && existing && existing.stale) {
    owner.active = null;
  }
  writeDoc(file, doc);
  return project(owner.accounts.find((entry) => entry.slot === name));
}

export function setActive(email, slot) {
  const key = String(email ?? "");
  const name = normalizeSlot(slot);
  if (!key || !name) return false;
  const file = connectorVaultPath();
  const result = readDoc(file);
  if (!result.ok) return false;
  const owner = findOwner(result.doc, key);
  if (!owner) return false;
  const target = owner.accounts.find((entry) => entry && entry.slot === name);
  if (!target || target.stale) return false;
  for (const entry of owner.accounts) entry.active = entry === target;
  owner.active = name;
  writeDoc(file, result.doc);
  return true;
}

export function clearActive(email) {
  const key = String(email ?? "");
  if (!key) return false;
  const file = connectorVaultPath();
  const result = readDoc(file);
  if (!result.ok) return false;
  const owner = findOwner(result.doc, key);
  if (!owner || !owner.accounts.some((entry) => entry && entry.active)) return false;
  for (const entry of owner.accounts) entry.active = false;
  owner.active = null;
  writeDoc(file, result.doc);
  return true;
}

export function deleteAccount(email, slot = "default") {
  const key = String(email ?? "");
  const name = normalizeSlot(slot);
  if (!key || !name) return false;
  const file = connectorVaultPath();
  const result = readDoc(file);
  if (!result.ok) return false;
  const owner = findOwner(result.doc, key);
  if (!owner) return false;
  const index = owner.accounts.findIndex((entry) => entry && entry.slot === name);
  if (index < 0) return false;
  const wasActive = owner.accounts[index].active;
  owner.accounts.splice(index, 1);
  if (owner.active === name) owner.active = null;
  if (wasActive) for (const entry of owner.accounts) entry.active = false;
  writeDoc(file, result.doc);
  return true;
}

export function markActiveStale(email) {
  const key = String(email ?? "");
  if (!key) return false;
  const file = connectorVaultPath();
  const result = readDoc(file);
  if (!result.ok) return false;
  const owner = findOwner(result.doc, key);
  if (!owner) return false;
  let changed = false;
  for (const entry of owner.accounts) {
    if (entry && entry.active && !entry.stale) {
      entry.stale = true;
      entry.updatedAt = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) writeDoc(file, result.doc);
  return changed;
}

// Exposed for tests only.
export function _ownerRowKeys(email) {
  const key = String(email ?? "");
  const result = readDoc(connectorVaultPath());
  if (!result.ok) return [];
  const owner = findOwner(result.doc, key);
  return owner ? ownerRows(result.doc, key).map((row) => row.slot) : [];
}