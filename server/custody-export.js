// Custody export (openspec: customer-data-custody P1).
//
// Packs one cell's customer data into a single archive the customer can keep:
//   manifest.json          every entry with size + sha256 (the archive's own index)
//   chat/sessions.jsonl    session rows (titles, times, workspace)
//   chat/messages.jsonl    message rows (role, text, blocks) in seq order
//   transcripts/…          dsh session files, verbatim
//   resources/…            resource-store files (attachments, artifacts)
//
// STREAMING, not buffered: the first version used jszip and died at the V8 heap
// limit on a real cell (chat-only, 1.5 GB cell — measured 2026-12-01). Here every
// entry is piped straight into the zip file; nothing bigger than a chunk is held.
//
// Why a zip and not tar.zst: the customer must be able to open it on any machine
// without installing our tooling.
//
// The archive is a COPY. Nothing here deletes or mutates customer data; a failed
// export leaves no finished-looking file (temp + rename).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { StreamingZip, fileSha256 } from "../lib/zip-stream.js";

/** Wrap a readable so its bytes are hashed as they pass (for the manifest). */
function hashedStream(source) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  source.pipe(tap);
  return { stream: tap, digest: () => hash.digest("hex"), bytes: () => bytes };
}

/** Stream JSONL from an iterator (better-sqlite3 `.iterate()`). */
function* jsonlLines(iter) {
  for (const row of iter) yield `${JSON.stringify(row)}\n`;
}

export function* walkFiles(root) {
  if (!root || !fs.existsSync(root)) return;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) yield full;
    }
  }
}

/**
 * Build the archive.
 *
 * @param {object} args
 * @param {object} args.db          project DB handle (chat_sessions / chat_messages)
 * @param {string} args.cellId      recorded in the manifest
 * @param {string} args.dataDir     cell root (contains dsh/, data/resources-store/)
 * @param {string} [args.outDir]    where to write the .zip (default: <dataDir>/exports)
 * @param {string[]} [args.kinds]   subset of ["chat","transcripts","resources"]
 * @param {string} [args.since]     ISO lower bound (session updated_at / file mtime)
 * @param {string} [args.until]     ISO upper bound
 * @param {string} [args.label]     caller-provided name, echoed in the manifest
 * @param {string} [args.transcriptsDir]
 * @param {string} [args.resourcesDir]
 */
export async function buildCustodyArchive({
  db,
  cellId,
  dataDir,
  outDir = null,
  kinds = ["chat", "transcripts", "resources"],
  since = null,
  until = null,
  label = null,
  now = Date.now(),
  transcriptsDir = null,
  resourcesDir = null,
}) {
  if (!dataDir) throw new Error("dataDir is required");
  const want = new Set(kinds);
  const dir = outDir ?? path.join(dataDir, "exports");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `custody-${cellId}-${stamp}.zip`);
  const tmp = `${file}.tmp`;
  const zip = new StreamingZip(tmp);
  const entries = [];

  const addStream = async (name, stream) => {
    const tapped = hashedStream(stream);
    await zip.addFile(name, tapped.stream);
    entries.push({ name, bytes: tapped.bytes(), sha256: tapped.digest() });
  };

  try {
    // ── chat ──────────────────────────────────────────────────────────────
    if (want.has("chat") && db) {
      const where = [];
      const params = [];
      if (since) { where.push("updated_at >= ?"); params.push(since); }
      if (until) { where.push("updated_at <= ?"); params.push(until); }
      const sql = `SELECT id, title, created_at, updated_at, workspace FROM chat_sessions${
        where.length ? ` WHERE ${where.join(" AND ")}` : ""
      } ORDER BY updated_at`;
      let sessions = [];
      try {
        sessions = [...db.prepare(sql).all(...params)];
      } catch { /* no chat tables: nothing to export */ }
      if (sessions.length) {
        await addStream("chat/sessions.jsonl", Readable.from(jsonlLines(db.prepare(sql).iterate(...params))));
        const ids = new Set(sessions.map((s) => s.id));
        const filtered = (function* () {
          for (const m of db
            .prepare("SELECT session_id, role, content, seq, created_at, blocks FROM chat_messages ORDER BY session_id, seq")
            .iterate()) {
            if (ids.has(m.session_id)) yield `${JSON.stringify(m)}\n`;
          }
        })();
        // Only emit the messages entry when at least one row survives the filter.
        const probe = filtered.next();
        if (!probe.done) {
          await addStream("chat/messages.jsonl", Readable.from((function* () {
            yield probe.value;
            yield* filtered;
          })()));
        }
      }
    }

    // ── transcripts + resources (byte-verbatim) ───────────────────────────
    const trees = [
      ["transcripts", transcriptsDir ?? path.join(dataDir, "dsh", "sessions")],
      ["resources", resourcesDir ?? path.join(dataDir, "data", "resources-store")],
    ];
    for (const [kind, root] of trees) {
      if (!want.has(kind)) continue;
      for (const full of walkFiles(root)) {
        const st = fs.statSync(full);
        const mtime = new Date(st.mtimeMs).toISOString();
        if (since && mtime < since) continue;
        if (until && mtime > until) continue;
        const rel = path.relative(root, full).split(path.sep).join("/");
        await addStream(`${kind}/${rel}`, fs.createReadStream(full));
      }
    }

    const manifest = {
      schema: "customer-custody-archive/v1",
      cellId,
      label,
      createdAt: new Date(now).toISOString(),
      range: { since, until },
      kinds: [...want],
      entries,
    };
    const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2));
    await zip.addFile("manifest.json", manifestBuf);
    entries.push({
      name: "manifest.json",
      bytes: manifestBuf.length,
      sha256: crypto.createHash("sha256").update(manifestBuf).digest("hex"),
    });

    await zip.close();
    fs.renameSync(tmp, file); // atomic: an interrupted write never looks like a finished export
    const bytes = fs.statSync(file).size;
    const digest = await fileSha256(file);
    return { path: file, bytes, digest, manifest };
  } catch (err) {
    try { await zip.close(); } catch { /* already closed */ }
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

// ── Audit ──────────────────────────────────────────────────────────────────
// Same shape as retention_audit (SQLite table, one row per action): who asked,
// what scope, what came of it. The export is the whole account's memory, so a
// finished archive with no record of who produced it is not acceptable.
//
// Fail-safe: an audit write that fails must not turn a good export into an
// error, but it must be visible — hence console.warn rather than a throw.
function ensureExportAudit(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS export_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    finished_at INTEGER,
    actor TEXT,
    export_id TEXT NOT NULL,
    kinds TEXT,
    since TEXT,
    until TEXT,
    label TEXT,
    status TEXT NOT NULL,
    bytes INTEGER,
    entries INTEGER,
    error TEXT
  )`);
}

/** Record an export request before the archive work starts. */
export function writeExportAudit({ exportId, actor = null, kinds = null, since = null, until = null, label = null, status = "started", now = Date.now() }, db) {
  if (!db) return;
  try {
    ensureExportAudit(db);
    db.prepare(
      "INSERT INTO export_audit (at, actor, export_id, kinds, since, until, label, status) VALUES (?,?,?,?,?,?,?,?)",
    ).run(now, actor, exportId, kinds ? JSON.stringify(kinds) : null, since, until, label, status);
  } catch (err) {
    console.warn(`[custody] export audit write failed (${exportId}): ${err?.message || err}`);
  }
}

/** Record how the export ended (ready / failed). */
export function finishExportAudit(exportId, { status, bytes = null, entries = null, error = null, now = Date.now() } = {}, db) {
  if (!db) return;
  try {
    ensureExportAudit(db);
    db.prepare(
      "UPDATE export_audit SET status = ?, bytes = ?, entries = ?, error = ?, finished_at = ? WHERE export_id = ?",
    ).run(status, bytes, entries, error, now, exportId);
  } catch (err) {
    console.warn(`[custody] export audit update failed (${exportId}): ${err?.message || err}`);
  }
}

export function readExportAudit(db, limit = 50) {
  if (!db) return [];
  ensureExportAudit(db);
  return db.prepare("SELECT * FROM export_audit ORDER BY id DESC LIMIT ?").all(limit);
}
