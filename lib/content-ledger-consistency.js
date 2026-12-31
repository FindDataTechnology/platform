// ── 内容发布台账一致性检查（openspec: content-ledger-consistency / S-cp-single-ledger）
//
// 「平台状态只有一份真源，每次回执只写一处」的机检：
//   · collectManifestRecords —— 读发布清单（publish-manifest.json）：
//       domainPublications[]（领域图文/视频的提交与审核状态）与
//       additionalPublications[]（补充发布记录）；
//   · collectStatusRecords  —— 读内容波次状态文件（wave-*-status.json）的 published[]；
//   · checkLedgerConsistency —— 按作品（platform|format|domain，或 platform|title）归并：
//       · 同一作品被登记在两处（跨台账或同台账重复）→ duplicate 发现，逐处给出取值；
//       · 一处记为已发布、另一处仍为审核中/已提交 → conflict 发现，并给出该作品
//         最后一条回执的时间与原文（note）；
//   · runLedgerCheck / formatLedgerReport —— 读盘、判定、给人类可读报告。
//
// 该检查是「诊断」而不是「改数」：发现即判红（退出码非零），由人把两份台账收成一份真源。

import fs from "node:fs";
import path from "node:path";

export const LEDGER_CONSISTENCY_SCHEMA = "content-ledger-consistency/1";

export class LedgerConsistencyError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "LedgerConsistencyError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

const PUBLISHED_WORDS = ["published", "已发布", "已发表", "已过审"];
const REVIEWING_WORDS = ["submitted_pending_review", "submitted_reviewing", "reviewing", "pending_review", "审核中"];
const SUBMITTED_WORDS = ["submitted_success", "submitted", "已提交"];
const REJECTED_WORDS = ["removed_platform_violation", "rejected", "未通过"];

/** 把平台/清单里的原始状态字归一为 published / reviewing / submitted / rejected / unknown。 */
export function statusClass(raw) {
  if (raw === null || raw === undefined) return "unknown";
  const text = String(raw).trim();
  const low = text.toLowerCase();
  if (PUBLISHED_WORDS.includes(low) || PUBLISHED_WORDS.includes(text)) return "published";
  if (REVIEWING_WORDS.includes(low) || REVIEWING_WORDS.includes(text)) return "reviewing";
  if (SUBMITTED_WORDS.includes(low) || SUBMITTED_WORDS.includes(text)) return "submitted";
  if (REJECTED_WORDS.includes(low) || REJECTED_WORDS.includes(text)) return "rejected";
  return "unknown";
}

function timeValue(at) {
  const t = Date.parse(String(at ?? ""));
  return Number.isFinite(t) ? t : -Infinity;
}

function makeRecord(ledger, raw) {
  return {
    ledger,
    platform: String(raw.platform ?? "").trim(),
    format: raw.format ?? null,
    domain: raw.domain ?? null,
    title: raw.title ?? null,
    account: raw.account ?? null,
    status_raw: raw.status ?? null,
    status_class: statusClass(raw.status),
    review_status: raw.reviewStatus ?? null,
    at: raw.at ?? raw.submittedAt ?? raw.publishedAt ?? null,
    raw_text: raw.raw_text ?? raw.note ?? null,
    url: raw.url ?? null,
  };
}

/** 从发布清单（publish-manifest.json）抽取结构化发布记录。 */
export function collectManifestRecords(manifest, ledgerName = "publish-manifest.json") {
  const out = [];
  const listA = Array.isArray(manifest?.domainPublications) ? manifest.domainPublications : [];
  for (const e of listA) {
    out.push(
      makeRecord(`${ledgerName}#domainPublications`, {
        platform: e.platform,
        format: e.format,
        domain: e.domain,
        title: e.title,
        account: e.account,
        status: e.status,
        reviewStatus: e.reviewStatus,
        at: e.submittedAt,
        note: e.note,
        url: e.url,
      }),
    );
  }
  const listB = Array.isArray(manifest?.additionalPublications) ? manifest.additionalPublications : [];
  for (const e of listB) {
    out.push(
      makeRecord(`${ledgerName}#additionalPublications`, {
        platform: e.platform,
        format: e.format,
        domain: e.domain,
        title: e.title,
        account: e.account,
        status: e.status,
        reviewStatus: e.reviewStatus,
        at: e.submittedAt ?? e.publishedAt,
        note: e.note,
        url: e.url,
      }),
    );
  }
  return out;
}

/** 从波次状态文件（wave-*-status.json）的 published[] 抽取结构化发布记录。 */
export function collectStatusRecords(statusJson, ledgerName = "wave-status.json") {
  const out = [];
  const list = Array.isArray(statusJson?.published) ? statusJson.published : [];
  for (const e of list) {
    out.push(
      makeRecord(`${ledgerName}#published`, {
        platform: e.platform,
        format: e.format,
        domain: e.domain,
        title: e.title,
        account: e.account,
        status: e.status,
        reviewStatus: e.reviewStatus,
        at: e.submittedAt ?? e.publishedAt,
        note: e.note,
        url: e.url ?? e.bvid ?? null,
      }),
    );
  }
  return out;
}

/** 作品身份：有领域时 platform|format|domain，否则 platform|title。 */
export function workKey(rec) {
  const platform = String(rec.platform ?? "").trim();
  if (rec.domain) return `${platform}|${rec.format || "视频"}|${rec.domain}`;
  return `${platform}|${rec.title || "(untitled)"}`;
}

function workOf(rec, key) {
  return {
    key,
    platform: rec.platform ?? null,
    format: rec.format ?? null,
    domain: rec.domain ?? null,
    title: rec.title ?? null,
  };
}

function placeOf(rec) {
  return {
    ledger: rec.ledger,
    status: rec.status_raw,
    status_class: rec.status_class,
    review_status: rec.review_status,
    at: rec.at,
    raw_text: rec.raw_text,
  };
}

/**
 * 纯函数：对已抽取的记录做一致性判定。
 * 返回 { schema, verdict, total_records, duplicates[], conflicts[] }。
 */
export function checkLedgerConsistency(records) {
  const groups = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    const key = workKey(rec);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rec);
  }
  const duplicates = [];
  const conflicts = [];
  for (const [key, entries] of groups) {
    const ledgers = new Set(entries.map((e) => e.ledger));
    if (entries.length > 1) {
      duplicates.push({
        kind: ledgers.size > 1 ? "duplicate_across_ledgers" : "duplicate_within_ledger",
        key,
        work: workOf(entries[0], key),
        places: entries.map(placeOf),
      });
    }
    const classes = new Set(entries.map((e) => e.status_class));
    const hasPublished = classes.has("published");
    const hasNotPublished = classes.has("reviewing") || classes.has("submitted");
    if (hasPublished && hasNotPublished) {
      // 「最后一条回执」= 时间最新的一条；同刻并列时以仍为审核中/已提交的那条为准
      // （它是平台后台侧的回执，用来对质另一处「已发布」的记法）。
      const rank = (c) => (c === "reviewing" || c === "submitted" ? 1 : 0);
      const sorted = [...entries].sort((a, b) => {
        const dt = timeValue(b.at) - timeValue(a.at);
        if (dt !== 0) return dt;
        return rank(b.status_class) - rank(a.status_class);
      });
      const last = sorted[0];
      conflicts.push({
        kind: "status_conflict",
        key,
        work: workOf(entries[0], key),
        classes: [...classes],
        places: entries.map(placeOf),
        last_receipt: {
          ledger: last.ledger,
          status: last.status_raw,
          review_status: last.review_status,
          at: last.at,
          raw_text: last.raw_text,
        },
      });
    }
  }
  return {
    schema: LEDGER_CONSISTENCY_SCHEMA,
    verdict: duplicates.length > 0 || conflicts.length > 0 ? "fail" : "pass",
    total_records: Array.isArray(records) ? records.length : 0,
    duplicates,
    conflicts,
  };
}

function readJsonFile(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new LedgerConsistencyError("LEDGER_FILE_MISSING", `${label} 读不到：${file}（${err.code ?? err.message}）`, 400, { file });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new LedgerConsistencyError("LEDGER_FILE_INVALID", `${label} 不是合法 JSON：${file}（${err.message}）`, 400, { file });
  }
}

/** 读盘并检查：manifestPath + statusPaths[] → 结果（并附 files 清单）。 */
export function runLedgerCheck({ manifestPath, statusPaths = [] } = {}) {
  if (!manifestPath) {
    throw new LedgerConsistencyError("LEDGER_MANIFEST_REQUIRED", "必须指定 publish-manifest.json 路径", 400);
  }
  const manifest = readJsonFile(manifestPath, "发布清单");
  const records = [...collectManifestRecords(manifest, path.basename(manifestPath))];
  const files = [manifestPath];
  for (const sp of statusPaths) {
    const statusJson = readJsonFile(sp, "波次状态文件");
    records.push(...collectStatusRecords(statusJson, path.basename(sp)));
    files.push(sp);
  }
  const result = checkLedgerConsistency(records);
  return { ...result, files };
}

function fmtPlace(p) {
  const bits = [`ledger=${p.ledger}`, `status=${p.status ?? "-"}`];
  if (p.review_status) bits.push(`review=${p.review_status}`);
  if (p.at) bits.push(`at=${p.at}`);
  return `${bits.join(" ")} | 原文: ${p.raw_text ?? "-"}`;
}

/** 人类可读报告：逐条点名作品与两处取值；冲突附最后一条回执的时间与原文。 */
export function formatLedgerReport(result) {
  const lines = [];
  lines.push(`${result.schema}  result=${String(result.verdict).toUpperCase()}`);
  lines.push(
    `records=${result.total_records}  duplicates=${result.duplicates.length}  conflicts=${result.conflicts.length}`,
  );
  for (const d of result.duplicates) {
    const w = d.work;
    lines.push(`[${d.kind}] ${d.key}  (${w.title ?? "-"})`);
    for (const p of d.places) lines.push(`  - ${fmtPlace(p)}`);
  }
  for (const c of result.conflicts) {
    const w = c.work;
    lines.push(`[status_conflict] ${c.key}  (${w.title ?? "-"})  classes=${c.classes.join(",")}`);
    for (const p of c.places) lines.push(`  - ${fmtPlace(p)}`);
    const r = c.last_receipt;
    lines.push(`  最后一条回执: at=${r.at ?? "-"}  ledger=${r.ledger}  status=${r.status ?? "-"} | 原文: ${r.raw_text ?? "-"}`);
  }
  return lines.join("\n");
}
