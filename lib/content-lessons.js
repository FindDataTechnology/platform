// ── 内容复盘 lessons（openspec: content-lessons-feed-back / S-cp-lessons-feed-back）
//
// 「每轮表现写回 lessons 供下一轮选题使用」：
//   · collectWaveReceipts —— 从 wave-*-status.json 的 published[] 抽出带作品标识
//     （bvid / workId / url）的回执（平台 + 作品标识 + 标题 + 领域）；
//   · deriveLessons({round, receipts, metrics}) —— 为每条回执产出一条可被下一轮选题读取的 lesson：
//       · 平台侧有实测表现数据 → metrics_status=observed，metrics 原样记录实测值；
//       · 平台侧没有任何表现数据 → metrics_status=data_missing，metrics=null，
//         insight 如实写明「数据缺失，不以估计值代替」，绝不编造数字；
//       · 缺平台或作品标识的回执进 skipped（不伪装成 lesson）。
//   · validateLessons —— 每条 lesson 必须带 round / platform / work_id / metrics_status，
//     data_missing 的 metrics 必须为 null，observed 的 metrics 必须是非空对象，否则 LESSONS_INVALID；
//   · readLessonsForNextRound —— 下一轮选题可读的条目视图。
//
// 真实依据：tide-video-preproduction/output/content/DIST-OPS/03-复盘与迭代清单.md
// 「能复盘的只有状态与合规，不能复盘表现：首日数据基本未采集」。

export const CONTENT_LESSONS_SCHEMA = "content-lessons/1";

export class ContentLessonsError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "ContentLessonsError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

const METRIC_KEYS = ["views", "likes", "comments", "shares", "saves", "followers"];
const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";

function metricKey(platform, workId) {
  return `${String(platform ?? "").trim()}|${String(workId ?? "").trim()}`;
}

function normalizeMetric(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const k of METRIC_KEYS) {
    if (typeof raw[k] === "number" && Number.isFinite(raw[k])) out[k] = raw[k];
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizeMetrics(metrics) {
  const map = new Map();
  if (!metrics) return map;
  if (Array.isArray(metrics)) {
    for (const m of metrics) {
      const platform = m?.platform;
      const workId = m?.work_id ?? m?.workId ?? m?.bvid;
      const norm = normalizeMetric(m);
      if (platform && workId && norm) map.set(metricKey(platform, workId), norm);
    }
    return map;
  }
  if (typeof metrics === "object") {
    for (const [k, v] of Object.entries(metrics)) {
      const norm = normalizeMetric(v);
      if (norm) map.set(k, norm);
    }
  }
  return map;
}

function summarizeMetric(m) {
  const parts = [];
  if (m.views !== undefined) parts.push(`浏览 ${m.views}`);
  if (m.likes !== undefined) parts.push(`点赞 ${m.likes}`);
  if (m.comments !== undefined) parts.push(`评论 ${m.comments}`);
  if (m.shares !== undefined) parts.push(`分享 ${m.shares}`);
  if (m.saves !== undefined) parts.push(`收藏 ${m.saves}`);
  if (m.followers !== undefined) parts.push(`涨粉 ${m.followers}`);
  return parts.join(" / ");
}

/** 从波次状态文件（wave-*-status.json）的 published[] 抽出带作品标识的回执。 */
export function collectWaveReceipts(statusJson, sourceName = null) {
  const out = [];
  const list = Array.isArray(statusJson?.published) ? statusJson.published : [];
  for (const e of list) {
    const workId = e.bvid ?? e.workId ?? e.work_id ?? e.url ?? e.noteId ?? null;
    if (!workId) continue;
    out.push({
      platform: e.platform ?? null,
      work_id: workId,
      title: e.title ?? null,
      domain: e.domain ?? null,
      status: e.status ?? null,
      source: sourceName,
    });
  }
  return out;
}

/** 校验 lessons 结构；任何一条不合规抛 LESSONS_INVALID（details.index / reason）。 */
export function validateLessons(lessons) {
  if (!lessons || typeof lessons !== "object" || lessons.schema !== CONTENT_LESSONS_SCHEMA) {
    throw new ContentLessonsError("LESSONS_INVALID", `lessons schema 必须是 ${CONTENT_LESSONS_SCHEMA}`, 400);
  }
  if (!Array.isArray(lessons.entries)) {
    throw new ContentLessonsError("LESSONS_INVALID", "lessons.entries 必须是数组", 400);
  }
  for (let i = 0; i < lessons.entries.length; i += 1) {
    const e = lessons.entries[i] ?? {};
    if (!nonEmpty(e.round) || !nonEmpty(e.platform) || !nonEmpty(e.work_id)) {
      throw new ContentLessonsError("LESSONS_INVALID", `第 ${i + 1} 条 lesson 缺 round/platform/work_id`, 400, { index: i });
    }
    if (e.metrics_status !== "observed" && e.metrics_status !== "data_missing") {
      throw new ContentLessonsError("LESSONS_INVALID", `第 ${i + 1} 条 lesson 的 metrics_status 非法`, 400, { index: i });
    }
    if (e.metrics_status === "data_missing") {
      if (e.metrics !== null) {
        throw new ContentLessonsError("LESSONS_INVALID", `第 ${i + 1} 条 data_missing lesson 不得带任何估计值（metrics 必须为 null）`, 400, {
          index: i,
        });
      }
      if (!(nonEmpty(e.insight) && e.insight.includes("缺失") && e.insight.includes("估计值"))) {
        throw new ContentLessonsError("LESSONS_INVALID", `第 ${i + 1} 条 data_missing lesson 必须如实写明数据缺失、不以估计值代替`, 400, {
          index: i,
        });
      }
    } else if (!e.metrics || typeof e.metrics !== "object" || Object.keys(e.metrics).length === 0) {
      throw new ContentLessonsError("LESSONS_INVALID", `第 ${i + 1} 条 observed lesson 必须有实测 metrics`, 400, { index: i });
    }
  }
  return lessons;
}

/**
 * 归因位出复盘：给定一轮回执与平台侧实测表现数据，产出 lessons。
 * 没有实测数据的回执一律标 data_missing，不估计、不编造。
 */
export function deriveLessons({ round, receipts = [], metrics = null, generatedAt = null } = {}) {
  if (!nonEmpty(round)) {
    throw new ContentLessonsError("LESSONS_ROUND_REQUIRED", "必须指定复盘轮次 round", 400);
  }
  const map = normalizeMetrics(metrics);
  const entries = [];
  const skipped = [];
  for (const r of Array.isArray(receipts) ? receipts : []) {
    const platform = r?.platform ?? null;
    const workId = r?.work_id ?? r?.workId ?? r?.bvid ?? null;
    if (!nonEmpty(platform) || !nonEmpty(workId)) {
      skipped.push({
        platform: platform ?? null,
        work_id: workId ?? null,
        title: r?.title ?? null,
        reason: "缺平台或作品标识，无法关联下一轮选题",
      });
      continue;
    }
    const key = metricKey(platform, workId);
    const m = map.get(key) ?? null;
    const base = {
      id: `${round}:${key}`,
      round,
      platform,
      work_id: workId,
      title: r?.title ?? null,
      usable_for_next_round: true,
    };
    if (m) {
      entries.push({
        ...base,
        metrics_status: "observed",
        metrics: m,
        insight: `平台侧实测表现：${summarizeMetric(m)}`,
        note: null,
      });
    } else {
      entries.push({
        ...base,
        metrics_status: "data_missing",
        metrics: null,
        insight: "平台侧没有任何表现数据：如实标注数据缺失，不以估计值代替",
        note: "数据缺失",
      });
    }
  }
  const observed = entries.filter((e) => e.metrics_status === "observed").length;
  const lessons = {
    schema: CONTENT_LESSONS_SCHEMA,
    round,
    generated_at: generatedAt ?? new Date().toISOString(),
    entries,
    skipped,
    summary: {
      entries: entries.length,
      observed,
      data_missing: entries.length - observed,
      skipped: skipped.length,
    },
  };
  return validateLessons(lessons);
}

/** 下一轮选题可读的条目视图（每条必带平台与作品标识）。 */
export function readLessonsForNextRound(lessons) {
  validateLessons(lessons);
  return lessons.entries.map((e) => ({
    round: e.round,
    platform: e.platform,
    work_id: e.work_id,
    title: e.title ?? null,
    metrics_status: e.metrics_status,
    metrics: e.metrics ?? null,
    insight: e.insight,
  }));
}
