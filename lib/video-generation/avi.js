// ── Minimal uncompressed AVI (RIFF) writer ───────────────────────────────────
//
// Output must be a real, inspectable video file without depending on ffmpeg or
// any external service (story outcome O2: render on own compute). This writes
// an uncompressed 24-bit BGR AVI (BI_RGB) frame by frame. The layout is
// deterministic: identical frames produce identical bytes, which is what makes
// "re-render after editing one caption" verifiable byte-for-byte per frame.

import { closeSync, openSync, writeSync } from "node:fs";

function makeChunk(id, data) {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, "ascii");
  header.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}

function makeListChunk(kind, payloads) {
  return makeChunk("LIST", Buffer.concat([Buffer.from(kind, "ascii"), ...payloads]));
}

export class AviWriter {
  constructor(filePath, { width, height, fps, totalFrames, framesWritten = 0 }) {
    this.filePath = filePath;
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.totalFrames = totalFrames;
    this.fd = null;
    this.framesWritten = framesWritten;
    this.rowStride = (width * 3 + 3) & ~3;
    this.frameBytes = this.rowStride * height;
    this.frameChunkTotal = 8 + this.frameBytes;
    this.headerBytes = 0;
  }

  open() {
    const { width, height, fps, totalFrames, frameBytes, frameChunkTotal } = this;
    const fpsRational = Number.isInteger(fps)
      ? { scale: 1, rate: fps }
      : { scale: 1000, rate: Math.max(1, Math.round(fps * 1000)) };

    const avih = Buffer.alloc(56);
    avih.writeUInt32LE(Math.max(1, Math.round(1_000_000 / fps)), 0);
    avih.writeUInt32LE(Math.min(0xffffffff, Math.round(frameBytes * fps)), 4);
    avih.writeUInt32LE(0, 8);
    avih.writeUInt32LE(0x10, 12); // AVIF_HASINDEX
    avih.writeUInt32LE(totalFrames, 16);
    avih.writeUInt32LE(0, 20);
    avih.writeUInt32LE(1, 24); // one stream
    avih.writeUInt32LE(frameBytes, 28);
    avih.writeUInt32LE(width, 32);
    avih.writeUInt32LE(height, 36);

    const strh = Buffer.alloc(56);
    strh.write("vids", 0, 4, "ascii");
    strh.write("DIB ", 4, 4, "ascii");
    strh.writeUInt32LE(0, 8);
    strh.writeUInt16LE(0, 12);
    strh.writeUInt16LE(0, 14);
    strh.writeUInt32LE(0, 16);
    strh.writeUInt32LE(fpsRational.scale, 20);
    strh.writeUInt32LE(fpsRational.rate, 24);
    strh.writeUInt32LE(0, 28);
    strh.writeUInt32LE(totalFrames, 32);
    strh.writeUInt32LE(frameBytes, 36);
    strh.writeUInt32LE(0xffffffff, 40);
    strh.writeUInt32LE(0, 44);
    strh.writeInt16LE(0, 48);
    strh.writeInt16LE(0, 50);
    strh.writeInt16LE(Math.min(width, 32767), 52);
    strh.writeInt16LE(Math.min(height, 32767), 54);

    const strf = Buffer.alloc(40);
    strf.writeUInt32LE(40, 0);
    strf.writeInt32LE(width, 4);
    strf.writeInt32LE(height, 8);
    strf.writeUInt16LE(1, 12);
    strf.writeUInt16LE(24, 14);
    strf.writeUInt32LE(0, 16); // BI_RGB
    strf.writeUInt32LE(frameBytes, 20);
    strf.writeInt32LE(0, 24);
    strf.writeInt32LE(0, 28);
    strf.writeUInt32LE(0, 32);
    strf.writeUInt32LE(0, 36);

    const hdrl = makeListChunk("hdrl", [
      makeChunk("avih", avih),
      makeListChunk("strl", [makeChunk("strh", strh), makeChunk("strf", strf)]),
    ]);
    const moviDataSize = 4 + totalFrames * frameChunkTotal;
    const idx1 = Buffer.alloc(totalFrames * 16);
    for (let i = 0; i < totalFrames; i += 1) {
      const at = i * 16;
      idx1.write("00db", at, 4, "ascii");
      idx1.writeUInt32LE(0x10, at + 4); // AVIIF_KEYFRAME
      idx1.writeUInt32LE(4 + i * frameChunkTotal, at + 8);
      idx1.writeUInt32LE(frameBytes, at + 12);
    }
    const idx1Chunk = makeChunk("idx1", idx1);
    const riffSize = 4 + hdrl.length + 8 + moviDataSize + idx1Chunk.length;
    const head = Buffer.concat([
      Buffer.from("RIFF", "ascii"),
      u32le(riffSize),
      Buffer.from("AVI ", "ascii"),
      hdrl,
      Buffer.from("LIST", "ascii"),
      u32le(moviDataSize),
      Buffer.from("movi", "ascii"),
    ]);

    this.headerBytes = head.length;
    if (this.framesWritten > 0) {
      this.fd = openSync(this.filePath, "a");
      this.bytesWritten = head.length + this.framesWritten * frameChunkTotal;
    } else {
      this.fd = openSync(this.filePath, "w");
      writeAll(this.fd, head);
      this.bytesWritten = head.length;
    }
    this.idx1Chunk = idx1Chunk;
    return this;
  }

  writeFrame(rgb) {
    if (this.fd === null) throw new Error("AviWriter.open() must be called before writeFrame()");
    if (this.framesWritten >= this.totalFrames) throw new Error("AviWriter: too many frames");
    const expected = this.width * this.height * 3;
    if (!rgb || rgb.length !== expected) {
      throw new Error(`AviWriter: frame buffer must be ${expected} bytes (RGB), got ${rgb?.length ?? 0}`);
    }
    const { width, height, rowStride, frameBytes } = this;
    const frameData = Buffer.alloc(frameBytes); // padding bytes stay zero
    for (let y = 0; y < height; y += 1) {
      const sourceRow = (height - 1 - y) * width * 3; // BI_RGB is bottom-up
      const destRow = y * rowStride;
      for (let x = 0; x < width; x += 1) {
        const src = sourceRow + x * 3;
        const dst = destRow + x * 3;
        frameData[dst] = rgb[src + 2];
        frameData[dst + 1] = rgb[src + 1];
        frameData[dst + 2] = rgb[src];
      }
    }
    const header = Buffer.alloc(8);
    header.write("00db", 0, 4, "ascii");
    header.writeUInt32LE(frameBytes, 4);
    writeAll(this.fd, header);
    writeAll(this.fd, frameData);
    this.bytesWritten += 8 + frameBytes;
    this.framesWritten += 1;
    return this;
  }

  close() {
    if (this.fd === null) throw new Error("AviWriter already closed");
    if (this.framesWritten !== this.totalFrames) {
      closeSync(this.fd);
      this.fd = null;
      throw new Error(`AviWriter: wrote ${this.framesWritten} frames, expected ${this.totalFrames}`);
    }
    writeAll(this.fd, this.idx1Chunk);
    this.bytesWritten += this.idx1Chunk.length;
    closeSync(this.fd);
    this.fd = null;
    return { bytes: this.bytesWritten, frames: this.framesWritten };
  }

  abort() {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        /* already closed */
      }
      this.fd = null;
    }
  }
}

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) throw new Error("AviWriter: short write");
    offset += written;
  }
}

function u32le(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value >>> 0, 0);
  return buf;
}