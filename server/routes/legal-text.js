// server/routes/legal-text.js
//
// 法律文本按文书口径检索的 REST 面（product-blueprints/legal-text.yaml
// us-lt-caliber-retrieval + us-lt-cited-conclusion）+ 引证清单导出
// （product-blueprints/serious-text.yaml us-st-citation-export）+ 类案检索
// （us-st-similar-case）。规则全部在 lib/legal-text-caliber.js /
// lib/legal-text-citations.js / lib/legal-text-citation-export.js /
// lib/legal-text-similar-case.js 的纯逻辑里，路由只做参数搬运与错误映射：
//   GET  /api/legal-text/calibers                            —— 口径词表（文书类型/层级/时效/预设）
//   GET  /api/legal-text/search                              —— ?q=&doc_type=&level=&validity=&preset=&include_historical=&page=&page_size=
//   POST /api/legal-text/search                              —— { query, doc_type, level, validity, preset, include_historical, page, page_size }
//     分页（us-st-large-result-paging）：page 从 1 起，page_size 默认 20、硬上限 MAX_PAGE_SIZE；
//     total 恒为全部命中数，超出末页返回空页且不报错、不改总量。
//   GET  /api/legal-text/similar-cases                       —— ?q=|facts= 按事实描述检索相似裁判文书
//   POST /api/legal-text/similar-cases                       —— { query|facts|fact_description }
//   GET  /api/legal-text/documents/:stableId                 —— 文档回链视图（段落锚点 + 来源可达状态）
//   GET  /api/legal-text/documents/:stableId/paragraphs/:n   —— 单段落回链
//   GET  /api/legal-text/citations/resolve                   —— ?stable_id=&paragraph= 展开引用
//   POST /api/legal-text/citations/resolve                   —— 展开单条引用
//   POST /api/legal-text/citations/expand                    —— 展开结论的全部引用（不丢不可达条目）
//   GET  /api/legal-text/citations/export                    —— 按检索参数检索并导出引证清单（?format=markdown|text|csv|json）
//   POST /api/legal-text/citations/export                    —— 对结果集（{hits|results,total,query,caliber}）或检索参数导出引证清单
//   POST /api/legal-text/citations/revisit                   —— 对导出清单逐条回访原文页并核对摘要（us-st-citation-validity）
//   GET  /api/legal-text/citations/graph                     —— ?stable_id=&direction=both|forward|reverse 查询条文引证关系（us-st-cite-graph）
//   POST /api/legal-text/credentials                         —— { face, owner?, label? } 为面签发独立检索凭据（web/agent/preset，us-st-credential-scope）
//   GET  /api/legal-text/credentials                         —— ?face=&status=&owner= 列出凭据投影（不返回 token 明文）
//   POST /api/legal-text/credentials/revoke                  —— { id|token, by?, reason? } 只吊销目标凭据，即时生效
//   POST /api/legal-text/credentials/authenticate            —— { token, face?, actor? } 面调用闸：已吊销 → 401；通过 → 200
//   GET  /api/legal-text/credentials/rejections              —— ?credential_id=&face=&actor=&reason=&since=&until= 拒绝事件（谁在何时用了吊销凭据）
//   POST /api/legal-text/saved-searches                      —— { name, query, doc_type, level, validity, preset, include_historical, page, page_size } 保存并命名检索式（us-st-saved-search）
//   GET  /api/legal-text/saved-searches                      —— ?actor= 列出自己与共享给自己的检索式
//   GET  /api/legal-text/saved-searches/rejections           —— ?actor=&saved_search_id=&reason=&since=&until= 拒绝事件（谁在何时调用了他人检索式）
//   GET  /api/legal-text/saved-searches/:name                —— 以名取回检索式（仅 owner/被共享者，否则 403 不泄露条件）
//   POST /api/legal-text/saved-searches/:name/replay         —— { actor, page? } 以名重放同一检索；无权限 403 不返回结果也不泄露条件
//   POST /api/legal-text/saved-searches/:name/share          —— { actor, to } owner 把检索式共享给同事
//   POST /api/legal-text/saved-searches/:name/unshare        —— { actor, from|to } owner 收回共享
//
// 检索调用带凭据时先过面闸：请求头 x-legal-text-credential / Authorization: Bearer，或
// query/body 的 token/credential 命中已吊销凭据 → 401 CREDENTIAL_REVOKED（网页/预设面凭据不受
// 影响）；不带凭据保持原行为。
//
// 语料来源：ctx.legalTextCorpus（注入，测试用）→ LEGAL_TEXT_CORPUS_FILE（部署覆盖）
// → 内置样例语料。口径过滤严格：零命中返回空态，不放宽口径回填。
// 出处可达性：ctx.citationSourceChecker / ctx.legalTextSourceChecker（注入，测试/部署用）；
// 缺省以 provenance 三件套齐全 + source_path 可读为基线；不可达保留引用并标注「出处不可达」。

import {
  MAX_PAGE_SIZE,
  SCHEMA,
  LegalTextCaliberError,
  caliberVocabularies,
  loadCorpusFile,
  loadDefaultCorpus,
  searchLegalText,
} from "../../lib/legal-text-caliber.js";
import {
  SCHEMA as CITATION_SCHEMA,
  UNREACHABLE_LABEL,
  expandConclusionCitations,
  getDocumentBacklinkView,
  resolveCitation,
} from "../../lib/legal-text-citations.js";
import {
  CitationExportError,
  exportCitationList,
  renderCitationList,
} from "../../lib/legal-text-citation-export.js";
import {
  CitationValidityError,
  renderRevisitList,
  revisitCitationList,
} from "../../lib/legal-text-citation-validity.js";
import {
  SimilarCaseError,
  searchSimilarCases,
} from "../../lib/legal-text-similar-case.js";
import {
  CitationGraphError,
  SCHEMA as CITE_GRAPH_SCHEMA,
  queryCitationGraph,
} from "../../lib/legal-text-cite-graph.js";
import {
  CredentialScopeError,
  SCHEMA as CREDENTIAL_SCOPE_SCHEMA,
  authenticateCredential,
  createCredentialStore,
  issueCredential,
  listCredentials,
  listRejectionEvents,
  revokeCredential,
} from "../../lib/legal-text-credential-scope.js";
import {
  SCHEMA as SAVED_SEARCH_SCHEMA,
  SavedSearchError,
  createSavedSearchStore,
  getSavedSearch,
  listSavedSearches,
  listSavedSearchRejections,
  replaySavedSearch,
  saveSavedSearch,
  shareSavedSearch,
  unshareSavedSearch,
} from "../../lib/legal-text-saved-search.js";

function pickParams(raw = {}) {
  return {
    query: raw.query ?? raw.q,
    doc_type: raw.doc_type ?? raw.docType,
    level: raw.level,
    validity: raw.validity ?? raw.status,
    preset: raw.preset ?? raw.caliber_preset,
    include_historical: raw.include_historical ?? raw.includeHistorical ?? raw.include_history ?? raw.includeHistory,
    caliber: raw.caliber,
    page: raw.page ?? raw.page_no ?? raw.pageNo,
    page_size: raw.page_size ?? raw.pageSize ?? raw.limit ?? raw.per_page ?? raw.perPage,
  };
}

function sendError(res, err) {
  if (err instanceof LegalTextCaliberError) {
    const status = ["INVALID_FILTER", "INVALID_PAGINATION"].includes(err.code) ? 400 : 500;
    return res.status(status).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.field ? { field: err.field, value: err.value } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      },
    });
  }
  if (err instanceof CitationExportError) {
    const status = ["INVALID_RESULT_SET", "INCOMPLETE_RESULT_SET", "UNSUPPORTED_FORMAT"].includes(err.code)
      ? 400
      : 500;
    return res.status(status).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
        ...(err.declared_total !== undefined ? { declared_total: err.declared_total, actual: err.actual } : {}),
      },
    });
  }
  if (err instanceof CitationValidityError) {
    const status = ["INVALID_CITATION_LIST", "INCOMPLETE_CITATION_LIST", "UNSUPPORTED_FORMAT"].includes(err.code)
      ? 400
      : 500;
    return res.status(status).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
        ...(err.declared_total !== undefined ? { declared_total: err.declared_total, actual: err.actual } : {}),
      },
    });
  }
  if (err instanceof SimilarCaseError) {
    const status = err.code === "INVALID_QUERY" ? 400 : 500;
    return res.status(status).json({
      ok: false,
      error: { code: err.code, message: err.message },
    });
  }
  if (err instanceof CitationGraphError) {
    const status = err.code === "INVALID_QUERY" ? 400 : 500;
    return res.status(status).json({
      ok: false,
      schema: CITE_GRAPH_SCHEMA,
      error: {
        code: err.code,
        message: err.message,
        ...(err.field ? { field: err.field, value: err.value } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      },
    });
  }
  if (err instanceof CredentialScopeError) {
    const status = err.code === "CREDENTIAL_NOT_FOUND"
      ? 404
      : (["INVALID_STORE", "TOKEN_GENERATION_FAILED"].includes(err.code) ? 500 : 400);
    return res.status(status).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.field ? { field: err.field, ...(err.value !== undefined ? { value: err.value } : {}) } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      },
    });
  }
  if (err instanceof SavedSearchError) {
    const statusMap = {
      SAVED_SEARCH_FORBIDDEN: 403,
      SAVED_SEARCH_NOT_FOUND: 404,
      SAVED_SEARCH_NAME_TAKEN: 409,
      INVALID_NAME: 400,
      INVALID_CONDITIONS: 400,
      INVALID_RECIPIENT: 400,
      MISSING_ACTOR: 400,
      INVALID_STORE: 500,
      INVALID_CORPUS: 500,
    };
    const status = statusMap[err.code] ?? 400;
    // 拒绝响应只含 code/message，绝不带 query/caliber/conditions/hits（不泄露检索条件全文）。
    return res.status(status).json({
      ok: false,
      schema: SAVED_SEARCH_SCHEMA,
      error: {
        code: err.code,
        message: err.message,
        ...(err.field ? { field: err.field } : {}),
        ...(err.value !== undefined && err.code !== "SAVED_SEARCH_FORBIDDEN" ? { value: err.value } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      },
    });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

function decodeParam(value) {
  if (value === undefined || value === null) return "";
  try {
    return decodeURIComponent(String(value));
  } catch {
    return String(value);
  }
}

function citationInputOf(raw) {
  if (raw && typeof raw === "object" && raw.citation && typeof raw.citation === "object") {
    return raw.citation;
  }
  return raw && typeof raw === "object" ? raw : {};
}

function targetConclusionOf(raw) {
  const body = raw && typeof raw === "object" ? raw : {};
  if (body.hit && typeof body.hit === "object") return body.hit;
  if (body.conclusion && typeof body.conclusion === "object") return body.conclusion;
  if (body.result && typeof body.result === "object") return body.result;
  return body;
}

export function registerLegalTextRoutes(ctx) {
  const { app } = ctx;
  const corpus = ctx.legalTextCorpus
    ?? loadCorpusFile(process.env.LEGAL_TEXT_CORPUS_FILE)
    ?? loadDefaultCorpus();
  const checkSource = ctx.citationSourceChecker ?? ctx.legalTextSourceChecker ?? ctx.sourceChecker;
  const credentialStore = ctx.legalTextCredentialStore ?? createCredentialStore({
    ...(typeof ctx.legalTextCredentialNow === "function" ? { now: ctx.legalTextCredentialNow } : {}),
    ...(typeof ctx.legalTextCredentialTokenFactory === "function" ? { tokenFactory: ctx.legalTextCredentialTokenFactory } : {}),
  });
  const savedSearchStore = ctx.legalTextSavedSearchStore ?? createSavedSearchStore({
    ...(typeof ctx.legalTextSavedSearchNow === "function" ? { now: ctx.legalTextSavedSearchNow } : {}),
  });

  // 调用方身份：显式 actor/who → 会话用户邮箱 → 网关头 → anonymous（拒绝事件里的「谁」）。
  const actorFrom = (req, raw = {}) => {
    const explicit = raw && typeof raw === "object" ? (raw.actor ?? raw.who) : null;
    if (explicit !== undefined && explicit !== null && String(explicit).trim() !== "") return String(explicit).trim();
    const user = req?.ssoUser ?? req?.user ?? null;
    const email = user?.email ?? user?.name ?? null;
    if (email) return String(email);
    const headers = req?.headers ?? {};
    const headerActor = headers["x-legal-text-actor"] ?? headers["x-forwarded-user"];
    if (headerActor) return String(headerActor).trim();
    return "anonymous";
  };

  const credentialOfRequest = (req, raw) => {
    const headers = req?.headers ?? {};
    const bodyToken = raw && typeof raw === "object"
      ? (typeof raw.credential === "string" ? raw.credential : raw.token)
      : null;
    const headerToken = headers["x-legal-text-credential"];
    const auth = String(headers.authorization ?? "");
    const bearer = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : null;
    return {
      token: bodyToken || headerToken || bearer || null,
      face: raw?.face ?? headers["x-legal-text-face"] ?? null,
    };
  };

  // 面调用闸：请求带了凭据就必须过鉴权（吊销即时 401）；不带凭据保持原行为。
  const credentialGate = (req, res, raw) => {
    const { token, face } = credentialOfRequest(req, raw);
    if (!token) return true;
    const result = authenticateCredential(credentialStore, { token, face, actor: actorFrom(req, raw) });
    if (result.ok) return true;
    res.status(result.status).json({ schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    return false;
  };

  app.get("/api/legal-text/calibers", (_req, res) => {
    res.json({
      ok: true,
      schema: SCHEMA,
      ...caliberVocabularies(),
      corpus: { name: corpus.name, as_of: corpus.as_of },
    });
  });

  const handleSearch = (raw, req, res) => {
    if (!credentialGate(req, res, raw)) return;
    try {
      const result = searchLegalText(corpus, pickParams(raw), { checkSource });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSimilarCases = (raw, res) => {
    try {
      const params = raw && typeof raw === "object" ? raw : {};
      const result = searchSimilarCases(corpus, {
        query: params.query ?? params.q,
        facts: params.facts,
        fact_description: params.fact_description ?? params.factDescription,
      }, { checkSource });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleDocument = (req, res) => {
    const stableId = decodeParam(req?.params?.stableId);
    const view = getDocumentBacklinkView(corpus, stableId, { checkSource });
    if (!view.found) {
      return res.status(404).json({
        ok: false,
        schema: CITATION_SCHEMA,
        error: {
          code: "CITATION_SOURCE_UNREACHABLE",
          message: view.label,
          label: UNREACHABLE_LABEL,
          reason: view.reason,
        },
        ...view,
      });
    }
    return res.json({ ok: true, schema: CITATION_SCHEMA, ...view });
  };

  const handleParagraph = (req, res) => {
    const stableId = decodeParam(req?.params?.stableId);
    const paragraph = decodeParam(req?.params?.paragraph);
    const view = getDocumentBacklinkView(corpus, stableId, { checkSource });
    const paragraphInfo = view.paragraphs.find((p) => String(p.number) === String(paragraph));
    if (!view.found || !paragraphInfo) {
      const resolved = resolveCitation(corpus, { stable_id: stableId, paragraph }, { checkSource });
      return res.status(404).json({
        ok: false,
        schema: CITATION_SCHEMA,
        error: {
          code: "CITATION_SOURCE_UNREACHABLE",
          message: resolved.label,
          label: UNREACHABLE_LABEL,
          reason: resolved.reason,
        },
        ...resolved,
        citation: resolved,
      });
    }
    const resolved = resolveCitation(corpus, { stable_id: stableId, paragraph }, { checkSource });
    return res.json({ ok: true, schema: CITATION_SCHEMA, ...resolved, citation: resolved });
  };

  const handleResolve = (raw, res) => {
    const input = citationInputOf(raw);
    const idText = typeof input.id === "string" ? input.id.split("#")[0] : null;
    const anchorText = typeof input.anchor === "string" ? input.anchor.split("#")[0] : null;
    const stableId = input.stable_id
      ?? input.document_id
      ?? input.documentId
      ?? input.doc_id
      ?? input.document?.id
      ?? idText
      ?? anchorText;
    if (stableId === undefined || stableId === null || String(stableId).trim() === "") {
      return res.status(400).json({
        ok: false,
        schema: CITATION_SCHEMA,
        error: { code: "INVALID_CITATION", message: "缺少引用文档标识（stable_id/document_id）" },
      });
    }
    const resolved = resolveCitation(corpus, input, { checkSource });
    return res.json({ ok: true, schema: CITATION_SCHEMA, ...resolved, citation: resolved });
  };

  const handleExpand = (raw, res) => {
    const target = targetConclusionOf(raw);
    const expanded = expandConclusionCitations(corpus, target, { checkSource });
    return res.json({
      ok: true,
      schema: CITATION_SCHEMA,
      ...expanded,
      conclusion: expanded,
    });
  };

  // 现查现导必须拿全量命中（不因 /search 的单页上限静默截断），按页循环取回并合并。
  const searchAllForExport = (raw) => {
    const base = pickParams(raw);
    let merged = null;
    for (let page = 1; ; page += 1) {
      const chunk = searchLegalText(corpus, { ...base, page, page_size: MAX_PAGE_SIZE }, { checkSource });
      if (!merged) merged = chunk;
      else merged.hits.push(...chunk.hits);
      if (!chunk.has_more || chunk.hits.length === 0) break;
    }
    merged.conclusions = merged.hits;
    return merged;
  };

  // 导出入参三选一：{ results: 检索结果对象 } / 结果集本体 { hits|results, total, query, caliber }
  // / 检索参数（无结果集时现查现导，口径与 /search 完全一致）。
  const resolveExportInput = (raw = {}) => {
    if (raw.results && typeof raw.results === "object" && !Array.isArray(raw.results)) {
      return raw.results;
    }
    if (Array.isArray(raw.results)) {
      return {
        hits: raw.results,
        total: raw.total ?? raw.count ?? raw.results.length,
        query: raw.query,
        caliber: raw.caliber,
      };
    }
    if (Array.isArray(raw.hits)) {
      return {
        hits: raw.hits,
        total: raw.total ?? raw.hits.length,
        query: raw.query,
        caliber: raw.caliber,
      };
    }
    return searchAllForExport(raw);
  };

  const handleExport = async (raw, res) => {
    try {
      const resultSet = resolveExportInput(raw);
      const exported = await exportCitationList(resultSet, { checkSource });
      const format = raw.format ?? "markdown";
      const content = renderCitationList(exported, format);
      res.json({ ok: true, ...exported, format: String(format).trim().toLowerCase() || "markdown", content });
    } catch (err) {
      sendError(res, err);
    }
  };

  const citationRevisitor = ctx.citationRevisitor
    ?? ctx.legalTextCitationRevisitor
    ?? ctx.citationValidityChecker;

  const resolveRevisitInput = async (raw) => {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== "object") {
      throw new CitationValidityError("INVALID_CITATION_LIST", "回访入参必须是导出清单或检索参数对象");
    }
    for (const key of ["citation_list", "citationList", "exported", "list"]) {
      if (raw[key] && typeof raw[key] === "object") return raw[key];
    }
    if ("items" in raw) {
      if (!Array.isArray(raw.items)) {
        throw new CitationValidityError("INVALID_CITATION_LIST", "items 必须是数组");
      }
      return raw;
    }
    const resultSet = resolveExportInput(raw);
    return exportCitationList(resultSet, { checkSource });
  };

  const handleRevisit = async (raw, res) => {
    try {
      const list = await resolveRevisitInput(raw);
      const revisited = await revisitCitationList(list, { revisit: citationRevisitor, corpus });
      const format = raw?.format ?? "markdown";
      const content = renderRevisitList(revisited, format);
      res.json({ ok: true, ...revisited, format: String(format).trim().toLowerCase() || "markdown", content });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleGraph = (raw, res) => {
    try {
      const input = raw && typeof raw === "object" ? raw : {};
      const stableId = input.stable_id ?? input.stableId ?? input.document_id ?? input.id ?? input.q;
      const direction = input.direction ?? input.dir ?? "both";
      const result = queryCitationGraph(corpus, stableId, { direction });
      if (!result.found) {
        return res.status(404).json({
          ok: false,
          schema: CITE_GRAPH_SCHEMA,
          error: {
            code: "CITATION_TARGET_MISSING",
            message: result.label,
            label: result.label,
            reason: result.reason ?? `语料中找不到条文：${result.stable_id}`,
          },
          ...result,
        });
      }
      return res.json({ ok: true, schema: CITE_GRAPH_SCHEMA, ...result });
    } catch (err) {
      return sendError(res, err);
    }
  };

  // ── 检索凭据按面分权（us-st-credential-scope）─────────────────────────────
  const handleCredentialIssue = (req, res) => {
    try {
      const body = req?.body ?? {};
      const actor = actorFrom(req, body);
      const result = issueCredential(credentialStore, {
        face: body.face,
        label: body.label,
        owner: body.owner ?? actor,
        issued_by: body.issued_by ?? actor,
        at: body.at,
      });
      res.status(201).json({ ok: true, schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleCredentialList = (req, res) => {
    try {
      const q = req?.query ?? {};
      const result = listCredentials(credentialStore, { face: q.face, status: q.status, owner: q.owner });
      res.json({ ok: true, schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleCredentialRevoke = (req, res) => {
    try {
      const body = req?.body ?? {};
      const result = revokeCredential(credentialStore, {
        id: body.id ?? body.credential_id ?? body.credentialId,
        token: body.token ?? (typeof body.credential === "string" ? body.credential : undefined),
        by: body.by ?? actorFrom(req, body),
        reason: body.reason,
        at: body.at,
      });
      res.json({ ok: true, schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleCredentialAuthenticate = (req, res) => {
    try {
      const raw = { ...(req?.query ?? {}), ...(req?.body ?? {}) };
      const result = authenticateCredential(credentialStore, {
        token: raw.token ?? (typeof raw.credential === "string" ? raw.credential : raw.credential?.token),
        face: raw.face,
        actor: actorFrom(req, raw),
        at: raw.at,
      });
      res.status(result.ok ? 200 : 401).json({ schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleCredentialRejections = (req, res) => {
    try {
      const q = req?.query ?? {};
      const result = listRejectionEvents(credentialStore, {
        credential_id: q.credential_id ?? q.credentialId ?? q.credential,
        face: q.face,
        attempted_face: q.attempted_face,
        actor: q.actor ?? q.who,
        reason: q.reason,
        fingerprint: q.fingerprint,
        since: q.since,
        until: q.until,
      });
      res.json({ ok: true, schema: CREDENTIAL_SCOPE_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  // ── 检索式可保存复用并分享给同事（us-st-saved-search）──────────────────────
  const handleSavedSearchSave = (req, res) => {
    try {
      const body = req?.body ?? {};
      const actor = actorFrom(req, body);
      const result = saveSavedSearch(savedSearchStore, {
        ...body,
        name: body.name,
        owner: body.owner ?? actor,
        actor,
        at: body.at,
      });
      res.status(result.status).json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchList = (req, res) => {
    try {
      const q = req?.query ?? {};
      const result = listSavedSearches(savedSearchStore, { actor: actorFrom(req, q) });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchGet = (req, res) => {
    try {
      const name = decodeParam(req?.params?.name);
      const raw = { ...(req?.query ?? {}), ...(req?.body ?? {}) };
      const result = getSavedSearch(savedSearchStore, { name, actor: actorFrom(req, raw) });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchReplay = (req, res) => {
    const raw = { ...(req?.query ?? {}), ...(req?.body ?? {}) };
    if (!credentialGate(req, res, raw)) return;
    try {
      const name = decodeParam(req?.params?.name);
      const result = replaySavedSearch(savedSearchStore, {
        name,
        actor: actorFrom(req, raw),
        corpus,
        page: raw.page ?? raw.page_no ?? raw.pageNo,
        checkSource,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchShare = (req, res) => {
    try {
      const body = req?.body ?? {};
      const name = decodeParam(req?.params?.name);
      const result = shareSavedSearch(savedSearchStore, {
        name,
        actor: actorFrom(req, body),
        to: body.to ?? body.recipient ?? body.grantee ?? body.shared_with,
        at: body.at,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchUnshare = (req, res) => {
    try {
      const body = req?.body ?? {};
      const name = decodeParam(req?.params?.name);
      const result = unshareSavedSearch(savedSearchStore, {
        name,
        actor: actorFrom(req, body),
        from: body.from ?? body.to ?? body.recipient ?? body.grantee ?? body.shared_with,
        at: body.at,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  const handleSavedSearchRejections = (req, res) => {
    try {
      const q = req?.query ?? {};
      const result = listSavedSearchRejections(savedSearchStore, {
        actor: q.actor ?? q.who,
        saved_search_id: q.saved_search_id ?? q.savedSearchId ?? q.id,
        reason: q.reason,
        since: q.since,
        until: q.until,
      });
      res.json({ ok: true, schema: SAVED_SEARCH_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  };

  app.get("/api/legal-text/search", (req, res) => handleSearch(req.query ?? {}, req, res));
  app.post("/api/legal-text/search", (req, res) => handleSearch(req.body ?? {}, req, res));
  app.get("/api/legal-text/similar-cases", (req, res) => handleSimilarCases(req.query ?? {}, res));
  app.post("/api/legal-text/similar-cases", (req, res) => handleSimilarCases(req.body ?? {}, res));
  app.get("/api/legal-text/documents/:stableId", handleDocument);
  app.get("/api/legal-text/documents/:stableId/paragraphs/:paragraph", handleParagraph);
  app.get("/api/legal-text/citations/resolve", (req, res) => handleResolve(req.query ?? {}, res));
  app.post("/api/legal-text/citations/resolve", (req, res) => handleResolve(req.body ?? {}, res));
  app.post("/api/legal-text/citations/expand", (req, res) => handleExpand(req.body ?? {}, res));
  app.get("/api/legal-text/citations/export", (req, res) => handleExport(req.query ?? {}, res));
  app.post("/api/legal-text/citations/export", (req, res) => handleExport(req.body ?? {}, res));
  app.post("/api/legal-text/citations/revisit", (req, res) => handleRevisit(req.body ?? {}, res));
  app.get("/api/legal-text/citations/graph", (req, res) => handleGraph(req.query ?? {}, res));
  app.post("/api/legal-text/credentials", handleCredentialIssue);
  app.get("/api/legal-text/credentials", handleCredentialList);
  app.post("/api/legal-text/credentials/revoke", handleCredentialRevoke);
  app.post("/api/legal-text/credentials/authenticate", handleCredentialAuthenticate);
  app.get("/api/legal-text/credentials/rejections", handleCredentialRejections);
  app.post("/api/legal-text/saved-searches", handleSavedSearchSave);
  app.get("/api/legal-text/saved-searches", handleSavedSearchList);
  app.get("/api/legal-text/saved-searches/rejections", handleSavedSearchRejections);
  app.get("/api/legal-text/saved-searches/:name", handleSavedSearchGet);
  app.post("/api/legal-text/saved-searches/:name/replay", handleSavedSearchReplay);
  app.post("/api/legal-text/saved-searches/:name/share", handleSavedSearchShare);
  app.post("/api/legal-text/saved-searches/:name/unshare", handleSavedSearchUnshare);
}

export default { registerLegalTextRoutes };