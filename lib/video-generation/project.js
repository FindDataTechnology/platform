// ── Declarative video project: parse, validate, preflight resources ─────────
//
// A project file (`project.json`) declares canvas, scenes, motion, image layers
// and captions. Everything is data — no timeline editor state. Preflight
// resolves and validates *every* resource reference (fonts and assets) before
// any output is created, so A2 (missing resource -> named declaration line, no
// half-rendered cut) holds by construction.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { normalizeFontDeclaration } from "./font.js";
import {
  escapeJsonPointerSegment,
  lineForPointer,
  parseJsonWithLines,
} from "./json-lines.js";
import { decodeImage, formatColor, parseColor } from "./media.js";

export const PROJECT_SCHEMA = "video-generation/v1";
export const MANIFEST_SCHEMA = "video-generation/render-manifest/v1";

export class DeclarationError extends Error {
  constructor(message, { code = "DECLARATION_INVALID", file, line, path: pointer } = {}) {
    const where = file ? `${file}${line !== undefined ? `:${line}` : ""}` : "<project>";
    super(`${where}${pointer ? ` (${pointer})` : ""}: ${message}`);
    this.name = "DeclarationError";
    this.code = code;
    this.file = file ?? null;
    this.line = line ?? null;
    this.path = pointer ?? null;
  }
}

export class MissingResourceError extends Error {
  constructor(file, issues) {
    const sorted = [...issues].sort((a, b) => a.line - b.line || a.path.localeCompare(b.path));
    const lines = sorted.map(
      (issue) => `  - ${issue.kind} "${issue.key}" at ${file}:${issue.line} (${issue.path}): ${issue.detail}`,
    );
    super(`missing resource(s) in ${file}:\n${lines.join("\n")}`);
    this.name = "MissingResourceError";
    this.code = "MISSING_RESOURCES";
    this.file = file;
    this.issues = sorted;
  }
}

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const IDENTITY_STATE = Object.freeze({ x: 0, y: 0, scale: 1, opacity: 1 });
const EASINGS = new Set(["linear", "easeIn", "easeOut", "easeInOut"]);

function normalizeMotionState(raw, pointer, fail) {
  if (raw === undefined) return { ...IDENTITY_STATE };
  if (!isPlainObject(raw)) fail(pointer, "motion state must be an object with x/y/scale/opacity");
  const out = { ...IDENTITY_STATE };
  for (const key of ["x", "y", "scale", "opacity"]) {
    if (raw[key] === undefined) continue;
    const value = raw[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      fail(`${pointer}/${key}`, `${key} must be a finite number`);
    }
    if (key === "scale" && value <= 0) fail(`${pointer}/${key}`, "scale must be greater than 0");
    if (key === "opacity" && (value < 0 || value > 1)) fail(`${pointer}/${key}`, "opacity must be between 0 and 1");
    out[key] = value;
  }
  return out;
}

function normalizeMotion(raw, pointer, fail) {
  if (raw === undefined) {
    return { from: { ...IDENTITY_STATE }, to: { ...IDENTITY_STATE }, easing: "linear" };
  }
  if (!isPlainObject(raw)) fail(pointer, "motion must be an object ({ from, to, easing })");
  const easing = raw.easing ?? "linear";
  if (!EASINGS.has(easing)) {
    fail(`${pointer}/easing`, `easing must be one of ${[...EASINGS].join(", ")}`);
  }
  const from = normalizeMotionState(raw.from, `${pointer}/from`, fail);
  const to = normalizeMotionState(raw.to, `${pointer}/to`, fail);
  return { from, to, easing };
}

function normalizeLayers(raw, pointer, fail) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(pointer, "layers must be an array");
  return raw.map((item, itemIndex) => {
    const itemPointer = `${pointer}/${itemIndex}`;
    if (!isPlainObject(item)) fail(itemPointer, "layer must be an object");
    const type = item.type ?? "image";
    if (type !== "image") fail(`${itemPointer}/type`, `unsupported layer type ${JSON.stringify(type)} (expected "image")`);
    if (typeof item.asset !== "string" || item.asset.trim() === "") {
      fail(`${itemPointer}/asset`, "layer.asset must be a non-empty asset id");
    }
    const numberField = (key, fallback, { min = -Infinity, max = Infinity } = {}) => {
      if (item[key] === undefined) return fallback;
      const value = item[key];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(`${itemPointer}/${key}`, `${key} must be a finite number`);
      }
      if (value < min || value > max) fail(`${itemPointer}/${key}`, `${key} is out of range`);
      return value;
    };
    const opacity = numberField("opacity", 1, { min: 0, max: 1 });
    return {
      type: "image",
      asset: item.asset,
      assetPointer: `${itemPointer}/asset`,
      x: numberField("x", 0),
      y: numberField("y", 0),
      width: item.width === undefined ? null : numberField("width", null, { min: 0.0001 }),
      height: item.height === undefined ? null : numberField("height", null, { min: 0.0001 }),
      opacity,
      pointer: itemPointer,
    };
  });
}

function normalizeCaptions(raw, pointer, fail, duration, canvas) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(pointer, "captions must be an array");
  return raw.map((item, itemIndex) => {
    const itemPointer = `${pointer}/${itemIndex}`;
    if (!isPlainObject(item)) fail(itemPointer, "caption must be an object");
    if (typeof item.text !== "string") fail(`${itemPointer}/text`, "caption.text must be a string");
    const start = item.start ?? 0;
    const end = item.end ?? duration;
    if (typeof start !== "number" || !Number.isFinite(start) || start < 0) {
      fail(`${itemPointer}/start`, "caption.start must be a non-negative number of seconds");
    }
    if (typeof end !== "number" || !Number.isFinite(end) || end <= start) {
      fail(`${itemPointer}/end`, "caption.end must be a number greater than start");
    }
    if (start >= duration) {
      fail(`${itemPointer}/start`, `caption.start (${start}) must be before scene end (${duration})`);
    }
    if (end > duration + 1e-9) {
      fail(`${itemPointer}/end`, `caption.end (${end}) exceeds scene duration (${duration})`);
    }
    let font = null;
    let fontPointer = null;
    if (item.font !== undefined) {
      if (typeof item.font !== "string" || item.font.trim() === "") {
        fail(`${itemPointer}/font`, "caption.font must be a non-empty font id");
      }
      font = item.font;
      fontPointer = `${itemPointer}/font`;
    }
    const size = item.size ?? 2;
    if (!Number.isInteger(size) || size < 1 || size > 16) {
      fail(`${itemPointer}/size`, "caption.size must be an integer between 1 and 16");
    }
    let color = [255, 255, 255];
    if (item.color !== undefined) {
      const parsed = parseColor(item.color);
      if (!parsed) fail(`${itemPointer}/color`, `invalid color ${JSON.stringify(item.color)} (use #rrggbb)`);
      color = parsed;
    }
    const x = item.x ?? 8;
    const y = item.y ?? Math.max(0, Math.round(canvas.height * 0.8));
    if (typeof x !== "number" || !Number.isFinite(x)) fail(`${itemPointer}/x`, "caption.x must be a finite number");
    if (typeof y !== "number" || !Number.isFinite(y)) fail(`${itemPointer}/y`, "caption.y must be a finite number");
    return {
      id: typeof item.id === "string" ? item.id : null,
      text: item.text,
      start,
      end,
      x,
      y,
      font,
      fontPointer,
      size,
      color,
      colorRaw: item.color === undefined ? "#ffffff" : formatColor(color),
      pointer: itemPointer,
    };
  });
}

function normalizeResourceMap(raw, pointer, fail, kind) {
  const out = [];
  if (raw === undefined) return out;
  if (!isPlainObject(raw)) fail(pointer, `${kind}s must be an object map of id -> relative path`);
  for (const [id, rel] of Object.entries(raw)) {
    const itemPointer = `${pointer}/${escapeJsonPointerSegment(id)}`;
    if (typeof rel !== "string" || rel.trim() === "") {
      fail(itemPointer, `${kind} "${id}" path must be a non-empty string`);
    }
    if (rel.includes("\0")) fail(itemPointer, `${kind} "${id}" path contains a NUL byte`);
    out.push({ id, path: rel, pointer: itemPointer });
  }
  return out;
}

/** Parse a project declaration (JSON string) with declaration-line tracking. */
export function parseProjectDeclaration(source, { file = "project.json" } = {}) {
  let parsed;
  try {
    parsed = parseJsonWithLines(source, { file });
  } catch (error) {
    if (error?.code === "DECLARATION_SYNTAX") throw error;
    throw new DeclarationError(`failed to parse project JSON: ${error?.message ?? error}`, {
      code: "DECLARATION_SYNTAX",
      file,
      line: 1,
      path: "/",
    });
  }
  const { value, lines } = parsed;
  const lineOf = (pointer) => lineForPointer(lines, pointer);
  const fail = (pointer, message, code = "DECLARATION_INVALID") => {
    throw new DeclarationError(message, { code, file, line: lineOf(pointer), path: pointer || "/" });
  };
  if (!isPlainObject(value)) fail("", "project declaration must be a JSON object");
  if (value.schema !== PROJECT_SCHEMA) {
    fail("/schema", `schema must be "${PROJECT_SCHEMA}"`);
  }
  if (value.name !== undefined && typeof value.name !== "string") fail("/name", "name must be a string");

  if (!isPlainObject(value.canvas)) fail("/canvas", "canvas must be an object ({ width, height, fps? })");
  const width = value.canvas.width;
  const height = value.canvas.height;
  if (!Number.isInteger(width) || width < 16 || width > 4096) {
    fail("/canvas/width", "canvas.width must be an integer between 16 and 4096");
  }
  if (!Number.isInteger(height) || height < 16 || height > 4096) {
    fail("/canvas/height", "canvas.height must be an integer between 16 and 4096");
  }
  const fps = value.canvas.fps ?? 4;
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps < 1 || fps > 60) {
    fail("/canvas/fps", "canvas.fps must be a number between 1 and 60");
  }
  const canvas = { width, height, fps };

  const fonts = normalizeResourceMap(value.fonts, "/fonts", fail, "font").map((entry) => ({
    ...entry,
    line: lineOf(entry.pointer),
  }));
  const assets = normalizeResourceMap(value.assets, "/assets", fail, "asset").map((entry) => ({
    ...entry,
    line: lineOf(entry.pointer),
  }));
  for (const [kind, list] of [
    ["font", fonts],
    ["asset", assets],
  ]) {
    const seen = new Set();
    for (const entry of list) {
      if (seen.has(entry.id)) fail(entry.pointer, `duplicate ${kind} id "${entry.id}"`);
      seen.add(entry.id);
    }
  }

  if (!Array.isArray(value.scenes) || value.scenes.length === 0) {
    fail("/scenes", "scenes must be a non-empty array");
  }
  const sceneIds = new Set();
  const scenes = value.scenes.map((rawScene, sceneIndex) => {
    const pointer = `/scenes/${sceneIndex}`;
    if (!isPlainObject(rawScene)) fail(pointer, "scene must be an object");
    let id = rawScene.id;
    if (id === undefined) id = `scene-${sceneIndex + 1}`;
    else if (typeof id !== "string" || id.trim() === "") fail(`${pointer}/id`, "scene id must be a non-empty string");
    if (sceneIds.has(id)) fail(`${pointer}/id`, `duplicate scene id "${id}"`);
    sceneIds.add(id);
    const duration = rawScene.duration;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
      fail(`${pointer}/duration`, "scene duration must be a positive number of seconds");
    }
    let background = [0, 0, 0];
    if (rawScene.background !== undefined) {
      const parsedColor = parseColor(rawScene.background);
      if (!parsedColor) fail(`${pointer}/background`, `invalid color ${JSON.stringify(rawScene.background)} (use #rrggbb)`);
      background = parsedColor;
    }
    const motion = normalizeMotion(rawScene.motion, `${pointer}/motion`, fail);
    const layers = normalizeLayers(rawScene.layers, `${pointer}/layers`, fail);
    const captions = normalizeCaptions(rawScene.captions, `${pointer}/captions`, fail, duration, canvas);
    return {
      id,
      duration,
      background,
      motion,
      layers,
      captions,
      pointer,
    };
  });

  const project = {
    schema: value.schema,
    name: typeof value.name === "string" ? value.name : null,
    canvas,
    fonts,
    assets,
    scenes,
  };
  return { project, lines, lineOf };
}

function resolveDeclaredPath(rootDir, entry, { file, lineOf, kind }) {
  const rel = entry.path;
  if (path.isAbsolute(rel)) {
    throw new DeclarationError(`${kind} "${entry.id}" path must be relative to the project directory: ${rel}`, {
      code: "INVALID_RESOURCE_PATH",
      file,
      line: lineOf(entry.pointer),
      path: entry.pointer,
    });
  }
  const rootAbs = path.resolve(rootDir);
  const abs = path.resolve(rootAbs, rel);
  if (abs !== rootAbs && !abs.startsWith(`${rootAbs}${path.sep}`)) {
    throw new DeclarationError(`${kind} "${entry.id}" path escapes the project directory: ${rel}`, {
      code: "INVALID_RESOURCE_PATH",
      file,
      line: lineOf(entry.pointer),
      path: entry.pointer,
    });
  }
  return abs;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Parse + preflight a project declaration against a project root directory.
 * Missing fonts/assets are collected and reported together with declaration
 * lines; nothing is written to disk here.
 */
export function prepareProject(source, { file = "project.json", rootDir = process.cwd() } = {}) {
  const { project, lineOf } = parseProjectDeclaration(source, { file });
  const fontDeclById = new Map(project.fonts.map((entry) => [entry.id, entry]));
  const assetDeclById = new Map(project.assets.map((entry) => [entry.id, entry]));
  const issues = [];
  const fontPaths = new Map();
  const assetPaths = new Map();

  for (const entry of project.fonts) {
    const abs = resolveDeclaredPath(rootDir, entry, { file, lineOf, kind: "font" });
    fontPaths.set(entry.id, abs);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      issues.push({
        kind: "font",
        key: entry.id,
        path: entry.pointer,
        line: lineOf(entry.pointer),
        detail: `file not found: ${entry.path}`,
      });
    }
  }
  for (const entry of project.assets) {
    const abs = resolveDeclaredPath(rootDir, entry, { file, lineOf, kind: "asset" });
    assetPaths.set(entry.id, abs);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      issues.push({
        kind: "asset",
        key: entry.id,
        path: entry.pointer,
        line: lineOf(entry.pointer),
        detail: `file not found: ${entry.path}`,
      });
    }
  }
  for (const scene of project.scenes) {
    for (const caption of scene.captions) {
      if (caption.font !== null && !fontDeclById.has(caption.font)) {
        issues.push({
          kind: "font",
          key: caption.font,
          path: caption.fontPointer,
          line: lineOf(caption.fontPointer),
          detail: "font is not declared in fonts",
        });
      }
    }
    for (const layer of scene.layers) {
      if (!assetDeclById.has(layer.asset)) {
        issues.push({
          kind: "asset",
          key: layer.asset,
          path: layer.assetPointer,
          line: lineOf(layer.assetPointer),
          detail: "asset is not declared in assets",
        });
      }
    }
  }
  if (issues.length > 0) throw new MissingResourceError(file, issues);

  const fonts = new Map();
  const fontDigests = new Map();
  for (const entry of project.fonts) {
    const abs = fontPaths.get(entry.id);
    let rawText;
    try {
      rawText = readFileSync(abs, "utf8");
    } catch (error) {
      throw new DeclarationError(`cannot read font "${entry.id}" (${entry.path}): ${error?.message ?? error}`, {
        code: "INVALID_RESOURCE",
        file,
        line: lineOf(entry.pointer),
        path: entry.pointer,
      });
    }
    fontDigests.set(entry.id, sha256Hex(Buffer.from(rawText, "utf8")));
    let parsedFont;
    try {
      parsedFont = normalizeFontDeclaration(JSON.parse(rawText), entry.path);
    } catch (error) {
      throw new DeclarationError(`invalid font "${entry.id}" (${entry.path}): ${error?.message ?? error}`, {
        code: "INVALID_RESOURCE",
        file,
        line: lineOf(entry.pointer),
        path: entry.pointer,
      });
    }
    fonts.set(entry.id, parsedFont);
  }

  const images = new Map();
  for (const entry of project.assets) {
    const abs = assetPaths.get(entry.id);
    let bytes;
    try {
      bytes = readFileSync(abs);
    } catch (error) {
      throw new DeclarationError(`cannot read asset "${entry.id}" (${entry.path}): ${error?.message ?? error}`, {
        code: "INVALID_RESOURCE",
        file,
        line: lineOf(entry.pointer),
        path: entry.pointer,
      });
    }
    let decoded;
    try {
      decoded = decodeImage(bytes, entry.path);
    } catch (error) {
      throw new DeclarationError(`invalid asset "${entry.id}" (${entry.path}): ${error?.message ?? error}`, {
        code: "INVALID_RESOURCE",
        file,
        line: lineOf(entry.pointer),
        path: entry.pointer,
      });
    }
    images.set(entry.id, { ...decoded, sha256: sha256Hex(bytes) });
  }

  const inputDigest = sha256Hex(
    JSON.stringify({
      source: sha256Hex(Buffer.from(source, "utf8")),
      fonts: [...fontDigests.entries()].sort(([a], [b]) => a.localeCompare(b)),
      assets: [...images.entries()]
        .map(([id, image]) => [id, image.sha256])
        .sort(([a], [b]) => a.localeCompare(b)),
    }),
  );

  return { project, resources: { fonts, images, inputDigest } };
}