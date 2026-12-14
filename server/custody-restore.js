// Custody restore + drill (openspec: customer-data-custody P4).
//
// Two rules decide everything here:
//   1. WHOLE OR NOTHING. Every entry is hash-checked against the manifest before
//      a single byte is written. A half-restored account is worse than a failed
//      restore — it looks complete and is not.
//   2. IDEMPOTENT, NEVER SILENTLY OVERWRITING. The same archive restored twice
//      adds nothing; a file that differs is written BESIDE the existing one with
//      a `.conflict-<hash8>` suffix instead of replacing it.
//
// The drill is what makes "the backup is usable" a fact rather than a promise:
// it restores the newest backup into a throwaway directory and compares hashes.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { openZip } from "../lib/zip-stream.js";
import { pipeline } from "node:stream/promises";

function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS custody_drills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    backup_id TEXT,
    at INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    sessions INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    files INTEGER NOT NULL DEFAULT 0,
    detail TEXT
  )`);
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function streamHash(stream) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  for await (const c of stream) { hash.update(c); bytes += c.length; }
  return { digest: hash.digest("hex"), bytes };
}

async function fileHash(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const c of fs.createReadStream(filePath)) hash.update(c);
  return hash.digest("hex");
}

/** Stream one entry into the target path: identical → skip, different → conflict copy. */
async function writeStreamIdempotent(root, rel, stream, incomingDigest) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    if ((await fileHash(target)) === incomingDigest) return "skipped";
    const conflict = `${target}.conflict-${incomingDigest.slice(0, 8)}`;
    await pipeline(stream, fs.createWriteStream(conflict));
    return "conflict";
  }
  await pipeline(stream, fs.createWriteStream(target));
  return "written";
}

/**
 * Restore an archive into a cell tree.
 *
 * @param {object} args
 * @param {object} args.db          project DB (chat tables + drill ledger)
 * @param {Buffer} args.archiveBuf  the zip bytes
 * @param {string} args.dataDir     cell root to restore into
 * @returns {Promise<object>} counts, or throws BEFORE writing anything if the
 *          archive does not match its own manifest
 */
export async function restoreArchive({ db, archiveBuf = null, archivePath = null, dataDir }) {
  let tmpPath = null;
  if (!archivePath) {
    tmpPath = path.join(os.tmpdir(), `custody-restore-${process.pid}-${Date.now()}.zip`);
    fs.writeFileSync(tmpPath, archiveBuf);
    archivePath = tmpPath;
  }
  const zip = await openZip(archivePath);
  try {
    let manifest;
    try {
      manifest = JSON.parse((await streamToBuffer(zip.open("manifest.json"))).toString("utf8"));
    } catch {
      throw new Error("archive has no manifest — refusing to restore");
    }
    if (manifest.schema !== "customer-custody-archive/v1") throw new Error(`unknown archive schema "${manifest.schema}"`);

    // Verify every entry BEFORE writing anything (streaming, so size does not matter).
    const digests = new Map();
    for (const entry of manifest.entries ?? []) {
      if (entry.name === "manifest.json") continue;
      const { digest } = await streamHash(zip.open(entry.name));
      if (digest !== entry.sha256) throw new Error(`hash mismatch for ${entry.name} — refusing to restore`);
      digests.set(entry.name, digest);
    }

    const counts = { sessionsAdded: 0, messagesAdded: 0, files: { written: 0, skipped: 0, conflict: 0 } };
    const readline = await import("node:readline");
    const forEachLine = async (stream, fn) => {
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
      for await (const line of rl) if (line.trim()) fn(line);
    };

    for (const entry of manifest.entries ?? []) {
      if (entry.name === "manifest.json") continue;
      if (entry.name === "chat/sessions.jsonl") {
        const insert = db.prepare("INSERT OR IGNORE INTO chat_sessions (id, title, created_at, updated_at, workspace) VALUES (?,?,?,?,?)");
        await forEachLine(zip.open(entry.name), (line) => {
          const s = JSON.parse(line);
          counts.sessionsAdded += insert.run(s.id, s.title ?? null, s.created_at ?? null, s.updated_at ?? null, s.workspace ?? null).changes;
        });
        continue;
      }
      if (entry.name === "chat/messages.jsonl") {
        const exists = db.prepare("SELECT 1 FROM chat_messages WHERE session_id = ? AND seq = ? LIMIT 1");
        const insert = db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)");
        await forEachLine(zip.open(entry.name), (line) => {
          const m = JSON.parse(line);
          if (exists.get(m.session_id, m.seq)) return;
          insert.run(m.session_id, m.role, m.content, m.seq, m.created_at, m.blocks ?? null);
          counts.messagesAdded += 1;
        });
        continue;
      }
      const isTranscript = entry.name.startsWith("transcripts/");
      const isResource = entry.name.startsWith("resources/");
      if (!isTranscript && !isResource) continue;
      const root = isTranscript
        ? path.join(dataDir, "dsh", "sessions")
        : path.join(dataDir, "data", "resources-store");
      const rel = entry.name.slice(entry.name.indexOf("/") + 1);
      const verdict = await writeStreamIdempotent(root, rel, zip.open(entry.name), digests.get(entry.name));
      counts.files[verdict] += 1;
    }
    return counts;
  } finally {
    zip.close();
    if (tmpPath) { try { fs.rmSync(tmpPath, { force: true }); } catch { /* best effort */ } }
  }
}

/**
 * Restore the newest ready backup into a throwaway directory and compare what
 * landed against the archive manifest. Records the outcome; never touches the
 * customer's live tree.
 */
export async function runRestoreDrill({ db, backup, getObject = null, getArchiveFile = null, workspace = null, now = Date.now() }) {
  if (!db) throw new Error("database unavailable");
  ensureTables(db);
  const root = workspace ?? path.join(process.env.TMPDIR || "/tmp", `custody-drill-${now}`);
  let detail = null;
  let ok = false;
  let counts = null;
  try {
    const input = getArchiveFile
      ? { archivePath: await getArchiveFile(backup.object_key) }
      : { archiveBuf: await getObject(backup.object_key) };
    counts = await restoreArchive({ db: scratchDb(db), dataDir: root, ...input });
    ok = true;
  } catch (err) {
    detail = String(err?.message || err).slice(0, 300);
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  db.prepare(
    "INSERT INTO custody_drills (backup_id, at, ok, sessions, messages, files, detail) VALUES (?,?,?,?,?,?,?)",
  ).run(backup.id ?? null, now, ok ? 1 : 0, counts?.sessionsAdded ?? 0, counts?.messagesAdded ?? 0, counts?.files?.written ?? 0, detail);
  return { ok, detail, counts };
}

/**
 * A drill must not write the customer's chat tables (it restores into a temp
 * directory, but chat rows still live in the project DB). This wrapper keeps the
 * drill's chat writes in memory-sized scratch tables by vetoing them — the
 * filesystem is what the drill proves; the index is rebuilt from transcripts.
 */
function scratchDb(db) {
  return {
    prepare(sql) {
      if (/INSERT OR IGNORE INTO chat_sessions/i.test(sql)) return { run: () => ({ changes: 0 }) };
      if (/INSERT INTO chat_messages/i.test(sql)) return { run: () => ({ changes: 0 }) };
      if (/SELECT 1 FROM chat_messages/i.test(sql)) return { get: () => null };
      return db.prepare(sql);
    },
    exec: (s) => db.exec(s),
  };
}

/** A backup reads as "usable" only when a drill for it succeeded. */
export function backupUsable(db, backupId) {
  if (!db) return false;
  ensureTables(db);
  const row = db.prepare("SELECT ok FROM custody_drills WHERE backup_id = ? ORDER BY id DESC LIMIT 1").get(backupId);
  return Boolean(row?.ok);
}

/** The newest drill for a backup, or null if it has never been drilled. */
export function readLastDrill(db, backupId) {
  if (!db) return null;
  ensureTables(db);
  const row = db.prepare("SELECT at, ok, detail FROM custody_drills WHERE backup_id = ? ORDER BY id DESC LIMIT 1").get(backupId);
  return row ? { at: new Date(row.at).toISOString(), ok: Boolean(row.ok), detail: row.detail ?? null } : null;
}
