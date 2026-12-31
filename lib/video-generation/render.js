// ── Declarative video renderer ───────────────────────────────────────────────
//
// Renders a parsed project into a real video file (`output.avi`, uncompressed
// 24-bit BGR) plus `manifest.json` carrying per-scene and per-frame digests.
// The manifest is the machine-checkable proof of A1: after editing one caption
// and re-rendering, unchanged scenes/motions keep identical digests and only
// the frames covered by that caption change.
//
// Self-hosted render (story us-vg-self-hosted-render):
//   · everything happens on local compute (no external generation service);
//   · a render attempt accepts a wall-clock budget (`budgetSeconds`) and a
//     compute budget (`maxFrames`);
//   · when the budget is exhausted mid-render the attempt throws
//     `RenderIncompleteError` (明确报「渲染未完成」), keeps resumable state in
//     `<outDir>.render-state`, and never publishes a truncated cut;
//   · re-running with the same outDir resumes from the journaled frames and
//     produces a video byte-identical to an uninterrupted render.
//
// Only a fully rendered cut is promoted to the output directory: frames are
// rendered into `<outDir>.render-state/output.part.avi`, then staged and
// swapped in atomically once every frame and the manifest are complete.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { AviWriter } from "./avi.js";
import { DEFAULT_FONT, drawText } from "./font.js";
import { formatColor } from "./media.js";
import { MANIFEST_SCHEMA, prepareProject } from "./project.js";

export const OUTPUT_VIDEO_NAME = "output.avi";
export const OUTPUT_MANIFEST_NAME = "manifest.json";

export const RENDER_STATE_SUFFIX = ".render-state";
export const RENDER_STATE_SCHEMA = "video-generation/render-state/v1";
export const RENDER_STATE_NAME = "state.json";
export const RENDER_PARTIAL_VIDEO_NAME = "output.part.avi";
export const RENDER_FRAMES_JOURNAL = "frames.ndjson";

export class RenderIncompleteError extends Error {
  constructor({
    reason,
    completedFrames,
    totalFrames,
    stateDir,
    budgetSeconds = null,
    maxFrames = null,
    detail = null,
  }) {
    const isTimeout = reason === "timeout";
    const label = isTimeout ? "超时 / render incomplete: timeout" : "算力不足 / render incomplete: compute";
    let cause;
    if (isTimeout) {
      cause = `渲染时长预算 ${budgetSeconds}s 已用尽`;
    } else if (maxFrames !== null) {
      cause = `本次算力预算 ${maxFrames} 帧已用尽`;
    } else {
      cause = "本地算力不足";
    }
    if (detail) cause += `（${detail}）`;
    super(
      `渲染未完成（${label}）：${cause}；已完成 ${completedFrames}/${totalFrames} 帧，未产出成片。` +
        `可续跑状态保留在 ${stateDir}，使用同一 --out 重新发起渲染即可续跑。`,
    );
    this.name = "RenderIncompleteError";
    this.code = "RENDER_INCOMPLETE";
    this.reason = reason;
    this.resumable = true;
    this.completedFrames = completedFrames;
    this.totalFrames = totalFrames;
    this.stateDir = stateDir;
    this.budgetSeconds = budgetSeconds;
    this.maxFrames = maxFrames;
  }
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const round6 = (value) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
};

function normalizeBudget({ budgetSeconds = null, maxFrames = null } = {}) {
  let seconds = null;
  if (budgetSeconds !== undefined && budgetSeconds !== null) {
    if (typeof budgetSeconds !== "number" || !Number.isFinite(budgetSeconds) || budgetSeconds <= 0) {
      const error = new Error("budgetSeconds must be a positive finite number of seconds");
      error.code = "BUDGET_INVALID";
      throw error;
    }
    seconds = budgetSeconds;
  }
  let frames = null;
  if (maxFrames !== undefined && maxFrames !== null) {
    if (!Number.isInteger(maxFrames) || maxFrames < 0) {
      const error = new Error("maxFrames must be a non-negative integer");
      error.code = "BUDGET_INVALID";
      throw error;
    }
    frames = maxFrames;
  }
  return { budgetSeconds: seconds, maxFrames: frames };
}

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

function buildFramePlan(plan, canvas) {
  const items = [];
  for (const scenePlan of plan.scenePlans) {
    for (let local = 0; local < scenePlan.frameCount; local += 1) {
      items.push({
        index: scenePlan.startFrame + local,
        scenePlan,
        localFrame: local,
        localTime: local / canvas.fps,
        motionState: scenePlan.motionStates[local],
        progress: scenePlan.frameCount <= 1 ? 0 : local / (scenePlan.frameCount - 1),
      });
    }
  }
  return items;
}

function statePaths(stateDir) {
  return {
    stateFile: path.join(stateDir, RENDER_STATE_NAME),
    journalFile: path.join(stateDir, RENDER_FRAMES_JOURNAL),
    partialVideo: path.join(stateDir, RENDER_PARTIAL_VIDEO_NAME),
  };
}

function atomicWriteJson(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, filePath);
}

function initStateDir(stateDir) {
  if (existsSync(stateDir)) rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  const paths = statePaths(stateDir);
  writeFileSync(paths.journalFile, "");
  return paths;
}

/**
 * Load resumable state for `stateDir` if it matches the current declaration
 * and resources. Returns null when missing/stale/corrupt; the caller then
 * starts a fresh render. On a valid state, the partial video is truncated to
 * the last journaled frame so a crash mid-write cannot leak a torn frame.
 */
function loadResumeState(stateDir, { inputDigest, canvas, timeline, frameChunkTotal }) {
  const paths = statePaths(stateDir);
  if (!existsSync(paths.stateFile) || !existsSync(paths.partialVideo)) return null;
  let state;
  try {
    state = JSON.parse(readFileSync(paths.stateFile, "utf8"));
  } catch {
    return null;
  }
  if (!state || state.schema !== RENDER_STATE_SCHEMA) return null;
  if (state.project?.inputDigest !== inputDigest) return null;
  if (state.canvas?.width !== canvas.width || state.canvas?.height !== canvas.height) return null;
  if (state.canvas?.fps !== canvas.fps) return null;
  if (state.timeline?.totalFrames !== timeline.totalFrames || state.timeline?.duration !== timeline.duration) {
    return null;
  }
  const headerBytes = state.partial?.headerBytes;
  const storedChunkTotal = state.partial?.frameChunkTotal;
  if (!Number.isInteger(headerBytes) || headerBytes <= 0 || storedChunkTotal !== frameChunkTotal) return null;

  const frames = [];
  if (existsSync(paths.journalFile)) {
    const lines = readFileSync(paths.journalFile, "utf8")
      .split("\n")
      .filter((line) => line.length > 0);
    for (let i = 0; i < lines.length; i += 1) {
      let record;
      try {
        record = JSON.parse(lines[i]);
      } catch {
        if (i === lines.length - 1) break; // torn trailing journal line after a crash
        return null;
      }
      if (!record || record.index !== i) {
        if (i === lines.length - 1) break;
        return null;
      }
      frames.push(record);
    }
  }
  if (frames.length > timeline.totalFrames) return null;
  const expectedBytes = headerBytes + frames.length * frameChunkTotal;
  let size;
  try {
    size = statSync(paths.partialVideo).size;
  } catch {
    return null;
  }
  if (size < expectedBytes) return null;
  if (size > expectedBytes) {
    try {
      truncateSync(paths.partialVideo, expectedBytes);
    } catch {
      return null;
    }
  }
  return { state, frames, completedFrames: frames.length, headerBytes, frameChunkTotal, paths };
}

/**
 * Render a declarative project file to an output directory.
 *
 * Missing resources are rejected during preflight before any output exists.
 * `budgetSeconds` (wall-clock) and `maxFrames` (compute) bound one attempt:
 * exhausting either throws `RenderIncompleteError` with resumable state kept
 * in `<outDir>.render-state` and no output directory published.
 */
export function renderProject({
  projectPath,
  outDir,
  cwd = process.cwd(),
  budgetSeconds = null,
  maxFrames = null,
}) {
  const budget = normalizeBudget({ budgetSeconds, maxFrames });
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
  const rowStride = (canvas.width * 3 + 3) & ~3;
  const frameChunkTotal = 8 + rowStride * canvas.height;
  const stateDir = `${outAbs}${RENDER_STATE_SUFFIX}`;
  const resumed = loadResumeState(stateDir, {
    inputDigest: resources.inputDigest,
    canvas,
    timeline: plan,
    frameChunkTotal,
  });
  if (!resumed && existsSync(stateDir)) rmSync(stateDir, { recursive: true, force: true });

  let writer = null;
  let paths = null;
  let headerBytes = 0;
  let frames = [];
  let staging = null;
  const resumedFrames = resumed ? resumed.completedFrames : 0;

  const writeState = ({ status, reason = null, message = null }) => {
    if (!paths) return;
    atomicWriteJson(paths.stateFile, {
      schema: RENDER_STATE_SCHEMA,
      status,
      project: {
        name: project.name,
        sourceSha256: sha256(Buffer.from(source, "utf8")),
        inputDigest: resources.inputDigest,
      },
      canvas: { width: canvas.width, height: canvas.height, fps: canvas.fps },
      timeline: { totalFrames: plan.totalFrames, duration: plan.duration },
      partial: {
        file: RENDER_PARTIAL_VIDEO_NAME,
        headerBytes,
        frameChunkTotal,
        completedFrames: frames.length,
      },
      framesJournal: RENDER_FRAMES_JOURNAL,
      reason,
      message,
      resumable: status !== "completed",
      updatedAt: new Date().toISOString(),
    });
  };

  try {
    const framePlans = buildFramePlan(plan, canvas);
    if (resumed) {
      frames = resumed.frames;
      headerBytes = resumed.headerBytes;
      paths = resumed.paths;
      writer = new AviWriter(paths.partialVideo, {
        width: canvas.width,
        height: canvas.height,
        fps: canvas.fps,
        totalFrames: plan.totalFrames,
        framesWritten: resumedFrames,
      });
      writer.open();
      writeState({ status: "rendering" });
    } else {
      paths = initStateDir(stateDir);
      writer = new AviWriter(paths.partialVideo, {
        width: canvas.width,
        height: canvas.height,
        fps: canvas.fps,
        totalFrames: plan.totalFrames,
      });
      writer.open();
      headerBytes = writer.bytesWritten;
      frames = [];
      writeState({ status: "rendering" });
    }

    const attemptStart = performance.now();
    let attemptRendered = 0;
    for (let i = frames.length; i < framePlans.length; i += 1) {
      if (budget.maxFrames !== null && attemptRendered >= budget.maxFrames) {
        throw new RenderIncompleteError({
          reason: "compute",
          completedFrames: frames.length,
          totalFrames: plan.totalFrames,
          stateDir,
          maxFrames: budget.maxFrames,
        });
      }
      if (
        budget.budgetSeconds !== null &&
        performance.now() - attemptStart >= budget.budgetSeconds * 1000
      ) {
        throw new RenderIncompleteError({
          reason: "timeout",
          completedFrames: frames.length,
          totalFrames: plan.totalFrames,
          stateDir,
          budgetSeconds: budget.budgetSeconds,
        });
      }
      const framePlan = framePlans[i];
      const scenePlan = framePlan.scenePlan;
      const rendered = renderFrame({
        scene: scenePlan.scene,
        motionState: framePlan.motionState,
        localTime: framePlan.localTime,
        canvas,
        resources,
      });
      const record = {
        index: i,
        sceneId: scenePlan.scene.id,
        sceneIndex: scenePlan.sceneIndex,
        localFrame: framePlan.localFrame,
        time: round6(i / canvas.fps),
        progress: round6(framePlan.progress),
        motion: framePlan.motionState,
        baseDigest: rendered.digests.baseDigest,
        captionDigest: rendered.digests.captionDigest,
        digest: rendered.digests.digest,
      };
      try {
        writer.writeFrame(rendered.full);
        appendFileSync(paths.journalFile, `${JSON.stringify(record)}\n`);
      } catch (error) {
        if (error?.code === "ENOSPC" || error?.code === "EDQUOT") {
          throw new RenderIncompleteError({
            reason: "compute",
            detail: `写入渲染产物失败: ${error.message}`,
            completedFrames: frames.length,
            totalFrames: plan.totalFrames,
            stateDir,
          });
        }
        throw error;
      }
      frames.push(record);
      attemptRendered += 1;
    }
    if (frames.length !== plan.totalFrames) {
      throw new Error(`render ended with ${frames.length}/${plan.totalFrames} frames`);
    }
    writer.close();
    const videoBytes = statSync(paths.partialVideo).size;
    const videoSha256 = hashFile(paths.partialVideo);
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
      render: {
        mode: "self-hosted",
        externalServices: [],
      },
      output: {
        file: OUTPUT_VIDEO_NAME,
        container: "avi",
        videoCodec: "rawvideo-bgr24",
        bytes: videoBytes,
        sha256: videoSha256,
      },
    };
    const parent = path.dirname(outAbs);
    mkdirSync(parent, { recursive: true });
    staging = path.join(
      parent,
      `.${path.basename(outAbs)}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    );
    mkdirSync(staging, { recursive: true });
    renameSync(paths.partialVideo, path.join(staging, OUTPUT_VIDEO_NAME));
    writeFileSync(
      path.join(staging, OUTPUT_MANIFEST_NAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    if (existsSync(outAbs)) rmSync(outAbs, { recursive: true, force: true });
    renameSync(staging, outAbs);
    staging = null;
    try {
      rmSync(stateDir, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
    return {
      outDir: outAbs,
      videoPath: path.join(outAbs, OUTPUT_VIDEO_NAME),
      manifestPath: path.join(outAbs, OUTPUT_MANIFEST_NAME),
      manifest,
      resumedFrames,
    };
  } catch (error) {
    if (writer) writer.abort();
    if (error instanceof RenderIncompleteError) {
      try {
        writeState({ status: "incomplete", reason: error.reason, message: error.message });
      } catch {
        /* keep the original incomplete error */
      }
      throw error;
    }
    if (staging) {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch {
        /* best effort cleanup */
      }
    }
    if (stateDir) {
      try {
        rmSync(stateDir, { recursive: true, force: true });
      } catch {
        /* best effort cleanup */
      }
    }
    throw error;
  }
}