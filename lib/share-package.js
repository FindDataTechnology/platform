// ── 分享包：可寻址的不可变快照（openspec: memory-share-package 1.1）
//
// 一次分享 = 一个 share_<id> 包，冻结「发出时」的原页正文 / 来源 / 生成时间 / 分享者身份
// 四项，原页后续更新不改变已发出的包；再次读取时另给「现行版本」指针一栏
// （corrected / updated_at / content_hash），与发出时版本两栏互不覆盖。
//
// 存储（同一份 SHARE_PACKAGE_STATEMENTS 同时用于 SQLite 迁移 db.js 与 PG 基线
// scripts/tide-pg-migrate.sql）：
//   · share_packages    —— 分享包本体：快照正文、来源、分享者、受众、期限/撤回列；
//   · share_receipts    —— 送达/查看回执（1.2 使用，先建表避免后续卡改迁移）；
//   · share_events      —— 只增审计台账（created/delivered/viewed/expired/revoked/
//                          marking_revoked）；本模块只向它 INSERT，不提供任何改写路径；
//   · share_page_marks  —— 可外发标记 external_ok（1.4 使用）。
//
// 读写走永忆/知库既有页存储：默认从 knowledge_pages（知库）或
// harness_memory_entries（永忆）读取原页；也允许注入 pages 解析器（纯函数测试）。

import { createHash, randomBytes, randomUUID } from "node:crypto";

export const SHARE_PACKAGE_SCHEMA = "share-package/1";

export const SHARE_AUDIENCES = Object.freeze(["internal", "external"]);

export const SHARE_EVENT_TYPES = Object.freeze([
  "created",
  "delivered",
  "viewed",
  "expired",
  "revoked",
  "marking_revoked",
]);

/** 跨方言（SQLite / PG）一致的 DDL，单一来源。 */
export const SHARE_PACKAGE_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS share_packages (
    id TEXT PRIMARY KEY,
    schema TEXT NOT NULL DEFAULT 'share-package/1',
    page_id TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT 'internal' CHECK (audience IN ('internal', 'external')),
    shared_by TEXT NOT NULL,
    source TEXT NOT NULL,
    snapshot_title TEXT,
    snapshot_body TEXT NOT NULL,
    snapshot_hash TEXT NOT NULL,
    snapshot_page_generated_at TEXT,
    snapshot_page_updated_at TEXT,
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    metadata_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_share_packages_page ON share_packages(page_id)`,
  `CREATE INDEX IF NOT EXISTS idx_share_packages_created ON share_packages(created_at)`,
  `CREATE TABLE IF NOT EXISTS share_receipts (
    receipt_id TEXT PRIMARY KEY,
    package_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('sent', 'viewed')),
    recipient TEXT NOT NULL,
    first_viewed_at TEXT,
    at TEXT NOT NULL,
    metadata_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_share_receipts_package ON share_receipts(package_id, at)`,
  `CREATE TABLE IF NOT EXISTS share_events (
    event_id TEXT PRIMARY KEY,
    package_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('created', 'delivered', 'viewed', 'expired', 'revoked', 'marking_revoked')),
    actor TEXT,
    recipient TEXT,
    details_json TEXT,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_share_events_package ON share_events(package_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_share_events_at ON share_events(at)`,
  `CREATE TABLE IF NOT EXISTS share_page_marks (
    page_id TEXT PRIMARY KEY,
    external_ok INTEGER NOT NULL DEFAULT 0,
    marked_by TEXT,
    marked_at TEXT,
    revoked_at TEXT,
    revoked_by TEXT,
    note TEXT
  )`,
]);

export class SharePackageError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "SharePackageError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }

  toJSON() {
    return { code: this.code, message: this.message, status: this.status, ...(this.details || {}) };
  }
}

function text(value, max = 500) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

function identityText(value) {
  if (typeof value === "string") return text(value, 300);
  if (value && typeof value === "object") {
    return text(value.id ?? value.email ?? value.name ?? "", 300);
  }
  return "";
}

function parseIso(value, label = "时间") {
  if (value === undefined || value === null || value === "") return null;
  let d;
  if (typeof value === "number") {
    d = new Date(value);
  } else if (typeof value === "string" && /^\d{13,16}$/.test(value.trim())) {
    // 永忆 BIGINT 毫秒时间戳以文本形式传入（SQLite/PG 大整数字段常见形态）
    d = new Date(Number(value.trim()));
  } else {
    d = value instanceof Date ? value : new Date(value);
  }
  if (!Number.isFinite(d.getTime())) {
    throw new SharePackageError("SHARE_INVALID_TIMESTAMP", `${label}无法解析：${String(value)}`, 400);
  }
  return d.toISOString();
}

/** 正文内容指纹（SHA-256 hex）。用于判断原页是否在发包后被更正。 */
export function shareContentHash(body) {
  return createHash("sha256").update(String(body ?? ""), "utf8").digest("hex");
}

/** 可寻址分享包 id：share_<16 位十六进制随机>。 */
export function newSharePackageId() {
  return `share_${randomBytes(8).toString("hex")}`;
}

export function normalizeShareAudience(raw) {
  if (raw === undefined || raw === null || raw === "") return "internal";
  const s = String(raw).trim().toLowerCase();
  return SHARE_AUDIENCES.includes(s) ? s : null;
}

/**
 * 归一化一页原页内容。body / source 由原页给出；source 允许字符串或 {ref|url|rel}。
 * 返回 null 表示不是可用页。
 */
export function normalizeSharePage(page) {
  if (!page || typeof page !== "object") return null;
  const id = text(page.id ?? page.pageId ?? page.page_id, 300);
  let source = "";
  if (typeof page.source === "string") source = text(page.source, 2000);
  else if (page.source && typeof page.source === "object") {
    source = text(page.source.ref ?? page.source.url ?? page.source.rel ?? JSON.stringify(page.source), 2000);
  } else if (typeof page.rel === "string") {
    source = text(page.rel, 2000);
  }
  const body = typeof page.body === "string" ? page.body : "";
  const title = page.title === undefined || page.title === null ? null : String(page.title);
  const generatedAt = page.generatedAt ?? page.generated_at ?? null;
  const updatedAt = page.updatedAt ?? page.updated_at ?? null;
  return { id, title, body, source, generatedAt, updatedAt };
}

/** 默认原页解析：先知库 knowledge_pages，再永忆 harness_memory_entries；都没有返回 null。 */
export function resolveSharePageFromDb(db, pageId) {
  if (!db || typeof db.prepare !== "function" || !pageId) return null;
  try {
    const row = db
      .prepare(
        "SELECT id, rel, title, body, generated_at, updated_at FROM knowledge_pages WHERE id = ?",
      )
      .get(String(pageId));
    if (row) {
      const rel = typeof row.rel === "string" ? row.rel.trim() : "";
      return normalizeSharePage({
        id: row.id,
        title: row.title,
        body: row.body ?? "",
        source: rel ? `knowledge:${rel}` : "",
        generatedAt: row.generated_at ?? null,
        updatedAt: row.updated_at ?? null,
      });
    }
  } catch {
    // 表不存在（未迁移的 SQLite）→ 继续试下一源
  }
  try {
    const row = db
      .prepare(
        "SELECT entry_id, title, body, source, scope, address_key, created_at, updated_at FROM harness_memory_entries WHERE entry_id = ?",
      )
      .get(String(pageId));
    if (row) {
      let source = "";
      if (typeof row.source === "string" && row.source.trim()) {
        try {
          const parsed = JSON.parse(row.source);
          if (typeof parsed === "string") source = parsed.trim();
          else if (parsed && typeof parsed === "object") {
            source = text(parsed.ref ?? parsed.url ?? parsed.path ?? JSON.stringify(parsed), 2000);
          }
        } catch {
          source = row.source.trim().slice(0, 2000);
        }
      }
      if (!source) source = `memory:${row.scope ?? "default"}/${row.address_key ?? row.entry_id}`;
      // 永忆 created_at/updated_at 是 BIGINT 毫秒；也兼容 ISO 文本（SQLite 导入行）。
      const iso = (v) => {
        if (v === null || v === undefined || v === "") return null;
        const n = Number(v);
        const d = Number.isFinite(n) ? new Date(n) : new Date(String(v));
        return Number.isFinite(d.getTime()) ? d.toISOString() : null;
      };
      return normalizeSharePage({
        id: row.entry_id,
        title: row.title,
        body: row.body ?? "",
        source,
        generatedAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      });
    }
  } catch {
    // 表不存在 → 无此源
  }
  return null;
}

function eventView(row) {
  let details = null;
  if (row.details_json) {
    try {
      details = JSON.parse(row.details_json);
    } catch {
      details = row.details_json;
    }
  }
  return {
    event_id: row.event_id,
    package_id: row.package_id,
    seq: Number(row.seq),
    type: row.type,
    actor: row.actor ?? null,
    recipient: row.recipient ?? null,
    details,
    at: row.at,
  };
}

function receiptView(row) {
  let metadata = null;
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json);
    } catch {
      metadata = row.metadata_json;
    }
  }
  return {
    receipt_id: row.receipt_id,
    package_id: row.package_id,
    kind: row.kind,
    recipient: row.recipient,
    first_viewed_at: row.first_viewed_at ?? null,
    at: row.at,
    metadata,
  };
}

function markView(row) {
  if (!row) return null;
  return {
    page_id: row.page_id,
    external_ok: Number(row.external_ok) === 1,
    marked_by: row.marked_by ?? null,
    marked_at: row.marked_at ?? null,
    revoked_at: row.revoked_at ?? null,
    revoked_by: row.revoked_by ?? null,
    note: row.note ?? null,
  };
}

function recipientText(value) {
  const id = identityText(value);
  if (id) return id;
  if (value && typeof value === "object") {
    try {
      const s = JSON.stringify(value);
      if (s && s !== "{}") return text(s, 300);
    } catch {
      /* ignore */
    }
  }
  return "";
}

/**
 * 追加一条分享审计事件。只 INSERT；这是 share_events 的唯一写入入口。
 */
export function appendShareEvent(
  db,
  { packageId, type, actor = null, recipient = null, details = null, at = null } = {},
) {
  if (!db || typeof db.prepare !== "function") {
    throw new SharePackageError("SHARE_DATABASE_UNAVAILABLE", "分享审计需要可用的数据库句柄", 503);
  }
  const pid = text(packageId, 200);
  if (!pid) throw new SharePackageError("SHARE_INVALID_EVENT", "分享事件缺少 packageId", 400);
  if (!SHARE_EVENT_TYPES.includes(type)) {
    throw new SharePackageError(
      "SHARE_INVALID_EVENT",
      `未知的分享事件类型：${String(type)}（允许：${SHARE_EVENT_TYPES.join(" / ")}）`,
      400,
    );
  }
  const eventAt = parseIso(at, "事件时间") || new Date().toISOString();
  const maxRow = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM share_events WHERE package_id = ?")
    .get(pid);
  const seq = Number(maxRow?.m ?? 0) + 1;
  const eventId = `se_${randomUUID()}`;
  const detailsJson = details === null || details === undefined ? null : JSON.stringify(details);
  db.prepare(
    `INSERT INTO share_events (event_id, package_id, seq, type, actor, recipient, details_json, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    eventId,
    pid,
    seq,
    type,
    actor === null || actor === undefined ? null : String(actor),
    recipient === null || recipient === undefined ? null : String(recipient),
    detailsJson,
    eventAt,
  );
  return eventView({
    event_id: eventId,
    package_id: pid,
    seq,
    type,
    actor,
    recipient,
    details_json: detailsJson,
    at: eventAt,
  });
}

const ENSURED = new WeakSet();

/**
 * 分享包仓储。传入真实 db 句柄（better-sqlite3 / PgSyncDatabase 均可）。
 * `pages` 可注入 `(id) => page | null` 或 `{ get(id) }`；缺省走 db 的知库/永忆页。
 */
export class SharePackageStore {
  constructor({ db, now = () => new Date(), pages = null, ensureSchema = true } = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new SharePackageError("SHARE_DATABASE_UNAVAILABLE", "分享包需要可用的数据库句柄", 503);
    }
    this.db = db;
    this.now = typeof now === "function" ? now : () => now;
    this.pages = pages;
    if (ensureSchema) this.ensureSchema();
  }

  ensureSchema() {
    if (!this.db || typeof this.db.exec !== "function") return;
    if (typeof this.db === "object" && ENSURED.has(this.db)) return;
    for (const s of SHARE_PACKAGE_STATEMENTS) this.db.exec(s);
    if (typeof this.db === "object") ENSURED.add(this.db);
  }

  _nowIso() {
    const v = this.now();
    const d = v instanceof Date ? v : new Date(v);
    if (!Number.isFinite(d.getTime())) {
      throw new SharePackageError("SHARE_INVALID_TIMESTAMP", `生成时间无法解析：${String(v)}`, 400);
    }
    return d.toISOString();
  }

  _withTx(fn) {
    if (typeof this.db.transaction === "function") return this.db.transaction(fn)();
    return fn();
  }

  _resolvePage(pageId) {
    if (this.pages) {
      if (typeof this.pages === "function") return this.pages(pageId) ?? null;
      if (typeof this.pages.get === "function") return this.pages.get(pageId) ?? null;
      if (typeof this.pages.resolve === "function") return this.pages.resolve(pageId) ?? null;
    }
    return resolveSharePageFromDb(this.db, pageId);
  }

  _packageView(row) {
    let currentPage = null;
    try {
      currentPage = normalizeSharePage(this._resolvePage(row.page_id));
    } catch {
      currentPage = null;
    }
    const currentHash = currentPage && currentPage.body ? shareContentHash(currentPage.body) : null;
    const corrected = !!currentHash && currentHash !== row.snapshot_hash;
    const currentPointer = {
      exists: !!currentPage,
      page_id: row.page_id,
      corrected,
      updated_at: currentPage?.updatedAt ?? null,
      content_hash: currentHash,
      version: currentHash ? currentHash.slice(0, 12) : null,
      label: corrected ? "现行版本（已更正）" : "现行版本",
      note: corrected
        ? "原页在发包后有更正；本栏仅指向现行版本，不替换发出时版本正文"
        : "与发出时版本一致",
    };
    const snapshot = {
      page_id: row.page_id,
      title: row.snapshot_title ?? null,
      body: row.snapshot_body,
      source: row.source,
      generated_at: row.created_at,
      page_generated_at: row.snapshot_page_generated_at ?? null,
      page_updated_at: row.snapshot_page_updated_at ?? null,
      content_hash: row.snapshot_hash,
      frozen_at: row.created_at,
    };
    return {
      schema: row.schema || SHARE_PACKAGE_SCHEMA,
      id: row.id,
      page_id: row.page_id,
      audience: row.audience,
      shared_by: row.shared_by,
      source: row.source,
      // 四项必填内容的顶层只读视图（与 snapshot 同源，不随原页更新变化）
      body: row.snapshot_body,
      generated_at: row.created_at,
      created_at: row.created_at,
      snapshot,
      immutable: true,
      current: currentPointer,
      current_version: currentPointer,
      expires_at: row.expires_at ?? null,
      revoked_at: row.revoked_at ?? null,
    };
  }

  /**
   * 创建分享包（A1/A2/A3）：冻结原页四项内容为不可变快照，并追写 created 事件。
   */
  createPackage(input = {}) {
    const rawPageId = input.pageId ?? input.page_id ?? input.page?.id ?? input.page?.pageId;
    const pageId = text(rawPageId, 300);
    if (!pageId) {
      throw new SharePackageError("SHARE_INVALID_PAGE_ID", "分享包缺少来源页 id（pageId 必填）", 400);
    }
    const sharedBy = identityText(input.sharedBy ?? input.shared_by ?? input.sharer);
    const audience = normalizeShareAudience(input.audience);
    if (!audience) {
      throw new SharePackageError(
        "SHARE_INVALID_AUDIENCE",
        `无效的受众：${String(input.audience)}（允许：${SHARE_AUDIENCES.join(" / ")}）`,
        400,
      );
    }
    const expiresAt = parseIso(input.expiresAt ?? input.expires_at, "期限");

    let page = null;
    if (input.page && typeof input.page === "object") page = normalizeSharePage(input.page);
    if (page && page.id && page.id !== pageId) {
      throw new SharePackageError(
        "SHARE_PACKAGE_PAGE_MISMATCH",
        `请求的 pageId（${pageId}）与注入原页 id（${page.id}）不一致`,
        400,
        { page_id: pageId, resolved_page_id: page.id },
      );
    }
    if (!page) {
      try {
        page = normalizeSharePage(this._resolvePage(pageId));
      } catch {
        page = null;
      }
    }
    if (!page) {
      throw new SharePackageError(
        "SHARE_PACKAGE_PAGE_NOT_FOUND",
        `来源页不存在：${pageId}`,
        404,
        { page_id: pageId },
      );
    }

    // 1.4 外发标记闸：audience=external 的包只收录已标记 external_ok 且未被撤标的页。
    // 未标记（或标记已撤销）一律拒绝创建，错误信息点名缺 external_ok；internal 不受限。
    if (audience === "external") {
      const mark = this.getPageMark(page.id || pageId);
      if (!mark || !mark.external_ok || mark.revoked_at) {
        throw new SharePackageError(
          "SHARE_PACKAGE_EXTERNAL_NOT_MARKED",
          `外发分享包只收录已标记 external_ok 的页：${page.id || pageId} 缺少 external_ok 标记` +
            (mark && mark.revoked_at ? "（该页的外发标记已被撤销）" : ""),
          403,
          {
            page_id: page.id || pageId,
            audience,
            missing_mark: "external_ok",
            mark: mark ?? null,
          },
        );
      }
    }

    const createdAt = this._nowIso();
    const missing = [];
    if (!page.body || !page.body.trim()) missing.push("原页正文");
    if (!page.source || !page.source.trim()) missing.push("来源");
    if (!sharedBy) missing.push("分享者身份");
    if (!createdAt) missing.push("生成时间");
    if (missing.length) {
      throw new SharePackageError(
        "SHARE_PACKAGE_FIELD_MISSING",
        `分享包缺少必填项：${missing.join("、")}`,
        400,
        { missing },
      );
    }

    const id = newSharePackageId();
    const snapshotHash = shareContentHash(page.body);
    const metadata = input.metadata === undefined ? null : JSON.stringify(input.metadata);
    this._withTx(() => {
      this.db
        .prepare(
          `INSERT INTO share_packages
             (id, schema, page_id, audience, shared_by, source, snapshot_title, snapshot_body,
              snapshot_hash, snapshot_page_generated_at, snapshot_page_updated_at,
              expires_at, revoked_at, created_at, metadata_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          id,
          SHARE_PACKAGE_SCHEMA,
          page.id || pageId,
          audience,
          sharedBy,
          page.source,
          page.title,
          page.body,
          snapshotHash,
          page.generatedAt ? parseIso(page.generatedAt, "原页生成时间") : null,
          page.updatedAt ? parseIso(page.updatedAt, "原页更新时间") : null,
          expiresAt,
          createdAt,
          metadata,
        );
      appendShareEvent(this.db, {
        packageId: id,
        type: "created",
        actor: sharedBy,
        details: { page_id: page.id || pageId, audience, snapshot_hash: snapshotHash },
        at: createdAt,
      });
    });
    // 创建响应直接读刚写入的行（不走 getPackage 的期限/撤回闸：建包即过期的包
    // 也必须先能被创建者看见 expires_at，之后的访问才由闸门统一判 410）。
    return this._packageView(this._requirePackageRow(id));
  }

  /**
   * 期限/撤回闸（memory-share-package 1.3）：访问前先判撤回、再判过期
   * （两者同时成立时报撤回）。任一命中抛 410 SharePackageError，
   * 错误 message 明确区分「已撤回」/「已过期」，且绝不携带包正文。
   */
  _assertShareable(row) {
    if (row.revoked_at) {
      throw new SharePackageError(
        "SHARE_PACKAGE_REVOKED",
        `分享包已被撤回（revoked_at=${row.revoked_at}），已停止提供正文`,
        410,
        { package_id: row.id, reason: "revoked", revoked_at: row.revoked_at },
      );
    }
    if (row.expires_at) {
      const nowIso = this._nowIso();
      if (String(row.expires_at) <= nowIso) {
        this._recordExpiredOnce(row, nowIso);
        throw new SharePackageError(
          "SHARE_PACKAGE_EXPIRED",
          `分享包已过期（expires_at=${row.expires_at}），已停止提供正文`,
          410,
          { package_id: row.id, reason: "expired", expires_at: row.expires_at },
        );
      }
    }
    // 1.4：对外包在打开发闸时复核原页的外发标记；标记被撤销/缺失即拒绝正文，
    // 并追写一条 marking_revoked 审计事件（每包只记一次）。
    if (row.audience === "external") {
      const mark = this.getPageMark(row.page_id);
      if (!mark || !mark.external_ok || mark.revoked_at) {
        this._recordMarkingRevokedOnce(row, mark);
        throw new SharePackageError(
          "SHARE_PACKAGE_MARKING_REVOKED",
          `原页的 external_ok 外发标记已被撤销，对外分享包停止供读（package=${row.id}）`,
          410,
          { package_id: row.id, reason: "marking_revoked", page_id: row.page_id, audience: row.audience },
        );
      }
    }
    return row;
  }

  /** 原页外发标记撤销事件（marking_revoked 只增，每包只记一次）。 */
  _recordMarkingRevokedOnce(row, mark) {
    const existing = this.db
      .prepare(
        "SELECT 1 AS ok FROM share_events WHERE package_id = ? AND type = 'marking_revoked' LIMIT 1",
      )
      .get(row.id);
    if (existing) return;
    const at = this._nowIso();
    appendShareEvent(this.db, {
      packageId: row.id,
      type: "marking_revoked",
      actor: mark?.revoked_by ?? null,
      details: {
        page_id: row.page_id,
        external_ok: 0,
        marked_revoked_at: mark?.revoked_at ?? null,
        revoked_by: mark?.revoked_by ?? null,
        detected_at: at,
      },
      at,
    });
  }

  /** 过期事件只记一次（expired 只增；重复访问不刷出一串重复过期事件）。 */
  _recordExpiredOnce(row, at) {
    const existing = this.db
      .prepare("SELECT 1 AS ok FROM share_events WHERE package_id = ? AND type = 'expired' LIMIT 1")
      .get(row.id);
    if (existing) return;
    appendShareEvent(this.db, {
      packageId: row.id,
      type: "expired",
      actor: null,
      details: { expires_at: row.expires_at, detected_at: at },
      at,
    });
  }

  /** 读一页的可外发标记；无记录 = 未标记（返回 null）。 */
  getPageMark(pageId) {
    const pid = text(pageId, 300);
    if (!pid) return null;
    const row = this.db.prepare("SELECT * FROM share_page_marks WHERE page_id = ?").get(pid);
    return markView(row);
  }

  /**
   * 标记一页可外发（external_ok=1，1.4）：外发包只收录已标记的页。
   * 重复标记覆盖标记人/时间/说明，并清掉旧的撤销痕迹。
   */
  markPageExternal(pageId, input = {}) {
    const pid = text(pageId, 300);
    if (!pid) {
      throw new SharePackageError("SHARE_INVALID_PAGE_ID", "外发标记缺少页 id（pageId 必填）", 400);
    }
    const by = identityText(input.by ?? input.actor ?? input.markedBy ?? input.marked_by) || null;
    const note = input.note === undefined || input.note === null ? null : text(input.note, 500);
    const at = parseIso(input.at ?? input.markedAt, "标记时间") || this._nowIso();
    this._withTx(() => {
      const existing = this.db
        .prepare("SELECT page_id FROM share_page_marks WHERE page_id = ?")
        .get(pid);
      if (existing) {
        this.db
          .prepare(
            `UPDATE share_page_marks
                SET external_ok = 1, marked_by = ?, marked_at = ?, revoked_at = NULL, revoked_by = NULL, note = ?
              WHERE page_id = ?`,
          )
          .run(by, at, note, pid);
      } else {
        this.db
          .prepare(
            `INSERT INTO share_page_marks
               (page_id, external_ok, marked_by, marked_at, revoked_at, revoked_by, note)
             VALUES (?, 1, ?, ?, NULL, NULL, ?)`,
          )
          .run(pid, by, at, note);
      }
    });
    return this.getPageMark(pid);
  }

  /**
   * 撤销一页可外发标记（1.4）：external_ok 归零并留撤销人/时间。
   * 已发出的 external 包再次打开时按撤销后状态处理（410 + marking_revoked 事件）。
   */
  revokePageMark(pageId, input = {}) {
    const pid = text(pageId, 300);
    const row = pid
      ? this.db.prepare("SELECT * FROM share_page_marks WHERE page_id = ?").get(pid)
      : null;
    if (!row) {
      throw new SharePackageError(
        "SHARE_PAGE_MARK_NOT_FOUND",
        `该页没有可撤销的外发标记：${text(pageId, 300)}`,
        404,
        { page_id: text(pageId, 300) },
      );
    }
    if (!Number(row.external_ok) && row.revoked_at) return markView(row);
    const by = identityText(input.by ?? input.actor ?? input.revokedBy ?? input.revoked_by) || null;
    const note = input.note === undefined || input.note === null ? row.note ?? null : text(input.note, 500);
    const at = parseIso(input.at ?? input.revokedAt, "撤销时间") || this._nowIso();
    this.db
      .prepare(
        `UPDATE share_page_marks
            SET external_ok = 0, revoked_at = ?, revoked_by = ?, note = ?
          WHERE page_id = ?`,
      )
      .run(at, by, note, pid);
    return this.getPageMark(pid);
  }

  /**
   * 责任人撤回（1.3）：撤回后立即失效（后续访问 410），此前的回执与事件原样保留，
   * 并追写一条 revoked 审计事件。重复撤回幂等（不再追加事件）。
   * 返回体只含撤回元信息，不含包正文。
   */
  revokePackage(packageId, input = {}) {
    const row = this._requirePackageRow(packageId);
    const actor =
      identityText(input.by ?? input.actor ?? input.revokedBy ?? input.revoked_by) ||
      row.shared_by ||
      null;
    const reason =
      input.reason === undefined || input.reason === null ? null : text(input.reason, 500);
    const at = parseIso(input.at ?? input.revokedAt, "撤回时间") || this._nowIso();
    let alreadyRevoked = false;
    if (row.revoked_at) {
      alreadyRevoked = true;
    } else {
      this._withTx(() => {
        this.db
          .prepare("UPDATE share_packages SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
          .run(at, row.id);
        appendShareEvent(this.db, {
          packageId: row.id,
          type: "revoked",
          actor,
          details: { revoked_at: at, reason, shared_by: row.shared_by },
          at,
        });
      });
    }
    const fresh = this._requirePackageRow(row.id);
    return {
      package_id: fresh.id,
      status: "revoked",
      revoked_at: fresh.revoked_at,
      already_revoked: alreadyRevoked,
      revoked_by: actor,
      reason,
    };
  }

  /** 读取分享包（A2）：发出时版本正文 + 现行版本指针两栏，互不覆盖。 */
  getPackage(id) {
    const row = this._requirePackageRow(id);
    // 1.3：撤回/过期的包一律 410，响应体不含正文。
    this._assertShareable(row);
    return this._packageView(row);
  }

  /** 按时间/序号回放该包的只增审计事件。 */
  listEvents(packageId) {
    const pid = text(packageId, 200);
    if (!pid) return [];
    const rows = this.db
      .prepare("SELECT * FROM share_events WHERE package_id = ? ORDER BY seq ASC, at ASC")
      .all(pid);
    return rows.map(eventView);
  }

  _requirePackageRow(id) {
    const pid = text(id, 200);
    const row = pid
      ? this.db.prepare("SELECT * FROM share_packages WHERE id = ?").get(pid)
      : null;
    if (!row) {
      throw new SharePackageError("SHARE_PACKAGE_NOT_FOUND", `分享包不存在：${text(id, 200)}`, 404, {
        package_id: text(id, 200),
      });
    }
    return row;
  }

  /** 该包的全部回执（按时间升序）。 */
  listReceipts(packageId) {
    const pid = text(packageId, 200);
    if (!pid) return [];
    const rows = this.db
      .prepare(
        "SELECT * FROM share_receipts WHERE package_id = ? ORDER BY at ASC, receipt_id ASC",
      )
      .all(pid);
    return rows.map(receiptView);
  }

  /**
   * 送达回执（sent）：分享包已交给接收者但尚未打开。只追加 kind='sent' 回执，
   * 状态在未被打开前仍是 sent（不会因送达变成 viewed）。
   */
  markDelivered(packageId, input = {}) {
    const row = this._requirePackageRow(packageId);
    const recipient = recipientText(
      input.recipient ?? input.to ?? input.receiver ?? input.deliveredTo,
    );
    if (!recipient) {
      throw new SharePackageError(
        "SHARE_INVALID_RECIPIENT",
        "送达回执缺少接收者标识（recipient 必填）",
        400,
      );
    }
    const at = parseIso(input.at ?? input.deliveredAt, "送达时间") || this._nowIso();
    const receiptId = `sr_${randomUUID()}`;
    const metadataJson =
      input.metadata === undefined || input.metadata === null
        ? null
        : JSON.stringify(input.metadata);
    this._withTx(() => {
      this.db
        .prepare(
          `INSERT INTO share_receipts
             (receipt_id, package_id, kind, recipient, first_viewed_at, at, metadata_json)
           VALUES (?, ?, 'sent', ?, NULL, ?, ?)`,
        )
        .run(receiptId, row.id, recipient, at, metadataJson);
      appendShareEvent(this.db, {
        packageId: row.id,
        type: "delivered",
        actor: input.actor ?? null,
        recipient,
        details: { receipt_id: receiptId },
        at,
      });
    });
    const saved = this.db
      .prepare("SELECT * FROM share_receipts WHERE receipt_id = ?")
      .get(receiptId);
    return receiptView(saved);
  }

  /**
   * 查看回执（viewed）：接收者打开分享包。
   *   - 首次打开写一条 kind='viewed' 回执，first_viewed_at = 本次时间，并追写 viewed 事件；
   *   - 重复打开追写新的回执与 viewed 事件（每次打开一条查看事件），
   *     但 first_viewed_at 保持为首次查看时间，绝不被改写。
   */
  recordView(packageId, input = {}) {
    const row = this._requirePackageRow(packageId);
    // 1.3：撤回/过期的包在打开闸前即被拦下（410），绝不写 viewed 回执。
    this._assertShareable(row);
    const recipient = recipientText(
      input.recipient ?? input.viewer ?? input.openedBy ?? input.by,
    );
    if (!recipient) {
      throw new SharePackageError(
        "SHARE_INVALID_RECIPIENT",
        "查看回执缺少接收者标识（recipient 必填）",
        400,
      );
    }
    const at = parseIso(input.at ?? input.viewedAt, "查看时间") || this._nowIso();
    const firstRow = this.db
      .prepare(
        `SELECT first_viewed_at FROM share_receipts
          WHERE package_id = ? AND kind = 'viewed' AND first_viewed_at IS NOT NULL
          ORDER BY at ASC, receipt_id ASC LIMIT 1`,
      )
      .get(row.id);
    const firstView = !firstRow;
    const firstViewedAt = firstRow ? firstRow.first_viewed_at : at;
    const priorCount = Number(
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM share_receipts WHERE package_id = ? AND kind = 'viewed'",
        )
        .get(row.id)?.n ?? 0,
    );
    const receiptId = `sr_${randomUUID()}`;
    const metadataJson = JSON.stringify({
      ...(input.metadata && typeof input.metadata === "object" ? input.metadata : {}),
      first_view: firstView,
      view_seq: priorCount + 1,
    });
    this._withTx(() => {
      this.db
        .prepare(
          `INSERT INTO share_receipts
             (receipt_id, package_id, kind, recipient, first_viewed_at, at, metadata_json)
           VALUES (?, ?, 'viewed', ?, ?, ?, ?)`,
        )
        .run(receiptId, row.id, recipient, firstViewedAt, at, metadataJson);
      appendShareEvent(this.db, {
        packageId: row.id,
        type: "viewed",
        actor: recipient,
        recipient,
        details: {
          receipt_id: receiptId,
          first_view: firstView,
          first_viewed_at: firstViewedAt,
        },
        at,
      });
    });
    const saved = this.db
      .prepare("SELECT * FROM share_receipts WHERE receipt_id = ?")
      .get(receiptId);
    return {
      receipt: receiptView(saved),
      first_view: firstView,
      first_viewed_at: firstViewedAt,
    };
  }

  /**
   * 发送方读状态（诚实回执状态机）：从未被打开过 → status='sent'（未查看），
   * 响应里不得出现 viewed 或「已读」的字样；被打开过 → status='viewed'。
   */
  getReceiptStatus(packageId) {
    const row = this._requirePackageRow(packageId);
    const receipts = this.listReceipts(row.id);
    const openedReceipts = receipts.filter((r) => r.kind === "viewed");
    if (openedReceipts.length === 0) {
      // 未打开：只有 sent 态；字段名避开 viewed / 已读 字样，绝不伪装已读。
      return {
        package_id: row.id,
        status: "sent",
        label: "未查看",
        opened: false,
        first_opened_at: null,
        first_opened_by: null,
        last_opened_at: null,
        open_count: 0,
        receipt: null,
      };
    }
    const first = openedReceipts[0];
    const last = openedReceipts[openedReceipts.length - 1];
    const firstAt = first.first_viewed_at ?? first.at;
    return {
      package_id: row.id,
      status: "viewed",
      label: "已查看",
      opened: true,
      first_opened_at: firstAt,
      first_opened_by: first.recipient,
      last_opened_at: last.at,
      open_count: openedReceipts.length,
      first_viewed_at: firstAt,
      first_viewed_by: first.recipient,
      last_viewed_at: last.at,
      view_count: openedReceipts.length,
      receipt: first,
      receipts,
    };
  }
}

// ── 顶层便捷函数（每次按需构造 store；测试/调用侧用 options 注入 db/now/pages）──

export function createSharePackage(input, options = {}) {
  return new SharePackageStore(options).createPackage(input);
}

export function getSharePackage(id, options = {}) {
  return new SharePackageStore(options).getPackage(id);
}

export function listShareEvents(packageId, options = {}) {
  return new SharePackageStore(options).listEvents(packageId);
}

export function recordShareView(packageId, input = {}, options = {}) {
  return new SharePackageStore(options).recordView(packageId, input);
}

export function markShareDelivered(packageId, input = {}, options = {}) {
  return new SharePackageStore(options).markDelivered(packageId, input);
}

export function getShareReceiptStatus(packageId, options = {}) {
  return new SharePackageStore(options).getReceiptStatus(packageId);
}

export function listShareReceipts(packageId, options = {}) {
  return new SharePackageStore(options).listReceipts(packageId);
}

export function getSharePageMark(pageId, options = {}) {
  return new SharePackageStore(options).getPageMark(pageId);
}

export function markSharePageExternal(pageId, input = {}, options = {}) {
  return new SharePackageStore(options).markPageExternal(pageId, input);
}

export function revokeSharePageMark(pageId, input = {}, options = {}) {
  return new SharePackageStore(options).revokePageMark(pageId, input);
}

export function revokeSharePackage(packageId, input = {}, options = {}) {
  return new SharePackageStore(options).revokePackage(packageId, input);
}

/**
 * 「审计记录缺失时，任何『该分享已完成』的声明 MUST 判红」（memory-share-package 1.5）。
 * 输入一份 shareTrace（按 seq/at 升序的只增事件数组），返回 { ok, reason, types }：
 *   - 空 / 非数组 → ok:false（判红，无记录即未发生）；
 *   - 缺少 expected 列出的生命周期事件 → ok:false 并点名缺哪类；
 *   - 齐全 → ok:true。
 */
export function shareCompletionVerdict(trace, { expected = ["created"] } = {}) {
  if (!Array.isArray(trace) || trace.length === 0) {
    return {
      ok: false,
      reason: "审计记录缺失：shareTrace 为空，任何「分享已完成」的声明判红",
      types: [],
    };
  }
  const types = trace.map((e) => (e && e.type ? e.type : "?"));
  const missing = (Array.isArray(expected) ? expected : []).filter((t) => !types.includes(t));
  if (missing.length) {
    return {
      ok: false,
      reason: `审计链缺事件：${missing.join("、")}（现有：${types.join("→")}）`,
      types,
    };
  }
  return { ok: true, reason: "", types };
}

export function shareTrace(packageId, options = {}) {
  return listShareEvents(packageId, options);
}
