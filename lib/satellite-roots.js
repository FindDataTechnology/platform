// ── Satellite roots (openspec: satellite-repo-dispatch, task 1.1) ───────────
//
// The drive pump discovers changes under the paas-tide repo's own
// openspec/changes only. Engine repos (fd-memory / fd-knowledge) carry their
// own openspec root, so their changes are invisible to the pump. This module
// is the side-channel whitelist that names those satellites:
//
//   - The maintenance-roots manifest (see TIDE_MAINTENANCE_ROOTS env or the
//     default name below) stays the single source
//     of maintenance scope and its format is NOT changed here. Any `satellite`
//     line that itself carries an `openspec/` dir is a candidate root.
//   - `DEFAULT_SATELLITE_WHITELIST` adds the explicit engine-repo names
//     resolved under the workspace root (~/finddata): fd-memory, fd-knowledge.
//   - Every candidate is validated by existence: missing / non-git / no
//     openspec roots are never returned in `roots`; they are named in
//     `skipped` so the pump can log them instead of crashing.
//
// Everything is pure: fs access is injected (`fs`) and the roots-file content
// can be passed verbatim (`rootsText`), so tests run on in-memory fixtures
// with no real disk. The default `fs` is node:fs only for production callers.

import {
  existsSync as nodeExistsSync,
  readFileSync as nodeReadFileSync,
  realpathSync as nodeRealpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/** Explicit satellite whitelist, resolved under `workspaceRoot` (~/finddata). */
export const DEFAULT_SATELLITE_WHITELIST = Object.freeze(["fd-memory", "fd-knowledge"]);

/** Closed type set of maintenance-roots.txt (see the file's own header). */
export const MAINTENANCE_ROOT_TYPES = Object.freeze(["root", "satellite", "snapshot", "vendor", "ignore"]);

/** Named skip reasons — the pump logs these verbatim, never guesses. */
export const SKIP_REASONS = Object.freeze({
  missing: "missing",
  notGit: "not-git",
  noOpenspec: "no-openspec",
  malformedLine: "malformed-line",
  rootsFileUnreadable: "roots-file-unreadable",
});

/**
 * Parse maintenance-roots.txt content without touching disk.
 *
 * Format: `<type> <path> [# reason]`; `#` starts a comment, blank lines are
 * ignored. Malformed lines (unknown type / missing path) never throw: they are
 * collected in `malformed` with line number and reason so callers can report
 * them by name. Extra tokens after the path are ignored (the real file has a
 * line where two entries ran together; the first path is still readable).
 *
 * @param {string} text
 * @returns {{ entries: Array<{type: string, path: string, line: number}>,
 *            malformed: Array<{line: number, raw: string, reason: string, type: string}> }}
 */
export function parseMaintenanceRoots(text) {
  const entries = [];
  const malformed = [];
  if (typeof text !== "string") return { entries, malformed };

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const withoutComment = raw.replace(/#.*$/, "").trim();
    if (!withoutComment) continue;

    const tokens = withoutComment.split(/\s+/);
    const type = tokens[0];
    const rawPath = tokens[1];

    if (!MAINTENANCE_ROOT_TYPES.includes(type)) {
      malformed.push({ line: i + 1, raw, reason: "unknown-type", type });
      continue;
    }
    if (!rawPath) {
      malformed.push({ line: i + 1, raw, reason: "missing-path", type });
      continue;
    }
    entries.push({ type, path: rawPath, line: i + 1 });
  }
  return { entries, malformed };
}

function expandRootPath(rawPath, { homeDir, workspaceRoot }) {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  let out;
  if (trimmed === "~") out = homeDir;
  else if (trimmed.startsWith("~/")) out = path.join(homeDir, trimmed.slice(2));
  else if (path.isAbsolute(trimmed)) out = trimmed;
  else out = path.join(workspaceRoot, trimmed);
  return path.resolve(out);
}

/**
 * Resolve the satellite roots that the pump may enumerate.
 *
 * Candidates come from:
 *   1. the explicit whitelist (`whitelist`, default DEFAULT_SATELLITE_WHITELIST)
 *      — short names resolve under `workspaceRoot`, absolute and `~/` paths
 *      are used as given;
 *   2. `satellite` entries in the maintenance-roots text (`rootsText`, or read
 *      from `rootsPath` through the injected `fs`).
 *
 * A candidate is listed in `roots` only if its path exists, has a `.git`
 * marker (dir or worktree file), and has an `openspec/` directory. Otherwise
 * it is recorded in `skipped` with a named reason (missing / not-git /
 * no-openspec). Unreadable/absent maintenance-roots input degrades to the
 * whitelist alone (`degraded: true` + a named skip row), never throws.
 *
 * @param {object} [options]
 * @param {string} [options.rootsText] maintenance-roots.txt content (pure).
 * @param {string} [options.rootsPath] path to read when rootsText is absent.
 * @param {string[]} [options.whitelist] repo names or paths.
 * @param {string} [options.workspaceRoot] default ~/finddata.
 * @param {string} [options.homeDir] default os.homedir().
 * @param {{existsSync?: Function, readFileSync?: Function, realpathSync?: Function}} [options.fs]
 * @returns {{ roots: Array<{name: string, path: string, source: string}>,
 *            skipped: Array<{name: string|null, path: string|null, reason: string, source: string, line?: number, detail?: string}>,
 *            degraded: boolean, note: string|null }}
 */
export function satelliteRoots(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const fs = opts.fs && typeof opts.fs === "object" ? opts.fs : {};
  const exists = typeof fs.existsSync === "function" ? fs.existsSync : nodeExistsSync;
  const readFile = typeof fs.readFileSync === "function" ? fs.readFileSync : nodeReadFileSync;
  const realpath = typeof fs.realpathSync === "function" ? fs.realpathSync : nodeRealpathSync;

  const homeDir = typeof opts.homeDir === "string" && opts.homeDir ? opts.homeDir : os.homedir();
  const workspaceRoot = typeof opts.workspaceRoot === "string" && opts.workspaceRoot
    ? opts.workspaceRoot
    : path.join(homeDir, "finddata");
  const whitelist = Array.isArray(opts.whitelist) ? opts.whitelist : DEFAULT_SATELLITE_WHITELIST;

  const roots = [];
  const skipped = [];
  const seen = new Set();
  let degraded = false;
  let note = null;
  let parsed = { entries: [], malformed: [] };

  if (typeof opts.rootsText === "string") {
    parsed = parseMaintenanceRoots(opts.rootsText);
  } else if (typeof opts.rootsPath === "string" && opts.rootsPath) {
    try {
      const text = readFile(opts.rootsPath, "utf8");
      parsed = parseMaintenanceRoots(typeof text === "string" ? text : String(text ?? ""));
    } catch (err) {
      degraded = true;
      note = `maintenance-roots 清单不可读（${opts.rootsPath}），降级为仅显式白名单`;
      skipped.push({
        name: null,
        path: opts.rootsPath,
        reason: SKIP_REASONS.rootsFileUnreadable,
        source: "roots-file",
        detail: err && err.message ? err.message : String(err),
      });
    }
  } else {
    degraded = true;
    note = "未提供 maintenance-roots 清单，降级为仅显式白名单";
    skipped.push({
      name: null,
      path: null,
      reason: SKIP_REASONS.rootsFileUnreadable,
      source: "roots-file",
      detail: "rootsText/rootsPath missing",
    });
  }

  for (const m of parsed.malformed) {
    skipped.push({
      name: null,
      path: null,
      reason: SKIP_REASONS.malformedLine,
      source: "maintenance-roots",
      line: m.line,
      detail: `${m.reason}: ${String(m.raw ?? "").trim()}`,
    });
  }

  const candidates = [];
  for (const entry of whitelist) {
    if (typeof entry !== "string") continue;
    const resolved = expandRootPath(entry, { homeDir, workspaceRoot });
    if (resolved) candidates.push({ path: resolved, source: "whitelist" });
  }
  for (const entry of parsed.entries) {
    if (entry.type !== "satellite") continue;
    const resolved = expandRootPath(entry.path, { homeDir, workspaceRoot });
    if (resolved) candidates.push({ path: resolved, source: "maintenance-roots", line: entry.line });
  }

  for (const candidate of candidates) {
    const repoPath = candidate.path;
    const name = path.basename(repoPath);

    // Dedup by realpath when it resolves (symlinked workspace roots), else by
    // the resolved candidate path. Whitelist entries come first, so a repo
    // named in both sources is reported once under its whitelist origin.
    let key = repoPath;
    try {
      key = realpath(repoPath);
    } catch {
      /* missing path: fall back to the candidate path as key */
    }
    if (seen.has(key)) continue;
    seen.add(key);

    const base = { name, path: repoPath, source: candidate.source };
    if (!exists(repoPath)) {
      skipped.push({ ...base, reason: SKIP_REASONS.missing });
      continue;
    }
    if (!exists(path.join(repoPath, ".git"))) {
      skipped.push({ ...base, reason: SKIP_REASONS.notGit });
      continue;
    }
    if (!exists(path.join(repoPath, "openspec"))) {
      skipped.push({ ...base, reason: SKIP_REASONS.noOpenspec });
      continue;
    }
    roots.push(base);
  }

  return { roots, skipped, degraded, note };
}
