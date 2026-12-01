// Minimal streaming ZIP writer (deflate, data descriptors).
//
// WHY: the first export implementation used jszip, which holds every entry in
// memory and then builds the archive in one buffer. On a real cell that is an
// instant OOM — measured 2026-12-01: chat-only export of a 1.5 GB cell died at
// the 2 GB V8 heap limit. An export that cannot run on the cells that need it
// most is not an export.
//
// This writer streams: bytes go to the file as they are read, compression runs
// through zlib's stream, and per-entry CRC/sizes are back-filled via the ZIP
// data-descriptor (flag bit 3), so no entry is ever fully buffered.
//
// Only what custody archives need: STORE or DEFLATE, no zip64, no encryption.
// A >4 GB single entry or >65535 entries must refuse loudly (see addFile).
import crypto from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const SIG_LOCAL = 0x04034b50;
const SIG_DESC = 0x08074b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

let crcTable = null;
function crc32Update(crc, buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = crc ^ -1;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

export class StreamingZip {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, "w");
    this.offset = 0;
    this.entries = [];
    this.closed = false;
  }

  _write(buf) {
    fs.writeSync(this.fd, buf);
    this.offset += buf.length;
  }

  /**
   * Add one entry.
   * @param {string} name
   * @param {Buffer|Readable} source
   * @param {object} [opts] { compress?: boolean }
   */
  async addFile(name, source, { compress = true } = {}) {
    if (this.closed) throw new Error("zip already closed");
    if (this.entries.length >= 65535) throw new Error("too many entries for a plain zip (max 65535)");
    const method = compress ? 8 : 0;
    const nameBuf = Buffer.from(name, "utf8");
    const localOffset = this.offset;

    // Local header with the data-descriptor flag and zeroed sizes.
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(SIG_LOCAL, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800 | 0x0008, 6); // UTF-8 names | data descriptor
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10); // time
    lh.writeUInt16LE(0x21, 12); // date 1980-01-01
    lh.writeUInt32LE(0, 14); // crc (descriptor)
    lh.writeUInt32LE(0, 18); // csize (descriptor)
    lh.writeUInt32LE(0, 22); // usize (descriptor)
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    this._write(lh);
    this._write(nameBuf);

    let crc = 0;
    let usize = 0;
    const src = Buffer.isBuffer(source) ? Readable.from([source]) : source;
    const count = new Transform({
      transform(chunk, _enc, cb) {
        crc = crc32Update(crc, chunk);
        usize += chunk.length;
        cb(null, chunk);
      },
    });
    const compressors = method === 8 ? [count, zlib.createDeflateRaw({ level: 6 })] : [count];
    const startOut = this.offset;
    await pipeline(src, ...compressors, async (source2) => {
      for await (const chunk of source2) this._write(chunk);
    });
    const csize = this.offset - startOut;
    if (usize > 0xffffffff || csize > 0xffffffff) {
      throw new Error(`entry ${name} exceeds 4 GB — plain zip cannot carry it`);
    }

    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(SIG_DESC, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    desc.writeUInt32LE(csize, 8);
    desc.writeUInt32LE(usize, 12);
    this._write(desc);

    this.entries.push({ nameBuf, method, crc: crc >>> 0, csize, usize, localOffset });
    return { name, bytes: usize, sha256: null };
  }

  /** Finish the archive (central directory + EOCD). */
  async close() {
    if (this.closed) return;
    const cdStart = this.offset;
    for (const e of this.entries) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(SIG_CENTRAL, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800 | 0x0008, 8);
      cd.writeUInt16LE(e.method, 10);
      cd.writeUInt16LE(0, 12);
      cd.writeUInt16LE(0x21, 14);
      cd.writeUInt32LE(e.crc, 16);
      cd.writeUInt32LE(e.csize, 20);
      cd.writeUInt32LE(e.usize, 24);
      cd.writeUInt16LE(e.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30); // extra
      cd.writeUInt16LE(0, 32); // comment
      cd.writeUInt16LE(0, 34); // disk
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(0, 38); // external attrs
      cd.writeUInt32LE(e.localOffset, 42);
      this._write(cd);
      this._write(e.nameBuf);
    }
    const cdSize = this.offset - cdStart;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    this._write(eocd);
    fs.closeSync(this.fd);
    this.closed = true;
  }
}

/** sha256 of a file without loading it. */
export async function fileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(filePath), async (s) => {
    for await (const c of s) hash.update(c);
  });
  return hash.digest("hex");
}

// ── Reader ───────────────────────────────────────────────────────────────────
// The counterpart to StreamingZip: restores must not load a GB archive into
// memory either. Parses the central directory, then streams each entry through
// inflateRaw on demand.
import { createReadStream as _createReadStream } from "node:fs";

/** Open a zip for streaming reads. Returns { entries, open(name) }. */
export async function openZip(filePath) {
  const fd = fs.openSync(filePath, "r");
  const size = fs.fstatSync(fd).size;
  const tailLen = Math.min(size, 66_000);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd === -1) { fs.closeSync(fd); throw new Error("not a zip (no EOCD)"); }
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);

  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i += 1) {
    if (cd.readUInt32LE(p) !== SIG_CENTRAL) { fs.closeSync(fd); throw new Error("bad central directory"); }
    const method = cd.readUInt16LE(p + 10);
    const csize = cd.readUInt32LE(p + 20);
    const usize = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28);
    const elen = cd.readUInt16LE(p + 30);
    const clen = cd.readUInt16LE(p + 32);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.slice(p + 46, p + 46 + nlen).toString("utf8");
    if (csize === 0xffffffff || usize === 0xffffffff) { fs.closeSync(fd); throw new Error(`zip64 entry ${name} unsupported`); }
    entries.push({ name, method, csize, usize, localOffset });
    p += 46 + nlen + elen + clen;
  }

  const open = (name) => {
    const e = entries.find((x) => x.name === name);
    if (!e) throw new Error(`no entry ${name} in archive`);
    const lh = Buffer.alloc(30);
    fs.readSync(fd, lh, 0, 30, e.localOffset);
    if (lh.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`bad local header for ${name}`);
    const nlen = lh.readUInt16LE(26);
    const elen = lh.readUInt16LE(28);
    const start = e.localOffset + 30 + nlen + elen;
    const raw = _createReadStream(filePath, { start, end: start + e.csize - 1 });
    if (e.method === 8) return raw.pipe(zlib.createInflateRaw());
    if (e.method === 0) return raw;
    throw new Error(`unsupported compression method ${e.method} for ${name}`);
  };

  return {
    entries,
    open,
    close: () => { try { fs.closeSync(fd); } catch { /* already closed */ } },
  };
}
