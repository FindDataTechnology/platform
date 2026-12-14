// ── Cell shard placement (openspec: park-platform-cells-across-nodes 1.1/4.2) ─
//
// Which executor node a user's cell lives on. Two things live here and nothing
// else: the pure placement function, and the persistent per-cell override that
// pins a user to a shard while a migration is in flight.
//
// WHY THE FUNCTION IS `userIdFor` MOD N AND NOT A NEW HASH: the cell's own data
// directory is named `userIdFor(email)` (spawner.js:27). Sharding picks *which
// data root* that directory sits under, so the shard and the directory name must
// come from the same hash — derive one from the other and moving a shard
// boundary silently moves every user's directory. Keeping them the same
// function makes that impossible.
//
// WHY THE OVERRIDE MUST BE ON DISK: `shardFor` is a pure function of the email,
// so changing `SHARD_COUNT` moves every user at once. The override is what
// holds unmigrated users where their data actually is; if it lived only in
// memory, a router restart would silently point users at the wrong directory.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Stable shard for an email, in [0, count). Throws on a non-positive count. */
export function shardFor(email, count) {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`shardFor: count must be a positive integer, got ${count}`);
  }
  // Same hash as userIdFor; BigInt because the digest is 64 bits and a JS
  // number would round the top 11 before taking the modulus.
  const hex = createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex").slice(0, 16);
  return Number(BigInt("0x" + hex) % BigInt(count));
}

const normalize = (email) => String(email).trim().toLowerCase();

/**
 * Persistent per-cell shard override, keyed by normalized email.
 *
 * Shape on disk: `{ "<email>": <shard> }`. Atomic replace (tmp + rename) so a
 * crash mid-write cannot leave a truncated map — a half-written override file
 * would move users, which is the failure this whole module exists to prevent.
 */
export function createShardOverrides({ file }) {
  if (!file) throw new Error("createShardOverrides: file is required");
  const read = () => {
    try {
      const doc = JSON.parse(readFileSync(file, "utf8"));
      return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
    } catch {
      // Missing or corrupt: an empty override map routes everyone by hash,
      // which is the documented steady state. A corrupt file must not wedge
      // the router; the next set() rewrites it wholesale.
      return {};
    }
  };
  const write = (map) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    all: () => read(),
    get(email) {
      const v = read()[normalize(email)];
      return Number.isInteger(v) ? v : null;
    },
    set(email, shard) {
      if (!Number.isInteger(shard) || shard < 0) {
        throw new RangeError(`override shard must be a non-negative integer, got ${shard}`);
      }
      const map = read();
      map[normalize(email)] = shard;
      write(map);
      return shard;
    },
    remove(email) {
      const map = read();
      const had = Object.hasOwn(map, normalize(email));
      delete map[normalize(email)];
      if (had) write(map);
      return had;
    },
  };
}

/**
 * Resolve the shard a request should go to, override first.
 *
 * Returns `{ shard }` on success, or `{ error, shard, detail }` when the
 * override names a shard that does not exist. The caller MUST turn the error
 * into a 503 — never fall back to the default shard, because that would serve
 * a different user's data directory under this user's identity.
 *
 * `healthy` (optional `(shard) => boolean`) lets the caller exclude a shard
 * whose executor is down; an unhealthy *resolved* shard is likewise a 503, not
 * a reroute (D4: a dead node must not become an empty cell).
 */
export function resolveShard(email, { count, overrides = null, healthy = null }) {
  const pinned = overrides ? overrides.get(email) : null;
  if (pinned !== null) {
    if (pinned >= count) {
      return {
        error: "shard_missing",
        shard: pinned,
        viaOverride: true,
        detail: `override pins ${normalize(email)} to shard ${pinned}, but only ${count} shard(s) exist`,
      };
    }
    if (healthy && !healthy(pinned)) {
      return { error: "shard_unhealthy", shard: pinned, viaOverride: true };
    }
    return { shard: pinned, viaOverride: true };
  }
  const shard = shardFor(email, count);
  if (healthy && !healthy(shard)) {
    return { error: "shard_unhealthy", shard, viaOverride: false };
  }
  return { shard, viaOverride: false };
}

/**
 * Per-cell "migrating" flags (openspec: park-platform-cells-across-nodes 3.1).
 *
 * While a cell's directory is being copied between shards it must serve no
 * requests: a half-moved SQLite DB answers with corruption. The router consults
 * this before routing and answers 503 + Retry-After. Same on-disk discipline as
 * the override map — a router restart mid-migration MUST NOT forget the flag and
 * start serving a directory that is being rsynced.
 *
 * Shape on disk: `{ "<normalized-email>": true }`. Read on every call (like the
 * override map) so an operator process can set/clear it without a restart.
 */
export function createMigrationFlags({ file }) {
  if (!file) throw new Error("createMigrationFlags: file is required");
  const read = () => {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      // A missing file means no migration has ever been recorded. Anything
      // else (EACCES, EIO, ...) is UNKNOWN: the caller must fail closed.
      if (e.code === "ENOENT") return {};
      throw e;
    }
    const doc = JSON.parse(text); // corrupt JSON throws — never read as "nobody migrating"
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      throw new Error(`migrating flags malformed: ${file}`);
    }
    return doc;
  };
  const write = (map) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    all: () => read(),
    // Fail closed: if the flag file cannot be read we cannot prove this cell is
    // NOT being moved, so refuse it. A corrupt file must never open the door to
    // a directory that may be mid-rsync.
    isMigrating: (email) => {
      try {
        return read()[normalize(email)] === true;
      } catch (e) {
        console.warn(
          `[gateway] migrating flags unreadable (${e?.message || e}); failing closed — refusing all cell routing`,
        );
        return true;
      }
    },
    set(email) {
      // Read-modify-write: read() throws on a corrupt/unreadable file rather
      // than returning {}, so an unknown-key map is never clobbered.
      const map = read();
      map[normalize(email)] = true;
      write(map);
    },
    clear(email) {
      const map = read();
      const had = Object.hasOwn(map, normalize(email));
      delete map[normalize(email)];
      if (had) write(map);
      return had;
    },
  };
}
