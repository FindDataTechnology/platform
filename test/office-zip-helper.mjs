// test/office-zip-helper.mjs
// 测试用的最小 ZIP 读取器（node:zlib inflateRaw）——把 OOXML 包解开看里面的 XML。
import zlib from "node:zlib";

export function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("not a zip buffer");
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error("missing local header signature");
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("missing EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + elen + clen;
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const lhNameLen = buf.readUInt16LE(localOffset + 26);
    const lhExtra = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtra;
    const raw = buf.subarray(dataStart, dataStart + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    if (data.length !== usize) throw new Error(`size mismatch for ${name}`);
    out.set(name, data);
  }
  return out;
}

export function zipText(entries, name) {
  const data = entries.get(name);
  if (!data) throw new Error(`missing entry ${name}`);
  return data.toString("utf8");
}

export function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}