// ── 信号 → 线索 → 战役复盘（product-blueprints/marketing.yaml us-mkt-signal-to-lead-campaign）──
//
// 故事要的三段，一条链路闭环：
//   ① 信号：把一条营销信号（marketing-signals 面 signals_recent / signals_by_entity 的
//      真实行形状：{ source, entity, event, date, line, capability, signal, detail }）
//      归一成带指纹的 signal_ref（sig_<16hex>）；
//   ② 线索：同一信号（指纹相同）只落一条线索（幂等，不重复建、不跟丢），初始 status=new；
//   ③ 战役复盘：线索必须归到某战役（按 id 找；只给名称时同名即用、不存在则按名建），
//      每次转换落一条带 review_id 的复盘记录；按 review_id / lead_id / signal_ref 都能
//      回查「信号 / 线索 / 战役」三段。
//
// 数据模型与营销战役复盘面同形，同库共用一份数据：
//   marketing_campaigns / marketing_leads / marketing_lead_campaign_links —— 三张表的列定义
//   与 lib/marketing-campaign-review.js 的 MARKETING_CAMPAIGN_REVIEW_STATEMENTS 逐列一致
//   （CREATE TABLE IF NOT EXISTS，合流后两套读面看到同一批线索）；
//   marketing_campaign_reviews —— 本模块追加：带日期的复盘快照（review_id 主键）。
//
// 诚实边界：本模块管平台库里的「信号→线索→战役复盘记录」，不替代外部 CRM；上游
// marketing-signals / market-public 仍只读、仍会失败（source_failures 如实记录）。

import { createHash, randomUUID } from "node:crypto";

export const SCHEMA = "marketing-lead-campaign/v1";
export const REVIEW_SCHEMA = "marketing-lead-campaign-review/v1";

/** 线索状态闭集（与战役复盘面同口径）。 */
export const LEAD_STATUSES = Object.freeze(["new", "following_up", "closed"]);
export const LEAD_STATUS_LABELS = Object.freeze({
  new: "新",
  following_up: "跟进中",
  closed: "关闭",
});

/**
 * 建表语句（SQLite 与 PG 句柄通用：TEXT 主键 / INTEGER 计数，无方言分叉）。
 * 前三张表镜像 `lib/marketing-campaign-review.js` 的同名表；第四张表只属于本模块。
 */
export const MARKETING_LEAD_CAMPAIGN_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS marketing_campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS marketing_leads (
    id TEXT PRIMARY KEY,
    name TEXT,
    signal_ref TEXT,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'following_up', 'closed')),
    campaign_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status_updated_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_leads_campaign ON marketing_leads(campaign_id)`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_leads_status ON marketing_leads(status)`,
  `CREATE TABLE IF NOT EXISTS marketing_lead_campaign_links (
    link_id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    assigned_at TEXT NOT NULL,
    unassigned_at TEXT,
    moved_from_campaign_id TEXT,
    moved_to_campaign_id TEXT,
    reason TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_lead ON marketing_lead_campaign_links(lead_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_campaign ON marketing_lead_campaign_links(campaign_id, assigned_at)`,
  `CREATE TABLE IF NOT EXISTS marketing_campaign_reviews (
    review_id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL,
    lead_id TEXT NOT NULL,
    signal_ref TEXT NOT NULL,
    signal_fingerprint TEXT NOT NULL,
    signal_json TEXT NOT NULL,
    lead_count INTEGER NOT NULL,
    by_status_json TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_campaign_reviews_campaign ON marketing_campaign_reviews(campaign_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_campaign_reviews_lead ON marketing_campaign_reviews(lead_id, created_at)`,
]);

export class LeadCampaignError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = "LeadCampaignError";
    this.code = code;
    this.status = status;
    this.extra = extra;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra };
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/;

function text(value, max = 200) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

function validId(value) {
  const s = text(value, 120);
  return s && ID_RE.test(s) ? s : null;
}

function jsonSafe(value, maxBytes = 4000) {
  if (value === undefined || value === null) return null;
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return null;
    if (Buffer.byteLength(encoded, "utf8") > maxBytes) {
      return { truncated: true, preview: encoded.slice(0, maxBytes) };
    }
    return JSON.parse(encoded);
  } catch {
    return null;
  }
}

function normalizeDate(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = typeof raw === "string" ? raw.trim() : String(raw);
  const m = DATE_RE.exec(s);
  if (!m) return undefined; // 非法日期 → 调用方 fail-closed
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}`) {
    return undefined;
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * 归一一条营销信号（marketing-signals 真实行形状 + 少量同义键）。
 * 缺来源或缺事件描述 → INVALID_SIGNAL（不猜、不造）。
 */
export function normalizeSignal(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LeadCampaignError("INVALID_SIGNAL", "信号必须是对象（营销信号行）", 400);
  }
  const source = text(raw.source, 80);
  if (!source) {
    throw new LeadCampaignError("INVALID_SIGNAL", "信号缺来源（source）", 400, { field: "source" });
  }
  let event = text(raw.event ?? raw.title ?? "", 300);
  let signalKey = text(raw.signal, 300);
  if (!event && signalKey) event = signalKey.split("|")[0].trim().slice(0, 300);
  if (!event) {
    throw new LeadCampaignError("INVALID_SIGNAL", "信号缺事件描述（event / signal）", 400, { field: "event" });
  }
  const date = normalizeDate(raw.date ?? raw.published_at ?? raw.signal_date ?? null);
  if (date === undefined) {
    throw new LeadCampaignError("INVALID_SIGNAL", `信号日期无法解析：${text(raw.date ?? raw.published_at ?? raw.signal_date, 60)}`, 400, {
      field: "date",
    });
  }
  const entity = text(raw.entity ?? raw.entity_name ?? "", 200) || null;
  const line = text(raw.line, 40) || null;
  const capability = text(raw.capability, 120) || null;
  const key = signalKey || `${event}|${date ?? ""}|${source}`;
  const detail = jsonSafe(raw.detail);
  const fingerprint = signalFingerprint({ source, entity, event, date });
  return {
    source,
    entity,
    event,
    date,
    line,
    capability,
    key,
    detail,
    fingerprint,
    signal_ref: `sig_${fingerprint}`,
  };
}

/** 信号指纹：来源 + 实体 + 事件 + 日期 的规范化 sha256 前 16 位（同信号 → 同线索）。 */
export function signalFingerprint({ source, entity, event, date } = {}) {
  const canonical = JSON.stringify([
    String(source ?? "").trim().toLowerCase(),
    String(entity ?? "").trim(),
    String(event ?? "").trim(),
    String(date ?? "").trim(),
  ]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

function leadView(row) {
  if (!row) return null;
  return {
    lead_id: row.id,
    name: row.name ?? null,
    signal_ref: row.signal_ref ?? null,
    source: row.source ?? null,
    status: row.status,
    status_label: LEAD_STATUS_LABELS[row.status] ?? row.status,
    campaign_id: row.campaign_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    status_updated_at: row.status_updated_at ?? null,
  };
}

function campaignView(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, created_at: row.created_at };
}

function linkView(row) {
  if (!row) return null;
  return {
    link_id: row.link_id,
    lead_id: row.lead_id,
    campaign_id: row.campaign_id,
    seq: Number(row.seq),
    assigned_at: row.assigned_at,
    unassigned_at: row.unassigned_at ?? null,
    active: row.unassigned_at == null,
  };
}

function emptyByStatus() {
  return Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0]));
}

function leadNameOf(signal) {
  const base = signal.entity ? `${signal.entity} · ${signal.event}` : signal.event;
  return base.slice(0, 200);
}

/**
 * 信号→线索→战役复盘 仓储。传入真实 db 句柄（node:sqlite DatabaseSync / better-sqlite3 /
 * PgSyncDatabase 均可）。ensureSchema 幂等，重复调用不会改写已有表。
 */
export class LeadCampaignStore {
  constructor({ db, now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new LeadCampaignError("DATABASE_UNAVAILABLE", "信号→线索→战役链路需要可用的数据库句柄", 503);
    }
    this.db = db;
    this.now = typeof now === "function" ? now : () => now;
    this._schemaReady = false;
  }

  ensureSchema() {
    if (this._schemaReady) return this;
    for (const stmt of MARKETING_LEAD_CAMPAIGN_STATEMENTS) this.db.exec(stmt);
    this._schemaReady = true;
    return this;
  }

  _nowIso() {
    const v = this.now();
    const d = v instanceof Date ? v : new Date(v);
    if (!Number.isFinite(d.getTime())) {
      throw new LeadCampaignError("INVALID_TIMESTAMP", "无法解析当前时间", 400);
    }
    return d.toISOString();
  }

  _at(at) {
    if (at === undefined || at === null || at === "") return this._nowIso();
    const d = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(d.getTime())) {
      throw new LeadCampaignError("INVALID_TIMESTAMP", `无法解析时间：${String(at)}`, 400);
    }
    return d.toISOString();
  }

  _withTx(fn) {
    if (typeof this.db.transaction === "function") return this.db.transaction(fn)();
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore rollback error */
      }
      throw err;
    }
  }

  // ── campaigns ────────────────────────────────────────────────────────────

  _findCampaignById(id) {
    return this.db.prepare("SELECT id, name, created_at FROM marketing_campaigns WHERE id = ?").get(id) ?? null;
  }

  _findCampaignByName(name) {
    return (
      this.db
        .prepare("SELECT id, name, created_at FROM marketing_campaigns WHERE name = ? ORDER BY created_at ASC, id ASC LIMIT 1")
        .get(name) ?? null
    );
  }

  _resolveCampaign(campaign, ts) {
    const spec = typeof campaign === "string" ? { name: campaign } : campaign;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      throw new LeadCampaignError("CAMPAIGN_REQUIRED", "必须给出要关联的战役（campaign.id 或 campaign.name）", 400);
    }
    const name = text(spec.name, 200);
    const hasId = spec.id !== undefined && spec.id !== null && spec.id !== "";
    if (hasId) {
      const id = validId(spec.id);
      if (!id) {
        throw new LeadCampaignError("INVALID_CAMPAIGN_ID", "战役 id 仅允许字母、数字与 _.:-（≤80 字符）", 400);
      }
      const existing = this._findCampaignById(id);
      if (existing) return { campaign: existing, created: false };
      if (!name) {
        throw new LeadCampaignError("CAMPAIGN_NOT_FOUND", `战役不存在：${id}（要新建请同时给 name）`, 404, { campaign_id: id });
      }
      this.db.prepare("INSERT INTO marketing_campaigns (id, name, created_at) VALUES (?, ?, ?)").run(id, name, ts);
      return { campaign: { id, name, created_at: ts }, created: true };
    }
    if (!name) {
      throw new LeadCampaignError("CAMPAIGN_REQUIRED", "必须给出要关联的战役（campaign.id 或 campaign.name）", 400);
    }
    const existing = this._findCampaignByName(name);
    if (existing) return { campaign: existing, created: false };
    const id = `camp_${randomUUID()}`;
    this.db.prepare("INSERT INTO marketing_campaigns (id, name, created_at) VALUES (?, ?, ?)").run(id, name, ts);
    return { campaign: { id, name, created_at: ts }, created: true };
  }

  // ── reviews ──────────────────────────────────────────────────────────────

  _reviewView(row) {
    if (!row) return null;
    let byStatus = {};
    let snapshot = null;
    try {
      byStatus = JSON.parse(row.by_status_json);
    } catch {
      byStatus = {};
    }
    try {
      snapshot = JSON.parse(row.snapshot_json);
    } catch {
      snapshot = null;
    }
    return {
      review_id: row.review_id,
      schema: REVIEW_SCHEMA,
      campaign_id: row.campaign_id,
      campaign_name: snapshot?.campaign?.name ?? null,
      lead_id: row.lead_id,
      signal_ref: row.signal_ref,
      signal_fingerprint: row.signal_fingerprint,
      lead_count: Number(row.lead_count),
      by_status: byStatus,
      generated_at: row.created_at,
      leads: Array.isArray(snapshot?.leads) ? snapshot.leads : [],
    };
  }

  _reviewSignal(row) {
    if (!row?.signal_json) return null;
    try {
      return JSON.parse(row.signal_json);
    } catch {
      return null;
    }
  }

  _latestReviewForLead(leadId, campaignId) {
    return (
      this.db
        .prepare(
          `SELECT * FROM marketing_campaign_reviews
            WHERE lead_id = ? AND campaign_id = ?
            ORDER BY created_at DESC, review_id DESC LIMIT 1`,
        )
        .get(leadId, campaignId) ?? null
    );
  }

  _createReview({ campaign, leadRow, normalized, ts }) {
    const leadRows = this.db
      .prepare(
        "SELECT id, name, signal_ref, status, created_at FROM marketing_leads WHERE campaign_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(campaign.id);
    const byStatus = emptyByStatus();
    for (const r of leadRows) {
      if (Object.hasOwn(byStatus, r.status)) byStatus[r.status] += 1;
    }
    const reviewId = `mrv_${randomUUID()}`;
    const snapshot = {
      schema: REVIEW_SCHEMA,
      review_id: reviewId,
      generated_at: ts,
      campaign: { id: campaign.id, name: campaign.name },
      lead_id: leadRow.id,
      signal_ref: normalized.signal_ref,
      signal_fingerprint: normalized.fingerprint,
      lead_count: leadRows.length,
      by_status: byStatus,
      leads: leadRows.map((r) => ({
        lead_id: r.id,
        name: r.name ?? null,
        status: r.status,
        status_label: LEAD_STATUS_LABELS[r.status] ?? r.status,
        signal_ref: r.signal_ref ?? null,
        created_at: r.created_at,
      })),
    };
    this.db
      .prepare(
        `INSERT INTO marketing_campaign_reviews
           (review_id, campaign_id, lead_id, signal_ref, signal_fingerprint, signal_json,
            lead_count, by_status_json, snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        reviewId,
        campaign.id,
        leadRow.id,
        normalized.signal_ref,
        normalized.fingerprint,
        JSON.stringify(normalized),
        leadRows.length,
        JSON.stringify(byStatus),
        JSON.stringify(snapshot),
        ts,
      );
    return this.getReview(reviewId);
  }

  getReview(reviewId) {
    const id = text(reviewId, 120);
    if (!id) throw new LeadCampaignError("REVIEW_NOT_FOUND", "缺少 review_id", 404);
    const row = this.db.prepare("SELECT * FROM marketing_campaign_reviews WHERE review_id = ?").get(id);
    if (!row) throw new LeadCampaignError("REVIEW_NOT_FOUND", `复盘记录不存在：${id}`, 404, { review_id: id });
    return this._reviewView(row);
  }

  listReviews(campaignId) {
    const cid = validId(campaignId);
    if (!cid) throw new LeadCampaignError("CAMPAIGN_REQUIRED", "缺少战役 id", 400);
    const rows = this.db
      .prepare("SELECT * FROM marketing_campaign_reviews WHERE campaign_id = ? ORDER BY created_at ASC, review_id ASC")
      .all(cid);
    return rows.map((r) => this._reviewView(r));
  }

  // ── convert ──────────────────────────────────────────────────────────────

  /**
   * 把一条信号落成线索并关联战役，同时落一条带 review_id 的战役复盘记录。
   * 同一信号（signal_ref 相同）重复转换 → 复用已有线索（deduplicated=true），不重复建。
   */
  convertSignalToLead({ signal, campaign, at } = {}) {
    this.ensureSchema();
    const normalized = normalizeSignal(signal);
    const ts = this._at(at);

    const result = this._withTx(() => {
      const { campaign: camp, created: campaignCreated } = this._resolveCampaign(campaign, ts);
      const existing = this.db
        .prepare("SELECT * FROM marketing_leads WHERE signal_ref = ? ORDER BY created_at ASC, id ASC LIMIT 1")
        .get(normalized.signal_ref);

      if (existing) {
        if ((existing.campaign_id ?? null) !== camp.id) {
          throw new LeadCampaignError(
            "LEAD_ALREADY_IN_OTHER_CAMPAIGN",
            `该信号已落成线索 ${existing.id} 并归在战役 ${existing.campaign_id ?? "（无）"}，不静默改归`,
            409,
            { lead_id: existing.id, campaign_id: camp.id, existing_campaign_id: existing.campaign_id ?? null },
          );
        }
        const latest = this._latestReviewForLead(existing.id, camp.id);
        const review = latest ? this._reviewView(latest) : this._createReview({ campaign: camp, leadRow: existing, normalized, ts });
        const link = this.db
          .prepare("SELECT * FROM marketing_lead_campaign_links WHERE lead_id = ? AND campaign_id = ? AND unassigned_at IS NULL ORDER BY seq DESC LIMIT 1")
          .get(existing.id, camp.id);
        return {
          deduplicated: true,
          leadRow: existing,
          campaign: camp,
          campaignCreated,
          assignment: link,
          review,
        };
      }

      const leadId = `lead_${randomUUID()}`;
      const linkId = `lnk_${randomUUID()}`;
      const leadName = leadNameOf(normalized);
      this.db
        .prepare(
          `INSERT INTO marketing_leads
             (id, name, signal_ref, source, status, campaign_id, created_at, updated_at, status_updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(leadId, leadName, normalized.signal_ref, normalized.source, "new", camp.id, ts, ts, ts);
      this.db
        .prepare(
          `INSERT INTO marketing_lead_campaign_links
             (link_id, lead_id, campaign_id, seq, assigned_at, unassigned_at, moved_from_campaign_id, moved_to_campaign_id, reason)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
        )
        .run(linkId, leadId, camp.id, 1, ts);
      const leadRow = this.db.prepare("SELECT * FROM marketing_leads WHERE id = ?").get(leadId);
      const review = this._createReview({ campaign: camp, leadRow, normalized, ts });
      const link = this.db.prepare("SELECT * FROM marketing_lead_campaign_links WHERE link_id = ?").get(linkId);
      return {
        deduplicated: false,
        leadRow,
        campaign: camp,
        campaignCreated,
        assignment: link,
        review,
      };
    });

    return {
      ok: true,
      schema: SCHEMA,
      deduplicated: result.deduplicated,
      lead_id: result.leadRow.id,
      lead: leadView(result.leadRow),
      campaign: { ...campaignView(result.campaign), created: result.campaignCreated },
      assignment: linkView(result.assignment),
      campaign_review: result.review,
      signal: normalized,
    };
  }

  // ── lookup ───────────────────────────────────────────────────────────────

  /** 按 review_id / lead_id / signal_ref 任一回查整条链路：信号 → 线索 → 战役 → 复盘记录。 */
  lookupChain(query = {}) {
    this.ensureSchema();
    const q = query && typeof query === "object" ? query : {};
    let by = null;
    let reviewRow = null;
    let leadRow = null;

    if (q.review_id) {
      by = "review_id";
      reviewRow = this.db.prepare("SELECT * FROM marketing_campaign_reviews WHERE review_id = ?").get(text(q.review_id, 120));
      if (!reviewRow) throw new LeadCampaignError("CHAIN_NOT_FOUND", `复盘记录不存在：${q.review_id}`, 404);
      leadRow = this.db.prepare("SELECT * FROM marketing_leads WHERE id = ?").get(reviewRow.lead_id);
    } else if (q.lead_id) {
      by = "lead_id";
      leadRow = this.db.prepare("SELECT * FROM marketing_leads WHERE id = ?").get(text(q.lead_id, 120));
      if (!leadRow) throw new LeadCampaignError("CHAIN_NOT_FOUND", `线索不存在：${q.lead_id}`, 404);
      reviewRow = this.db
        .prepare("SELECT * FROM marketing_campaign_reviews WHERE lead_id = ? ORDER BY created_at DESC, review_id DESC LIMIT 1")
        .get(leadRow.id);
    } else if (q.signal_ref) {
      by = "signal_ref";
      leadRow = this.db
        .prepare("SELECT * FROM marketing_leads WHERE signal_ref = ? ORDER BY created_at ASC, id ASC LIMIT 1")
        .get(text(q.signal_ref, 120));
      if (!leadRow) throw new LeadCampaignError("CHAIN_NOT_FOUND", `信号引用不存在：${q.signal_ref}`, 404);
      reviewRow = this.db
        .prepare("SELECT * FROM marketing_campaign_reviews WHERE lead_id = ? ORDER BY created_at DESC, review_id DESC LIMIT 1")
        .get(leadRow.id);
    } else {
      throw new LeadCampaignError("INVALID_LOOKUP", "回查需要 review_id / lead_id / signal_ref 之一", 400);
    }

    const campaignId = leadRow?.campaign_id ?? reviewRow?.campaign_id ?? null;
    const campaignRow = campaignId ? this._findCampaignById(campaignId) : null;
    let linkRow = null;
    if (leadRow) {
      linkRow = this.db
        .prepare("SELECT * FROM marketing_lead_campaign_links WHERE lead_id = ? AND unassigned_at IS NULL ORDER BY seq DESC LIMIT 1")
        .get(leadRow.id);
    }
    const review = reviewRow ? this._reviewView(reviewRow) : null;
    const signal = this._reviewSignal(reviewRow);

    return {
      ok: true,
      schema: SCHEMA,
      lookup: {
        by,
        review_id: reviewRow?.review_id ?? null,
        lead_id: leadRow?.id ?? reviewRow?.lead_id ?? null,
        campaign_id: campaignId,
        signal_ref: leadRow?.signal_ref ?? reviewRow?.signal_ref ?? null,
      },
      chain: {
        signal,
        lead: leadView(leadRow),
        campaign: campaignView(campaignRow),
        assignment: linkView(linkRow),
        review,
      },
    };
  }
}

export default { SCHEMA, REVIEW_SCHEMA, LeadCampaignStore, LeadCampaignError, normalizeSignal, signalFingerprint, MARKETING_LEAD_CAMPAIGN_STATEMENTS };