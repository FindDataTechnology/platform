// ── Browser evidence store ────────────────────────────────────────────────────
//
// The 验证岗 produces visual proof (screenshots) on every browser-steps run.
// Dropping the base64 on the floor wastes it; embedding it in the gate JSON
// bloats /api/tide/tasks and the ledger. This module turns harvested artifacts
// into files on disk under a stable, addressable layout, and returns the
// RELATIVE paths so a reader (gate evidence, dashboard) can reference them
// without carrying bytes.
//
// Layout (under FACET_EVIDENCE_DIR, default <FACET_DATA_ROOT>/evidence):
//   <evidenceRoot>/<owner-safe>/<runId>/step-<n>.<ext>     ← the artifact
//   <evidenceRoot>/<owner-safe>/<runId>/manifest.json      ← verdict + index
//
// The runId is caller-supplied (the task id + attempt when known) so evidence
// is organised by TASK, not by a random dir — that is what makes it show up on
// the dashboard next to the task it proves.

import { existsSync, mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

/** Filesystem-safe segment for an owner email / task id. */
export function safeSeg(value) {
  return String(value ?? "unknown")
    .trim()
    .replace(/[^a-zA-Z0-9._@-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "unknown";
}

/**
 * Persist one run's artifacts. Returns { runDir, files: [{kind, step, path, bytes}] }.
 * `path` values are RELATIVE to evidenceRoot so they survive a root move and
 * stay short in the gate JSON. Never throws into the caller's verdict path: a
 * disk error degrades to an empty file list (evidence omitted, verdict kept).
 */
export function persistRunEvidence({
  evidenceRoot,
  owner,
  runId,
  verdict = null,
  reason = null,
  artifacts = [],
  now = Date.now(),
} = {}) {
  if (!evidenceRoot) return { runDir: null, files: [], error: "no evidenceRoot configured" };
  try {
    const runDir = path.join(evidenceRoot, safeSeg(owner), safeSeg(runId));
    mkdirSync(runDir, { recursive: true });
    const files = [];
    let idx = 0;
    for (const a of artifacts) {
      if (!a || typeof a.data !== "string" || !a.data) continue;
      const ext = String(a.format || "png").toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
      const name = `step-${a.step ?? idx}.${ext}`;
      const abs = path.join(runDir, name);
      const buf = Buffer.from(a.data, "base64");
      writeFileSync(abs, buf);
      files.push({ kind: a.kind || "screenshot", step: a.step ?? idx, path: path.relative(evidenceRoot, abs), bytes: buf.length });
      idx += 1;
    }
    // "video" = the ordered screenshot frames assembled into an mp4 (a
    // browser-steps run that takes a screenshot at each flow stage IS the visual
    // proof; ffmpeg turns the ordered frames into a playable clip). Best-effort:
    // no ffmpeg or <2 frames → no clip, screenshots still stand.
    const shots = files.filter((f) => f.kind === "screenshot").sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
    let video = null;
    if (shots.length >= 2) {
      const ff = spawnSync("ffmpeg", [
        "-y", "-framerate", "1",
        "-pattern_type", "glob", "-i", path.join(runDir, "step-*.png"),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        path.join(runDir, "evidence.mp4"),
      ], { encoding: "utf8", timeout: 60_000 });
      if (ff.status === 0 && existsSync(path.join(runDir, "evidence.mp4"))) {
        const vp = path.join(runDir, "evidence.mp4");
        video = { kind: "video", path: path.relative(evidenceRoot, vp), bytes: statSync(vp).size, frames: shots.length };
        files.push(video);
      }
    }
    const manifest = { owner: String(owner ?? ""), runId: String(runId ?? ""), verdict, reason, at: now, files, ...(video ? { video: video.path } : {}) };
    writeFileSync(path.join(runDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return { runDir, files, manifest };
  } catch (err) {
    return { runDir: null, files: [], error: String(err?.message ?? err) };
  }
}

/** Default evidence root: FACET_EVIDENCE_DIR, else <dataRoot>/evidence, else cwd/evidence. */
export function defaultEvidenceRoot({ env = process.env } = {}) {
  if (env.FACET_EVIDENCE_DIR) return String(env.FACET_EVIDENCE_DIR);
  const dataRoot = env.FACET_DATA_ROOT || env.PLATFORM_DATA_DIR;
  if (dataRoot) return path.join(String(dataRoot), "evidence");
  return path.join(process.cwd(), "evidence");
}

export { existsSync as _existsSync };
