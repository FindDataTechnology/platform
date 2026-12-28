// ── 访客咨询进对接队列（product-blueprints/marketing.yaml us-mkt-inquiry-handoff）
//
// 故事要的两件事：
//   ① 访客从落地页客服台提交一条咨询 → 返回可核的受理编号，营销侧队列出现该条
//      （含来源页 source_page）；
//   ② 运营处理后状态可回写（已联系 / 已转线索），访客侧凭受理编号可查状态。
//
// 两张表（同一份 statements 同时用于 SQLite 迁移与测试夹具）：
//   · marketing_inquiries       —— 咨询本体：receipt_no 是唯一对外编号（随机、不可枚举），
//                                  状态闭集 new / contacted / converted_to_lead；
//   · marketing_inquiry_events  —— 状态流转台账（只增不删）：每次回写追加一行，
//                                  含 from_status / to_status / note / at。
//
// 诚实边界：本模块只负责「受理编号 + 队列 + 状态回写 + 凭编号查状态」，
// 不发送通知、不自动建线索（「已转线索」是运营回写的状态，不假装已入 CRM）。

import { randomBytes, randomUUID } from "node:crypto";

export const SCHEMA = "marketing-inquiry-handoff/v1";

/** 咨询状态闭集。展示文案固定为 待对接 / 已联系 / 已转线索。 */
export const INQUIRY_STATUSES = Object.freeze(["new", "contacted", "converted_to_lead"]);

export const INQUIRY_STATUS_LABELS = Object.freeze({
  new: "待对接",
  contacted: "已联系",
  converted_to_lead: "已转线索",
});

/** 迁移语句（SQLite 与 PG 语法一致：都是 TEXT 主键，无方言分叉）。 */
export const MARKETING_INQUIRY_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS marketing_inquiries (
    receipt_no TEXT PRIMARY KEY,
    message TEXT NOT NULL,
    contact TEXT,
    source_page TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted_to_lead')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status_updated_at TEXT,
    status_note TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_status ON marketing_inquiries(status)`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_created ON marketing_inquiries(created_at)`,
  `CREATE TABLE IF NOT EXISTS marketing_inquiry_events (
    event_id TEXT PRIMARY KEY,
    receipt_no TEXT NOT NULL,
    seq INTEGER NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    note TEXT,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_marketing_inquiry_events_receipt ON marketing_inquiry_events(receipt_no, seq)`,
]);

export class InquiryHandoffError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = "InquiryHandoffError";
    this.code = code;
    this.status = status;
    this.extra = extra;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra };
  }
}

// 受理编号：INQ-YYYYMMDD-XXXXXXXX（8 位随机码，去掉易混字符 0/1/I/O）。
// 随机即能力凭证：访客凭编号查状态，编号不可枚举。
const RECEIPT_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const RECEIPT_RE = /^INQ-\d{8}-[2-9A-HJ-NP-Z]{8}$/;

function randomReceiptCode(len = 8) {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += RECEIPT_ALPHABET[bytes[i] % RECEIPT_ALPHABET.length];
  return out;
}

function text(value, max = 200) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

/** 受理编号归一：去空白转大写；格式不符一律 null（不猜）。 */
export function normalizeReceiptNo(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase();
  return RECEIPT_RE.test(s) ? s : null;
}

/** 状态归一：接受闭集代号与中文标签（待对接 / 已联系 / 已转线索），其余一律 null。 */
export function normalizeInquiryStatus(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  const code = s.toLowerCase().replace(/[-\s]+/g, "_");
  if (INQUIRY_STATUSES.includes(code)) return code;
  for (const [key, label] of Object.entries(INQUIRY_STATUS_LABELS)) {
    if (s === label) return key;
  }
  return null;
}

function eventView(row) {
  return {
    event_id: row.event_id,
    receipt_no: row.receipt_no,
    seq: Number(row.seq),
    from_status: row.from_status ?? null,
    from_status_label: row.from_status ? (INQUIRY_STATUS_LABELS[row.from_status] ?? row.from_status) : null,
    to_status: row.to_status,
    to_status_label: INQUIRY_STATUS_LABELS[row.to_status] ?? row.to_status,
    note: row.note ?? null,
    at: row.at,
  };
}

/**
 * 咨询对接队列仓储。传入真实 db 句柄（better-sqlite3 或 PgSyncDatabase 均可）。
 */
export class MarketingInquiryStore {
  constructor({ db, now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new InquiryHandoffError("DATABASE_UNAVAILABLE", "营销咨询队列需要可用的数据库句柄", 503);
    }
    this.db = db;
    this.now = typeof now === "function" ? now : () => now;
  }

  _nowIso() {
    const v = this.now();
    const d = v instanceof Date ? v : new Date(v);
    if (!Number.isFinite(d.getTime())) {
      throw new InquiryHandoffError("INVALID_TIMESTAMP", "无法解析当前时间", 400);
    }
    return d.toISOString();
  }

  _at(at) {
    if (at === undefined || at === null || at === "") return this._nowIso();
    const d = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(d.getTime())) {
      throw new InquiryHandoffError("INVALID_TIMESTAMP", `无法解析时间：${String(at)}`, 400);
    }
    return d.toISOString();
  }

  _withTx(fn) {
    if (typeof this.db.transaction === "function") return this.db.transaction(fn)();
    return fn();
  }

  // ── views ────────────────────────────────────────────────────────────────

  _opsView(row) {
    return {
      receipt_no: row.receipt_no,
      message: row.message,
      contact: row.contact ?? null,
      source_page: row.source_page,
      status: row.status,
      status_label: INQUIRY_STATUS_LABELS[row.status] ?? row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      status_updated_at: row.status_updated_at ?? null,
      status_note: row.status_note ?? null,
    };
  }

  /** 访客侧视图：凭编号可见的字段；不回传联系方式（contact）。 */
  _visitorView(row) {
    return {
      receipt_no: row.receipt_no,
      message: row.message,
      source_page: row.source_page,
      status: row.status,
      status_label: INQUIRY_STATUS_LABELS[row.status] ?? row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      status_updated_at: row.status_updated_at ?? null,
      status_note: row.status_note ?? null,
    };
  }

  _requireReceipt(receiptNo) {
    const normalized = normalizeReceiptNo(receiptNo);
    if (!normalized) {
      throw new InquiryHandoffError("INQUIRY_NOT_FOUND", `受理编号不存在：${text(receiptNo, 60)}`, 404);
    }
    const row = this.db.prepare("SELECT * FROM marketing_inquiries WHERE receipt_no = ?").get(normalized);
    if (!row) {
      throw new InquiryHandoffError("INQUIRY_NOT_FOUND", `受理编号不存在：${normalized}`, 404, {
        receipt_no: normalized,
      });
    }
    return row;
  }

  // ── visitor submission ───────────────────────────────────────────────────

  /**
   * 访客提交一条咨询：返回可核的受理编号；同一事务里把初始状态事件也落账。
   * message 与 source_page 必填（队列必须带来源页）；contact 可选。
   */
  submitInquiry(input = {}) {
    const message = text(input.message, 2000);
    if (!message) {
      throw new InquiryHandoffError("INVALID_INQUIRY_MESSAGE", "咨询内容不能为空（message 必填）", 400);
    }
    const sourcePage = text(input.source_page ?? input.sourcePage, 500);
    if (!sourcePage) {
      throw new InquiryHandoffError("INVALID_SOURCE_PAGE", "来源页不能为空（source_page 必填）", 400);
    }
    const contact = text(input.contact, 200) || null;
    const ts = this._at(input.at);
    const datePart = ts.slice(0, 10).replace(/-/g, "");

    let receiptNo = null;
    for (let i = 0; i < 5; i += 1) {
      const candidate = `INQ-${datePart}-${randomReceiptCode(8)}`;
      const hit = this.db.prepare("SELECT receipt_no FROM marketing_inquiries WHERE receipt_no = ?").get(candidate);
      if (!hit) {
        receiptNo = candidate;
        break;
      }
    }
    if (!receiptNo) {
      throw new InquiryHandoffError("RECEIPT_GENERATION_FAILED", "受理编号生成失败，请重试", 503);
    }

    const eventId = `mie_${randomUUID()}`;
    this._withTx(() => {
      this.db
        .prepare(
          `INSERT INTO marketing_inquiries
             (receipt_no, message, contact, source_page, status, created_at, updated_at, status_updated_at, status_note)
           VALUES (?, ?, ?, ?, 'new', ?, ?, ?, NULL)`,
        )
        .run(receiptNo, message, contact, sourcePage, ts, ts, ts);
      this.db
        .prepare(
          `INSERT INTO marketing_inquiry_events
             (event_id, receipt_no, seq, from_status, to_status, note, at)
           VALUES (?, ?, 1, NULL, 'new', NULL, ?)`,
        )
        .run(eventId, receiptNo, ts);
    });

    return this._opsView(this._requireReceipt(receiptNo));
  }

  // ── visitor status lookup ────────────────────────────────────────────────

  /** 访客侧：凭受理编号查当前状态（acc-mkt-inq-2）。 */
  inquiryStatus(receiptNo) {
    return this._visitorView(this._requireReceipt(receiptNo));
  }

  /** 运营侧：单条详情（含联系方式）。 */
  getInquiry(receiptNo) {
    return this._opsView(this._requireReceipt(receiptNo));
  }

  // ── marketing ops queue ──────────────────────────────────────────────────

  /**
   * 营销侧对接队列（acc-mkt-inq-1）：按提交顺序列出咨询（含来源页），
   * 并给出状态计数；可按状态闭集过滤。
   */
  queue({ status } = {}) {
    let filter = null;
    if (status !== undefined && status !== null && status !== "") {
      if (typeof status !== "string") {
        throw new InquiryHandoffError("INVALID_INQUIRY_STATUS", "status 过滤只接受单个状态字符串", 400, {
          allowed: [...INQUIRY_STATUSES],
        });
      }
      const raw = status.trim().toLowerCase();
      if (raw !== "all" && raw !== "*") {
        filter = normalizeInquiryStatus(status);
        if (!filter) {
          throw new InquiryHandoffError(
            "INVALID_INQUIRY_STATUS",
            `无效的咨询状态：${text(status, 60)}（允许：${INQUIRY_STATUSES.join(" / ")}，或 待对接 / 已联系 / 已转线索）`,
            400,
            { allowed: [...INQUIRY_STATUSES] },
          );
        }
      }
    }

    const counts = Object.fromEntries(INQUIRY_STATUSES.map((s) => [s, 0]));
    const countRows = this.db
      .prepare("SELECT status, COUNT(*) AS n FROM marketing_inquiries GROUP BY status")
      .all();
    let total = 0;
    for (const r of countRows) {
      const n = Number(r.n) || 0;
      total += n;
      if (Object.hasOwn(counts, r.status)) counts[r.status] = n;
    }

    const rows = filter
      ? this.db
          .prepare("SELECT * FROM marketing_inquiries WHERE status = ? ORDER BY created_at ASC, receipt_no ASC")
          .all(filter)
      : this.db.prepare("SELECT * FROM marketing_inquiries ORDER BY created_at ASC, receipt_no ASC").all();

    return {
      schema: SCHEMA,
      generated_at: this._nowIso(),
      status_filter: filter,
      counts: { ...counts, total },
      inquiries: rows.map((r) => this._opsView(r)),
    };
  }

  // ── ops status write-back ────────────────────────────────────────────────

  /**
   * 运营回写状态（acc-mkt-inq-2）：只接受闭集（已联系 / 已转线索 等）。
   * 状态变化时追加一条流转事件；相同状态重复回写不写空事件（changed:false）。
   */
  updateStatus(receiptNo, rawStatus, { note, at } = {}) {
    const row = this._requireReceipt(receiptNo);
    const status = normalizeInquiryStatus(rawStatus);
    if (!status) {
      throw new InquiryHandoffError(
        "INVALID_INQUIRY_STATUS",
        `无效的咨询状态：${text(rawStatus, 60)}（允许：${INQUIRY_STATUSES.join(" / ")}，或 待对接 / 已联系 / 已转线索）`,
        400,
        { allowed: [...INQUIRY_STATUSES] },
      );
    }
    if (row.status === status) {
      return { inquiry: this._opsView(row), changed: false };
    }
    const ts = this._at(at);
    const why = text(note, 500) || null;
    this._withTx(() => {
      this.db
        .prepare(
          "UPDATE marketing_inquiries SET status = ?, status_updated_at = ?, updated_at = ?, status_note = ? WHERE receipt_no = ?",
        )
        .run(status, ts, ts, why, row.receipt_no);
      const maxRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM marketing_inquiry_events WHERE receipt_no = ?")
        .get(row.receipt_no);
      const nextSeq = Number(maxRow?.m ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO marketing_inquiry_events
             (event_id, receipt_no, seq, from_status, to_status, note, at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(`mie_${randomUUID()}`, row.receipt_no, nextSeq, row.status, status, why, ts);
    });
    return { inquiry: this.getInquiry(row.receipt_no), changed: true };
  }

  /** 状态流转历史（运营侧审计）：按 seq 列出每次状态变更。 */
  inquiryHistory(receiptNo) {
    const row = this._requireReceipt(receiptNo);
    const events = this.db
      .prepare("SELECT * FROM marketing_inquiry_events WHERE receipt_no = ? ORDER BY seq ASC, at ASC")
      .all(row.receipt_no);
    return {
      inquiry: this._opsView(row),
      events: events.map(eventView),
    };
  }
}