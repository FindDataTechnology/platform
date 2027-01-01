// Shared file-persistence helpers — the single home for the atomic-write and
// read-fallback patterns that were previously hand-rolled per store.
//
// Writers: temp file + rename with a UNIQUE temp name (pid + uuid fragment), so
// two concurrent saves on the same target can never collide on the temp path
// (the bug class cron.js had). The file is fsynced before rename; the directory
// gets a best-effort fsync after. New code should prefer the async variants;
// the Sync variants exist for call graphs that are synchronously written (e.g.
// dsh-profile.js).
//
// Readers: readJsonOr never throws — missing file returns the fallback
// silently; an unreadable or unparsable file logs a warning naming the path
// (prefixed with `label`) and returns the fallback.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// ── Shared id/timestamp helpers (single home; db.js keeps its internal copy) ──

export function nowIso() {
  return new Date().toISOString();
}

export function newId() {
  return randomUUID();
}

// Truncate a session/chat title to one line with an ellipsis. Shared by
// chat-history.js and migrate.js (was duplicated).
export function truncateTitle(s, max = 60) {
  const t = (s || "").trim().replace(/[\r\n]+/g, " ");
  if (!t) return "";
  return t.length > max ? t.slice(0, max) + "…" : t;
}

// Normalize an OpenAI-compatible base URL: bare host:port gets /v1 appended
// and trailing slashes are stripped. Was duplicated in llm-providers.js and
// dsh-profile.js; lives here so neither imports the other.
export function normalizeBaseUrl(url) {
  try {
    const u = new URL(url);
    if (!u.pathname || u.pathname === "/") u.pathname = "/v1";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return url;
  }
}

// ── Atomic writes ────────────────────────────────────────────────────────────

function tempPathFor(file) {
  return `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
}

// Write `text` to `file` atomically. Shared core for every variant: mkdir -p,
// write to a unique temp sibling, fsync, chmod to `mode`, rename over the
// target, best-effort directory fsync. `mode` defaults to 0600 — every caller
// here writes app-internal state (credential-bearing patches, settings,
// snapshots) consumed by the same user; a caller needing group/other bits
// passes `{ mode: 0o644 }` explicitly. Rename carries the temp's mode, so a
// rewritten pre-existing file (e.g. a legacy 0644 patch) is tightened.
function writeViaTemp(file, text, writeImpl, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempPathFor(file);
  writeImpl(tmp, text, "utf8");
  if (mode != null) {
    try { fs.chmodSync(tmp, mode); } catch { /* best-effort on exotic FS */ }
  }
  fs.renameSync(tmp, file);
  try {
    const dirFd = fs.opendirSync(path.dirname(file));
    try { dirFd.sync(); } finally { dirFd.close(); }
  } catch {
    // Directory fsync is best-effort (some filesystems reject it).
  }
}

export function atomicWriteTextSync(file, text, opts) {
  writeViaTemp(file, text, fs.writeFileSync, opts?.mode);
}

/**
 * Write only when the bytes differ (openspec: copilot-wake-latency 4.1).
 * A wake that re-renders an unchanged profile paid a write + its downstream
 * rebuild for nothing; comparing first makes "unchanged wakes are cheap" a
 * property of the write path itself, with no invalidation table to keep in
 * sync (the rendered bytes ARE the key).
 *
 * Returns true when a write happened, false when the file already matched.
 */
export function atomicWriteTextIfChanged(file, text, opts) {
  const mode = opts?.mode ?? 0o600;
  try {
    if (fs.readFileSync(file, "utf8") === text) {
      // Content is current, but a legacy 0644 artifact must still be tightened:
      // these files carry credential-bearing patches, and "unchanged bytes"
      // never excuses looser permissions (the mode test pins this).
      try {
        if ((fs.statSync(file).mode & 0o777) !== mode) fs.chmodSync(file, mode);
      } catch {
        /* mode is best-effort on exotic filesystems */
      }
      return false;
    }
  } catch {
    /* missing/unreadable — fall through to the write */
  }
  atomicWriteTextSync(file, text, { ...opts, mode });
  return true;
}

export function atomicWriteJsonSync(file, value, opts) {
  atomicWriteTextSync(file, JSON.stringify(value, null, 2), opts);
}

export async function atomicWriteText(file, text, opts = {}) {
  const tmp = tempPathFor(file);
  let fh;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fh = await fs.promises.open(tmp, "w");
    await fh.writeFile(text, "utf8");
    await fh.sync();
    if (opts.mode != null) {
      try { await fh.chmod(opts.mode); } catch { /* best-effort on exotic FS */ }
    }
    await fh.close();
    fh = null;
    await fs.promises.rename(tmp, file);
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    await fs.promises.unlink(tmp).catch(() => {});
    // ENOENT at ANY point means the directory went away under us: a store
    // teardown or reset raced this queued flush. That is a LOST FLUSH, not an
    // error — warn and drop. Two wrong answers were tried here first:
    //   • letting it reject escaped as an unhandledRejection, which node's
    //     runner reports as a file-level 'test failed' while every case in the
    //     file passed (test-queue-supersede, 1 in 3 runs, 2026-11-10);
    //   • retrying with the directory recreated RESURRECTED a directory its
    //     owner had just deleted, so the owner's recursive rm then failed with
    //     ENOTEMPTY (same file, 1 in 8 runs) — a worse bug than the one fixed.
    // Rebuilding a deleted data directory is never this writer's call.
    if (err?.code !== "ENOENT") throw err;
    console.warn(`[persistence] ${file} flush lost (dir vanished mid-write): ${err.message}`);
    return;
  }
  try {
    const dir = await fs.promises.opendir(path.dirname(file));
    try { dir.sync(); } finally { await dir.close(); }
  } catch {
    // Directory fsync is best-effort (some filesystems reject it).
  }
}

export async function atomicWriteJson(file, value) {
  await atomicWriteText(file, JSON.stringify(value, null, 2));
}

// ── Read fallback ────────────────────────────────────────────────────────────

export function readJsonOr(file, fallback, { label = "store" } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") console.warn(`[${label}] ${file} unreadable: ${err.message}`);
    return fallback;
  }
  try {
    const doc = JSON.parse(raw);
    return doc && typeof doc === "object" ? doc : fallback;
  } catch (err) {
    console.warn(`[${label}] ${file} unparsable, using fallback: ${err.message}`);
    return fallback;
  }
}

// ── Serialized mutation ──────────────────────────────────────────────────────

// Error thrown by tryMutate when another mutation is in flight. Carries code
// "busy" so HTTP layers can map it to 409 (llm-model-management contract).
export class BusyError extends Error {
  constructor() {
    super("another edit in progress");
    this.code = "busy";
  }
}

// Promise-chain serializer: mutate() queues (no lost update), tryMutate()
// rejects immediately with BusyError on contention. The same pattern the
// MCP patch writes already used (single-flight chain), now shared.
export function createWriteChain() {
  let chain = Promise.resolve();
  let pending = false;
  return {
    async mutate(fn) {
      const run = chain.then(fn, fn);
      chain = run.then(() => {}, () => {});
      return run;
    },
    /**
     * Resolves once every mutation queued SO FAR has settled. Deliberately does
     * NOT queue one: a caller that awaits this sees whether the producer itself
     * persisted, instead of being able to paper over a missing write with its
     * own. (Task-engine's whenTasksPersisted uses it so a reload test needs no
     * sleep and still goes red if the save was never issued.)
     */
    whenDrained() {
      return chain;
    },
    async tryMutate(fn) {
      if (pending) throw new BusyError();
      pending = true;
      try {
        return await this.mutate(fn);
      } finally {
        pending = false;
      }
    },
  };
}
