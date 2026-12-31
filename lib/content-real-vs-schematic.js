// ── 真实素材 vs 示意画面（openspec: content-real-vs-schematic / S-cp-real-vs-schematic）
//
// 「每帧都能判出是真实素材还是示意；不会把 animatic 当真实录屏教程发出去」：
//   A1 逐帧扫描角标：
//     · validateScanPlan —— 校验 schematic-scan-plan/1（帧段 kind=schematic|non_schematic，不重叠）；
//     · summarizeBadgeScan —— 把逐帧「有没有示意角标」布尔序列与计划比对，示意帧缺角标判红
//       （BADGE_MISSING_ON_SCHEMATIC_FRAME，按连续帧段汇总并附时间码）；
//     · scanSchematicBadges —— 真跑 ffmpeg 解码视频，裁右上角角标区 → area 缩到 96×33 → 逐帧数暖橙像素
//       （TUT-01 角标色 #F59E0B，真源 tut01_kit.py draw_badge：x0..1872 / y 26..72，非 dark 帧常驻）；
//   A2 完成定义核对：
//     · classifyContentItem —— 对内容项判定 recording_type：real_capture / animatic /
//       unverified_no_real_capture / script_only；未取得真实录屏的成片标 animatic 且不计入「已完成」，
//       即使状态自称 delivered/published 也判红（ANIMATIC_COUNTED_AS_COMPLETED）；
//     · findRealRecordingClaims —— 在发布包文案里找「真实录屏 / 录屏教程 / screen recording」等声称，
//       带否定前缀的说明性引用（不是真实录屏 / 未取得真实录屏）不误报；
//     · auditContentCompletion —— 汇总以上为 content-completion-check/1 报告。
//
// 真源：tide-video-preproduction 的 content-backlog-v1.json、TUT-01 成片与 03-发布文案.md。

export const SCHEMATIC_SCAN_PLAN_SCHEMA = "schematic-scan-plan/1";
export const SCHEMATIC_SCAN_REPORT_SCHEMA = "schematic-scan-report/1";
export const CONTENT_COMPLETION_SCHEMA = "content-completion-check/1";

export class RealVsSchematicError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "RealVsSchematicError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

// TUT-01 1920×1080 暖橙「示意」角标（#F59E0B = rgb(245,158,11)）的检测规格：
// 角标包围框约 x 1772–1872 / y 26–72，取右上角 ROI 1700,18 起 192×66 做 area 缩放后数橙色像素。
export const DEFAULT_SCHEMATIC_BADGE_SPEC = Object.freeze({
  color: [245, 158, 11],
  tolerance: { r: 40, g: 32, b: 49 },
  roi: { x: 1700, y: 18, w: 192, h: 66 },
  scaled: { w: 96, h: 33 },
  min_pixels: 150,
});

const isInt = (v) => Number.isInteger(v);
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

function round2(v) {
  return Math.round(v * 100) / 100;
}

/** 校验扫描计划：schema、fps、ranges（整数帧段、不重叠、kind 合法）。 */
export function validateScanPlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "扫描计划不是对象");
  }
  if (plan.schema !== SCHEMATIC_SCAN_PLAN_SCHEMA) {
    throw new RealVsSchematicError(
      "SCHEMATIC_PLAN_INVALID",
      `扫描计划 schema 必须是 ${SCHEMATIC_SCAN_PLAN_SCHEMA}，实际是 ${String(plan.schema)}`,
    );
  }
  if (typeof plan.fps !== "number" || !(plan.fps > 0)) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "扫描计划缺正数 fps");
  }
  if (!Array.isArray(plan.ranges) || plan.ranges.length === 0) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "扫描计划 ranges 为空");
  }
  const ranges = plan.ranges.map((r, i) => {
    if (!r || typeof r !== "object") {
      throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", `ranges[${i}] 不是对象`);
    }
    if (!isInt(r.from_frame) || !isInt(r.to_frame) || r.from_frame < 0 || r.to_frame < r.from_frame) {
      throw new RealVsSchematicError(
        "SCHEMATIC_PLAN_INVALID",
        `ranges[${i}] 帧段无效：${JSON.stringify({ from_frame: r.from_frame, to_frame: r.to_frame })}`,
      );
    }
    if (r.kind !== "schematic" && r.kind !== "non_schematic") {
      throw new RealVsSchematicError(
        "SCHEMATIC_PLAN_INVALID",
        `ranges[${i}] kind 必须是 schematic 或 non_schematic，实际是 ${String(r.kind)}`,
      );
    }
    return {
      from_frame: r.from_frame,
      to_frame: r.to_frame,
      kind: r.kind,
      label: typeof r.label === "string" ? r.label : null,
    };
  });
  ranges.sort((a, b) => a.from_frame - b.from_frame);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i].from_frame <= ranges[i - 1].to_frame) {
      throw new RealVsSchematicError(
        "SCHEMATIC_PLAN_INVALID",
        `帧段重叠：${ranges[i - 1].from_frame}–${ranges[i - 1].to_frame} 与 ${ranges[i].from_frame}–${ranges[i].to_frame}`,
      );
    }
  }
  let totalFrames = null;
  if (plan.total_frames !== undefined && plan.total_frames !== null) {
    if (!isInt(plan.total_frames) || plan.total_frames <= 0) {
      throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "total_frames 必须是正整数");
    }
    totalFrames = plan.total_frames;
    const last = ranges[ranges.length - 1];
    if (last.to_frame >= totalFrames) {
      throw new RealVsSchematicError(
        "SCHEMATIC_PLAN_INVALID",
        `帧段 ${last.from_frame}–${last.to_frame} 超出 total_frames=${totalFrames} 范围`,
      );
    }
  }
  return { fps: plan.fps, ranges, total_frames: totalFrames };
}

/** 取角标检测规格（计划可带 badge 覆盖默认值）。 */
export function resolveBadgeSpec(plan) {
  const b = plan && plan.badge;
  if (b === undefined || b === null) return { ...DEFAULT_SCHEMATIC_BADGE_SPEC };
  if (typeof b !== "object" || Array.isArray(b)) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "plan.badge 不是对象");
  }
  const spec = {
    color: Array.isArray(b.color) && b.color.length === 3 ? b.color : DEFAULT_SCHEMATIC_BADGE_SPEC.color,
    tolerance: { ...DEFAULT_SCHEMATIC_BADGE_SPEC.tolerance, ...(b.tolerance || {}) },
    roi: { ...DEFAULT_SCHEMATIC_BADGE_SPEC.roi, ...(b.roi || {}) },
    scaled: { ...DEFAULT_SCHEMATIC_BADGE_SPEC.scaled, ...(b.scaled || {}) },
    min_pixels: typeof b.min_pixels === "number" ? b.min_pixels : DEFAULT_SCHEMATIC_BADGE_SPEC.min_pixels,
  };
  for (const key of ["x", "y", "w", "h"]) {
    if (!isInt(spec.roi[key]) || spec.roi[key] < 0 || (key === "w" || key === "h" ? spec.roi[key] === 0 : false)) {
      throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", `plan.badge.roi.${key} 无效`);
    }
  }
  if (!isInt(spec.scaled.w) || !isInt(spec.scaled.h) || spec.scaled.w <= 0 || spec.scaled.h <= 0) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "plan.badge.scaled.w/h 无效");
  }
  if (!isInt(spec.min_pixels) || spec.min_pixels < 0) {
    throw new RealVsSchematicError("SCHEMATIC_PLAN_INVALID", "plan.badge.min_pixels 无效");
  }
  return spec;
}

function compressFrames(frames, fps) {
  const out = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && f === last.to_frame + 1) {
      last.to_frame = f;
      last.frames += 1;
      last.to_sec = round2(f / fps);
    } else {
      out.push({
        from_frame: f,
        to_frame: f,
        frames: 1,
        from_sec: round2(f / fps),
        to_sec: round2(f / fps),
      });
    }
  }
  return out;
}

/** 纯函数：逐帧「有无示意角标」布尔序列 × 扫描计划 → 判红帧段报告。 */
export function summarizeBadgeScan({ badgeFlags, plan }) {
  if (!Array.isArray(badgeFlags)) {
    throw new RealVsSchematicError("SCHEMATIC_SCAN_INVALID", "badgeFlags 不是数组");
  }
  const { fps, ranges, total_frames } = validateScanPlan(plan);
  if (total_frames !== null && badgeFlags.length !== total_frames) {
    throw new RealVsSchematicError(
      "SCHEMATIC_FRAME_COUNT_MISMATCH",
      `解出 ${badgeFlags.length} 帧，计划 total_frames=${total_frames}`,
      undefined,
      { scanned: badgeFlags.length, expected: total_frames },
    );
  }
  const missing = [];
  const unexpected = [];
  let schematicFrames = 0;
  let presentFrames = 0;
  let unclassified = 0;
  let rIdx = 0;
  for (let i = 0; i < badgeFlags.length; i += 1) {
    while (rIdx < ranges.length && i > ranges[rIdx].to_frame) rIdx += 1;
    const r = rIdx < ranges.length && i >= ranges[rIdx].from_frame && i <= ranges[rIdx].to_frame ? ranges[rIdx] : null;
    const present = badgeFlags[i] === true;
    if (present) presentFrames += 1;
    if (!r) {
      unclassified += 1;
      continue;
    }
    if (r.kind === "schematic") {
      schematicFrames += 1;
      if (!present) missing.push(i);
    } else if (present) {
      unexpected.push(i);
    }
  }
  const violations = compressFrames(missing, fps).map((seg) => ({
    kind: "BADGE_MISSING_ON_SCHEMATIC_FRAME",
    ...seg,
    message: `示意帧 ${seg.from_frame}–${seg.to_frame}（${seg.from_sec}s–${seg.to_sec}s，${seg.frames} 帧）缺「示意」角标`,
  }));
  const warnings = compressFrames(unexpected, fps).map((seg) => ({
    kind: "BADGE_ON_NON_SCHEMATIC_FRAME",
    ...seg,
    message: `非示意帧 ${seg.from_frame}–${seg.to_frame}（${seg.from_sec}s–${seg.to_sec}s，${seg.frames} 帧）出现了「示意」角标`,
  }));
  return {
    schema: SCHEMATIC_SCAN_REPORT_SCHEMA,
    frames_scanned: badgeFlags.length,
    schematic_frames: schematicFrames,
    badge_present_frames: presentFrames,
    badge_missing_on_schematic: missing.length,
    unexpected_badge_frames: unexpected.length,
    unclassified_frames: unclassified,
    verdict: violations.length > 0 ? "fail" : "pass",
    violations,
    warnings,
  };
}

function countColorPixels(buf, spec) {
  const [r0, g0, b0] = spec.color;
  const tr = spec.tolerance.r;
  const tg = spec.tolerance.g;
  const tb = spec.tolerance.b;
  const rMin = r0 - tr;
  const rMax = r0 + tr;
  const gMin = g0 - tg;
  const gMax = g0 + tg;
  const bMin = b0 - tb;
  const bMax = b0 + tb;
  let count = 0;
  for (let i = 0; i < buf.length; i += 3) {
    const r = buf[i];
    if (r < rMin || r > rMax) continue;
    const g = buf[i + 1];
    if (g < gMin || g > gMax) continue;
    const b = buf[i + 2];
    if (b < bMin || b > bMax) continue;
    count += 1;
  }
  return count;
}

/** 真跑 ffmpeg：逐帧扫描视频右上角示意角标，按计划判红。 */
export async function scanSchematicBadges({ videoPath, plan, ffmpegPath = "ffmpeg" }) {
  const { total_frames } = validateScanPlan(plan);
  const spec = resolveBadgeSpec(plan);
  const fs = await import("node:fs");
  if (!fs.existsSync(videoPath)) {
    throw new RealVsSchematicError("SCHEMATIC_VIDEO_MISSING", `找不到视频：${videoPath}`);
  }
  const { spawn } = await import("node:child_process");
  const { x, y, w, h } = spec.roi;
  const { w: sw, h: sh } = spec.scaled;
  const frameBytes = sw * sh * 3;
  const vf = `crop=${w}:${h}:${x}:${y},scale=${sw}:${sh}:flags=area`;
  const args = ["-v", "error", "-i", videoPath, "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"];

  return await new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const frameBuf = Buffer.allocUnsafe(frameBytes);
    let fill = 0;
    let stderr = "";
    const badgeFlags = [];
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    child.stdout.on("data", (chunk) => {
      let off = 0;
      while (off < chunk.length) {
        const take = Math.min(frameBytes - fill, chunk.length - off);
        chunk.copy(frameBuf, fill, off, off + take);
        fill += take;
        off += take;
        if (fill === frameBytes) {
          badgeFlags.push(countColorPixels(frameBuf, spec) >= spec.min_pixels);
          fill = 0;
        }
      }
    });
    child.on("error", (err) => {
      fail(new RealVsSchematicError("SCHEMATIC_FFMPEG_FAILED", `无法启动 ffmpeg：${err.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        fail(new RealVsSchematicError("SCHEMATIC_FFMPEG_FAILED", `ffmpeg 解码失败（exit ${code}）：${stderr.trim()}`));
        return;
      }
      if (badgeFlags.length === 0) {
        fail(new RealVsSchematicError("SCHEMATIC_FFMPEG_FAILED", "ffmpeg 未解出任何帧"));
        return;
      }
      if (total_frames !== null && badgeFlags.length !== total_frames) {
        fail(
          new RealVsSchematicError(
            "SCHEMATIC_FRAME_COUNT_MISMATCH",
            `解出 ${badgeFlags.length} 帧，计划 total_frames=${total_frames}`,
            undefined,
            { scanned: badgeFlags.length, expected: total_frames },
          ),
        );
        return;
      }
      settled = true;
      const report = summarizeBadgeScan({ badgeFlags, plan });
      resolve({ ...report, video: videoPath });
    });
  });
}

// ── A2：内容项完成定义核对 ────────────────────────────────────────────────

const COMPLETED_STATUS_RE = /^(delivered|completed|done|published|已交付|已完成|已发布)/i;
const PENDING_CAPTURE_RE = /pending_real_capture|animatic/i;
const NOTE_ANIMATIC_RE = /未取得真实录屏|没有真实录屏|未取得.*录屏|全片为示意|全片是示意|示意界面|animatic/;
const REAL_EVIDENCE_KEYS = ["realCapture", "realRecording", "screenRecording", "recording"];
const NEGATION_RE = /(非|不是|并非|未|无|没有|不含|不得|不称|禁止|勿|别|避免|不)/;
const REAL_RECORDING_CLAIM_RE = /真实录屏|真实录制|真实操作录屏|实录教程|录屏教程|屏幕录制|screen[\s-]?recording/gi;

function collectVideoPaths(artifacts) {
  const out = [];
  if (typeof artifacts.video === "string" && artifacts.video.trim() !== "") out.push(artifacts.video.trim());
  if (Array.isArray(artifacts.videos)) {
    for (const v of artifacts.videos) if (typeof v === "string" && v.trim() !== "") out.push(v.trim());
  }
  return out;
}

function hasExplicitRealEvidence(artifacts) {
  for (const key of REAL_EVIDENCE_KEYS) {
    const v = artifacts[key];
    if (typeof v === "string" && v.trim() !== "") return true;
    if (Array.isArray(v) && v.length > 0) return true;
  }
  return false;
}

/** A2：判定一个内容项的录制类型与是否计入「已完成」。 */
export function classifyContentItem(item) {
  if (!item || typeof item !== "object" || !nonEmptyString(item.id)) {
    throw new RealVsSchematicError("COMPLETION_ITEM_INVALID", "内容项缺 id");
  }
  const artifacts = item.artifacts && typeof item.artifacts === "object" ? item.artifacts : {};
  const title = typeof item.title === "string" ? item.title : "";
  const status = typeof item.status === "string" ? item.status : "";
  const track = typeof item.track === "string" ? item.track : "";
  const videos = collectVideoPaths(artifacts);
  const hasVideo = videos.length > 0;
  const claimedTutorial = track === "tutorial" || /教程/.test(title);
  const signals = [];
  if (PENDING_CAPTURE_RE.test(status)) signals.push(`status=${status}`);
  if (videos.some((v) => /animatic/i.test(v))) signals.push("成片文件名含 animatic");
  const noteText = [typeof item.note === "string" ? item.note : "", typeof item.summary === "string" ? item.summary : ""]
    .filter(Boolean)
    .join(" ");
  if (NOTE_ANIMATIC_RE.test(noteText)) signals.push("说明写明未取得真实录屏/示意");
  const explicitReal = hasExplicitRealEvidence(artifacts);
  let recordingType;
  if (!hasVideo) recordingType = "script_only";
  else if (explicitReal && signals.length === 0) recordingType = "real_capture";
  else if (signals.length > 0) recordingType = "animatic";
  else recordingType = "unverified_no_real_capture";

  const blockedByRecording = recordingType === "animatic" || recordingType === "unverified_no_real_capture";
  const claimedComplete = COMPLETED_STATUS_RE.test(status.trim());
  const countsAsCompleted = claimedComplete && !blockedByRecording;
  const completionGaps = [];
  if (blockedByRecording) {
    completionGaps.push(
      recordingType === "animatic"
        ? "真实录屏未取得：成片为 animatic（示意），不计入「已完成」"
        : "未取得真实录屏证据：不计入「已完成」",
    );
  }
  return {
    id: item.id,
    track,
    title,
    status,
    claimed_tutorial: claimedTutorial,
    has_video: hasVideo,
    video_paths: videos,
    recording_type: recordingType,
    is_animatic: blockedByRecording,
    animatic_signals: signals,
    claimed_complete: claimedComplete,
    counts_as_completed: countsAsCompleted,
    completion_gaps: completionGaps,
  };
}

function sentenceAround(line, idx) {
  const seps = "。！？；";
  let start = 0;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (seps.includes(line[i])) {
      start = i + 1;
      break;
    }
  }
  let end = line.length;
  for (let i = idx; i < line.length; i += 1) {
    if (seps.includes(line[i])) {
      end = i;
      break;
    }
  }
  const s = line.slice(start, end).trim();
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

/** A2：在发布包文案里找「真实录屏」类声称；否定/说明性引用（不是、未取得、不得…）不误报。 */
export function findRealRecordingClaims(text) {
  if (typeof text !== "string") return [];
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li];
    for (const m of line.matchAll(REAL_RECORDING_CLAIM_RE)) {
      const idx = m.index ?? 0;
      const prefix = line.slice(Math.max(0, idx - 8), idx);
      if (NEGATION_RE.test(prefix)) continue;
      out.push({
        literal: m[0],
        line: li + 1,
        sentence: sentenceAround(line, idx),
      });
    }
  }
  return out;
}

function normalizeCopyEntries(copyByItem) {
  const out = new Map();
  if (!copyByItem || typeof copyByItem !== "object") return out;
  for (const [id, val] of Object.entries(copyByItem)) {
    const entries = [];
    const arr = Array.isArray(val) ? val : [val];
    for (const entry of arr) {
      if (typeof entry === "string") entries.push({ path: null, text: entry });
      else if (entry && typeof entry.text === "string") entries.push({ path: entry.path ?? null, text: entry.text });
    }
    out.set(id, entries);
  }
  return out;
}

/** A2：对照内容项完成定义审计 backlog + 发布包文案。 */
export function auditContentCompletion({ backlog, publishCopy }) {
  if (!backlog || typeof backlog !== "object" || !Array.isArray(backlog.items)) {
    throw new RealVsSchematicError("COMPLETION_BACKLOG_INVALID", "内容项台账缺 items 数组");
  }
  const copyMap = normalizeCopyEntries(publishCopy);
  const items = backlog.items.map((it) => classifyContentItem(it));
  const violations = [];
  for (const c of items) {
    if (!c.is_animatic || !c.claimed_tutorial) continue;
    if (c.claimed_complete) {
      violations.push({
        kind: "ANIMATIC_COUNTED_AS_COMPLETED",
        item_id: c.id,
        status: c.status,
        recording_type: c.recording_type,
        message: `${c.id} 状态为 ${c.status} 计为已完成，但成片为 ${c.recording_type}（未取得真实录屏），不得计入「已完成」`,
      });
    }
    for (const entry of copyMap.get(c.id) || []) {
      for (const claim of findRealRecordingClaims(entry.text)) {
        violations.push({
          kind: "PUBLISH_COPY_CLAIMS_REAL_RECORDING",
          item_id: c.id,
          path: entry.path,
          line: claim.line,
          literal: claim.literal,
          sentence: claim.sentence,
          message: `${c.id} 的成片是 ${c.recording_type}，发布包不得称其为真实录屏教程（${entry.path ?? "文案"}:${claim.line}「${claim.literal}」）`,
        });
      }
    }
  }
  return {
    schema: CONTENT_COMPLETION_SCHEMA,
    items_checked: items.length,
    animatic_items: items.filter((c) => c.recording_type === "animatic").map((c) => c.id),
    unverified_items: items.filter((c) => c.recording_type === "unverified_no_real_capture").map((c) => c.id),
    completed_items: items.filter((c) => c.counts_as_completed).map((c) => c.id),
    violations,
    items,
    verdict: violations.length > 0 ? "fail" : "pass",
  };
}
