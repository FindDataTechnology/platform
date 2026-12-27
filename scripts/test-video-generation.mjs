// Declarative storyboard / caption / motion renderer tests.
// Story: us-vg-declarative-cut (A1 change one caption -> only that changes;
// A2 missing resource -> named declaration line, no half-rendered output).
//
//   node --test scripts/test-video-generation.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

import {
  DeclarationError,
  MissingResourceError,
  RENDER_STATE_SUFFIX,
  RenderIncompleteError,
  decodeImage,
  lineForPointer,
  normalizeFontDeclaration,
  parseJsonWithLines,
  parseProjectDeclaration,
  renderProject,
} from "../lib/video-generation/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "video-render.mjs");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const tmpDirs = [];

process.on("exit", () => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function checkerPpm(width = 4, height = 4) {
  const samples = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      samples.push((x + y) % 2 === 0 ? "255 0 0" : "0 0 255");
    }
  }
  return `P3\n${width} ${height}\n255\n${samples.join(" ")}\n`;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload), 0);
  return Buffer.concat([length, payload, crc]);
}

function makeRgbaPng(width, height, rgbaRows) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = [];
  for (let y = 0; y < height; y += 1) {
    raw.push(0);
    for (let x = 0; x < width; x += 1) raw.push(...rgbaRows[y][x]);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.from(raw))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function baseProject() {
  return {
    schema: "video-generation/v1",
    name: "declarative-cut",
    canvas: { width: 160, height: 90, fps: 4 },
    assets: { logo: "assets/logo.ppm" },
    scenes: [
      {
        id: "scene-a",
        duration: 0.75,
        background: "#101820",
        motion: { from: { x: -0.1, y: 0 }, to: { x: 0, y: 0 }, easing: "easeOut" },
        layers: [{ type: "image", asset: "logo", x: 10, y: 10, width: 32, height: 32 }],
        captions: [{ id: "cap-a", text: "SCENE ONE", start: 0, end: 0.75, x: 4, y: 68, size: 1, color: "#ffffff" }],
      },
      {
        id: "scene-b",
        duration: 0.75,
        background: "#201810",
        motion: { from: { x: 0, y: 0 }, to: { x: 0.05, y: 0 }, easing: "linear" },
        layers: [{ type: "image", asset: "logo", x: 50, y: 10, width: 32, height: 32 }],
        captions: [{ id: "cap-b", text: "HELLO", start: 0.25, end: 0.5, x: 4, y: 68, size: 2, color: "#ffff00" }],
      },
      {
        id: "scene-c",
        duration: 0.75,
        background: "#081018",
        motion: { from: { x: 0, y: 0.05 }, to: { x: 0, y: 0 }, easing: "easeInOut" },
        layers: [{ type: "image", asset: "logo", x: 100, y: 10, width: 32, height: 32 }],
        captions: [{ id: "cap-c", text: "THE END", start: 0, end: 0.75, x: 4, y: 68, size: 1, color: "#ffffff" }],
      },
    ],
  };
}

function writeProjectDir(project, options = {}) {
  const dir = mkTmp("vg-test-");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", "logo.ppm"), checkerPpm());
  const source = `${JSON.stringify(project, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, "project.json"), source);
  if (options.rawSource) fs.writeFileSync(path.join(dir, "project.json"), options.rawSource);
  return { dir, projectPath: path.join(dir, "project.json") };
}

// Independent AVI reader: parses the RIFF chunks the writer produced and
// reconstructs top-down RGB frames so tests verify the actual bytes on disk,
// not just the manifest.
function readAviFrames(filePath, { allowPartial = false } = {}) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.toString("ascii", 0, 4), "RIFF", "RIFF magic");
  assert.equal(buf.toString("ascii", 8, 12), "AVI ", "AVI form type");
  if (!allowPartial) assert.equal(buf.readUInt32LE(4), buf.length - 8, "RIFF size matches file size");
  const avihAt = buf.indexOf("avih");
  assert.ok(avihAt >= 8, "AVI has avih chunk");
  const avihData = avihAt + 8;
  const declaredFrames = buf.readUInt32LE(avihData + 16);
  const width = buf.readUInt32LE(avihData + 32);
  const height = buf.readUInt32LE(avihData + 36);
  let offset = 12;
  let moviStart = -1;
  let moviSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "LIST") {
      const kind = buf.toString("ascii", offset + 8, offset + 12);
      if (kind === "movi") {
        moviStart = offset + 12;
        moviSize = size - 4;
      }
    }
    offset += 8 + size + (size % 2);
  }
  assert.ok(moviStart >= 0, "AVI has movi list");
  const rowStride = (width * 3 + 3) & ~3;
  const frames = [];
  let cursor = moviStart;
  const moviEnd = moviStart + moviSize;
  while (cursor + 8 <= moviEnd && cursor + 8 <= buf.length) {
    const id = buf.toString("ascii", cursor, cursor + 4);
    const size = buf.readUInt32LE(cursor + 4);
    assert.equal(id, "00db", "frame chunk id");
    const data = buf.subarray(cursor + 8, cursor + 8 + size);
    assert.equal(size, rowStride * height, "frame chunk size");
    const rgb = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      const srcRow = y * rowStride;
      const dstRow = (height - 1 - y) * width * 3;
      for (let x = 0; x < width; x += 1) {
        const s = srcRow + x * 3;
        const d = dstRow + x * 3;
        rgb[d] = data[s + 2];
        rgb[d + 1] = data[s + 1];
        rgb[d + 2] = data[s];
      }
    }
    frames.push(rgb);
    cursor += 8 + size + (size % 2);
  }
  if (!allowPartial) assert.equal(frames.length, declaredFrames, "AVI frame count matches declared");
  return { width, height, declaredFrames, frames };
}

test("parseJsonWithLines reports object-key and array-item declaration lines", () => {
  const source = [
    "{",
    '  "schema": "video-generation/v1",',
    '  "scenes": [',
    "    {",
    '      "id": "s1",',
    '      "captions": [',
    "        {",
    '          "text": "hi"',
    "        }",
    "      ]",
    "    }",
    "  ]",
    "}",
  ].join("\n");
  const { value, lines } = parseJsonWithLines(source, { file: "project.json" });
  assert.equal(value.scenes[0].captions[0].text, "hi");
  assert.equal(lineForPointer(lines, "/schema"), 2);
  assert.equal(lineForPointer(lines, "/scenes"), 3);
  assert.equal(lineForPointer(lines, "/scenes/0/id"), 5);
  assert.equal(lineForPointer(lines, "/scenes/0/captions/0/text"), 8);
  assert.equal(lineForPointer(lines, "/scenes/0/captions"), 6, "array parent resolves to its key line");

  assert.throws(
    () => parseJsonWithLines('{\n  "a": [1, 2,\n}', { file: "project.json" }),
    (error) => error.code === "DECLARATION_SYNTAX" && error.line === 3 && /project\.json:3:1/.test(error.message),
  );
});

test("A1: editing one caption changes only its frames; other scenes and motion stay identical", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const outA = path.join(dir, "out-a");
  const first = renderProject({ projectPath, outDir: outA });

  // Verify the actual AVI bytes match the manifest digests (real artifact path).
  const aviA = readAviFrames(first.videoPath);
  assert.equal(aviA.width, 160);
  assert.equal(aviA.height, 90);
  assert.equal(aviA.declaredFrames, 9);
  assert.equal(aviA.frames.length, 9);
  for (let i = 0; i < aviA.frames.length; i += 1) {
    assert.equal(sha256(aviA.frames[i]), first.manifest.frames[i].digest, `frame ${i} digest is tied to the AVI bytes`);
  }

  // Edit exactly one caption text — same declaration file, same line count.
  const source = fs.readFileSync(projectPath, "utf8");
  const edited = source.replace('"text": "HELLO"', '"text": "WORLD"');
  assert.notEqual(edited, source);
  assert.equal(edited.split("\n").length, source.split("\n").length, "edit only changed one value");
  fs.writeFileSync(projectPath, edited);

  const outB = path.join(dir, "out-b");
  const second = renderProject({ projectPath, outDir: outB });
  const manifestA = first.manifest;
  const manifestB = second.manifest;

  assert.deepEqual(manifestB.canvas, manifestA.canvas);
  assert.deepEqual(manifestB.timeline, manifestA.timeline);
  assert.equal(manifestB.scenes.length, manifestA.scenes.length);

  for (let s = 0; s < manifestA.scenes.length; s += 1) {
    const sceneA = manifestA.scenes[s];
    const sceneB = manifestB.scenes[s];
    assert.equal(sceneB.id, sceneA.id);
    assert.equal(sceneB.startFrame, sceneA.startFrame);
    assert.equal(sceneB.frameCount, sceneA.frameCount);
    assert.equal(sceneB.motionDigest, sceneA.motionDigest, `scene ${sceneA.id} motion unchanged`);
    assert.equal(sceneB.layerDigest, sceneA.layerDigest, `scene ${sceneA.id} layers unchanged`);
    if (sceneA.id === "scene-b") {
      assert.notEqual(sceneB.captionDigest, sceneA.captionDigest, "edited caption digest changed");
      assert.deepEqual(sceneB.motion, sceneA.motion);
    } else {
      assert.equal(sceneB.captionDigest, sceneA.captionDigest, `scene ${sceneA.id} captions unchanged`);
    }
  }

  const changedFrames = [];
  for (let i = 0; i < manifestA.frames.length; i += 1) {
    const frameA = manifestA.frames[i];
    const frameB = manifestB.frames[i];
    assert.equal(frameB.sceneId, frameA.sceneId);
    assert.equal(frameB.time, frameA.time);
    assert.deepEqual(frameB.motion, frameA.motion, `frame ${i} motion unchanged`);
    if (frameA.sceneId === "scene-b" && frameA.localFrame === 1) {
      changedFrames.push(i);
      assert.equal(frameB.baseDigest, frameA.baseDigest, "background + motion layer identical inside edited frame");
      assert.notEqual(frameB.captionDigest, frameA.captionDigest, "caption layer changed");
      assert.notEqual(frameB.digest, frameA.digest, "composited frame changed");
    } else {
      assert.equal(frameB.baseDigest, frameA.baseDigest, `frame ${i} base unchanged`);
      assert.equal(frameB.captionDigest, frameA.captionDigest, `frame ${i} caption unchanged`);
      assert.equal(frameB.digest, frameA.digest, `frame ${i} unchanged`);
    }
  }
  assert.deepEqual(changedFrames, [4], "only scene-b's caption frame (index 4) changed");

  // The two rendered files are both complete videos of identical length; their
  // frame chunks differ only at frame 4.
  const aviB = readAviFrames(second.videoPath);
  assert.equal(aviB.frames.length, 9);
  for (let i = 0; i < aviB.frames.length; i += 1) {
    assert.equal(sha256(aviB.frames[i]), manifestB.frames[i].digest, `re-render frame ${i} digest ties to AVI`);
    if (i === 4) {
      assert.notEqual(sha256(aviB.frames[i]), sha256(aviA.frames[i]), "changed frame differs in AVI bytes");
    } else {
      assert.ok(aviB.frames[i].equals(aviA.frames[i]), `frame ${i} bytes identical across renders`);
    }
  }
  assert.equal(manifestB.output.bytes, manifestA.output.bytes);
  assert.notEqual(manifestB.output.sha256, manifestA.output.sha256);
  assert.notEqual(manifestB.project.sourceSha256, manifestA.project.sourceSha256);
});

test("A2: missing fonts/assets report declaration lines and leave no partial output", () => {
  const dir = mkTmp("vg-missing-");
  const project = {
    schema: "video-generation/v1",
    canvas: { width: 64, height: 36, fps: 2 },
    fonts: {
      body: "assets/fonts/missing.font.json",
    },
    assets: {
      logo: "assets/missing.ppm",
    },
    scenes: [
      {
        id: "s1",
        duration: 0.5,
        captions: [{ text: "X", start: 0, end: 0.5, font: "body" }],
        layers: [{ type: "image", asset: "logo" }],
      },
    ],
  };
  const source = `${JSON.stringify(project, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, "project.json"), source);
  const lines = source.split("\n");
  const fontLine = lines.findIndex((line) => line.includes('"body":')) + 1;
  const assetLine = lines.findIndex((line) => line.includes('"logo":')) + 1;
  const outDir = path.join(dir, "out");

  let caught = null;
  try {
    renderProject({ projectPath: path.join(dir, "project.json"), outDir, cwd: dir });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof MissingResourceError, `expected MissingResourceError, got ${caught}`);
  assert.equal(caught.code, "MISSING_RESOURCES");
  assert.match(caught.message, /missing resource\(s\) in project\.json/);
  assert.match(caught.message, new RegExp(`font "body" at project\\.json:${fontLine} \\(/fonts/body\\): file not found: assets/fonts/missing\\.font\\.json`));
  assert.match(caught.message, new RegExp(`asset "logo" at project\\.json:${assetLine} \\(/assets/logo\\): file not found: assets/missing\\.ppm`));
  const kinds = caught.issues.map((issue) => `${issue.kind}:${issue.key}:${issue.line}`).sort();
  assert.deepEqual(kinds, [`asset:logo:${assetLine}`, `font:body:${fontLine}`].sort());
  assert.equal(fs.existsSync(outDir), false, "no output directory on missing resources");
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes(".tmp-"));
  assert.deepEqual(leftovers, [], "no staging leftovers");

  // Caption referencing an undeclared font points at the caption's own line.
  const undeclared = {
    schema: "video-generation/v1",
    canvas: { width: 64, height: 36, fps: 2 },
    scenes: [
      {
        id: "s1",
        duration: 0.5,
        captions: [{ text: "X", start: 0, end: 0.5, font: "ghost" }],
      },
    ],
  };
  const undeclaredSource = `${JSON.stringify(undeclared, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, "undeclared.json"), undeclaredSource);
  const captionFontLine = undeclaredSource.split("\n").findIndex((line) => line.includes('"font": "ghost"')) + 1;
  assert.throws(
    () => renderProject({ projectPath: path.join(dir, "undeclared.json"), outDir: path.join(dir, "out2"), cwd: dir }),
    (error) =>
      error instanceof MissingResourceError &&
      error.issues.length === 1 &&
      error.issues[0].kind === "font" &&
      error.issues[0].line === captionFontLine &&
      new RegExp(`undeclared\\.json:${captionFontLine} \\(/scenes/0/captions/0/font\\): font is not declared`).test(error.message),
  );
  assert.equal(fs.existsSync(path.join(dir, "out2")), false);
});

test("A2: failed re-render leaves an existing valid cut untouched", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const outDir = path.join(dir, "published");
  const good = renderProject({ projectPath, outDir });
  const before = {
    manifest: sha256(fs.readFileSync(good.manifestPath)),
    video: sha256(fs.readFileSync(good.videoPath)),
  };

  const broken = baseProject();
  broken.assets.logo = "assets/nope.ppm";
  const brokenSource = `${JSON.stringify(broken, null, 2)}\n`;
  fs.writeFileSync(projectPath, brokenSource);
  const logoLine = brokenSource.split("\n").findIndex((line) => line.includes('"logo":')) + 1;
  assert.throws(
    () => renderProject({ projectPath, outDir }),
    (error) => error instanceof MissingResourceError && new RegExp(`project\\.json:${logoLine}`).test(error.message),
  );
  assert.equal(sha256(fs.readFileSync(good.manifestPath)), before.manifest, "existing manifest untouched");
  assert.equal(sha256(fs.readFileSync(good.videoPath)), before.video, "existing video untouched");
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes(".tmp-"));
  assert.deepEqual(leftovers, []);
});

test("custom font resource is loaded and changes caption pixels; PNG asset decodes", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const fontPath = path.join(dir, "assets", "wide.font.json");
  const font = {
    schema: "video-generation/bitmap-font/v1",
    height: 5,
    glyphs: {
      X: ["11111", "10001", "10001", "10001", "11111"],
    },
  };
  fs.writeFileSync(fontPath, `${JSON.stringify(font, null, 2)}\n`);
  const pngPath = path.join(dir, "assets", "block.png");
  const rgba = [
    [
      [255, 255, 255, 255],
      [255, 0, 0, 128],
    ],
    [
      [0, 255, 0, 255],
      [0, 0, 255, 255],
    ],
  ];
  const pngBytes = makeRgbaPng(2, 2, rgba);
  fs.writeFileSync(pngPath, pngBytes);
  const decoded = decodeImage(pngBytes, "block.png");
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 2);
  assert.deepEqual([...decoded.pixels.subarray(0, 4)], [255, 255, 255, 255]);
  assert.deepEqual([...decoded.pixels.subarray(4, 8)], [255, 0, 0, 128]);
  assert.deepEqual([...decoded.pixels.subarray(12, 16)], [0, 0, 255, 255]);

  const project = baseProject();
  project.fonts = { wide: "assets/wide.font.json" };
  project.assets = { logo: "assets/block.png" };
  project.scenes = [
    {
      id: "only",
      duration: 0.5,
      background: "#000000",
      layers: [{ type: "image", asset: "logo", x: 0, y: 0, width: 16, height: 16 }],
      captions: [{ text: "X", start: 0, end: 0.5, x: 4, y: 4, size: 2, font: "wide", color: "#ffffff" }],
    },
  ];
  fs.writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  const withFont = renderProject({ projectPath, outDir: path.join(dir, "wide-out") });

  project.scenes[0].captions[0].font = undefined;
  project.scenes[0].captions[0].text = "X";
  delete project.scenes[0].captions[0].font;
  fs.writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  const builtin = renderProject({ projectPath, outDir: path.join(dir, "builtin-out") });

  assert.notEqual(withFont.manifest.frames[0].captionDigest, builtin.manifest.frames[0].captionDigest);
  assert.equal(withFont.manifest.scenes[0].motionDigest, builtin.manifest.scenes[0].motionDigest);
  assert.equal(withFont.manifest.scenes[0].layerDigest, builtin.manifest.scenes[0].layerDigest, "PNG asset digest is stable");

  const parsedFont = normalizeFontDeclaration(font, "wide.font.json");
  assert.equal(parsedFont.height, 5);
  assert.equal(parsedFont.glyphs.get("X").width, 5);
});

test("invalid declaration errors carry the declaration line", () => {
  const source = [
    "{",
    '  "schema": "video-generation/v1",',
    '  "canvas": { "width": 64, "height": 36 },',
    '  "scenes": [',
    "    {",
    '      "id": "s1",',
    '      "duration": 0.5,',
    '      "background": "not-a-color"',
    "    }",
    "  ]",
    "}",
  ].join("\n");
  assert.throws(
    () => parseProjectDeclaration(source, { file: "project.json" }),
    (error) =>
      error instanceof DeclarationError &&
      error.code === "DECLARATION_INVALID" &&
      error.line === 8 &&
      /project\.json:8 \(\/scenes\/0\/background\): invalid color/.test(error.message),
  );
});

test("CLI renders a project and reports missing resources with declaration lines", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const ok = spawnSync(process.execPath, [CLI, "project.json", "--out", "cli-out"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(ok.status, 0, ok.stderr);
  const summary = JSON.parse(ok.stdout.trim());
  assert.equal(summary.frames, 9);
  assert.ok(fs.existsSync(path.join(dir, "cli-out", "output.avi")));
  assert.ok(fs.existsSync(path.join(dir, "cli-out", "manifest.json")));

  const broken = baseProject();
  delete broken.assets.logo;
  broken.assets.logo = "assets/missing.ppm";
  const brokenSource = `${JSON.stringify(broken, null, 2)}\n`;
  fs.writeFileSync(projectPath, brokenSource);
  const logoLine = brokenSource.split("\n").findIndex((line) => line.includes('"logo":')) + 1;
  const failed = spawnSync(process.execPath, [CLI, "project.json", "--out", "should-not-exist"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(failed.status, 3);
  assert.match(failed.stderr, /missing resource\(s\) in project\.json/);
  assert.ok(failed.stderr.includes(`project.json:${logoLine}`), failed.stderr);
  assert.equal(fs.existsSync(path.join(dir, "should-not-exist")), false);
});

// ── us-vg-self-hosted-render ────────────────────────────────────────────────

test("self-hosted A1: render within budget returns a retrievable cut matching the declaration", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const outDir = path.join(dir, "self-hosted");
  const result = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  const { manifest } = result;
  const declared = baseProject();

  assert.equal(manifest.render.mode, "self-hosted");
  assert.deepEqual(manifest.render.externalServices, []);
  assert.equal(result.resumedFrames, 0);

  // Duration / dimensions match the declaration.
  assert.equal(manifest.canvas.width, declared.canvas.width);
  assert.equal(manifest.canvas.height, declared.canvas.height);
  assert.equal(manifest.canvas.fps, declared.canvas.fps);
  const declaredDuration = declared.scenes.reduce((sum, scene) => sum + scene.duration, 0);
  assert.equal(manifest.timeline.duration, declaredDuration);
  assert.equal(manifest.timeline.totalFrames, 9);
  assert.deepEqual(
    manifest.scenes.map((scene) => scene.duration),
    declared.scenes.map((scene) => scene.duration),
  );

  // The cut is retrievable: readable bytes match the manifest size and hash.
  const videoBytes = fs.readFileSync(result.videoPath);
  assert.equal(videoBytes.length, manifest.output.bytes);
  assert.equal(sha256(videoBytes), manifest.output.sha256);
  const avi = readAviFrames(result.videoPath);
  assert.equal(avi.width, declared.canvas.width);
  assert.equal(avi.height, declared.canvas.height);
  assert.equal(avi.declaredFrames, 9);
  assert.equal(avi.frames.length, 9);
  for (let i = 0; i < avi.frames.length; i += 1) {
    assert.equal(sha256(avi.frames[i]), manifest.frames[i].digest);
  }
  assert.equal(fs.existsSync(`${outDir}${RENDER_STATE_SUFFIX}`), false, "state dir removed after completion");
  assert.deepEqual(fs.readdirSync(outDir).sort(), ["manifest.json", "output.avi"]);
});

test("self-hosted A2: compute budget exhaustion reports 渲染未完成, keeps resumable state, and resumes identically", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const baseline = renderProject({ projectPath, outDir: path.join(dir, "baseline"), budgetSeconds: 30 });
  const outDir = path.join(dir, "cut");
  const stateDir = `${outDir}${RENDER_STATE_SUFFIX}`;

  let caught = null;
  try {
    renderProject({ projectPath, outDir, budgetSeconds: 30, maxFrames: 4 });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof RenderIncompleteError, `expected RenderIncompleteError, got ${caught}`);
  assert.equal(caught.code, "RENDER_INCOMPLETE");
  assert.equal(caught.reason, "compute");
  assert.equal(caught.resumable, true);
  assert.equal(caught.completedFrames, 4);
  assert.equal(caught.totalFrames, 9);
  assert.equal(caught.stateDir, stateDir);
  assert.match(caught.message, /渲染未完成/);
  assert.match(caught.message, /算力不足/);
  assert.match(caught.message, /4\/9/);

  assert.equal(fs.existsSync(outDir), false, "no truncated cut published on incomplete render");
  const state = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
  assert.equal(state.schema, "video-generation/render-state/v1");
  assert.equal(state.status, "incomplete");
  assert.equal(state.reason, "compute");
  assert.equal(state.resumable, true);
  assert.equal(state.partial.completedFrames, 4);
  assert.equal(state.timeline.totalFrames, 9);
  const journal = fs
    .readFileSync(path.join(stateDir, "frames.ndjson"), "utf8")
    .split("\n")
    .filter(Boolean);
  assert.equal(journal.length, 4);
  assert.equal(JSON.parse(journal[3]).index, 3);
  const partial = readAviFrames(path.join(stateDir, "output.part.avi"), { allowPartial: true });
  assert.equal(partial.declaredFrames, 9, "partial header still declares the full timeline");
  assert.equal(partial.frames.length, 4, "partial holds only rendered frames");

  // Resume with a fresh generous budget: starts from frame 4, output identical to baseline.
  const resumed = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  assert.equal(resumed.resumedFrames, 4);
  assert.equal(sha256(fs.readFileSync(resumed.videoPath)), baseline.manifest.output.sha256);
  assert.deepEqual(resumed.manifest.frames, baseline.manifest.frames);
  assert.equal(fs.existsSync(stateDir), false, "state dir cleaned up after resumed completion");
  const avi = readAviFrames(resumed.videoPath);
  assert.equal(avi.frames.length, 9);
});

test("self-hosted A2: timeout reports 渲染未完成, preserves state, resumes byte-identically", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const baseline = renderProject({ projectPath, outDir: path.join(dir, "baseline"), budgetSeconds: 30 });
  const outDir = path.join(dir, "timed-out");
  const stateDir = `${outDir}${RENDER_STATE_SUFFIX}`;

  assert.throws(
    () => renderProject({ projectPath, outDir, budgetSeconds: 1e-6 }),
    (error) =>
      error instanceof RenderIncompleteError &&
      error.reason === "timeout" &&
      error.resumable === true &&
      error.completedFrames < 9 &&
      /渲染未完成/.test(error.message) &&
      /超时/.test(error.message) &&
      error.stateDir === stateDir,
  );
  assert.equal(fs.existsSync(outDir), false, "no output dir on timeout");
  const state = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
  assert.equal(state.status, "incomplete");
  assert.equal(state.reason, "timeout");
  assert.ok(state.partial.completedFrames < 9);
  const journalLines = fs
    .readFileSync(path.join(stateDir, "frames.ndjson"), "utf8")
    .split("\n")
    .filter(Boolean).length;
  assert.equal(journalLines, state.partial.completedFrames);
  assert.equal(
    readAviFrames(path.join(stateDir, "output.part.avi"), { allowPartial: true }).frames.length,
    state.partial.completedFrames,
  );

  const resumed = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  assert.equal(resumed.resumedFrames, state.partial.completedFrames);
  assert.equal(sha256(fs.readFileSync(resumed.videoPath)), baseline.manifest.output.sha256);
  assert.equal(fs.existsSync(stateDir), false);
});

test("self-hosted A2: an incomplete re-render leaves an existing valid cut untouched", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const outDir = path.join(dir, "published");
  const good = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  const before = {
    manifest: sha256(fs.readFileSync(good.manifestPath)),
    video: sha256(fs.readFileSync(good.videoPath)),
  };

  assert.throws(
    () => renderProject({ projectPath, outDir, budgetSeconds: 30, maxFrames: 2 }),
    (error) => error instanceof RenderIncompleteError && error.completedFrames === 2,
  );
  assert.equal(sha256(fs.readFileSync(good.manifestPath)), before.manifest, "existing manifest untouched");
  assert.equal(sha256(fs.readFileSync(good.videoPath)), before.video, "existing video untouched");
  assert.equal(fs.existsSync(`${outDir}${RENDER_STATE_SUFFIX}`), true, "resumable state kept");

  // Editing the declaration invalidates the stale state: resume starts fresh and renders the edit.
  const source = fs.readFileSync(projectPath, "utf8");
  const edited = source.replace('"text": "HELLO"', '"text": "WORLD"');
  assert.notEqual(edited, source);
  fs.writeFileSync(projectPath, edited);
  const rerendered = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  assert.equal(rerendered.resumedFrames, 0, "stale state discarded after declaration change");
  assert.notEqual(sha256(fs.readFileSync(rerendered.videoPath)), before.video);
  assert.equal(fs.existsSync(`${outDir}${RENDER_STATE_SUFFIX}`), false);
});

test("self-hosted A2: torn partial video bytes are truncated to the journal on resume", () => {
  const { dir, projectPath } = writeProjectDir(baseProject());
  const baseline = renderProject({ projectPath, outDir: path.join(dir, "baseline"), budgetSeconds: 30 });
  const outDir = path.join(dir, "torn");
  const stateDir = `${outDir}${RENDER_STATE_SUFFIX}`;
  assert.throws(
    () => renderProject({ projectPath, outDir, maxFrames: 2 }),
    (error) => error instanceof RenderIncompleteError && error.completedFrames === 2,
  );
  fs.appendFileSync(path.join(stateDir, "output.part.avi"), Buffer.alloc(97, 0xaa));
  const resumed = renderProject({ projectPath, outDir, budgetSeconds: 30 });
  assert.equal(resumed.resumedFrames, 2);
  assert.equal(sha256(fs.readFileSync(resumed.videoPath)), baseline.manifest.output.sha256);
});

test("self-hosted: invalid budget arguments are rejected", () => {
  const { projectPath } = writeProjectDir(baseProject());
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
    assert.throws(
      () => renderProject({ projectPath, outDir: "x", budgetSeconds: invalid }),
      (error) => error.code === "BUDGET_INVALID",
      `budgetSeconds=${String(invalid)}`,
    );
  }
  for (const invalid of [-1, 1.5, Number.NaN, "2"]) {
    assert.throws(
      () => renderProject({ projectPath, outDir: "x", maxFrames: invalid }),
      (error) => error.code === "BUDGET_INVALID",
      `maxFrames=${String(invalid)}`,
    );
  }
});

test("self-hosted CLI: incomplete exits 4 with structured status and resumes with the same --out", () => {
  const { dir } = writeProjectDir(baseProject());
  const baseline = spawnSync(process.execPath, [CLI, "project.json", "--out", "baseline", "--budget-seconds", "30"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(baseline.status, 0, baseline.stderr);
  const baselineManifest = JSON.parse(fs.readFileSync(path.join(dir, "baseline", "manifest.json"), "utf8"));

  const incomplete = spawnSync(
    process.execPath,
    [CLI, "project.json", "--out", "cli-resume", "--budget-seconds", "30", "--max-frames", "3"],
    { cwd: dir, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(incomplete.status, 4, incomplete.stderr);
  const summary = JSON.parse(incomplete.stdout.trim());
  assert.equal(summary.status, "incomplete");
  assert.equal(summary.reason, "compute");
  assert.equal(summary.completedFrames, 3);
  assert.equal(summary.totalFrames, 9);
  assert.equal(summary.resumable, true);
  assert.match(incomplete.stderr, /渲染未完成/);
  assert.match(incomplete.stderr, /算力不足/);
  assert.equal(fs.existsSync(path.join(dir, "cli-resume")), false);
  assert.equal(fs.existsSync(path.join(dir, "cli-resume.render-state")), true);

  const resumed = spawnSync(
    process.execPath,
    [CLI, "project.json", "--out", "cli-resume", "--budget-seconds", "30"],
    { cwd: dir, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(resumed.status, 0, resumed.stderr);
  const completeSummary = JSON.parse(resumed.stdout.trim());
  assert.equal(completeSummary.status, "completed");
  assert.equal(completeSummary.resumedFrames, 3);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "cli-resume", "manifest.json"), "utf8"));
  assert.equal(manifest.output.sha256, baselineManifest.output.sha256);
  assert.deepEqual(manifest.frames, baselineManifest.frames);
  assert.equal(fs.existsSync(path.join(dir, "cli-resume.render-state")), false);
});