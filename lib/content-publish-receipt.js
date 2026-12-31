// ── 发布回执（openspec: content-publish-receipts / S-cp-publish-receipts）
//
// 「每次发布都留下可复核回执（时间、平台、标题、封面、状态、作品标识）」：
//   · RECEIPT_REQUIRED_FIELDS —— 六项必填：platform / account / title / submitted_at / cover / work_id；
//   · validateReceipt / createPublishReceipt —— 缺任一项即 RECEIPT_INCOMPLETE（点名缺的字段），
//     齐备才生成 publish-receipt/1 回执（status=submitted）；
//   · claimPublished(receipt,{evidence}) —— 回执要记为「已发布」时必须给平台侧可见证据
//     （kind=platform_visible 且带 url 或 detail）；只见到发布成功页 / 没有证据时
//     一律记为 pending_verification（待复核），绝不写 published；
//   · collectManifestReceipts(manifest) —— 从 publish-manifest.json 的 tasks[].publishResult
//     与 domainPublications[] 抽成回执候选，供真实台账审计；
//   · auditReceipts(receipts) —— 汇总不完整回执与未复核的「已发布」声明。
//
// 口径来源：content-production 蓝图 S-cp-publish-receipts 的 A1/A2。

export const PUBLISH_RECEIPT_SCHEMA = "publish-receipt/1";

export class PublishReceiptError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "PublishReceiptError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

export const RECEIPT_REQUIRED_FIELDS = [
  { key: "platform", label: "平台" },
  { key: "account", label: "账号" },
  { key: "title", label: "标题" },
  { key: "submitted_at", label: "提交时间" },
  { key: "cover", label: "封面" },
  { key: "work_id", label: "作品标识" },
];

function pick(input, keys) {
  for (const k of keys) {
    const v = input?.[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return v;
  }
  return null;
}

/** 归一字段名（也接受 camelCase 来源字段）。 */
export function normalizeReceiptInput(input) {
  const src = input ?? {};
  return {
    platform: pick(src, ["platform"]),
    account: pick(src, ["account"]),
    title: pick(src, ["title"]),
    submitted_at: pick(src, ["submitted_at", "submittedAt", "publishedAt", "at"]),
    cover: pick(src, ["cover", "coverPath", "cover_path"]),
    work_id: pick(src, ["work_id", "workId", "bvid", "url"]),
    url: pick(src, ["url"]),
    note: pick(src, ["note"]),
  };
}

/** 六项必填是否齐全：返回 { complete, missing[], missing_labels[] }。 */
export function validateReceipt(input) {
  const norm = normalizeReceiptInput(input);
  const missing = [];
  const missing_labels = [];
  for (const f of RECEIPT_REQUIRED_FIELDS) {
    if (!norm[f.key]) {
      missing.push(f.key);
      missing_labels.push(f.label);
    }
  }
  return { complete: missing.length === 0, missing, missing_labels };
}

/** 生成回执：缺任一项抛 RECEIPT_INCOMPLETE（details.missing / missing_labels）。 */
export function createPublishReceipt(input, { now = null } = {}) {
  const check = validateReceipt(input);
  if (!check.complete) {
    throw new PublishReceiptError(
      "RECEIPT_INCOMPLETE",
      `回执不完整，缺：${check.missing_labels.join("、")}`,
      400,
      { missing: check.missing, missing_labels: check.missing_labels },
    );
  }
  const norm = normalizeReceiptInput(input);
  return {
    schema: PUBLISH_RECEIPT_SCHEMA,
    platform: norm.platform,
    account: norm.account,
    title: norm.title,
    submitted_at: norm.submitted_at,
    cover: norm.cover,
    work_id: norm.work_id,
    url: norm.url ?? null,
    note: norm.note ?? null,
    status: "submitted",
    verification: null,
    created_at: now ?? new Date().toISOString(),
  };
}

/**
 * 回执声称「已发布」时必须复核公开状态：
 *   evidence.kind === "platform_visible" 且 url 或 detail 非空 → status=published；
 *   只见到发布成功页（success_page_only）/ 其他 / 没有证据 → status=pending_verification（待复核）。
 */
export function claimPublished(receipt, { evidence = null, now = null, by = null } = {}) {
  const at = now ?? new Date().toISOString();
  const kind = evidence?.kind ?? "none";
  const url = pick(evidence ?? {}, ["url"]);
  const detail = pick(evidence ?? {}, ["detail", "text", "note"]);
  if (kind === "platform_visible" && (url || detail)) {
    return {
      ...receipt,
      status: "published",
      verification: { kind: "platform_visible", url: url ?? null, detail: detail ?? null, verified_at: at, by },
    };
  }
  return {
    ...receipt,
    status: "pending_verification",
    verification: {
      kind,
      url: null,
      detail: detail ?? null,
      verified_at: at,
      by,
      reason:
        kind === "success_page_only"
          ? "只见到发布成功页，未见平台侧可见证据：记为待复核"
          : "未提供平台侧可见证据：记为待复核",
    },
  };
}

/** 依据发布结果对象推断证据类型：有 URL 或平台侧列表/已过审字样才算平台可见。 */
export function classifyEvidence(result) {
  const r = result ?? {};
  const url = pick(r, ["url"]);
  if (url) return { kind: "platform_visible", url, detail: [r.reviewStatus, r.note].filter(Boolean).join("；") || null };
  const text = [r.reviewStatus, r.note].filter(Boolean).join("；");
  if (!text) return null;
  if (/发布成功页/.test(text) && !/(已发表|已发布|已开放浏览|已过审|作品列表|视频列表|列表顶部)/.test(text)) {
    return { kind: "success_page_only", detail: text };
  }
  if (/(已发表|已发布|已开放浏览|已过审|作品列表|视频列表|列表顶部)/.test(text)) {
    return { kind: "platform_visible", detail: text };
  }
  return { kind: "success_page_only", detail: text };
}

/** 从 publish-manifest.json 抽回执候选：tasks[].publishResult 与 domainPublications[]。 */
export function collectManifestReceipts(manifest) {
  const out = [];
  const tasks = Array.isArray(manifest?.tasks) ? manifest.tasks : [];
  for (const t of tasks) {
    const pr = t?.publishResult;
    if (!pr || typeof pr !== "object") continue;
    const title = pr.title ?? (Array.isArray(t.titleOptions) ? t.titleOptions[0] : null);
    const accepted = t.status === "published";
    out.push({
      source: `tasks:${t.id ?? "(no-id)"}`,
      platform: pr.platform ?? t.platform ?? null,
      account: pr.account ?? null,
      title: title ?? null,
      submitted_at: pr.submittedAt ?? pr.publishedAt ?? null,
      cover: pr.cover ?? t.coverPath ?? null,
      work_id: pr.bvid ?? pr.workId ?? pr.url ?? null,
      url: pr.url ?? null,
      note: pr.note ?? null,
      claimed_status: accepted ? "published" : null,
      evidence: accepted ? classifyEvidence(pr) : null,
    });
  }
  const pubs = Array.isArray(manifest?.domainPublications) ? manifest.domainPublications : [];
  for (const e of pubs) {
    const accepted = e.status === "published";
    out.push({
      source: `domainPublications:${e.id ?? "(no-id)"}`,
      platform: e.platform ?? null,
      account: e.account ?? null,
      title: e.title ?? null,
      submitted_at: e.submittedAt ?? e.publishedAt ?? null,
      cover: e.cover ?? null,
      work_id: e.url ?? e.workId ?? null,
      url: e.url ?? null,
      note: e.note ?? null,
      claimed_status: accepted ? "published" : null,
      evidence: accepted ? classifyEvidence(e) : null,
    });
  }
  return out;
}

/**
 * 审计一组回执：不完整（缺必填）与声称已发布却无平台侧可见证据（→ 待复核）都判红。
 * 返回 { schema, verdict, total, incomplete[], unverified[], pending[], published_count }。
 */
export function auditReceipts(receipts, { now = null } = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  const incomplete = [];
  const unverified = [];
  const pending = [];
  let publishedCount = 0;
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i] ?? {};
    const check = validateReceipt(r);
    if (!check.complete) {
      incomplete.push({
        index: i,
        source: r.source ?? null,
        title: r.title ?? null,
        missing: check.missing,
        missing_labels: check.missing_labels,
      });
    }
    let effective = null;
    if (r.claimed_status === "published") {
      const claimed = claimPublished(
        { ...normalizeReceiptInput(r), status: "submitted" },
        { evidence: r.evidence ?? null, now, by: "audit" },
      );
      effective = claimed.status;
      if (claimed.status !== "published") {
        unverified.push({
          index: i,
          source: r.source ?? null,
          title: r.title ?? null,
          status: claimed.status,
          reason: claimed.verification?.reason ?? "无平台侧可见证据",
        });
      } else {
        publishedCount += 1;
      }
    } else if (r.status === "published" && r.verification?.kind !== "platform_visible") {
      unverified.push({
        index: i,
        source: r.source ?? null,
        title: r.title ?? null,
        status: "pending_verification",
        reason: "回执标为已发布但没有 platform_visible 证据",
      });
      effective = "pending_verification";
    } else if (r.status === "published") {
      publishedCount += 1;
      effective = "published";
    }
    if (effective === "pending_verification") {
      pending.push({ index: i, source: r.source ?? null, title: r.title ?? null });
    }
  }
  return {
    schema: PUBLISH_RECEIPT_SCHEMA,
    verdict: incomplete.length > 0 || unverified.length > 0 ? "fail" : "pass",
    total: list.length,
    incomplete,
    unverified,
    pending,
    published_count: publishedCount,
  };
}
