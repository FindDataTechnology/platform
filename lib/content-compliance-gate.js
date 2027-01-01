// ── 内容发布合规闸（openspec: content-compliance-gate / S-cp-compliance-gate-blocks）
//
// 没有合规 PASS 证据的成片，在上传前就被挡住：
//   · evaluateCompliance   —— 按平台口径逐条扫描字幕/画面字面 cue（带帧号或时间码），
//                             违规逐条给出 rule / literal / frame 或 at_sec；
//   · createComplianceEvidence —— 对成片文件做指纹（sha256 + 字节数）与 cue 指纹，
//                             冻结一份 PASS 证据落盘（verdict=pass，violations=[]）；
//   · assertUploadAllowed  —— 上传前复核：证据缺失 / 判定非 pass / 成片或字幕在过闸后
//                             被改动（指纹不匹配）一律阻断，且零请求发出（不调用 upload）。
//
// 口径（小红书变体）：站外 URL/域名、英文站名/站外平台名、其他平台名与站外引导
// 都是违规；通用成片（standard）无平台限制。规则表只读、可被传入的自定义 rules 覆盖。

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CONTENT_COMPLIANCE_SCHEMA = "content-compliance-gate/1";
export const CONTENT_COMPLIANCE_RULES_VERSION = "1";

export class ContentComplianceError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "ContentComplianceError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

// 规则只用字面/模式描述，不下载或内嵌任何平台私有接口。
export const CONTENT_PLATFORM_RULES = Object.freeze({
  standard: Object.freeze({ platform: "standard", label: "通用成片", patterns: Object.freeze([]) }),
  xiaohongshu: Object.freeze({
    platform: "xiaohongshu",
    label: "小红书合规变体",
    patterns: Object.freeze([
      {
        rule: "site_url",
        label: "站点 URL / 域名",
        re: /(?:https?:\/\/|www\.)[^\s，。；、）)]+|(?:[a-z0-9-]+\.)+(?:com|cn|cloud|dev|io|ai|org|net)\b/i,
      },
      {
        rule: "english_site_name",
        label: "英文站名 / 站外平台名",
        re: /\b(?:finddatatech|finddata|facet|tide|github|gitlab)\b/i,
      },
      {
        rule: "other_platform",
        label: "其他平台名 / 站外引流",
        re: /(?:抖音|快手|哔哩哔哩|B站|微信视频号|视频号|公众号|淘宝|京东)/,
      },
    ]),
  }),
});

function text(value, max = 2000) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

function isoOf(now) {
  try {
    const v = typeof now === "function" ? now() : now;
    const d = v instanceof Date ? v : new Date(v ?? Date.now());
    return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** 同步流式算文件指纹（sha256 + 字节数），不把整片读进内存。 */
export function fingerprintFile(filePath) {
  if (!filePath || typeof filePath !== "string") {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_VIDEO_MISSING", "缺少成片文件路径", 400);
  }
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_VIDEO_MISSING", `成片文件不存在或不可读：${filePath}`, 400, {
      video_path: filePath,
    });
  }
  try {
    const hash = createHash("sha256");
    const buf = Buffer.alloc(1024 * 1024);
    let bytes = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      bytes += n;
      hash.update(buf.subarray(0, n));
    }
    return { sha256: hash.digest("hex"), bytes };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function normalizeCue(raw, fallbackIndex) {
  const cue = raw && typeof raw === "object" ? raw : {};
  const frameRaw = cue.frame ?? cue.frame_index ?? null;
  const frame = frameRaw === null || frameRaw === undefined || !Number.isFinite(Number(frameRaw)) ? null : Number(frameRaw);
  const startRaw = cue.start ?? cue.at_sec ?? cue.start_sec ?? null;
  const start = startRaw === null || startRaw === undefined || !Number.isFinite(Number(startRaw)) ? null : Number(startRaw);
  const endRaw = cue.end ?? cue.end_sec ?? null;
  const end = endRaw === null || endRaw === undefined || !Number.isFinite(Number(endRaw)) ? null : Number(endRaw);
  const indexRaw = cue.index ?? cue.id ?? fallbackIndex;
  const index = Number.isFinite(Number(indexRaw)) ? Number(indexRaw) : fallbackIndex;
  return { index, start, end, frame, text: typeof cue.text === "string" ? cue.text : String(cue.text ?? "") };
}

/** 归一化 cue 列表并计算其指纹（字幕/画面字面在过闸后被改一个字也会变）。 */
export function normalizeCues(cues) {
  if (!Array.isArray(cues)) {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_CUES_INVALID", "字幕/画面字面 cue 必须为数组", 400);
  }
  const normalized = cues.map((c, i) => normalizeCue(c, i));
  return { cues: normalized, sha256: sha256Hex(JSON.stringify(normalized)) };
}

export function loadCues({ cues = undefined, cuesPath = undefined } = {}) {
  if (Array.isArray(cues)) return cues;
  if (!cuesPath) {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_CUES_INVALID", "缺少字幕/画面字面：请传 cues 或 cuesPath", 400);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(cuesPath, "utf8"));
  } catch (err) {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_CUES_INVALID", `cue 文件不可读或非 JSON：${cuesPath}（${err.message}）`, 400, {
      cues_path: cuesPath,
    });
  }
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.cues) ? raw.cues : null;
  if (!arr) {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_CUES_INVALID", `cue 文件必须为数组或 {cues: [...]}：${cuesPath}`, 400, {
      cues_path: cuesPath,
    });
  }
  return arr;
}

export function rulesForPlatform(platform, overrideRules = null) {
  if (overrideRules) {
    const patterns = Array.isArray(overrideRules.patterns) ? overrideRules.patterns : [];
    return { platform: text(platform, 80) || "custom", label: overrideRules.label || "自定义规则", patterns };
  }
  const key = text(platform, 80).toLowerCase();
  const rules = CONTENT_PLATFORM_RULES[key];
  if (!rules) {
    const known = Object.keys(CONTENT_PLATFORM_RULES).join(" / ");
    throw new ContentComplianceError(
      "CONTENT_COMPLIANCE_UNKNOWN_PLATFORM",
      `未知发布平台「${platform}」（可选：${known}）`,
      400,
      { platform, known: Object.keys(CONTENT_PLATFORM_RULES) },
    );
  }
  return rules;
}

/**
 * 逐 cue 扫描合规口径。返回 { verdict, platform, violations, cues_scanned }；
 * 每条违规都带 rule / label / literal 与 where（frame:<n> 或 cue:<i>@<at_sec>s）。
 */
export function evaluateCompliance(cues, { platform = "xiaohongshu", rules = null } = {}) {
  const normalized = normalizeCues(cues).cues;
  const platformRules = rulesForPlatform(platform, rules);
  const violations = [];
  for (const cue of normalized) {
    const where = cue.frame !== null ? `frame:${cue.frame}` : `cue:${cue.index}${cue.start !== null ? `@${cue.start}s` : ""}`;
    for (const p of platformRules.patterns) {
      const base = p.re instanceof RegExp ? p.re : new RegExp(String(p.re ?? ""), "i");
      const flags = base.flags.includes("g") ? base.flags : base.flags + "g";
      const re = new RegExp(base.source, flags);
      for (const m of cue.text.matchAll(re)) {
        if (m[0] === "") continue;
        violations.push({
          rule: p.rule,
          label: p.label,
          literal: m[0],
          cue_index: cue.index,
          at_sec: cue.start,
          frame: cue.frame,
          where,
          text: cue.text,
        });
      }
    }
  }
  return {
    verdict: violations.length === 0 ? "pass" : "fail",
    platform: platformRules.platform,
    platform_label: platformRules.label,
    rules_version: overrideVersion(rules),
    cues_scanned: normalized.length,
    violations,
  };
}

function overrideVersion(rules) {
  return rules && rules.version ? String(rules.version) : CONTENT_COMPLIANCE_RULES_VERSION;
}

function safeSegment(value, fallback = "x") {
  const s = text(value, 200).replace(/[^a-zA-Z0-9._-]+/g, "_");
  return s || fallback;
}

export function complianceEvidencePath(evidenceDir, contentId, platform) {
  if (!evidenceDir) {
    throw new ContentComplianceError("CONTENT_COMPLIANCE_EVIDENCE_DIR_MISSING", "缺少合规证据目录 evidenceDir", 400);
  }
  return path.join(evidenceDir, `${safeSegment(contentId)}__${safeSegment(platform)}.json`);
}

export function readComplianceEvidence({ evidenceDir, contentId, platform }) {
  const file = complianceEvidencePath(evidenceDir, contentId, platform);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 冻结一份合规证据：按成片文件指纹 + cue 指纹 + 扫描结论落盘。
 * 违规时仍写盘（verdict=fail），但绝不写成 pass；未通过的证据不能被用来放行上传。
 */
export function createComplianceEvidence({
  contentId,
  platform = "xiaohongshu",
  videoPath,
  cues = undefined,
  cuesPath = undefined,
  evidenceDir,
  by = null,
  now = () => new Date(),
  rules = null,
} = {}) {
  const id = text(contentId, 200);
  if (!id) throw new ContentComplianceError("CONTENT_COMPLIANCE_CONTENT_ID_MISSING", "缺少内容标识 contentId", 400);
  const rulesObj = rulesForPlatform(platform, rules);
  const video = fingerprintFile(videoPath);
  const normalized = normalizeCues(loadCues({ cues, cuesPath }));
  const scan = evaluateCompliance(normalized.cues, { platform, rules });
  const evidence = {
    schema: CONTENT_COMPLIANCE_SCHEMA,
    content_id: id,
    platform: rulesObj.platform,
    platform_label: rulesObj.label,
    rules_version: scan.rules_version,
    verdict: scan.verdict,
    checked_at: isoOf(now),
    checked_by: by ? text(by, 200) : null,
    fingerprint: {
      video_sha256: video.sha256,
      video_bytes: video.bytes,
      cues_sha256: normalized.sha256,
    },
    violations: scan.violations,
    cues_scanned: scan.cues_scanned,
  };
  const file = complianceEvidencePath(evidenceDir, id, rulesObj.platform);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n", "utf8");
  return { evidence, evidence_path: file };
}

function blocked(code, message, details = null) {
  return { allowed: false, code, message, ...(details ? { details } : {}) };
}

/**
 * 上传前合规放行判据（A2）：证据缺失 / 非 pass / 成片或字幕在过闸后被改动（指纹不匹配）
 * 一律阻断，且不调用 upload（零请求）。
 * 只有指纹逐项匹配的 PASS 证据才放行，放行时才调用 upload 并返回其结果。
 */
export async function assertUploadAllowed({
  contentId,
  platform = "xiaohongshu",
  videoPath,
  cues = undefined,
  cuesPath = undefined,
  evidenceDir,
  upload = null,
} = {}) {
  const id = text(contentId, 200);
  if (!id) throw new ContentComplianceError("CONTENT_COMPLIANCE_CONTENT_ID_MISSING", "缺少内容标识 contentId", 400);
  const rulesObj = rulesForPlatform(platform);
  const evidence = readComplianceEvidence({ evidenceDir, contentId: id, platform: rulesObj.platform });
  if (!evidence) {
    return blocked(
      "COMPLIANCE_EVIDENCE_MISSING",
      `「${id}」在 ${rulesObj.label} 下没有合规 PASS 证据，上传被阻断（零请求）`,
      { content_id: id, platform: rulesObj.platform },
    );
  }
  if (evidence.schema !== CONTENT_COMPLIANCE_SCHEMA) {
    return blocked("COMPLIANCE_EVIDENCE_INVALID", `合规证据格式不符（${String(evidence.schema)}），上传被阻断`, {
      content_id: id,
      evidence_path: complianceEvidencePath(evidenceDir, id, rulesObj.platform),
    });
  }
  if (evidence.verdict !== "pass" || (Array.isArray(evidence.violations) && evidence.violations.length > 0)) {
    return blocked(
      "COMPLIANCE_NOT_PASSED",
      `「${id}」在 ${rulesObj.label} 下合规未通过（verdict=${evidence.verdict}，违规 ${evidence.violations?.length ?? 0} 条），上传被阻断`,
      { content_id: id, verdict: evidence.verdict, violations: evidence.violations ?? [] },
    );
  }
  let video;
  try {
    video = fingerprintFile(videoPath);
  } catch (err) {
    return blocked(err.code || "CONTENT_COMPLIANCE_VIDEO_MISSING", err.message, err.details ?? null);
  }
  const normalized = normalizeCues(loadCues({ cues, cuesPath }));
  const fp = evidence.fingerprint || {};
  if (fp.video_sha256 !== video.sha256 || Number(fp.video_bytes) !== Number(video.bytes)) {
    return blocked(
      "COMPLIANCE_FINGERPRINT_MISMATCH",
      `「${id}」的成片在过闸后被改动：合规 PASS 证据因指纹不匹配而失效，上传被阻断（零请求）`,
      {
        content_id: id,
        kind: "video",
        expected_sha256: fp.video_sha256 ?? null,
        actual_sha256: video.sha256,
        expected_bytes: fp.video_bytes ?? null,
        actual_bytes: video.bytes,
        checked_at: evidence.checked_at ?? null,
      },
    );
  }
  if (fp.cues_sha256 !== normalized.sha256) {
    return blocked(
      "COMPLIANCE_FINGERPRINT_MISMATCH",
      `「${id}」的字幕/画面字面在过闸后被改动：合规 PASS 证据因指纹不匹配而失效，上传被阻断（零请求）`,
      {
        content_id: id,
        kind: "cues",
        expected_sha256: fp.cues_sha256 ?? null,
        actual_sha256: normalized.sha256,
        checked_at: evidence.checked_at ?? null,
      },
    );
  }
  let uploadResult = null;
  if (typeof upload === "function") {
    uploadResult = await upload({
      content_id: id,
      platform: rulesObj.platform,
      video_path: videoPath,
      fingerprint: evidence.fingerprint,
      evidence_checked_at: evidence.checked_at ?? null,
    });
  }
  return {
    allowed: true,
    code: "COMPLIANCE_PASS",
    message: `「${id}」合规 PASS 证据指纹匹配，放行上传`,
    fingerprint: evidence.fingerprint,
    evidence_checked_at: evidence.checked_at ?? null,
    upload: uploadResult,
  };
}
