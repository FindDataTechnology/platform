// ── 人的信息面（Human Surface）HTTP 面：human-brief/1 ────────────────────────
//
// GET  /api/human-briefs                    列表 + 计数 + 注意力预算 + 过滤/检索
// GET  /api/human-briefs/:briefId           单条详情（信封 + 历史）
// POST /api/human-briefs                    投递（入口校验，不合格拒收）
// POST /api/human-briefs/:briefId/actions   处理回写（seen/read/decide/do/reply/
//                                           snooze/dismiss/delegate/ask_back）
//
// 匿名 401。响应 schema = human-brief-api/1。

import {
  HUMAN_BRIEF_API_SCHEMA,
  HUMAN_BRIEF_ERROR_CODES,
  filterHumanBriefs,
  humanBriefCounts,
  humanBriefLoad,
  summarizeHumanBrief,
} from "../lib/human-brief.js";
import {
  applyHumanBriefActionRecord,
  createHumanBrief,
  listHumanBriefRecords,
  readHumanBriefRecord,
} from "../lib/human-brief-store.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

const C = HUMAN_BRIEF_ERROR_CODES;

function errorStatus(err) {
  const code = err?.code;
  if (code === C.BRIEF_NOT_FOUND) return 404;
  if (code === C.BRIEF_ID_INVALID) return 400;
  if (code === C.BRIEF_RECORD_CORRUPT) return 500;
  if (code === C.DUPLICATE_BRIEF || code === C.BRIEF_SUPERSEDE_TARGET_MISSING || code === C.BAD_STATE_TRANSITION) return 409;
  if (
    code === C.UNKNOWN_ACTION ||
    code === C.ACTION_FIELD_MISSING ||
    code === C.OPTION_INVALID ||
    code === C.BRIEF_FIELD_MISSING ||
    code === C.SUMMARY_TOO_LONG ||
    code === C.NO_EVIDENCE ||
    code === C.UNKNOWN_KIND ||
    code === C.NEEDS_HUMAN_MISMATCH ||
    code === C.DECISION_OPTIONS_MISSING ||
    code === C.TITLE_NOT_A_CLAIM ||
    code === C.ITEM_TOO_HEAVY ||
    code === C.RECIPIENT_MISSING ||
    code === C.URGENT_REQUIRES_REASON ||
    code === C.EXPIRED_ALREADY ||
    code === C.WRITEBACK_TARGET_MISSING
  ) {
    return 400;
  }
  return 500;
}

function actorFromUser(user) {
  if (!user) return null;
  const id = user.email || (user.id !== undefined && user.id !== null ? String(user.id) : null) || user.name || null;
  if (!id) return null;
  return { id: String(id), name: user.name ?? String(id) };
}

function parseBool(v) {
  if (v === true || v === "true" || v === "1") return true;
  if (v === false || v === "false" || v === "0") return false;
  return null;
}

export function registerHumanBriefRoutes(app, { resolveUser, storeDir = null } = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerHumanBriefRoutes requires resolveUser(req)");
  }
  const dirOf = () => storeDir || null;
  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  app.options("/api/human-briefs", optionsHandler);
  app.options("/api/human-briefs/:briefId", optionsHandler);
  app.options("/api/human-briefs/:briefId/actions", optionsHandler);

  const setHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };
  const rejectAnonymous = (res) => res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });

  app.get("/api/human-briefs", (req, res) => {
    setHeaders(res);
    if (!resolveUser(req)) return rejectAnonymous(res);
    try {
      const now = Date.now();
      const records = listHumanBriefRecords({ dir: dirOf() });
      const q = typeof req.query?.q === "string" ? req.query.q : null;
      const state = typeof req.query?.state === "string" && req.query.state ? req.query.state : null;
      const kind = typeof req.query?.kind === "string" && req.query.kind ? req.query.kind : null;
      const owner = typeof req.query?.owner === "string" && req.query.owner ? req.query.owner : null;
      const needsHuman = parseBool(req.query?.needsHuman);
      const includeClosed = parseBool(req.query?.includeClosed) ?? true;
      const filtered = filterHumanBriefs(records, { q, state, kind, owner, needsHuman, includeClosed });
      const byId = new Map(records.map((r) => [r.brief.briefId, r]));
      const briefs = filtered
        .map((b) => byId.get(b.briefId))
        .filter(Boolean)
        .map((r) => ({
          ...summarizeHumanBrief(r.brief, { now }),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));
      res.json({
        ok: true,
        schema: HUMAN_BRIEF_API_SCHEMA,
        count: briefs.length,
        counts: humanBriefCounts(records, { now }),
        load: humanBriefLoad(records, { now }),
        briefs,
      });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "HUMAN_BRIEF_READ_FAILED",
        message: err?.message ?? String(err),
      });
    }
  });

  app.get("/api/human-briefs/:briefId", (req, res) => {
    setHeaders(res);
    if (!resolveUser(req)) return rejectAnonymous(res);
    const briefId = String(req.params?.briefId ?? "").trim();
    if (!briefId) return res.status(400).json({ ok: false, error: C.BRIEF_ID_INVALID, message: "briefId required" });
    try {
      const record = readHumanBriefRecord(briefId, { dir: dirOf() });
      if (!record) {
        return res.status(404).json({ ok: false, error: C.BRIEF_NOT_FOUND, message: `human brief not found: ${briefId}` });
      }
      res.json({
        ok: true,
        schema: HUMAN_BRIEF_API_SCHEMA,
        briefId,
        brief: record.brief,
        summary: summarizeHumanBrief(record.brief),
        history: record.history ?? [],
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "HUMAN_BRIEF_READ_FAILED",
        message: err?.message ?? String(err),
      });
    }
  });

  app.post("/api/human-briefs", (req, res) => {
    setHeaders(res);
    const user = resolveUser(req);
    if (!user) return rejectAnonymous(res);
    const actor = actorFromUser(user);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    // 便于调用方省略收件人/投递者：缺省为当前登录者。
    const withDefaults = {
      ...body,
      recipient: {
        ...(body.recipient && typeof body.recipient === "object" ? body.recipient : {}),
        owner: body.recipient?.owner || actor?.id || body.recipient?.owner,
      },
      producedBy: {
        ...(body.producedBy && typeof body.producedBy === "object" ? body.producedBy : {}),
        agent: body.producedBy?.agent || actor?.id || body.producedBy?.agent,
      },
    };
    try {
      const record = createHumanBrief(withDefaults, { dir: dirOf(), now: Date.now(), actor: actor?.id ?? "unknown" });
      res.status(201).json({
        ok: true,
        schema: HUMAN_BRIEF_API_SCHEMA,
        briefId: record.brief.briefId,
        brief: record.brief,
        summary: summarizeHumanBrief(record.brief),
        deduped: false,
      });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "HUMAN_BRIEF_WRITE_FAILED",
        message: err?.message ?? String(err),
        ...(Array.isArray(err?.details) ? { errors: err.details } : err?.details ? { details: err.details } : {}),
      });
    }
  });

  app.post("/api/human-briefs/:briefId/actions", (req, res) => {
    setHeaders(res);
    const user = resolveUser(req);
    if (!user) return rejectAnonymous(res);
    const actor = actorFromUser(user);
    const briefId = String(req.params?.briefId ?? "").trim();
    if (!briefId) return res.status(400).json({ ok: false, error: C.BRIEF_ID_INVALID, message: "briefId required" });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const record = applyHumanBriefActionRecord(
        briefId,
        { ...body, action: body.action },
        { dir: dirOf(), now: Date.now(), actor: actor?.id ?? "unknown" },
      );
      res.json({
        ok: true,
        schema: HUMAN_BRIEF_API_SCHEMA,
        briefId,
        brief: record.brief,
        summary: summarizeHumanBrief(record.brief),
        history: record.history ?? [],
        updatedAt: record.updatedAt,
      });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "HUMAN_BRIEF_ACTION_FAILED",
        message: err?.message ?? String(err),
        ...(Array.isArray(err?.details) ? { errors: err.details } : err?.details ? { details: err.details } : {}),
      });
    }
  });
}

export default { registerHumanBriefRoutes, HUMAN_BRIEF_API_SCHEMA };