// ── Applied ledger (openspec: harness-library-modules D1/D2) ────────────────
//
// What we wrote into WHICH bytes of WHICH file — not which pack is installed.
// installed.json answers "which version should update fetch"; it cannot answer
// "which bytes in this file are mine to remove". Retraction needs the second
// question, so both writers (facet modules and 永忆 memory blocks) register
// here and retract only what the ledger can prove they wrote.
//
// Design constraints that are load-bearing, not stylistic:
//   · single writer + atomic rename — a half-written ledger is worse than none,
//     because retraction would then delete by an incomplete map;
//   · a last-good copy, and after a corrupt read we recover from it rather than
//     starting from empty — an empty ledger makes "not mine" look like "mine";
//   · content hash at write time, so a hand-edited block is reported instead of
//     silently overwritten or silently deleted.

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const LEDGER_KINDS = Object.freeze(["skills", "instructions", "commands", "rules", "subagents"]);

/** `~/.facet/applied.json`; tests and the CLI point FACET_APPLIED_PATH elsewhere. */
export function appliedPath() {
  return process.env.FACET_APPLIED_PATH || path.join(process.env.HOME || homedir(), ".facet", "applied.json");
}

/** sha256 of a Buffer/string. For a directory tree use hashTree(). */
export function hashOf(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Aggregate digest of a skill directory: sorted relative path + bytes per file. */
export function hashTree(dir) {
  const h = createHash("sha256");
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = path.join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const st = statSync(childAbs);
      if (st.isDirectory()) walk(childAbs, childRel);
      else {
        h.update(childRel);
        h.update("\0");
        h.update(readFileSync(childAbs));
        h.update("\0");
      }
    }
  };
  walk(dir, "");
  return h.digest("hex");
}

// A record's identity is (harness, kind, path) — the same pack may install the
// same kind into two harnesses, and one harness may hold two packs' blocks in
// one file (distinct markers), so marker joins the key.
const recordKey = (r) => `${r.harness}\u0000${r.kind}\u0000${r.path}\u0000${r.marker ?? ""}`;

function ledgerPaths() {
  const file = appliedPath();
  return { file, lastgood: `${file}.lastgood`, lock: `${file}.lock` };
}

// Sync sleep without a dependency. The lock is held for a few milliseconds at
// a time; busy-waiting here is bounded and simpler than a promise-ified API.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(fn) {
  const { lock } = ledgerPaths();
  mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      if (Date.now() > deadline) throw new Error(`applied ledger is locked by another writer (${lock})`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Read the ledger, falling back to last-good. Returns {records, recovered}. */
export function readLedger() {
  const { file, lastgood } = ledgerPaths();
  const parse = (p) => {
    const doc = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(doc?.records) ? doc.records : null;
  };
  try {
    const records = parse(file);
    if (records) return { records, recovered: false };
  } catch (err) {
    if (err?.code === "ENOENT") {
      // No ledger yet: that is empty, not corrupt. last-good may still exist
      // from a copy taken before a failed write.
    } else {
      try {
        const records = parse(lastgood);
        if (records) return { records, recovered: true };
      } catch {
        /* fall through: both unreadable */
      }
    }
  }
  try {
    const records = parse(lastgood);
    if (records) return { records, recovered: true };
  } catch {
    /* nothing to recover */
  }
  return { records: [], recovered: false };
}

function writeLedger(records) {
  const { file, lastgood } = ledgerPaths();
  mkdirSync(path.dirname(file), { recursive: true });
  // Copy last-good only from a file that parses — copying a corrupt ledger
  // forward would destroy the one copy that can still recover.
  if (existsSync(file)) {
    try {
      JSON.parse(readFileSync(file, "utf8"));
      copyFileSync(file, lastgood);
    } catch {
      /* keep the older last-good intact */
    }
  }
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ records }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* best effort on filesystems without POSIX modes */
  }
}

/** Records matching every supplied filter (harness/kind/packId). */
export function list(filters = {}) {
  const { records } = readLedger();
  return records.filter((r) =>
    Object.entries(filters).every(([k, v]) => v == null || r[k] === v));
}

/** Upsert one record. Same (harness, kind, path, marker) replaces in place. */
export function record(entry) {
  for (const key of ["harness", "kind", "path", "hash", "packId", "version"]) {
    if (entry?.[key] == null || entry[key] === "") throw new Error(`applied record needs '${key}'`);
  }
  if (!LEDGER_KINDS.includes(entry.kind)) {
    throw new Error(`unknown applied kind '${entry.kind}' (expected ${LEDGER_KINDS.join("|")})`);
  }
  if (entry.kind !== "skills" && !entry.marker) {
    throw new Error(`applied record of kind '${entry.kind}' needs a block marker`);
  }
  return withLock(() => {
    const { records } = readLedger();
    const key = recordKey(entry);
    const next = records.filter((r) => recordKey(r) !== key);
    next.push({ ...entry });
    writeLedger(next);
    return entry;
  });
}

/** Remove a record by key (or by a full record). Returns how many were dropped. */
export function drop(entryOrKey) {
  const key = typeof entryOrKey === "string" ? entryOrKey : recordKey(entryOrKey);
  return withLock(() => {
    const { records } = readLedger();
    const next = records.filter((r) => recordKey(r) !== key);
    if (next.length === records.length) return 0;
    writeLedger(next);
    return records.length - next.length;
  });
}

export const retractOutcome = Object.freeze({
  REMOVED: "removed",
  MODIFIED: "modified", // bytes changed since we wrote → needs explicit confirmation
  MISSING: "missing", // the file/dir is already gone; nothing to remove
  NO_RECORD: "no-record", // not in the ledger → never delete
});

/**
 * Retract one ledger entry. Only removes bytes the ledger proves we wrote and
 * that are still byte-identical; anything else is reported, never touched.
 *
 * `skills` removes the skill directory; block kinds remove the text between
 * `marker` (from `begin` to `end`, inclusive) in `path`.
 */
export function retract(entry, { confirmModified = false } = {}) {
  if (!entry?.kind || !LEDGER_KINDS.includes(entry.kind)) {
    return { outcome: retractOutcome.NO_RECORD, reason: `unknown kind '${entry?.kind}'` };
  }
  const inLedger = list().some((r) => recordKey(r) === recordKey(entry));
  if (!inLedger) {
    return { outcome: retractOutcome.NO_RECORD, reason: "no ledger record — the bytes are not ours to delete" };
  }
  if (!existsSync(entry.path)) {
    drop(entry);
    return { outcome: retractOutcome.MISSING, reason: `${entry.path} is already gone` };
  }

  if (entry.kind === "skills") {
    const current = hashTree(entry.path);
    if (current !== entry.hash && !confirmModified) {
      return { outcome: retractOutcome.MODIFIED, reason: `${entry.path} changed since install (dir hash differs)` };
    }
    rmSync(entry.path, { recursive: true, force: true });
    drop(entry);
    return { outcome: retractOutcome.REMOVED };
  }

  const text = readFileSync(entry.path, "utf8");
  const begin = `<!-- ${entry.marker}:begin -->`;
  const end = `<!-- ${entry.marker}:end -->`;
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start === -1 || stop === -1 || stop < start) {
    return { outcome: retractOutcome.MISSING, reason: `block '${entry.marker}' not found in ${entry.path}` };
  }
  const blockEnd = stop + end.length;
  const block = text.slice(start, blockEnd);
  if (hashOf(block) !== entry.hash && !confirmModified) {
    return { outcome: retractOutcome.MODIFIED, reason: `block '${entry.marker}' in ${entry.path} was edited since install` };
  }
  // Remove the block plus one adjacent newline we inserted after it, nothing else.
  let next = text.slice(0, start) + text.slice(blockEnd);
  if (next[start] === "\n") next = next.slice(0, start) + next.slice(start + 1);
  if (next.trim() === "") {
    // The file existed only to hold our block (commands/rules/subagents are one
    // file per entry). Leaving an empty file behind would make an uninstall look
    // like it half-worked.
    rmSync(entry.path, { force: true });
  } else {
    writeFileSync(entry.path, next, "utf8");
  }
  drop(entry);
  return { outcome: retractOutcome.REMOVED };
}

export { recordKey };

/**
 * Best-effort first-run backfill from the legacy `installed.json` (design D1,
 * task 8.2). That file records which pack/version a target has, never which
 * bytes — so nothing about blocks (instructions/commands/rules/subagents) can
 * be reconstructed and none is invented. What CAN be recovered is a skill
 * directory that still exists alongside a recorded install: its hash is
 * recomputed from the bytes on disk and marked `origin: backfilled` so retract
 * still demands a content match before deleting.
 *
 * Returns { backfilled, unknown } — `unknown` lists every install whose bytes
 * cannot be located, so the caller reports provenance honestly instead of
 * implying the whole ledger was recovered.
 */
export function backfillFromInstalled({ home = process.env.HOME || homedir(), dryRun = false } = {}) {
  const installedPath = path.join(home, ".facet", "installed.json");
  // Only claude-code's user-level skills dir has a path convention this ledger
  // can resolve; other targets and project scope are not guessed.
  const SKILLS_BY_TARGET = { "claude-code": ".claude" };
  let doc;
  try {
    doc = JSON.parse(readFileSync(installedPath, "utf8"));
  } catch {
    return { backfilled: [], unknown: [], note: "installed.json unreadable" };
  }
  const backfilled = [];
  const unknown = [];
  for (const inst of doc?.installs ?? []) {
    const dir = inst.target && SKILLS_BY_TARGET[inst.target] && !inst.project
      ? path.join(home, SKILLS_BY_TARGET[inst.target], "skills")
      : null;
    let hit = null;
    if (dir && existsSync(dir)) {
      // statSync throws on a dangling symlink, which a skills dir routinely
      // holds (compat links into ~/.agents/skills). Skip what cannot be read.
      const candidates = readdirSync(dir).map((n) => path.join(dir, n))
        .filter((p) => { try { return statSync(p).isDirectory(); } catch { return false; } });
      if (candidates.length === 1) hit = candidates[0];
      else {
        // More than one skill present: `installed.json` does not say which are
        // this pack's. Do not pick one — "one of these" is not provenance.
        hit = null;
      }
    }
    if (hit) {
      const entry = { harness: inst.target, kind: "skills", path: hit, hash: hashTree(hit), packId: inst.packId, version: inst.version, origin: "backfilled" };
      if (!dryRun) record({ ...entry, marker: undefined });
      backfilled.push({ ...entry, path: hit.replace(home, "~") });
    } else {
      unknown.push({ packId: inst.packId, target: inst.target, reason: dir && existsSync(dir) ? "skills dir has more than one entry; ownership not ascertainable" : "no attributable bytes on disk" });
    }
  }
  return { backfilled, unknown };
}
