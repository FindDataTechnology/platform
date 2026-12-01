// Knowledge bundle archive codec + import policy
// (openspec: knowledge-portability).
//
// Deterministic ustar + gzip. No dependency: the format is small and the
// export must be byte-identical for an unchanged bundle. Import validates
// every entry BEFORE writing anything; a single refusal means zero writes.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const RESERVED = new Set(["index.md", "log.md"]);

// ── tar writer ──────────────────────────────────────────────────────────────
function octal(buf, offset, len, value) {
  buf.write(`${value.toString(8).padStart(len - 1, "0")}\0`, offset, len, "ascii");
}

function headerFor(name, size) {
  const buf = Buffer.alloc(512);
  // The caller has already decided whether a PAX header carries the real
  // path; this header holds either the full name or a truncated fallback.
  const bytes = Buffer.from(name, "utf8");
  buf.write(bytes.subarray(0, 100).toString("utf8"), 0, 100, "utf8");
  octal(buf, 100, 8, 0o644);
  octal(buf, 108, 8, 0);
  octal(buf, 116, 8, 0);
  octal(buf, 124, 12, size);
  octal(buf, 136, 12, 0); // mtime 0 → deterministic
  buf.fill(0x20, 148, 156);
  buf.write("0", 156, 1, "ascii");
  buf.write("ustar\0", 257, 6, "ascii");
  buf.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const b of buf) sum += b;
  buf.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return buf;
}

function paxHeader(name, type, body) {
  const buf = Buffer.alloc(512);
  const headerName = `PaxHeaders/${name.slice(0, 80)}`;
  Buffer.from(headerName, "utf8").subarray(0, 100).copy(buf, 0);
  octal(buf, 100, 8, 0o644);
  octal(buf, 108, 8, 0);
  octal(buf, 116, 8, 0);
  octal(buf, 124, 12, body.length);
  octal(buf, 136, 12, 0);
  buf.fill(0x20, 148, 156);
  buf.write(type, 156, 1, "ascii");
  buf.write("ustar\0", 257, 6, "ascii");
  buf.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const b of buf) sum += b;
  buf.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return buf;
}

function pad512(n) {
  return (512 - (n % 512)) % 512;
}

export function tarEncode(entries) {
  const chunks = [];
  for (const { name, data } of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    if (Buffer.byteLength(name) > 100) {
      // PAX extended header: the reader overrides the following entry's path.
      const body = Buffer.from(`path=${name}\n`, "utf8");
      chunks.push(paxHeader(name, "x", body), body, Buffer.alloc(pad512(body.length)));
      chunks.push(headerFor(name.slice(0, 90), bytes.length), bytes, Buffer.alloc(pad512(bytes.length)));
    } else {
      chunks.push(headerFor(name, bytes.length), bytes, Buffer.alloc(pad512(bytes.length)));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

// ── tar reader ──────────────────────────────────────────────────────────────
function readString(buf, offset, len) {
  const slice = buf.subarray(offset, offset + len);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? len : end).toString("utf8");
}

export function tarDecode(buf) {
  const entries = [];
  let off = 0;
  let pendingPath = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(readString(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156]);
    if (!Number.isFinite(size) || size < 0) throw new Error("invalid tar entry size");
    off += 512;
    if (off + size > buf.length) throw new Error("truncated tar entry");
    const data = buf.subarray(off, off + size);
    off += size + pad512(size);
    if (type === "x") {
      const text = data.toString("utf8");
      const m = text.match(/path=([^\n]+)\n/);
      if (m) pendingPath = m[1];
      continue;
    }
    if (type !== "0" && type !== "\0") throw new Error(`unsupported tar entry type: ${type}`);
    entries.push({ name: pendingPath || full, data: Buffer.from(data) });
    pendingPath = null;
  }
  return entries;
}

// ── export ──────────────────────────────────────────────────────────────────
function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      out.push(path.relative(base, abs).split(path.sep).join("/"));
    }
  }
  return out;
}

export function exportBundle(bundleDir) {
  const entries = walk(bundleDir).sort().map((name) => ({
    name,
    data: fs.readFileSync(path.join(bundleDir, name)),
  }));
  return zlib.gzipSync(tarEncode(entries), { level: 9, mtime: 0 });
}

// ── import ──────────────────────────────────────────────────────────────────
function normalizeEntry(name) {
  if (typeof name !== "string" || !name) return { error: "empty path" };
  if (name.includes("\\")) return { error: "backslash path" };
  if (name.startsWith("/")) return { error: "absolute path" };
  if (name.endsWith("/")) return { error: "directory entry" };
  const norm = path.posix.normalize(name);
  if (norm.startsWith("..") || norm.includes("/../") || norm === "..") return { error: "path traversal" };
  if (!norm.endsWith(".md")) return { error: "not a markdown file" };
  return { rel: norm };
}

export function importBundle(archive, { bundleDir, mode = "skip" } = {}) {
  if (!Buffer.isBuffer(archive)) return { ok: false, reason: "archive must be bytes", imported: [], skipped: [], refused: [] };
  if (archive.length > MAX_ARCHIVE_BYTES) return { ok: false, reason: "archive exceeds size cap", imported: [], skipped: [], refused: [] };
  let entries;
  try {
    entries = tarDecode(zlib.gunzipSync(archive));
  } catch (err) {
    return { ok: false, reason: `invalid archive: ${err.message}`, imported: [], skipped: [], refused: [] };
  }
  if (entries.length > MAX_ENTRIES) return { ok: false, reason: "too many entries", imported: [], skipped: [], refused: [] };

  const planned = [];
  const skipped = [];
  const refused = [];
  for (const entry of entries) {
    const v = normalizeEntry(entry.name);
    if (v.error) return { ok: false, reason: `${entry.name}: ${v.error}`, imported: [], skipped: [], refused: [] };
    if (RESERVED.has(path.posix.basename(v.rel))) continue; // regenerated
    if (entry.data.length > MAX_FILE_BYTES) return { ok: false, reason: `${v.rel}: file exceeds cap`, imported: [], skipped: [], refused: [] };
    const abs = path.join(bundleDir, v.rel);
    const existing = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
    if (existing && existing.equals(entry.data)) {
      skipped.push(v.rel);
      continue;
    }
    if (existing && mode !== "overwrite") {
      refused.push(v.rel);
      continue;
    }
    planned.push({ rel: v.rel, data: entry.data, overwrite: Boolean(existing) });
  }
  if (refused.length) {
    return {
      ok: false,
      reason: `refused: ${refused.length} existing concept(s) differ (use mode=overwrite)`,
      imported: [],
      skipped: skipped.map((r) => r.replace(/\.md$/, "")),
      refused: refused.map((r) => r.replace(/\.md$/, "")),
    };
  }

  for (const item of planned) {
    const abs = path.join(bundleDir, item.rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmp, item.data);
    fs.renameSync(tmp, abs);
  }
  return {
    ok: true,
    imported: planned.map((p) => p.rel.replace(/\.md$/, "")),
    overwritten: planned.filter((p) => p.overwrite).map((p) => p.rel.replace(/\.md$/, "")),
    skipped: skipped.map((r) => r.replace(/\.md$/, "")),
    refused: [],
  };
}
