// ── 战役可回查：线索按战役归组 + 复盘读数 ────────────────────────────────────
// （product-blueprints/marketing.yaml us-mkt-campaign-review）
//
// 故事要的两件事：
//   ① 打开某战役 → 列出该战役的线索数与各自状态（新 / 跟进中 / 关闭）；
//   ② 某线索从一个战役改归另一个 → 回查两个战役：归组随之更新，历史归属可查，
//      且不丢失原始关联记录。
//
// 因此模型分三张表（同一份 statements 同时用于 SQLite 迁移与测试夹具）：
//   · marketing_campaigns            —— 战役（id / name / created_at）
//   · marketing_leads                —— 线索（状态闭集 new / following_up / closed）
//   · marketing_lead_campaign_links  —— 归属台账，只增不删：
//        一条线索在一个战役里活跃时 unassigned_at IS NULL；
//        改归时旧记录只封口（unassigned_at + moved_to_campaign_id），
//        新记录带 moved_from_campaign_id / reason / seq（同一线索内递增）。
//        所以原始关联记录永远还在——不是「先删后插」。
//
// 诚实边界：本模块读的是本库里的战役/线索归组，不替代 CRM 流水线；
// 信号→线索那一段由调用方（上游把信号转成线索时）用 createLead 的 signal_ref 留痕。

import { randomUUID } from "node:crypto";

export const SCHEMA = "marketing-campaign-review/v1";

/** 线索状态闭集。展示文案固定为 新 / 跟进中 / 关闭。 */
export const LEAD_STATUSES = Object.freeze(["new", "following_up", "closed"]);

export const LEAD_STATUS_LABELS = Object.freeze({
  new: "新",
  following_up: "跟进中",
  closed: "关闭",
});

/** 迁移语句（SQLite 与 PG 语法一致：都是 TEXT 主键，无方言分叉）。 */
export const MARKETING_CAMPAIGN_REVIEW_STATEMENTS = Object.freeze([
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
]);

export class CampaignReviewError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = "CampaignReviewError";
    this.code = code;
    this.status = status;
    this.extra = extra;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra };
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

function text(value, max = 200) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

function validId(value) {
  const s = text(value, 120);
  return s && ID_RE.test(s) ? s : null;
}

/** 线索状态归一：接受闭集代号与中文标签（新 / 跟进中 / 关闭），其余一律 null（不猜）。 */
export function normalizeLeadStatus(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return null;
  const code = s.toLowerCase().replace(/[-\s]+/g, "_");
  if (LEAD_STATUSES.includes(code)) return code;
  for (const [key, label] of Object.entries(LEAD_STATUS_LABELS)) {
    if (s === label) return key;
  }
  return null;
}

function linkView(row) {
  return {
    link_id: row.link_id,
    lead_id: row.lead_id,
    campaign_id: row.campaign_id,
    campaign_name: row.campaign_name ?? null,
    seq: Number(row.seq),
    assigned_at: row.assigned_at,
    unassigned_at: row.unassigned_at ?? null,
    active: row.unassigned_at == null,
    moved_from_campaign_id: row.moved_from_campaign_id ?? null,
    moved_to_campaign_id: row.moved_to_campaign_id ?? null,
    reason: row.reason ?? null,
  };
}

/**
 * 战役复盘 / 线索归组仓储。传入真实 db 句柄（better-sqlite3 或 PgSyncDatabase 均可）。
 */
export class MarketingCampaignStore {
  constructor({ db, now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new CampaignReviewError("DATABASE_UNAVAILABLE", "营销战役复盘需要可用的数据库句柄", 503);
    }
    this.db = db;
    this.now = typeof now === "function" ? now : () => now;
  }

  _nowIso() {
    const v = this.now();
    const d = v instanceof Date ? v : new Date(v);
    if (!Number.isFinite(d.getTime())) {
      throw new CampaignReviewError("INVALID_TIMESTAMP", "无法解析当前时间", 400);
    }
    return d.toISOString();
  }

  _at(at) {
    if (at === undefined || at === null || at === "") return this._nowIso();
    const d = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(d.getTime())) {
      throw new CampaignReviewError("INVALID_TIMESTAMP", `无法解析时间：${String(at)}`, 400);
    }
    return d.toISOString();
  }

  _withTx(fn) {
    if (typeof this.db.transaction === "function") return this.db.transaction(fn)();
    return fn();
  }

  // ── campaigns ────────────────────────────────────────────────────────────

  createCampaign(input = {}) {
    const name = text(input.name, 200);
    if (!name) throw new CampaignReviewError("INVALID_CAMPAIGN_NAME", "战役名称不能为空", 400);
    let id = null;
    if (input.id !== undefined && input.id !== null && input.id !== "") {
      id = validId(input.id);
      if (!id) {
        throw new CampaignReviewError("INVALID_CAMPAIGN_ID", "战役 id 仅允许字母、数字与 _.:-（≤80 字符）", 400);
      }
    }
    if (!id) id = `camp_${randomUUID()}`;
    const existing = this.db.prepare("SELECT id FROM marketing_campaigns WHERE id = ?").get(id);
    if (existing) {
      throw new CampaignReviewError("CAMPAIGN_EXISTS", `战役已存在：${id}`, 409, { campaign_id: id });
    }
    const ts = this._at(input.at);
    this.db.prepare("INSERT INTO marketing_campaigns (id, name, created_at) VALUES (?, ?, ?)").run(id, name, ts);
    return { id, name, created_at: ts };
  }

  _requireCampaign(campaignId) {
    const cid = validId(campaignId);
    if (!cid) {
      throw new CampaignReviewError("CAMPAIGN_NOT_FOUND", `战役不存在：${text(campaignId)}`, 404);
    }
    const row = this.db
      .prepare("SELECT id, name, created_at FROM marketing_campaigns WHERE id = ?")
      .get(cid);
    if (!row) throw new CampaignReviewError("CAMPAIGN_NOT_FOUND", `战役不存在：${cid}`, 404, { campaign_id: cid });
    return row;
  }

  getCampaign(campaignId) {
    return this._requireCampaign(campaignId);
  }

  /** 战役列表 + 每个战役的当前读数（线索数 / 按状态计数）——打开某战役前的选择面。 */
  listCampaigns() {
    const campaigns = this.db
      .prepare("SELECT id, name, created_at FROM marketing_campaigns ORDER BY created_at ASC, id ASC")
      .all();
    const rows = this.db
      .prepare("SELECT campaign_id, status FROM marketing_leads WHERE campaign_id IS NOT NULL")
      .all();
    const counts = new Map();
    for (const r of rows) {
      if (!counts.has(r.campaign_id)) {
        counts.set(r.campaign_id, { lead_count: 0, by_status: Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) });
      }
      const bucket = counts.get(r.campaign_id);
      bucket.lead_count += 1;
      if (Object.hasOwn(bucket.by_status, r.status)) bucket.by_status[r.status] += 1;
    }
    return campaigns.map((c) => {
      const bucket = counts.get(c.id) ?? { lead_count: 0, by_status: Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) };
      return { id: c.id, name: c.name, created_at: c.created_at, lead_count: bucket.lead_count, by_status: bucket.by_status };
    });
  }

  // ── leads ────────────────────────────────────────────────────────────────

  _requireLead(leadId) {
    const lid = validId(leadId);
    if (!lid) throw new CampaignReviewError("LEAD_NOT_FOUND", `线索不存在：${text(leadId)}`, 404);
    const row = this.db.prepare("SELECT * FROM marketing_leads WHERE id = ?").get(lid);
    if (!row) throw new CampaignReviewError("LEAD_NOT_FOUND", `线索不存在：${lid}`, 404, { lead_id: lid });
    return row;
  }

  _leadView(row) {
    return {
      id: row.id,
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

  getLead(leadId) {
    return this._leadView(this._requireLead(leadId));
  }

  /**
   * 信号转成线索并关联战役（故事给定条件：信号已转成线索并关联战役）。
   * signal_ref 用来回指上游信号，便于「这条链路值不值」复盘。
   */
  createLead(input = {}) {
    const campaignId = validId(input.campaign_id);
    if (!campaignId) {
      throw new CampaignReviewError("CAMPAIGN_REQUIRED", "线索必须关联战役（campaign_id 必填）", 400);
    }
    const campaign = this._requireCampaign(campaignId);
    let status = "new";
    if (input.status !== undefined && input.status !== null && input.status !== "") {
      status = normalizeLeadStatus(input.status);
      if (!status) {
        throw new CampaignReviewError(
          "INVALID_LEAD_STATUS",
          `无效的线索状态：${text(input.status, 60)}（允许：${LEAD_STATUSES.join(" / ")}，或 新 / 跟进中 / 关闭）`,
          400,
          { allowed: [...LEAD_STATUSES] },
        );
      }
    }
    let id = null;
    if (input.id !== undefined && input.id !== null && input.id !== "") {
      id = validId(input.id);
      if (!id) throw new CampaignReviewError("INVALID_LEAD_ID", "线索 id 仅允许字母、数字与 _.:-（≤80 字符）", 400);
    }
    if (!id) id = `lead_${randomUUID()}`;
    if (this.db.prepare("SELECT id FROM marketing_leads WHERE id = ?").get(id)) {
      throw new CampaignReviewError("LEAD_EXISTS", `线索已存在：${id}`, 409, { lead_id: id });
    }
    const name = text(input.name, 200) || null;
    const signalRef = text(input.signal_ref, 200) || null;
    const source = text(input.source, 80) || null;
    const ts = this._at(input.at);
    const linkId = `lnk_${randomUUID()}`;
    this._withTx(() => {
      this.db
        .prepare(
          `INSERT INTO marketing_leads
             (id, name, signal_ref, source, status, campaign_id, created_at, updated_at, status_updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, name, signalRef, source, status, campaign.id, ts, ts, ts);
      this.db
        .prepare(
          `INSERT INTO marketing_lead_campaign_links
             (link_id, lead_id, campaign_id, seq, assigned_at, unassigned_at, moved_from_campaign_id, moved_to_campaign_id, reason)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
        )
        .run(linkId, id, campaign.id, 1, ts);
    });
    return { lead: this.getLead(id), assignment: this._linkById(linkId) };
  }

  _linkById(linkId) {
    const row = this.db
      .prepare(
        `SELECT l.*, c.name AS campaign_name
           FROM marketing_lead_campaign_links l
           LEFT JOIN marketing_campaigns c ON c.id = l.campaign_id
          WHERE l.link_id = ?`,
      )
      .get(linkId);
    return row ? linkView(row) : null;
  }

  setLeadStatus(leadId, rawStatus, { at } = {}) {
    const status = normalizeLeadStatus(rawStatus);
    if (!status) {
      throw new CampaignReviewError(
        "INVALID_LEAD_STATUS",
        `无效的线索状态：${text(rawStatus, 60)}（允许：${LEAD_STATUSES.join(" / ")}，或 新 / 跟进中 / 关闭）`,
        400,
        { allowed: [...LEAD_STATUSES] },
      );
    }
    const row = this._requireLead(leadId);
    if (row.status === status) return { lead: this._leadView(row), changed: false };
    const ts = this._at(at);
    this.db
      .prepare("UPDATE marketing_leads SET status = ?, status_updated_at = ?, updated_at = ? WHERE id = ?")
      .run(status, ts, ts, row.id);
    return { lead: this.getLead(row.id), changed: true };
  }

  /**
   * 改归：线索从当前战役改归另一个战役。
   * 旧归属记录只封口（unassigned_at + moved_to_campaign_id），不删除；
   * 新归属记录带 moved_from_campaign_id 与 reason。线索状态原样保留。
   */
  reassignLead(leadId, { campaign_id, reason, at } = {}) {
    const row = this._requireLead(leadId);
    const targetId = validId(campaign_id);
    if (!targetId) {
      throw new CampaignReviewError("INVALID_REASSIGN", "改归必须给出目标战役（campaign_id）", 400);
    }
    const target = this._requireCampaign(targetId);
    const fromCampaignId = row.campaign_id ?? null;
    if (fromCampaignId === target.id) {
      throw new CampaignReviewError("LEAD_ALREADY_IN_CAMPAIGN", `线索已在战役 ${target.id}，无需改归`, 409, {
        lead_id: row.id,
        campaign_id: target.id,
      });
    }
    const ts = this._at(at);
    const why = text(reason, 200) || null;
    const linkId = `lnk_${randomUUID()}`;
    this._withTx(() => {
      const maxRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM marketing_lead_campaign_links WHERE lead_id = ?")
        .get(row.id);
      const nextSeq = Number(maxRow?.m ?? 0) + 1;
      this.db
        .prepare(
          `UPDATE marketing_lead_campaign_links
              SET unassigned_at = ?, moved_to_campaign_id = ?
            WHERE lead_id = ? AND unassigned_at IS NULL`,
        )
        .run(ts, target.id, row.id);
      this.db
        .prepare(
          `INSERT INTO marketing_lead_campaign_links
             (link_id, lead_id, campaign_id, seq, assigned_at, unassigned_at, moved_from_campaign_id, moved_to_campaign_id, reason)
           VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?)`,
        )
        .run(linkId, row.id, target.id, nextSeq, ts, fromCampaignId, why);
      this.db.prepare("UPDATE marketing_leads SET campaign_id = ?, updated_at = ? WHERE id = ?").run(target.id, ts, row.id);
    });
    return {
      lead: this.getLead(row.id),
      from_campaign_id: fromCampaignId,
      to_campaign_id: target.id,
      assignment: this._linkById(linkId),
    };
  }

  /** 线索的完整归属历史：按 seq 列出每一次关联（含已封口的原始关联记录）。 */
  leadHistory(leadId) {
    const row = this._requireLead(leadId);
    const links = this.db
      .prepare(
        `SELECT l.*, c.name AS campaign_name
           FROM marketing_lead_campaign_links l
           LEFT JOIN marketing_campaigns c ON c.id = l.campaign_id
          WHERE l.lead_id = ?
          ORDER BY l.seq ASC, l.assigned_at ASC`,
      )
      .all(row.id);
    return {
      lead: this._leadView(row),
      current_campaign_id: row.campaign_id ?? null,
      assignments: links.map(linkView),
    };
  }

  // ── campaign review ──────────────────────────────────────────────────────

  /**
   * 打开某战役的复盘读数（一屏）：
   *   lead_count / by_status（新·跟进中·关闭，合计 === lead_count）/
   *   leads（当前归组）/ attribution_history（该战役的全部归属记录，含已改归出去的）；
   *   ever_lead_count 与 moved_out_count 让「曾带来多少 / 改归走多少」也能回查。
   */
  campaignReview(campaignId) {
    const campaign = this._requireCampaign(campaignId);
    const leadRows = this.db
      .prepare("SELECT * FROM marketing_leads WHERE campaign_id = ? ORDER BY created_at ASC, id ASC")
      .all(campaign.id);
    const activeRows = this.db
      .prepare(
        "SELECT * FROM marketing_lead_campaign_links WHERE campaign_id = ? AND unassigned_at IS NULL ORDER BY seq ASC",
      )
      .all(campaign.id);
    const activeByLead = new Map(activeRows.map((r) => [r.lead_id, r]));
    const byStatus = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0]));
    const leads = leadRows.map((row) => {
      if (Object.hasOwn(byStatus, row.status)) byStatus[row.status] += 1;
      const active = activeByLead.get(row.id);
      return {
        ...this._leadView(row),
        assigned_at: active?.assigned_at ?? null,
        assignment_seq: active ? Number(active.seq) : null,
        moved_from_campaign_id: active?.moved_from_campaign_id ?? null,
      };
    });
    const linkRows = this.db
      .prepare(
        `SELECT l.*, c.name AS campaign_name, ld.name AS lead_name, ld.campaign_id AS lead_current_campaign_id
           FROM marketing_lead_campaign_links l
           LEFT JOIN marketing_campaigns c ON c.id = l.campaign_id
           LEFT JOIN marketing_leads ld ON ld.id = l.lead_id
          WHERE l.campaign_id = ?
          ORDER BY l.assigned_at ASC, l.lead_id ASC, l.seq ASC`,
      )
      .all(campaign.id);
    const everLeadIds = new Set(linkRows.map((r) => r.lead_id));
    let movedOut = 0;
    for (const lid of everLeadIds) {
      const first = linkRows.find((r) => r.lead_id === lid);
      if ((first?.lead_current_campaign_id ?? null) !== campaign.id) movedOut += 1;
    }
    return {
      schema: SCHEMA,
      generated_at: this._nowIso(),
      campaign: { id: campaign.id, name: campaign.name, created_at: campaign.created_at },
      lead_count: leads.length,
      ever_lead_count: everLeadIds.size,
      moved_out_count: movedOut,
      by_status: byStatus,
      status_labels: { ...LEAD_STATUS_LABELS },
      leads,
      attribution_history: linkRows.map((r) => ({
        ...linkView(r),
        lead_name: r.lead_name ?? null,
      })),
    };
  }
}