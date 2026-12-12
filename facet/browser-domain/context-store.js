// Owner → provider-context mapping. The security spine: the login state of one
// owner must never leak into another owner's session, so the map is keyed by the
// identity `resolveUser` returned (never a request body) and lives only here.
//
// Steel's login state is a PortableContext we store ourselves (cookies/local/
// session storage/IndexedDB as JSON) — Steel persists nothing across our
// sessions, so isolation is enforced entirely by which context this store hands
// the provider.
//
// Backends (`design D3.1`):
//   · memory  — v1 / local default. A restart forces a re-login, the safe default
//               for a credential, so this is fine locally.
//   · <async> — a persistent, replica-shared backend (pg/redis, online). The
//               interface is identical: an object with async get/set/delete. Only
//               persistence moves; isolation (owner keying) is unchanged.
//
// Envelope encryption (`crypto`): a login cookie is a credential. With a `crypto`
// ({encrypt(obj)->str, decrypt(str)->obj}) supplied, the value is stored as
// ciphertext — a direct DB/Redis read yields gibberish; only the broker holding
// the key decrypts. memory keeps plaintext in-process (never leaves the process).
//
// The interface is ASYNC on purpose (get/set/has/delete all return promises) so a
// persistent backend drops in without the caller changing shape.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);

export function createContextStore({ backend = null, crypto = null } = {}) {
  const mem = new Map(); // memory backend store: key → (maybe-encrypted) value
  const keyOf = (owner, provider) => `${provider}\u0000${owner}`;

  // A persistent backend exposes async get/set/delete keyed by a string. Absent
  // backend = memory (the Map above).
  const persistent = backend && typeof backend.get === "function" ? backend : null;

  async function rawGet(k) {
    if (persistent) return persistent.get(k);
    return mem.has(k) ? mem.get(k) : null;
  }
  async function rawSet(k, v) {
    if (persistent) return persistent.set(k, v);
    mem.set(k, v);
  }
  async function rawDel(k) {
    if (persistent) return persistent.delete(k);
    mem.delete(k);
  }

  return {
    async get(owner, provider) {
      if (!owner) return null;
      let v = await rawGet(keyOf(owner, provider));
      if (v == null) return null;
      if (crypto) {
        try {
          v = crypto.decrypt(v);
        } catch {
          return null; // undecryptable (wrong key / tampered) = treat as absent, never a fake login
        }
      }
      return v;
    },
    async set(owner, provider, context) {
      if (!owner) throw new Error("CONTEXT_STORE_OWNER_REQUIRED");
      const k = keyOf(owner, provider);
      if (context == null) return rawDel(k);
      const v = crypto ? crypto.encrypt(context) : context;
      await rawSet(k, v);
    },
    async has(owner, provider) {
      if (!owner) return false;
      return (await rawGet(keyOf(owner, provider))) != null;
    },
    async delete(owner, provider) {
      if (!owner) return;
      await rawDel(keyOf(owner, provider));
    },
  };
}

/**
 * Envelope crypto over AES-256-GCM with a 32-byte key (hex/base64 in
 * CONTEXT_ENCRYPTION_KEY). Returns {encrypt, decrypt} or null when no key is
 * configured (then the store stays plaintext — fine for local memory, NEVER for
 * a persistent backend; the caller that wires pg/redis MUST supply a key).
 */
export function createEnvelopeCrypto(keyMaterial) {
  const raw = String(keyMaterial || "").trim();
  if (!raw) return null;
  const key = normalizeKey(raw);
  return {
    encrypt(obj) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const pt = Buffer.from(JSON.stringify(obj), "utf8");
      const ct = Buffer.concat([c.update(pt), c.final()]);
      const tag = c.getAuthTag();
      return "v1." + Buffer.concat([iv, tag, ct]).toString("base64");
    },
    decrypt(str) {
      const s = String(str);
      if (!s.startsWith("v1.")) throw new Error("not an envelope value");
      const buf = Buffer.from(s.slice(3), "base64");
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const ct = buf.subarray(28);
      const d = createDecipheriv("aes-256-gcm", key, iv);
      d.setAuthTag(tag);
      const pt = Buffer.concat([d.update(ct), d.final()]);
      return JSON.parse(pt.toString("utf8"));
    },
  };
}

function normalizeKey(raw) {
  // 64 hex chars → 32 bytes; 44-char base64 → 32 bytes; else hash to 32.
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  const b = Buffer.from(raw, "base64");
  if (b.length === 32) return b;
  return createHash("sha256").update(raw).digest();
}

/**
 * Persistent backend on a SQLite file (the DB the repo already ships; no new
 * dependency). Survives restarts and, on a shared/replica-mounted volume, is
 * shared across replicas. Pass as `createContextStore({ backend })`.
 *
 *   createSqliteContextBackend({ file: "/data/browser-contexts.db" })
 *
 * NOTE: still supply `crypto` for online — a SQLite file on disk must not hold
 * plaintext login cookies (a login cookie is a credential).
 */
export function createSqliteContextBackend({ file }) {
  if (!file) throw new Error("SQLITE_CONTEXT_BACKEND_FILE_REQUIRED");
  const mod = nodeRequire("better-sqlite3"); // node-only module; backend is a node host concern
  const db = new mod(file);
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE IF NOT EXISTS browser_context (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at INTEGER NOT NULL)");
  const getStmt = db.prepare("SELECT v FROM browser_context WHERE k = ?");
  const upsert = db.prepare("INSERT INTO browser_context (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at");
  const del = db.prepare("DELETE FROM browser_context WHERE k = ?");
  return {
    async get(k) {
      const row = getStmt.get(k);
      if (!row) return null;
      try { return JSON.parse(row.v); } catch { return null; }
    },
    async set(k, v) {
      upsert.run(k, JSON.stringify(v), Date.now());
    },
    async delete(k) {
      del.run(k);
    },
  };
}
