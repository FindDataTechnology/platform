#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run exits 0); invoked by change acceptance.yaml
// video-generation scenario probes (us-vg-declarative-cut + us-vg-self-hosted-render).
//
// Exercises the real CLI (`scripts/video-render.mjs`) on throwaway declaration
// projects and inspects the produced AVI bytes + manifest:
//   us-vg-declarative-cut A1: edit one caption text -> re-render -> only that
//       caption's frame changes, every other frame stays byte-identical and all
//       scene motion is unchanged.
//   us-vg-declarative-cut A2: declaration references missing font/asset -> named
//       declaration lines in stderr, non-zero exit, and no partial/half-rendered
//       output produced.
//   us-vg-self-hosted-render A1: render a declared project with a duration
//       budget -> retrievable cut whose duration/dimensions match the
//       declaration, with zero external generation-service calls (verified by a
//       preload network/child-process guard + static import-graph scan).
//   us-vg-self-hosted-render A2: compute-budget exhaustion and timeout mid-render
//       -> explicit 「渲染未完成」, resumable state kept, no truncated cut
//       published; resuming with the same --out yields the full cut.
//
// usage: node scripts/test-video-generation-stories.mjs --story <us-vg-declarative-cut|us-vg-self-hosted-render> --scenario A1|A2

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "video-render.mjs");
const arg = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-video-generation-stories.mjs --story <id> --scenario <A1|A2>");
  process.exit(0);
}
const fail = (message) => {
  console.error(`fail ${story}.${scenario}: ${message}`);
  process.exit(1);
};
const ok = (message) => {
  console.log(`pass ${story}.${scenario}: ${message}`);
  process.exit(0);
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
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

function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

const checkerPpm = () => {
  const samples = [];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) samples.push((x + y) % 2 === 0 ? "255 0 0" : "0 0 255");
  }
  return `P3\n4 4\n255\n${samples.join(" ")}\n`;
};

function baseProject() {
  return {
    schema: "video-generation/v1",
    name: "declarative-cut-probe",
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

function writeProject(dir, project) {
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", "logo.ppm"), checkerPpm());
  const source = `${JSON.stringify(project, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, "project.json"), source);
  return source;
}

function runCli(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 60_000 });
}

function readAvi(filePath, { allowPartial = false } = {}) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "AVI ") {
    fail(`${path.basename(filePath)} is not an AVI RIFF file`);
  }
  if (!allowPartial && buf.readUInt32LE(4) !== buf.length - 8) fail("AVI RIFF size does not match file size");
  const avihAt = buf.indexOf("avih");
  if (avihAt < 8) fail("AVI missing avih header");
  const avih = avihAt + 8;
  const declaredFrames = buf.readUInt32LE(avih + 16);
  const width = buf.readUInt32LE(avih + 32);
  const height = buf.readUInt32LE(avih + 36);
  let offset = 12;
  let moviStart = -1;
  let moviSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "LIST" && buf.toString("ascii", offset + 8, offset + 12) === "movi") {
      moviStart = offset + 12;
      moviSize = size - 4;
    }
    offset += 8 + size + (size % 2);
  }
  if (moviStart < 0) fail("AVI missing movi list");
  const rowStride = (width * 3 + 3) & ~3;
  const frames = [];
  let cursor = moviStart;
  const end = moviStart + moviSize;
  while (cursor + 8 <= end && cursor + 8 <= buf.length) {
    const id = buf.toString("ascii", cursor, cursor + 4);
    const size = buf.readUInt32LE(cursor + 4);
    if (id !== "00db") fail(`unexpected AVI frame chunk ${id}`);
    if (size !== rowStride * height) fail(`frame chunk size ${size}, expected ${rowStride * height}`);
    const data = buf.subarray(cursor + 8, cursor + 8 + size);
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
  if (!allowPartial && frames.length !== declaredFrames) fail(`AVI frames ${frames.length} != declared ${declaredFrames}`);
  return { width, height, declaredFrames, frames };
}

const NET_GUARD_SOURCE = `import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import cp from "node:child_process";

const marker = process.env.VG_NET_GUARD_MARKER;
if (marker) fs.writeFileSync(marker, "armed\\n");
const deny = (name) => () => {
  throw new Error("external service call blocked by self-hosted render guard: " + name);
};
globalThis.fetch = deny("fetch");
globalThis.XMLHttpRequest = deny("XMLHttpRequest");
http.request = deny("http.request");
http.get = deny("http.get");
https.request = deny("https.request");
https.get = deny("https.get");
net.connect = deny("net.connect");
net.createConnection = deny("net.createConnection");
tls.connect = deny("tls.connect");
dns.lookup = deny("dns.lookup");
dns.resolve = deny("dns.resolve");
cp.exec = deny("child_process.exec");
cp.execFile = deny("child_process.execFile");
cp.spawn = deny("child_process.spawn");
cp.spawnSync = deny("child_process.spawnSync");
`;

function writeGuard(dir) {
  const guardPath = path.join(dir, "net-guard.mjs");
  fs.writeFileSync(guardPath, NET_GUARD_SOURCE);
  return guardPath;
}

function runCliGuarded(cwd, args, guardPath, markerPath) {
  return spawnSync(process.execPath, ["--import", pathToFileURL(guardPath).href, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, VG_NET_GUARD_MARKER: markerPath },
  });
}

// Static proof of self-hosting: the renderer and CLI import only local modules
// plus an allow-list of pure local builtins; no HTTP/DNS/child-process calls.
function assertNoExternalServiceCalls() {
  const allowedBuiltins = new Set([
    "node:crypto",
    "node:fs",
    "node:path",
    "node:zlib",
    "node:perf_hooks",
  ]);
  const visited = new Set();
  const visit = (filePath) => {
    const abs = path.resolve(filePath);
    if (visited.has(abs)) return;
    visited.add(abs);
    const text = fs.readFileSync(abs, "utf8");
    const importRe = /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g;
    let match = importRe.exec(text);
    while (match !== null) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec.startsWith("node:")) {
        if (!allowedBuiltins.has(spec)) fail(`unexpected builtin import ${spec} in ${path.relative(ROOT, abs)}`);
      } else if (spec.startsWith(".")) {
        visit(path.resolve(path.dirname(abs), spec));
      } else {
        fail(`unexpected external import ${spec} in ${path.relative(ROOT, abs)}`);
      }
      match = importRe.exec(text);
    }
    if (/\brequire\s*\(/.test(text)) fail(`unexpected require() in ${path.relative(ROOT, abs)}`);
    if (/\b(fetch|XMLHttpRequest|WebSocket)\s*\(/.test(text)) {
      fail(`unexpected network call in ${path.relative(ROOT, abs)}`);
    }
  };
  visit(CLI);
  for (const name of fs.readdirSync(path.join(ROOT, "lib", "video-generation"))) {
    if (name.endsWith(".js")) visit(path.join(ROOT, "lib", "video-generation", name));
  }
  return [...visited].map((p) => path.relative(ROOT, p)).sort();
}

const SCENARIOS = {
  "us-vg-declarative-cut.A1": () => {
    const dir = makeTmp("vg-probe-a1-");
    const source = writeProject(dir, baseProject());
    const firstRun = runCli(dir, ["project.json", "--out", "out-a"]);
    if (firstRun.status !== 0) fail(`baseline render failed (exit ${firstRun.status}): ${firstRun.stderr}`);
    const manifestA = JSON.parse(fs.readFileSync(path.join(dir, "out-a", "manifest.json"), "utf8"));
    const aviA = readAvi(path.join(dir, "out-a", "output.avi"));
    if (aviA.width !== 160 || aviA.height !== 90 || aviA.declaredFrames !== 9) {
      fail(`baseline AVI geometry ${aviA.width}x${aviA.height}@${aviA.declaredFrames}f`);
    }
    for (let i = 0; i < aviA.frames.length; i += 1) {
      if (sha256(aviA.frames[i]) !== manifestA.frames[i].digest) fail(`baseline frame ${i} digest != AVI bytes`);
    }

    const edited = source.replace('"text": "HELLO"', '"text": "WORLD"');
    if (edited === source) fail("fixture edit did not find caption text");
    if (edited.split("\n").length !== source.split("\n").length) fail("fixture edit changed line count");
    fs.writeFileSync(path.join(dir, "project.json"), edited);
    const secondRun = runCli(dir, ["project.json", "--out", "out-b"]);
    if (secondRun.status !== 0) fail(`re-render failed (exit ${secondRun.status}): ${secondRun.stderr}`);
    const manifestB = JSON.parse(fs.readFileSync(path.join(dir, "out-b", "manifest.json"), "utf8"));
    const aviB = readAvi(path.join(dir, "out-b", "output.avi"));
    if (JSON.stringify(manifestA.canvas) !== JSON.stringify(manifestB.canvas)) fail("canvas changed");
    if (JSON.stringify(manifestA.timeline) !== JSON.stringify(manifestB.timeline)) fail("timeline changed");
    if (manifestA.scenes.length !== 3 || manifestB.scenes.length !== 3) fail("scene count changed");

    for (let s = 0; s < 3; s += 1) {
      const a = manifestA.scenes[s];
      const b = manifestB.scenes[s];
      if (a.id !== b.id) fail(`scene order changed at ${s}`);
      if (a.motionDigest !== b.motionDigest) fail(`scene ${a.id} motionDigest changed`);
      if (a.layerDigest !== b.layerDigest) fail(`scene ${a.id} layerDigest changed`);
      if (JSON.stringify(a.motion) !== JSON.stringify(b.motion)) fail(`scene ${a.id} motion declaration changed`);
      if (a.id === "scene-b") {
        if (a.captionDigest === b.captionDigest) fail("edited caption digest did not change");
      } else if (a.captionDigest !== b.captionDigest) {
        fail(`unrelated scene ${a.id} captionDigest changed`);
      }
    }

    const changed = [];
    for (let i = 0; i < manifestA.frames.length; i += 1) {
      const a = manifestA.frames[i];
      const b = manifestB.frames[i];
      if (JSON.stringify(a.motion) !== JSON.stringify(b.motion)) fail(`frame ${i} motion changed`);
      if (a.digest === b.digest) {
        if (a.baseDigest !== b.baseDigest || a.captionDigest !== b.captionDigest) fail(`frame ${i} partial drift`);
        if (!aviA.frames[i].equals(aviB.frames[i])) fail(`frame ${i} AVI bytes differ despite equal digest`);
        continue;
      }
      changed.push(i);
      if (a.sceneId !== "scene-b" || a.localFrame !== 1) fail(`unexpected changed frame ${i} (${a.sceneId}#${a.localFrame})`);
      if (a.baseDigest !== b.baseDigest) fail("changed frame base (background+motion) drifted");
      if (a.captionDigest === b.captionDigest) fail("changed frame captionDigest did not change");
      if (aviA.frames[i].equals(aviB.frames[i])) fail("changed frame bytes identical in AVI");
    }
    if (changed.length !== 1 || changed[0] !== 4) fail(`expected only frame 4 to change, got [${changed.join(",")}]`);
    if (aviA.frames.length !== aviB.frames.length) fail("frame count changed");
    for (let i = 0; i < aviB.frames.length; i += 1) {
      if (sha256(aviB.frames[i]) !== manifestB.frames[i].digest) fail(`re-render frame ${i} digest != AVI bytes`);
    }
    if (manifestA.output.bytes !== manifestB.output.bytes) fail("output size changed");
    if (manifestA.output.sha256 === manifestB.output.sha256) fail("output file did not change");
    ok(`edited scene-b caption only changed frame 4 (base/motion digests identical); 8 other frames byte-identical in AVI`);
  },

  "us-vg-declarative-cut.A2": () => {
    const dir = makeTmp("vg-probe-a2-");
    // First produce one valid cut so we can prove a failed re-render leaves no half cut behind.
    writeProject(dir, baseProject());
    const good = runCli(dir, ["project.json", "--out", "existing-out"]);
    if (good.status !== 0) fail(`setup render failed: ${good.stderr}`);
    const existingManifest = sha256(fs.readFileSync(path.join(dir, "existing-out", "manifest.json")));
    const existingVideo = sha256(fs.readFileSync(path.join(dir, "existing-out", "output.avi")));

    const broken = {
      schema: "video-generation/v1",
      canvas: { width: 64, height: 36, fps: 2 },
      fonts: { body: "assets/fonts/missing.font.json" },
      assets: { logo: "assets/missing.ppm" },
      scenes: [
        {
          id: "s1",
          duration: 0.5,
          captions: [{ text: "X", start: 0, end: 0.5, font: "body" }],
          layers: [{ type: "image", asset: "logo" }],
        },
      ],
    };
    const brokenSource = `${JSON.stringify(broken, null, 2)}\n`;
    const lines = brokenSource.split("\n");
    const fontLine = lines.findIndex((line) => line.includes('"body":')) + 1;
    const assetLine = lines.findIndex((line) => line.includes('"logo":')) + 1;
    fs.writeFileSync(path.join(dir, "project.json"), brokenSource);

    const fresh = runCli(dir, ["project.json", "--out", "fresh-out"]);
    if (fresh.status === 0) fail("render with missing resources unexpectedly succeeded");
    const stderr = fresh.stderr ?? "";
    if (!/missing resource/i.test(stderr)) fail(`stderr does not clearly report missing resources: ${stderr}`);
    if (!stderr.includes(`font "body" at project.json:${fontLine}`)) {
      fail(`stderr missing font declaration line ${fontLine}: ${stderr}`);
    }
    if (!stderr.includes(`asset "logo" at project.json:${assetLine}`)) {
      fail(`stderr missing asset declaration line ${assetLine}: ${stderr}`);
    }
    if (fs.existsSync(path.join(dir, "fresh-out"))) fail("fresh-out was created despite missing resources");
    const leftovers = fs.readdirSync(dir).filter((name) => name.includes(".tmp-"));
    if (leftovers.length > 0) fail(`staging leftovers after failed render: ${leftovers.join(", ")}`);

    const rerender = runCli(dir, ["project.json", "--out", "existing-out"]);
    if (rerender.status === 0) fail("failed re-render unexpectedly succeeded");
    if (!rerender.stderr.includes(`project.json:${fontLine}`)) fail("re-render error lost declaration line");
    if (sha256(fs.readFileSync(path.join(dir, "existing-out", "manifest.json"))) !== existingManifest) {
      fail("existing manifest was modified by failed re-render");
    }
    if (sha256(fs.readFileSync(path.join(dir, "existing-out", "output.avi"))) !== existingVideo) {
      fail("existing output video was modified by failed re-render");
    }
    ok(`missing font (line ${fontLine}) and asset (line ${assetLine}) named in stderr; no fresh output, existing cut untouched`);
  },

  "us-vg-self-hosted-render.A1": () => {
    const dir = makeTmp("vg-selfhosted-a1-");
    writeProject(dir, baseProject());
    const guardPath = writeGuard(dir);
    const markerPath = path.join(dir, "guard-armed.txt");

    // Self-hosted proof 1 (static): imports stay inside lib/video-generation + pure local builtins.
    const scanned = assertNoExternalServiceCalls();

    // Self-hosted proof 2 (runtime): render succeeds with every outbound call primitive wired to throw.
    const run = runCliGuarded(
      dir,
      ["project.json", "--out", "out-a", "--budget-seconds", "30"],
      guardPath,
      markerPath,
    );
    if (run.status !== 0) fail(`budgeted render failed (exit ${run.status}): ${run.stderr}`);
    if (!fs.existsSync(markerPath)) fail("network guard preload did not arm before render");

    const summary = JSON.parse(run.stdout.trim());
    if (summary.status !== "completed") fail(`unexpected summary status ${summary.status}`);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "out-a", "manifest.json"), "utf8"));
    const declared = baseProject();

    if (manifest.canvas.width !== declared.canvas.width || manifest.canvas.height !== declared.canvas.height) {
      fail(`manifest canvas ${manifest.canvas.width}x${manifest.canvas.height} != declared ${declared.canvas.width}x${declared.canvas.height}`);
    }
    if (manifest.canvas.fps !== declared.canvas.fps) fail("manifest fps != declared fps");
    const declaredDuration = declared.scenes.reduce((sum, scene) => sum + scene.duration, 0);
    if (Math.abs(manifest.timeline.duration - declaredDuration) > 1e-9) {
      fail(`manifest duration ${manifest.timeline.duration} != declared ${declaredDuration}`);
    }
    if (manifest.scenes.length !== declared.scenes.length) fail("manifest scene count != declared");
    for (let i = 0; i < declared.scenes.length; i += 1) {
      const scene = manifest.scenes[i];
      const decl = declared.scenes[i];
      if (scene.id !== decl.id || scene.duration !== decl.duration) fail(`scene ${i} id/duration differs from declaration`);
      if (scene.frameCount !== Math.round(decl.duration * declared.canvas.fps)) fail(`scene ${decl.id} frameCount mismatch`);
    }

    // Cut is retrievable: real AVI bytes match the manifest output hash/size + declared geometry.
    const videoPath = path.join(dir, "out-a", "output.avi");
    const videoBytes = fs.readFileSync(videoPath);
    if (videoBytes.length !== manifest.output.bytes) fail("output.avi size != manifest.output.bytes");
    if (sha256(videoBytes) !== manifest.output.sha256) fail("output.avi sha256 != manifest.output.sha256");
    const avi = readAvi(videoPath);
    if (avi.width !== declared.canvas.width || avi.height !== declared.canvas.height) {
      fail(`AVI geometry ${avi.width}x${avi.height} != declared ${declared.canvas.width}x${declared.canvas.height}`);
    }
    if (avi.declaredFrames !== manifest.timeline.totalFrames || avi.frames.length !== manifest.timeline.totalFrames) {
      fail(`AVI frames ${avi.frames.length}/${avi.declaredFrames} != timeline ${manifest.timeline.totalFrames}`);
    }
    for (let i = 0; i < avi.frames.length; i += 1) {
      if (sha256(avi.frames[i]) !== manifest.frames[i].digest) fail(`frame ${i} digest != AVI bytes`);
    }
    if (manifest.render?.mode !== "self-hosted" || (manifest.render?.externalServices ?? []).length !== 0) {
      fail("manifest does not declare self-hosted render with zero external services");
    }
    if (fs.existsSync(path.join(dir, "out-a.render-state"))) fail("render state left behind after completion");
    const outEntries = fs.readdirSync(path.join(dir, "out-a")).sort().join(",");
    if (outEntries !== "manifest.json,output.avi") fail(`unexpected output entries: ${outEntries}`);
    ok(
      `budgeted self-hosted render produced ${manifest.timeline.duration}s ${avi.width}x${avi.height} cut with ${avi.frames.length} frames; ` +
        `0 external calls (guard armed, ${scanned.length} local modules scanned)`,
    );
  },

  "us-vg-self-hosted-render.A2": () => {
    const dir = makeTmp("vg-selfhosted-a2-");
    writeProject(dir, baseProject());
    const baseline = runCli(dir, ["project.json", "--out", "baseline", "--budget-seconds", "30"]);
    if (baseline.status !== 0) fail(`baseline render failed (exit ${baseline.status}): ${baseline.stderr}`);
    const baselineManifest = JSON.parse(fs.readFileSync(path.join(dir, "baseline", "manifest.json"), "utf8"));
    const stateDir = path.join(dir, "cut.render-state");

    // Attempt 1: compute budget exhausted after 4 of 9 frames.
    const computeRun = runCli(dir, ["project.json", "--out", "cut", "--budget-seconds", "30", "--max-frames", "4"]);
    if (computeRun.status !== 4) fail(`expected exit 4 on compute exhaustion, got ${computeRun.status}: ${computeRun.stderr}`);
    if (!/渲染未完成/.test(computeRun.stderr)) fail(`stderr missing 「渲染未完成」: ${computeRun.stderr}`);
    if (!/算力不足/.test(computeRun.stderr)) fail(`stderr missing 算力不足: ${computeRun.stderr}`);
    const computeSummary = JSON.parse(computeRun.stdout.trim());
    if (computeSummary.status !== "incomplete" || computeSummary.reason !== "compute") {
      fail(`unexpected compute summary: ${computeRun.stdout}`);
    }
    if (computeSummary.completedFrames !== 4 || computeSummary.totalFrames !== 9 || computeSummary.resumable !== true) {
      fail(`unexpected compute progress: ${computeRun.stdout}`);
    }
    if (fs.existsSync(path.join(dir, "cut"))) fail("truncated cut delivered on compute exhaustion");
    if (!fs.existsSync(path.join(stateDir, "state.json"))) fail("resumable state missing after compute exhaustion");
    const state1 = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
    if (state1.status !== "incomplete" || state1.reason !== "compute" || state1.resumable !== true) {
      fail("state.json does not mark incomplete/resumable compute stop");
    }
    if (state1.partial.completedFrames !== 4 || state1.timeline.totalFrames !== 9) fail("state completedFrames mismatch");
    const journal1 = fs.readFileSync(path.join(stateDir, "frames.ndjson"), "utf8").split("\n").filter(Boolean);
    if (journal1.length !== 4 || JSON.parse(journal1[3]).index !== 3) fail("journal does not hold exactly frames 0..3");
    const partial = readAvi(path.join(stateDir, "output.part.avi"), { allowPartial: true });
    if (partial.declaredFrames !== 9 || partial.frames.length !== 4) {
      fail(`partial AVI frames ${partial.frames.length}/${partial.declaredFrames} expected 4/9`);
    }

    // Attempt 2: timeout mid-render with a microscopic duration budget.
    const timeoutRun = runCli(dir, ["project.json", "--out", "cut", "--budget-seconds", "0.000001"]);
    if (timeoutRun.status !== 4) fail(`expected exit 4 on timeout, got ${timeoutRun.status}: ${timeoutRun.stderr}`);
    if (!/渲染未完成/.test(timeoutRun.stderr)) fail(`stderr missing 「渲染未完成」: ${timeoutRun.stderr}`);
    if (!/超时/.test(timeoutRun.stderr)) fail(`stderr missing 超时: ${timeoutRun.stderr}`);
    const timeoutSummary = JSON.parse(timeoutRun.stdout.trim());
    if (timeoutSummary.status !== "incomplete" || timeoutSummary.reason !== "timeout") {
      fail(`unexpected timeout summary: ${timeoutRun.stdout}`);
    }
    if (timeoutSummary.completedFrames < 4 || timeoutSummary.completedFrames >= 9) {
      fail(`timeout attempt progress out of range: ${timeoutRun.stdout}`);
    }
    if (fs.existsSync(path.join(dir, "cut"))) fail("truncated cut delivered on timeout");
    const state2 = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
    if (state2.status !== "incomplete" || state2.reason !== "timeout" || state2.resumable !== true) {
      fail("state.json does not mark incomplete/resumable timeout stop");
    }
    if (state2.partial.completedFrames !== timeoutSummary.completedFrames) fail("state completedFrames != timeout progress");
    const journal2 = fs.readFileSync(path.join(stateDir, "frames.ndjson"), "utf8").split("\n").filter(Boolean);
    if (journal2.length !== state2.partial.completedFrames) fail("journal length != state completedFrames");

    // Attempt 3: resume with the same --out finishes from the journaled frame.
    const resumeRun = runCli(dir, ["project.json", "--out", "cut", "--budget-seconds", "30"]);
    if (resumeRun.status !== 0) fail(`resume failed (exit ${resumeRun.status}): ${resumeRun.stderr}`);
    const resumeSummary = JSON.parse(resumeRun.stdout.trim());
    if (resumeSummary.status !== "completed") fail(`resume did not complete: ${resumeRun.stdout}`);
    if (resumeSummary.resumedFrames !== state2.partial.completedFrames) {
      fail(`resume did not continue from checkpoint ${state2.partial.completedFrames} (got ${resumeSummary.resumedFrames})`);
    }
    if (fs.existsSync(stateDir)) fail("resumable state dir not cleaned after completion");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "cut", "manifest.json"), "utf8"));
    const avi = readAvi(path.join(dir, "cut", "output.avi"));
    if (avi.width !== 160 || avi.height !== 90 || avi.frames.length !== 9) {
      fail(`resumed AVI geometry ${avi.width}x${avi.height}@${avi.frames.length}f`);
    }
    if (manifest.output.sha256 !== baselineManifest.output.sha256) {
      fail("resumed output.avi is not byte-identical to an uninterrupted render");
    }
    if (JSON.stringify(manifest.frames) !== JSON.stringify(baselineManifest.frames)) {
      fail("resumed manifest frames differ from an uninterrupted render");
    }
    ok(
      `compute stop at 4/9 + timeout at ${state2.partial.completedFrames}/9 both reported 「渲染未完成」 with resumable state; ` +
        `resume from ${resumeSummary.resumedFrames} produced byte-identical full cut`,
    );
  },
};

const check = SCENARIOS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
try {
  check();
} catch (error) {
  fail(error?.stack ?? String(error));
}