import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

import { decodeImage, formatColor, parseColor } from "../lib/video-generation/media.js";

function chunk(type, data = Buffer.alloc(0)) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
}

function png({ width, height, bitDepth = 8, colorType = 6, compression = 0, filter = 0, interlace = 0, rows = [] }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = colorType;
  header[10] = compression;
  header[11] = filter;
  header[12] = interlace;
  const body = Buffer.concat(rows.map((row) => Buffer.concat([Buffer.from([row.filter ?? 0]), Buffer.from(row.data)])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    ...(rows.length ? [chunk("IDAT", deflateSync(body))] : []),
    chunk("IEND"),
  ]);
}

test("parseColor/formatColor cover short, full, case, trim and invalid forms", () => {
  assert.deepEqual(parseColor("#fff"), [255, 255, 255]);
  assert.deepEqual(parseColor(" #0aF "), [0, 170, 255]);
  assert.deepEqual(parseColor("#123456"), [18, 52, 86]);
  assert.equal(parseColor("123456"), null);
  assert.equal(parseColor("#12"), null);
  assert.equal(parseColor(null), null);
  assert.equal(formatColor([0, 15, 255]), "#000fff");
});

test("decodeImage decodes ASCII P3 PPM with comments and maxval scaling", () => {
  const ppm = Buffer.from("P3\n# fixture\n2 1\n100\n100 0 50\n0 50 100\n", "ascii");
  const image = decodeImage(ppm, "ascii.ppm");
  assert.equal(image.width, 2);
  assert.equal(image.height, 1);
  assert.deepEqual([...image.pixels], [255, 0, 128, 255, 0, 128, 255, 255]);
});

test("decodeImage decodes binary P6 PPM including CRLF separator and 16-bit samples", () => {
  const eightBit = Buffer.concat([
    Buffer.from("P6\n1 1\n255\r\n", "ascii"),
    Buffer.from([10, 20, 30]),
  ]);
  assert.deepEqual([...decodeImage(eightBit, "p6.ppm").pixels], [10, 20, 30, 255]);

  const samples = Buffer.alloc(6);
  samples.writeUInt16BE(65535, 0);
  samples.writeUInt16BE(32768, 2);
  samples.writeUInt16BE(0, 4);
  const sixteenBit = Buffer.concat([Buffer.from("P6 1 1 65535\n", "ascii"), samples]);
  assert.deepEqual([...decodeImage(sixteenBit, "p6-16.ppm").pixels], [255, 128, 0, 255]);
});

test("decodeImage decodes PNG grayscale/RGB/RGBA and PNG scanline filters", () => {
  const gray = png({ width: 2, height: 1, colorType: 0, rows: [{ data: [10, 200] }] });
  assert.deepEqual([...decodeImage(gray, "gray.png").pixels], [10, 10, 10, 255, 200, 200, 200, 255]);

  const rgba = png({
    width: 2,
    height: 2,
    colorType: 6,
    rows: [
      { filter: 1, data: [10, 20, 30, 255, 251, 241, 231, 6] },
      { filter: 2, data: [10, 20, 30, 0, 10, 20, 30, 40] },
    ],
  });
  const decoded = decodeImage(rgba, "filtered.png");
  assert.deepEqual([...decoded.pixels], [10, 20, 30, 255, 5, 5, 5, 5, 20, 40, 60, 255, 15, 25, 35, 45]);

  const indexedUnsupported = png({ width: 1, height: 1, colorType: 3, rows: [{ data: [0] }] });
  assert.throws(() => decodeImage(indexedUnsupported, "indexed.png"), /indexed\.png: invalid PNG \(PNG color type 3 unsupported\)/);
});

test("decodeImage rejects malformed PNG/PPM and unsupported formats with labeled errors", () => {
  assert.throws(() => decodeImage(Buffer.from("GIF89a"), "gif.bin"), /gif\.bin: unsupported image format/);
  assert.throws(() => decodeImage(png({ width: 1, height: 1, bitDepth: 16, rows: [{ data: [0] }] }), "deep.png"), /invalid PNG \(PNG bit depth 16 unsupported/);
  assert.throws(() => decodeImage(png({ width: 1, height: 1, interlace: 1, rows: [{ data: [0] }] }), "adam7.png"), /interlaced PNG unsupported/);
  assert.throws(() => decodeImage(Buffer.from("P3\n0 1\n255\n", "ascii"), "empty.ppm"), /invalid PPM \(PPM width\/height must be positive integers\)/);
  assert.throws(() => decodeImage(Buffer.from("P3\n1 1\n255\n300 0 0\n", "ascii"), "oob.ppm"), /invalid PPM \(PPM ASCII sample out of range\)/);
  assert.throws(() => decodeImage(Buffer.from("P6\n2 1\n255\nabc", "ascii"), "short.ppm"), /invalid PPM \(PPM binary pixel payload is truncated\)/);
});