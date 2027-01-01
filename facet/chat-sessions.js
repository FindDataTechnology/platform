// ── facet chat session store (tide-chat-session-continuity) ────────────────
//
// Session continuity used to be keyed by the WORKING DIRECTORY: the store was
// `<work>/.facet-chat-session.json`, so a session opened in a git worktree left
// a state file inside the tree, and `--resume last` only worked when the CLI
// was started from that exact directory (the ACP transcript itself is already
// cwd-scoped under `~/.claude/projects/<cwd>/`, which is claude's layout and
// not ours to move).
//
// The store now lives once per user under `~/.facet` (FACET_HOME redirects it,
// like every other user-level facet path) and is keyed by the NORMALIZED
// working directory:
//
//   { "version": 1,
//     "sessions": {
//       "/abs/real/workdir": { "sessionId": "…", "workdir": "/abs/real/workdir",
//                              "at": "2026-12-10T…", "migratedFrom": ".facet-chat-session.json"? }
//     } }
//
// A legacy per-cwd file is read ONCE, on first resolve for that workdir, and
// written through to the global store (lazy migration, idempotent). The old
// file is deliberately left in place: a user may have edited it, and deleting
// files in someone's worktree is not this module's call (design D4).
//
// The ACP adapter's agent-UUID manifest (`.facet-acp-sessions.json`, already
// gitignored) is a different store: it maps our context id to the UUID the
// agent issued on session/new. This module only answers "which session id
// belongs to which workdir".
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const CHAT_SESSIONS_VERSION = 1;
export const CHAT_SESSIONS_FILE = "chat-sessions.json";
export const LEGACY_SESSION_FILE = ".facet-chat-session.json";

/** The user root facet state lives under; FACET_HOME wins (same rule as the CLI). */
export function facetHome(env = process.env) {
  return env.FACET_HOME || homedir();
}

/** Absolute path of the one global chat-session store. */
export function chatSessionsStorePath(home = facetHome()) {
  return path.join(home, ".facet", CHAT_SESSIONS_FILE);
}

/** The per-cwd file this change replaced (read-only from here on). */
export function legacyChatSessionPath(work) {
  return path.join(String(work ?? ""), LEGACY_SESSION_FILE);
}

/**
 * Identity of a workdir: absolute + realpath (symlinks collapse) + the
 * platform's case rule (macOS/Windows file systems are case-insensitive by
 * default, so `…/Repo` and `…/repo` are one directory there). A path that does
 * not exist yet keeps its absolute form — the CLI mkdirs the workdir before
 * resolving, and a not-yet-created path has no symlink to resolve anyway.
 */
export function normalizeWorkdir(work, { realpath = realpathSync, platform = process.platform } = {}) {
  const abs = path.resolve(String(work ?? ""));
  let real = abs;
  try {
    real = realpath(abs);
  } catch {
    /* not created yet: the absolute form is the identity */
  }
  return platform === "darwin" || platform === "win32" ? real.toLowerCase() : real;
}

function emptyStore() {
  return { version: CHAT_SESSIONS_VERSION, sessions: {} };
}

/**
 * Accept both the current shape and a flat `{ <workdir>: { sessionId } }` map
 * (an older or hand-written store still resolves instead of silently reading
 * as empty). Anything unreadable is "no record", never a thrown error.
 */
function normalizeStoreDoc(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.sessions && typeof raw.sessions === "object" && !Array.isArray(raw.sessions)) {
    return { version: Number(raw.version) || CHAT_SESSIONS_VERSION, sessions: { ...raw.sessions } };
  }
  const sessions = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "version") continue;
    if (value && typeof value === "object" && typeof value.sessionId === "string" && value.sessionId) {
      sessions[key] = value;
    }
  }
  return Object.keys(sessions).length > 0 ? { version: CHAT_SESSIONS_VERSION, sessions } : null;
}

/** Read the store; a missing/corrupt file reads as empty, never throws. */
export function readChatSessionsStore(file = chatSessionsStorePath()) {
  try {
    return normalizeStoreDoc(JSON.parse(readFileSync(file, "utf8"))) ?? emptyStore();
  } catch {
    return emptyStore();
  }
}

/** Write via a temp file + rename so a crash never leaves half a JSON document. */
export function writeChatSessionsStore(store, file = chatSessionsStorePath()) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2));
    renameSync(tmp, file);
    return true;
  } catch {
    return false; // best-effort, same posture as the old cwd store
  }
}

/** The legacy cwd file's sessionId, or null when absent/unreadable/blank. */
export function readLegacyChatSessionId(work) {
  try {
    const id = JSON.parse(readFileSync(legacyChatSessionPath(work), "utf8")).sessionId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * Resolve one workdir's session id from the global store, migrating a legacy
 * cwd file on first sight. Returns `{ sessionId, migrated, key, file }` so a
 * caller (and a test) can tell "hit", "migrated just now" and "no record"
 * apart without re-reading the store.
 */
export function lookupChatSessionId(work, { home = facetHome(), storeFile = null } = {}) {
  const file = storeFile ?? chatSessionsStorePath(home);
  const key = normalizeWorkdir(work);
  const store = readChatSessionsStore(file);
  const hit = store.sessions[key]?.sessionId;
  if (typeof hit === "string" && hit) return { sessionId: hit, migrated: false, key, file };

  const legacy = readLegacyChatSessionId(work);
  if (legacy) {
    store.sessions[key] = {
      sessionId: legacy,
      workdir: path.resolve(String(work ?? "")),
      at: new Date().toISOString(),
      migratedFrom: LEGACY_SESSION_FILE,
    };
    writeChatSessionsStore(store, file);
    return { sessionId: legacy, migrated: true, key, file };
  }
  return { sessionId: null, migrated: false, key, file };
}

/**
 * `--resume` → session id. `last` (or `true`) reads the store for this
 * workdir; an explicit id is returned verbatim; absent/empty means "new
 * session" (the caller falls back to a fresh id).
 */
export function resolveChatSessionId(work, resume, opts = {}) {
  if (resume === "last" || resume === true) return lookupChatSessionId(work, opts).sessionId;
  if (typeof resume === "string" && resume) return resume;
  return null;
}

/** Record this workdir's current session id (read-modify-write, best-effort). */
export function persistChatSessionId(work, sessionId, { home = facetHome(), storeFile = null } = {}) {
  if (typeof sessionId !== "string" || !sessionId) return false;
  const file = storeFile ?? chatSessionsStorePath(home);
  const key = normalizeWorkdir(work);
  const store = readChatSessionsStore(file);
  store.sessions[key] = {
    ...(store.sessions[key] ?? {}),
    sessionId,
    workdir: path.resolve(String(work ?? "")),
    at: new Date().toISOString(),
  };
  return writeChatSessionsStore(store, file);
}
