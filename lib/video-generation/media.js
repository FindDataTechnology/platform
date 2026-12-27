// ── Image / color helpers for the declarative video renderer ───────────────
//
// Decodes the image formats a declaration can reference without external
// dependencies:
//   · PPM (P3 ASCII and P6 binary) — trivially hand-authorable fixtures.
//   · PNG (8-bit, non-interlaced; grayscale / RGB / RGBA) via node:zlib.
// All decoded images normalize to top-down RGBA pixels.

import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function parseColor(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(text);
  if (short) {
    const [r, g, b] = [...short[1]].map((ch) => parseInt(ch + ch, 16));
    return [r, g, b];
  }
  const full = /^#([0-9a-fA-F]{6})$/.exec(text);
  if (full) {
    const n = parseInt(full[1], 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  }
  return null;
}

export function formatColor([r, g, b]) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("not a PNG file");
  }
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    offset += 4;
    const type = buffer.toString("ascii", offset, offset + 4);
    offset += 4;
    if (offset + length + 4 > buffer.length) throw new Error("truncated PNG chunk");
    const data = buffer.subarray(offset, offset + length);
    offset += length + 4; // skip CRC
    if (type === "IHDR") {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (!header) throw new Error("PNG missing IHDR");
  if (header.width <= 0 || header.height <= 0) throw new Error("PNG has empty dimensions");
  if (header.bitDepth !== 8) throw new Error(`PNG bit depth ${header.bitDepth} unsupported (need 8)`);
  if (header.compression !== 0 || header.filter !== 0) throw new Error("PNG uses unsupported compression/filter method");
  if (header.interlace !== 0) throw new Error("interlaced PNG unsupported");
  const channelsByType = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const channels = channelsByType[header.colorType];
  if (!channels) throw new Error(`PNG color type ${header.colorType} unsupported`);
  if (idat.length === 0) throw new Error("PNG has no IDAT chunks");

  const inflated = inflateSync(Buffer.concat(idat));
  const stride = header.width * channels;
  const expected = (stride + 1) * header.height;
  if (inflated.length < expected) throw new Error("PNG pixel payload is truncated");

  const raw = new Uint8Array(stride * header.height);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < header.height; y += 1) {
    const rowStart = y * (stride + 1);
    const filterType = inflated[rowStart];
    const source = inflated.subarray(rowStart + 1, rowStart + 1 + stride);
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? current[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      let value = source[x];
      if (filterType === 0) {
        // no-op
      } else if (filterType === 1) {
        value = (value + a) & 0xff;
      } else if (filterType === 2) {
        value = (value + b) & 0xff;
      } else if (filterType === 3) {
        value = (value + ((a + b) >> 1)) & 0xff;
      } else if (filterType === 4) {
        value = (value + paeth(a, b, c)) & 0xff;
      } else {
        throw new Error(`PNG uses unsupported filter type ${filterType}`);
      }
      current[x] = value;
    }
    raw.set(current, y * stride);
    previous = current;
  }

  const pixels = new Uint8Array(header.width * header.height * 4);
  for (let p = 0; p < header.width * header.height; p += 1) {
    const src = p * channels;
    const dst = p * 4;
    if (header.colorType === 6) {
      pixels[dst] = raw[src];
      pixels[dst + 1] = raw[src + 1];
      pixels[dst + 2] = raw[src + 2];
      pixels[dst + 3] = raw[src + 3];
    } else if (header.colorType === 2) {
      pixels[dst] = raw[src];
      pixels[dst + 1] = raw[src + 1];
      pixels[dst + 2] = raw[src + 2];
      pixels[dst + 3] = 255;
    } else if (header.colorType === 0) {
      pixels[dst] = raw[src];
      pixels[dst + 1] = raw[src];
      pixels[dst + 2] = raw[src];
      pixels[dst + 3] = 255;
    } else {
      pixels[dst] = raw[src];
      pixels[dst + 1] = raw[src];
      pixels[dst + 2] = raw[src];
      pixels[dst + 3] = raw[src + 1];
    }
  }
  return { width: header.width, height: header.height, pixels };
}

function decodePpm(buffer) {
  let pos = 0;
  const length = buffer.length;
  const isWhitespace = (code) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
  const skipWhitespaceAndComments = () => {
    while (pos < length) {
      const code = buffer[pos];
      if (isWhitespace(code)) {
        pos += 1;
      } else if (code === 0x23) {
        while (pos < length && buffer[pos] !== 0x0a) pos += 1;
      } else {
        break;
      }
    }
  };
  const nextToken = () => {
    skipWhitespaceAndComments();
    const start = pos;
    while (pos < length && !isWhitespace(buffer[pos]) && buffer[pos] !== 0x23) pos += 1;
    if (pos === start) throw new Error("unexpected end of PPM header");
    return buffer.toString("ascii", start, pos);
  };
  const magic = nextToken();
  if (magic !== "P3" && magic !== "P6") throw new Error(`unsupported PPM magic ${JSON.stringify(magic)}`);
  const width = Number(nextToken());
  const height = Number(nextToken());
  const maxval = Number(nextToken());
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error("PPM width/height must be positive integers");
  }
  if (!Number.isInteger(maxval) || maxval < 1 || maxval > 65535) {
    throw new Error("PPM maxval must be an integer between 1 and 65535");
  }
  if (width * height > 16_777_216) throw new Error("PPM image is too large");
  const pixelCount = width * height;
  const pixels = new Uint8Array(pixelCount * 4);
  const scale = (value) => Math.max(0, Math.min(255, Math.round((value * 255) / maxval)));
  if (magic === "P3") {
    for (let p = 0; p < pixelCount; p += 1) {
      const r = Number(nextToken());
      const g = Number(nextToken());
      const b = Number(nextToken());
      if (![r, g, b].every((v) => Number.isFinite(v) && v >= 0 && v <= maxval)) {
        throw new Error("PPM ASCII sample out of range");
      }
      const dst = p * 4;
      pixels[dst] = scale(r);
      pixels[dst + 1] = scale(g);
      pixels[dst + 2] = scale(b);
      pixels[dst + 3] = 255;
    }
  } else {
    if (pos >= length || !isWhitespace(buffer[pos])) throw new Error("PPM binary header missing separator");
    const first = buffer[pos];
    pos += 1;
    if (first === 0x0d && pos < length && buffer[pos] === 0x0a) pos += 1;
    const bytesPerSample = maxval < 256 ? 1 : 2;
    const needed = pixelCount * 3 * bytesPerSample;
    if (pos + needed > length) throw new Error("PPM binary pixel payload is truncated");
    for (let p = 0; p < pixelCount; p += 1) {
      const dst = p * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = bytesPerSample === 1 ? buffer[pos] : buffer.readUInt16BE(pos);
        pos += bytesPerSample;
        pixels[dst + channel] = scale(value);
      }
      pixels[dst + 3] = 255;
    }
  }
  return { width, height, pixels };
}

/** Decode a PNG or PPM buffer into `{ width, height, pixels: RGBA Uint8Array }`. */
export function decodeImage(buffer, label = "image") {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    try {
      return decodePng(buffer);
    } catch (error) {
      throw new Error(`${label}: invalid PNG (${error?.message ?? error})`);
    }
  }
  const head = buffer.toString("ascii", 0, Math.min(buffer.length, 2));
  if (head === "P3" || head === "P6") {
    try {
      return decodePpm(buffer);
    } catch (error) {
      throw new Error(`${label}: invalid PPM (${error?.message ?? error})`);
    }
  }
  throw new Error(`${label}: unsupported image format (expected PNG or PPM P3/P6)`);
}