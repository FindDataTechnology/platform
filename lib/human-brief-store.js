// ── 人的信息面 · 本地存储（JSON，与 execution-plan / goal-loop 同风格）──────────
//
// 目录：FACET_HUMAN_BRIEFS_DIR 或 ~/.facet/human-briefs
// 文件：<briefId>.json，内容：
//   { schema: "human-brief-record/1", brief, history: [{at, by, action, ...}],
//     createdAt, updatedAt }
//
// 入口校验（validateHumanBrief）不过就拒；同 dedupeKey 重复投递默认拒
// （DUPLICATE_BRIEF），需显式 supersedes 才能出新版本并把旧版标 superseded。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HUMAN_BRIEF_ERROR_CODES,
  HUMAN_BRIEF_RECORD_SCHEMA,
  applyHumanBriefAction,
  filterHumanBriefs,
  isBriefOpenState,
  isBriefId,
  markHumanBriefState,
  validateHumanBrief,
} from "./human-brief.js";

export function humanBriefStoreDir(override = null) {
  return path.resolve(override || process.env.FACET_HUMAN_BRIEFS_DIR || path.join(os.homedir(), ".facet", "human-briefs"));
}

export function humanBriefStorePath(briefId, { dir = null } = {}) {
  const id = String(briefId ?? "").trim();
  if (!isBriefId(id)) {
    throw Object.assign(new Error(`非法 briefId：${briefId}`), { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_ID_INVALID });
  }
  return path.join(humanBriefStoreDir(dir), `${id}.json`);
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

function validationError(errors) {
  const first = errors[0] ?? { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_FIELD_MISSING, message: "brief 校验失败" };
  return Object.assign(new Error(`${first.code}: ${first.message}`), {
    code: first.code,
    details: errors,
  });
}

export function readHumanBriefRecord(briefId, { dir = null } = {}) {
  const file = humanBriefStorePath(briefId, { dir });
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error(`信息面记录损坏：${briefId} (${e?.message || e})`), {
      code: HUMAN_BRIEF_ERROR_CODES.BRIEF_RECORD_CORRUPT,
    });
  }
  if (!record || record.schema !== HUMAN_BRIEF_RECORD_SCHEMA || !record.brief || !isBriefId(record.brief.briefId)) {
    throw Object.assign(new Error(`信息面记录格式非法：${briefId}`), {
      code: HUMAN_BRIEF_ERROR_CODES.BRIEF_RECORD_CORRUPT,
    });
  }
  return record;
}

export function listHumanBriefRecords({ dir = null } = {}) {
  const base = humanBriefStoreDir(dir);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    if (!isBriefId(id)) continue;
    try {
      const record = readHumanBriefRecord(id, { dir: base });
      if (record) out.push(record);
    } catch {
      /* skip corrupt/foreign files in list; detail reports them explicitly */
    }
  }
  out.sort((a, b) => {
    const pa = Date.parse(a.brief?.producedAt ?? "") || Number(a.updatedAt ?? 0);
    const pb = Date.parse(b.brief?.producedAt ?? "") || Number(b.updatedAt ?? 0);
    return pb - pa;
  });
  return out;
}

/**
 * 投递一条 human-brief/1。
 * - 校验不过 → throw（code = 首个错误码，details = 全部 errors）
 * - 同 dedupeKey 已存在且未声明 supersedes → throw DUPLICATE_BRIEF（details.existingBriefId）
 * - 声明 supersedes → 旧记录标 superseded，新记录 version 自动 +1
 */
export function createHumanBrief(raw, { dir = null, now = Date.now(), maxItemSeconds = undefined, actor = null } = {}) {
  const { ok, errors, brief } = validateHumanBrief(raw, { now, ...(maxItemSeconds ? { maxItemSeconds } : {}) });
  if (!ok) throw validationError(errors);

  const C = HUMAN_BRIEF_ERROR_CODES;
  const records = listHumanBriefRecords({ dir });
  const existingById = records.find((r) => r.brief.briefId === brief.briefId);
  if (existingById) {
    throw Object.assign(new Error(`briefId 已存在：${brief.briefId}（需新版本请声明 supersedes）`), {
      code: C.DUPLICATE_BRIEF,
      details: { existingBriefId: brief.briefId },
    });
  }

  let previous = null;
  if (brief.supersedes) {
    previous = records.find((r) => r.brief.briefId === brief.supersedes) ?? null;
    if (!previous) {
      throw Object.assign(new Error(`supersedes 指向的 brief 不存在：${brief.supersedes}`), {
        code: C.BRIEF_SUPERSEDE_TARGET_MISSING,
        details: { supersedes: brief.supersedes },
      });
    }
    if (previous.brief.dedupeKey !== brief.dedupeKey) {
      throw Object.assign(new Error(`supersedes 必须保持同一 dedupeKey：${previous.brief.dedupeKey}`), {
        code: C.BRIEF_FIELD_MISSING,
        details: [{ code: C.BRIEF_FIELD_MISSING, path: "dedupeKey", message: "supersedes 必须保持同一 dedupeKey" }],
      });
    }
  } else {
    const duplicate = records.find(
      (r) => r.brief.dedupeKey === brief.dedupeKey && r.brief.briefId !== brief.briefId && isBriefOpenState(r.brief.state),
    );
    if (duplicate) {
      throw Object.assign(new Error(`同 dedupeKey 已有一条打开中的投递：${duplicate.brief.briefId}`), {
        code: C.DUPLICATE_BRIEF,
        details: { existingBriefId: duplicate.brief.briefId },
      });
    }
  }

  if (previous) {
    const preferred = Math.max(Number(brief.version) || 1, Number(previous.brief.version || 1) + 1);
    brief.version = preferred;
    brief.thread = brief.thread ?? previous.brief.thread ?? { rootId: previous.brief.briefId, prevId: previous.brief.briefId };
  }

  const at = new Date(Number(now)).toISOString();
  const by = actor || brief.producedBy?.agent || "system";
  const record = {
    schema: HUMAN_BRIEF_RECORD_SCHEMA,
    brief,
    history: [{ at, by, action: "delivered" }],
    createdAt: Number(now),
    updatedAt: Number(now),
  };
  writeJsonAtomic(humanBriefStorePath(brief.briefId, { dir }), record);

  if (previous) {
    const superseded = markHumanBriefState(previous.brief, "superseded", {
      now,
      by,
      note: `superseded by ${brief.briefId}`,
    });
    delete superseded.history;
    writeJsonAtomic(humanBriefStorePath(previous.brief.briefId, { dir }), {
      ...previous,
      brief: superseded,
      history: [...(previous.history ?? []), { at, by, action: "state:superseded", note: `superseded by ${brief.briefId}` }],
      updatedAt: Number(now),
    });
  }

  return record;
}

/** 应用一次动作（seen/read/decide/do/reply/snooze/dismiss/delegate/ask_back）。 */
export function applyHumanBriefActionRecord(briefId, input, { dir = null, now = Date.now(), actor = "unknown" } = {}) {
  const record = readHumanBriefRecord(briefId, { dir });
  if (!record) {
    throw Object.assign(new Error(`human brief 不存在：${briefId}`), { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_NOT_FOUND });
  }
  const withHistory = { ...record.brief, history: record.history ?? [] };
  const result = applyHumanBriefAction(withHistory, input, { now, actor });
  if (!result.ok) {
    const first = result.errors[0];
    throw Object.assign(new Error(`${first.code}: ${first.message}`), { code: first.code, details: result.errors });
  }
  const { history, ...cleanBrief } = result.brief;
  const next = {
    ...record,
    brief: cleanBrief,
    history: history ?? record.history ?? [],
    updatedAt: Number(now),
  };
  writeJsonAtomic(humanBriefStorePath(briefId, { dir }), next);
  return next;
}

/** 系统状态动作（retract/expire 等），不要求条目处于打开态。 */
export function markHumanBriefRecordState(briefId, state, { dir = null, now = Date.now(), by = "system", note = "" } = {}) {
  const record = readHumanBriefRecord(briefId, { dir });
  if (!record) {
    throw Object.assign(new Error(`human brief 不存在：${briefId}`), { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_NOT_FOUND });
  }
  const nextBrief = markHumanBriefState(record.brief, state, { now, by, note });
  const at = new Date(Number(now)).toISOString();
  const next = {
    ...record,
    brief: nextBrief,
    history: [...(record.history ?? []), { at, by, action: `state:${state}`, ...(note ? { note } : {}) }],
    updatedAt: Number(now),
  };
  writeJsonAtomic(humanBriefStorePath(briefId, { dir }), next);
  return next;
}

/** 检索（按关键词命中 title/summary/whyMe/evidence/source）。 */
export function searchHumanBriefRecords(
  q,
  { dir = null, state = null, kind = null, owner = null, needsHuman = null, includeClosed = true } = {},
) {
  const records = listHumanBriefRecords({ dir });
  const briefs = filterHumanBriefs(records, { q, state, kind, owner, needsHuman, includeClosed });
  const byId = new Map(records.map((r) => [r.brief.briefId, r]));
  return briefs.map((b) => byId.get(b.briefId)).filter(Boolean);
}

export default {
  HUMAN_BRIEF_RECORD_SCHEMA,
  humanBriefStoreDir,
  humanBriefStorePath,
  readHumanBriefRecord,
  listHumanBriefRecords,
  createHumanBrief,
  applyHumanBriefActionRecord,
  markHumanBriefRecordState,
  searchHumanBriefRecords,
};