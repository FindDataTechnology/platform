// ── Declarative video renderer ───────────────────────────────────────────────
//
// Renders a parsed project into a real video file (`output.avi`, uncompressed
// 24-bit BGR) plus `manifest.json` carrying per-scene and per-frame digests.
// The manifest is the machine-checkable proof of A1: after editing one caption
// and re-rendering, unchanged scenes/motions keep identical digests and only
// the frames covered by that caption change.
//
// Output is staged in a sibling temp directory and swapped in atomically only
// after every frame and the manifest are written — a failed render never
// leaves a half-written cut behind.

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { AviWriter } from "./avi.js";
import { DEFAULT_FONT, drawText } from "./font.js";
import { formatColor } from "./media.js";
import { MANIFEST_SCHEMA, prepareProject } from "./project.js";

export const OUTPUT_VIDEO_NAME = "output.avi";
export const OUTPUT_MANIFEST_NAME = "manifest.json";

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const round6 = (value) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
};

function ease(kind, t) {
  const p = Math.min(1, Math.max(0, t));
  if (kind === "easeIn") return p * p;
  if (kind === "easeOut") return 1 - (1 - p) * (1 - p);
  if (kind === "easeInOut") return p < 0.5 ? 2 * p * p : 1 - ((-2 * p + 2) ** 2) / 2;
  return p;
}

export function motionStateAt(motion, progress, canvas) {
  const t = ease(motion.easing, progress);
  const lerp = (a, b) => a + (b - a) * t;
  return {
    x: round6(lerp(motion.from.x, motion.to.x) * canvas.width),
    y: round6(lerp(motion.from.y, motion.to.y) * canvas.height),
    scale: round6(lerp(motion.from.scale, motion.to.scale)),
    opacity: round6(Math.min(1, Math.max(0, lerp(motion.from.opacity, motion.to.opacity)))),
  };
}

function fillBackground(buffer, color, pixelCount) {
  for (let p = 0; p < pixelCount; p += 1) {
    const at = p * 3;
    buffer[at] = color[0];
    buffer[at + 1] = color[1];
    buffer[at + 2] = color[2];
  }
}

function drawImageLayer(buffer, canvas, layer, image, motionState) {
  const baseWidth = layer.width ?? image.width;
  const baseHeight = layer.height ?? image.height;
  const scale = motionState.scale;
  const destWidth = baseWidth * scale;
  const destHeight = baseHeight * scale;
  const x0 = layer.x + motionState.x + (baseWidth - destWidth) / 2;
  const y0 = layer.y + motionState.y + (baseHeight - destHeight) / 2;
  const xStart = Math.max(0, Math.floor(x0));
  const xEnd = Math.min(canvas.width, Math.ceil(x0 + destWidth));
  const yStart = Math.max(0, Math.floor(y0));
  const yEnd = Math.min(canvas.height, Math.ceil(y0 + destHeight));
  const layerAlpha = layer.opacity * motionState.opacity;
  if (layerAlpha <= 0) return;
  for (let py = yStart; py < yEnd; py += 1) {
    const sy = Math.floor((py + 0.5 - y0) / scale);
    if (sy < 0 || sy >= image.height) continue;
    for (let px = xStart; px < xEnd; px += 1) {
      const sx = Math.floor((px + 0.5 - x0) / scale);
      if (sx < 0 || sx >= image.width) continue;
      const source = (sy * image.width + sx) * 4;
      const alpha = layerAlpha * (image.pixels[source + 3] / 255);
      if (alpha <= 0) continue;
      const dest = (py * canvas.width + px) * 3;
      const r = image.pixels[source];
      const g = image.pixels[source + 1];
      const b = image.pixels[source + 2];
      if (alpha >= 1) {
        buffer[dest] = r;
        buffer[dest + 1] = g;
        buffer[dest + 2] = b;
      } else {
        buffer[dest] = Math.round(r * alpha + buffer[dest] * (1 - alpha));
        buffer[dest + 1] = Math.round(g * alpha + buffer[dest + 1] * (1 - alpha));
        buffer[dest + 2] = Math.round(b * alpha + buffer[dest + 2] * (1 - alpha));
      }
    }
  }
}

function renderFrame({ scene, motionState, localTime, canvas, resources }) {
  const { width, height } = canvas;
  const pixelCount = width * height;
  const base = new Uint8Array(pixelCount * 3);
  fillBackground(base, scene.background, pixelCount);
  for (const layer of scene.layers) {
    const image = resources.images.get(layer.asset);
    drawImageLayer(base, canvas, layer, image, motionState);
  }
  const captionMask = new Uint8Array(pixelCount * 4);
  const full = base.slice();
  for (const caption of scene.captions) {
    if (localTime + 1e-9 < caption.start || localTime + 1e-9 >= caption.end) continue;
    const font = caption.font ? resources.fonts.get(caption.font) : DEFAULT_FONT;
    const options = {
      x: caption.x,
      y: caption.y,
      scale: caption.size,
      color: caption.color,
      font,
    };
    drawText(captionMask, 4, width, height, caption.text, options);
    drawText(full, 3, width, height, caption.text, options);
  }
  return {
    base,
    full,
    digests: {
      baseDigest: sha256(base),
      captionDigest: sha256(captionMask),
      digest: sha256(full),
    },
  };
}

function hashFile(filePath) {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const chunk = Buffer.alloc(64 * 1024);
    while (true) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function normalizeLayersForDigest(layers, resources) {
  return layers.map((layer) => {
    const normalized = { ...layer, assetSha256: resources.images.get(layer.asset).sha256 };
    delete normalized.pointer;
    delete normalized.assetPointer;
    return normalized;
  });
}

function normalizeCaptionsForDigest(captions) {
  return captions.map((caption) => {
    const normalized = { ...caption, color: formatColor(caption.color) };
    delete normalized.pointer;
    delete normalized.fontPointer;
    return normalized;
  });
}

export function buildRenderPlan(project, resources) {
  const { canvas } = project;
  const { width, height, fps } = canvas;
  let globalFrame = 0;
  const scenePlans = project.scenes.map((scene, sceneIndex) => {
    const frameCount = Math.max(1, Math.round(scene.duration * fps));
    const startFrame = globalFrame;
    globalFrame += frameCount;
    const motionStates = [];
    for (let local = 0; local < frameCount; local += 1) {
      const progress = frameCount <= 1 ? 0 : local / (frameCount - 1);
      motionStates.push(motionStateAt(scene.motion, progress, { width, height }));
    }
    const motionDigest = sha256(JSON.stringify({ motion: scene.motion, states: motionStates }));
    const layerDigest = sha256(JSON.stringify(normalizeLayersForDigest(scene.layers, resources)));
    const captionDigest = sha256(JSON.stringify(normalizeCaptionsForDigest(scene.captions)));
    return {
      scene,
      sceneIndex,
      startFrame,
      frameCount,
      motionStates,
      motionDigest,
      layerDigest,
      captionDigest,
    };
  });
  return {
    totalFrames: globalFrame,
    duration: round6(globalFrame / fps),
    scenePlans,
  };
}

/**
 * Render a declarative project file to an output directory.
 * Missing resources are rejected during preflight before any output exists.
 */
export function renderProject({ projectPath, outDir, cwd = process.cwd() }) {
  const projectAbs = path.resolve(cwd, projectPath);
  const relativeProject = path.relative(cwd, projectAbs);
  const displayFile =
    relativeProject && !relativeProject.startsWith("..") && !path.isAbsolute(relativeProject)
      ? relativeProject
      : path.basename(projectAbs);
  const source = readFileSync(projectAbs, "utf8");
  const { project, resources } = prepareProject(source, {
    file: displayFile,
    rootDir: path.dirname(projectAbs),
  });
  const canvas = project.canvas;
  const plan = buildRenderPlan(project, resources);
  const outAbs = path.resolve(cwd, outDir);
  if (outAbs === path.dirname(projectAbs) || projectAbs.startsWith(`${outAbs}${path.sep}`)) {
    const error = new Error(
      `refusing to render into ${outAbs}: output directory must not contain the project file`,
    );
    error.code = "OUTPUT_UNSAFE";
    throw error;
  }
  const parent = path.dirname(outAbs);
  mkdirSync(parent, { recursive: true });
  const staging = path.join(
    parent,
    `.${path.basename(outAbs)}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(staging, { recursive: true });
  const stagingVideo = path.join(staging, OUTPUT_VIDEO_NAME);
  const writer = new AviWriter(stagingVideo, {
    width: canvas.width,
    height: canvas.height,
    fps: canvas.fps,
    totalFrames: plan.totalFrames,
  });
  const frames = [];
  try {
    writer.open();
    for (const scenePlan of plan.scenePlans) {
      const { scene } = scenePlan;
      for (let local = 0; local < scenePlan.frameCount; local += 1) {
        const globalIndex = scenePlan.startFrame + local;
        const localTime = local / canvas.fps;
        const motionState = scenePlan.motionStates[local];
        const rendered = renderFrame({ scene, motionState, localTime, canvas, resources });
        writer.writeFrame(rendered.full);
        const progress = scenePlan.frameCount <= 1 ? 0 : local / (scenePlan.frameCount - 1);
        frames.push({
          index: globalIndex,
          sceneId: scene.id,
          sceneIndex: scenePlan.sceneIndex,
          localFrame: local,
          time: round6(globalIndex / canvas.fps),
          progress: round6(progress),
          motion: motionState,
          baseDigest: rendered.digests.baseDigest,
          captionDigest: rendered.digests.captionDigest,
          digest: rendered.digests.digest,
        });
      }
    }
    writer.close();
    const videoBytes = statSync(stagingVideo).size;
    const videoSha256 = hashFile(stagingVideo);
    const manifest = {
      schema: MANIFEST_SCHEMA,
      project: {
        name: project.name,
        schema: project.schema,
        source: displayFile,
        sourceSha256: sha256(Buffer.from(source, "utf8")),
      },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        fps: canvas.fps,
        pixelFormat: "rgb24",
      },
      timeline: {
        totalFrames: plan.totalFrames,
        duration: plan.duration,
      },
      scenes: plan.scenePlans.map((scenePlan) => ({
        id: scenePlan.scene.id,
        index: scenePlan.sceneIndex,
        startFrame: scenePlan.startFrame,
        frameCount: scenePlan.frameCount,
        duration: scenePlan.scene.duration,
        background: formatColor(scenePlan.scene.background),
        motion: scenePlan.scene.motion,
        motionDigest: scenePlan.motionDigest,
        layerDigest: scenePlan.layerDigest,
        captionDigest: scenePlan.captionDigest,
      })),
      frames,
      output: {
        file: OUTPUT_VIDEO_NAME,
        container: "avi",
        videoCodec: "rawvideo-bgr24",
        bytes: videoBytes,
        sha256: videoSha256,
      },
    };
    writeFileSync(path.join(staging, OUTPUT_MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
    if (existsSync(outAbs)) rmSync(outAbs, { recursive: true, force: true });
    renameSync(staging, outAbs);
    return {
      outDir: outAbs,
      videoPath: path.join(outAbs, OUTPUT_VIDEO_NAME),
      manifestPath: path.join(outAbs, OUTPUT_MANIFEST_NAME),
      manifest,
    };
  } catch (error) {
    writer.abort();
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
    throw error;
  }
}