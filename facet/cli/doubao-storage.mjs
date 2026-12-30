// Doubao CLI local account storage hygiene.
//
// doubao CLI keeps per-ACP-session bookkeeping (session id, model choices,
// conversation mapping) in `db_storage.json` under the account login dir.
// That store has a hard ~4 MiB cap: once full, every ACP `session/new` fails
// with `"invalid argument"` / MCP readiness timeout, which looks like a
// transient ACP error but is actually a stuck local storage file.
//
// The sprint pump creates hundreds of short-lived sessions, so stale
// acp:session / acp:choices / acp:conversation entries pile up and hit the cap.
// This module prunes entries that are no longer referenced by any live sprint
// worktree (`.facet-acp-sessions.json`), after taking a backup, before the cap
// is reached. It only touches keys under `values` (or top-level for older
// layout) and preserves the rest of the store byte-for-byte semantically.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DOUBAO_STORAGE_CAP_BYTES = 4 * 1024 * 1024;
export const DEFAULT_DOUBAO_STORAGE_PRUNE_MIN_BYTES = 3 * 1024 * 1024;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function doubaoLoginRoots(env = process.env) {
  const explicit = env.FACET_DOUBAO_CLI_LOGIN_DIR || env.DOUBAO_CLI_LOGIN_DIR;
  if (explicit) return String(explicit).split(path.delimiter).filter(Boolean).map((p) => path.resolve(p));
  const home = os.homedir();
  const candidates = [
    path.join(home, "Library", "Application Support", "doubao_cli", "doubao-cli-pc-login"),
    path.join(home, ".local", "share", "doubao_cli", "doubao-cli-pc-login"),
    path.join(home, ".config", "doubao_cli", "doubao-cli-pc-login"),
  ];
  return candidates.filter((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
}

function addSessionFile(ids, file) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  if (!parsed || typeof parsed !== "object") return;
  for (const value of Object.values(parsed)) {
    if (typeof value === "string" && UUID_RE.test(value.trim())) ids.add(value.trim().toLowerCase());
  }
}

// All ACP session UUIDs still reachable from live sprint worktrees.
export function collectActiveAcpSessionIds({ sprintRoot = null, env = process.env } = {}) {
  const root = sprintRoot
    ? path.resolve(sprintRoot)
    : (env.FACET_SPRINT_DIR ? path.resolve(env.FACET_SPRINT_DIR) : path.join(os.homedir(), ".facet", "sprint"));
  const ids = new Set();
  let sprintDirs = [];
  try {
    sprintDirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name, "workbenches"));
  } catch { return ids; }
  for (const wbRoot of sprintDirs) {
    let workbenches = [];
    try {
      workbenches = fs.readdirSync(wbRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch { continue; }
    for (const wb of workbenches) addSessionFile(ids, path.join(wbRoot, wb.name, ".facet-acp-sessions.json"));
  }
  return ids;
}

/**
 * Prune stale Doubao ACP session bookkeeping when the local store is close to
 * its 4 MiB cap.
 *
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string|null} [options.sprintRoot] directory holding sprint records and worktree roots
 * @param {Iterable<string>|null} [options.keepSessionIds] extra session UUIDs to keep
 * @param {number|null} [options.minBytes] size threshold; defaults to 3 MiB or env override
 * @param {boolean} [options.dryRun]
 */
export function pruneDoubaoAcpLocalStorage(options = {}) {
  const env = options.env ?? process.env;
  if (String(env.FACET_DOUBAO_STORAGE_PRUNE ?? "").toLowerCase() === "false" || String(env.FACET_DOUBAO_STORAGE_PRUNE ?? "") === "0") {
    return { ok: true, skipped: "disabled", files: [], pruned: 0, removedKeys: 0, savedBytes: 0 };
  }
  const threshold = options.minBytes ?? Math.max(0, Number(env.FACET_DOUBAO_STORAGE_PRUNE_MIN_BYTES || DEFAULT_DOUBAO_STORAGE_PRUNE_MIN_BYTES) || DEFAULT_DOUBAO_STORAGE_PRUNE_MIN_BYTES);
  const keep = new Set();
  for (const id of options.keepSessionIds ?? []) {
    if (typeof id === "string" && id.trim()) keep.add(id.trim().toLowerCase());
  }
  for (const id of collectActiveAcpSessionIds({ sprintRoot: options.sprintRoot ?? null, env })) keep.add(id);

  const files = [];
  for (const loginRoot of doubaoLoginRoots(env)) {
    let accounts = [];
    try {
      accounts = fs.readdirSync(loginRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(loginRoot, entry.name));
    } catch { continue; }
    for (const accountDir of accounts) {
      const file = path.join(accountDir, "db_storage.json");
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.size < threshold) {
        files.push({ file, skipped: "below_threshold", size: stat.size, threshold });
        continue;
      }
      let raw;
      try { raw = fs.readFileSync(file, "utf8"); } catch { continue; }
      let doc;
      try { doc = JSON.parse(raw); } catch (err) {
        files.push({ file, skipped: "invalid_json", size: stat.size, error: String(err?.message ?? err) });
        continue;
      }
      if (!doc || typeof doc !== "object") {
        files.push({ file, skipped: "unexpected_root", size: stat.size });
        continue;
      }
      const container = doc.values && typeof doc.values === "object" ? doc.values : doc;
      const keys = Object.keys(container);
      const keepConversations = new Set();
      for (const key of keys) {
        if (!key.startsWith("acp:session:")) continue;
        const uuid = key.slice("acp:session:".length).toLowerCase();
        if (!keep.has(uuid)) continue;
        try {
          const value = container[key];
          const parsed = typeof value === "string" ? JSON.parse(value) : value;
          if (parsed?.conversationId) keepConversations.add(String(parsed.conversationId));
        } catch { /* keep session even if value is malformed */ }
      }
      let removedKeys = 0;
      for (const key of keys) {
        let drop = false;
        if (key.startsWith("acp:session:")) {
          drop = !keep.has(key.slice("acp:session:".length).toLowerCase());
        } else if (key.startsWith("acp:choices:")) {
          drop = !keep.has(key.slice("acp:choices:".length).toLowerCase());
        } else if (key.startsWith("acp:conversation:")) {
          drop = !keepConversations.has(key.slice("acp:conversation:".length));
        } else if (key.startsWith("acp:failed:") || key.startsWith("acp:failed-conversation:")) {
          drop = true;
        }
        if (drop) {
          delete container[key];
          removedKeys += 1;
        }
      }
      if (!removedKeys) {
        files.push({ file, skipped: "nothing_to_prune", size: stat.size, keptSessions: keep.size, keptConversations: keepConversations.size });
        continue;
      }
      const nextRaw = JSON.stringify(doc);
      const nextSize = Buffer.byteLength(nextRaw);
      if (!options.dryRun) {
        try { fs.writeFileSync(`${file}.prune-bak`, raw, "utf8"); } catch { /* backup is best-effort */ }
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, nextRaw, "utf8");
        try { fs.chmodSync(tmp, stat.mode); } catch { /* preserve mode best-effort */ }
        fs.renameSync(tmp, file);
      }
      files.push({
        file,
        before: stat.size,
        after: nextSize,
        removedKeys,
        keptSessions: keep.size,
        keptConversations: keepConversations.size,
        dryRun: Boolean(options.dryRun),
      });
    }
  }
  const prunedFiles = files.filter((entry) => typeof entry.removedKeys === "number");
  const savedBytes = prunedFiles.reduce((sum, entry) => sum + Math.max(0, (entry.before ?? 0) - (entry.after ?? 0)), 0);
  return {
    ok: true,
    files,
    pruned: prunedFiles.length,
    removedKeys: prunedFiles.reduce((sum, entry) => sum + entry.removedKeys, 0),
    savedBytes,
    keepSessions: keep.size,
  };
}