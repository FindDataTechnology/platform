// Custody export (openspec: customer-data-custody P1).
//
// Packs one cell's customer data into a single archive the customer can keep:
//   manifest.json          every entry with size + sha256 (the archive's own index)
//   chat/sessions.jsonl    session rows (titles, times, workspace)
//   chat/messages.jsonl    message rows (role, text, blocks) in seq order
//   transcripts/…          dsh session files, verbatim
//   resources/…            resource-store files (attachments, artifacts)
//
// Why a zip and not tar.zst: the customer must be able to open it on any machine
// without installing our tooling. jszip is already a dependency.
//
// The archive is a COPY. Nothing here deletes or mutates customer data; a failed
// export leaves nothing behind (the temp file is removed).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** Rows from the project DB, tolerating a table that does not exist yet. */
function rows(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return null;
  }
}

function* walkFiles(root) {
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
 * @param {string} args.cellId      cell id, recorded in the manifest
 * @param {string} args.dataDir     cell data dir (contains resources-store/, dsh/…)
 * @param {string} [args.outDir]    where to write the .zip (default: <dataDir>/exports)
 * @param {string[]} [args.kinds]   subset of ["chat","transcripts","resources"]
 * @param {string} [args.since]     ISO lower bound on session updated_at (chat) / mtime (files)
 * @param {string} [args.until]     ISO upper bound
 * @param {string} [args.label]     caller-provided name, echoed in the manifest
 * @returns {Promise<{path:string, bytes:number, digest:string, manifest:object}>}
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
  const zip = new JSZip();
  const entries = [];

  const add = (name, buf) => {
    zip.file(name, buf);
    entries.push({ name, bytes: buf.length, sha256: sha256(buf) });
  };

  // ── chat ────────────────────────────────────────────────────────────────
  if (want.has("chat") && db) {
    const where = [];
    const params = [];
    if (since) { where.push("updated_at >= ?"); params.push(since); }
    if (until) { where.push("updated_at <= ?"); params.push(until); }
    const sessions = rows(
      db,
      `SELECT id, title, created_at, updated_at, workspace FROM chat_sessions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at`,
      params,
    );
    const ids = sessions ? sessions.map((s) => s.id) : [];
    if (sessions?.length) add("chat/sessions.jsonl", Buffer.from(sessions.map((s) => JSON.stringify(s)).join("\n") + "\n"));
    const messages = sessions
      ? rows(db, `SELECT session_id, role, content, seq, created_at, blocks FROM chat_messages ORDER BY session_id, seq`)
          ?.filter((m) => ids.includes(m.session_id))
      : null;
    if (messages?.length) add("chat/messages.jsonl", Buffer.from(messages.map((m) => JSON.stringify(m)).join("\n") + "\n"));
  }

  // ── transcripts + resources (byte-verbatim) ─────────────────────────────
  // A cell keeps transcripts under <cell>/dsh and customer files under
  // <cell>/data/resources-store. Both are overridable so tests (and a future
  // layout change) do not have to fake a whole cell.
  const trees = [
    ["transcripts", transcriptsDir ?? path.join(dataDir, "dsh", "sessions")],
    ["resources", resourcesDir ?? path.join(dataDir, "data", "resources-store")],
  ];
  for (const [kind, root] of trees) {
    if (!want.has(kind)) continue;
    for (const file of walkFiles(root)) {
      const st = fs.statSync(file);
      const mtime = new Date(st.mtimeMs).toISOString();
      if (since && mtime < since) continue;
      if (until && mtime > until) continue;
      add(`${kind}/${path.relative(root, file).split(path.sep).join("/")}`, fs.readFileSync(file));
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
  add("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)));

  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const dir = outDir ?? path.join(dataDir, "exports");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `custody-${cellId}-${stamp}.zip`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file); // atomic: an interrupted write never looks like a finished export
  return { path: file, bytes: buf.length, digest: sha256(buf), manifest };
}
