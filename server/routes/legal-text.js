// server/routes/legal-text.js
//
// 法律文本按文书口径检索的 REST 面（product-blueprints/legal-text.yaml
// us-lt-caliber-retrieval）+ 引证清单导出（product-blueprints/serious-text.yaml
// us-st-citation-export）。规则全部在 lib/legal-text-caliber.js 与
// lib/legal-text-citation-export.js 的纯逻辑里，路由只做参数搬运与错误映射：
//   GET  /api/legal-text/calibers          —— 口径词表（文书类型/层级/时效/预设）
//   GET  /api/legal-text/search            —— ?q=&doc_type=&level=&validity=&preset=
//   POST /api/legal-text/search            —— { query, doc_type, level, validity, preset }
//   GET  /api/legal-text/citations/export  —— 按检索参数检索并导出引证清单（?format=markdown|text|csv|json）
//   POST /api/legal-text/citations/export  —— 对结果集（{hits|results,total,query,caliber}）或检索参数导出引证清单
//
// 语料来源：ctx.legalTextCorpus（注入，测试用）→ LEGAL_TEXT_CORPUS_FILE（部署覆盖）
// → 内置样例语料。口径过滤严格：零命中返回空态，不放宽口径回填。
// 出处可达性：ctx.citationSourceChecker（注入，测试/部署用）；缺省以 provenance
// 三件套齐全为基线。不可达条目保留在清单内并标注「出处不可达」。

import {
  SCHEMA,
  LegalTextCaliberError,
  caliberVocabularies,
  loadCorpusFile,
  loadDefaultCorpus,
  searchLegalText,
} from "../../lib/legal-text-caliber.js";
import {
  CitationExportError,
  exportCitationList,
  renderCitationList,
} from "../../lib/legal-text-citation-export.js";

function pickParams(raw = {}) {
  return {
    query: raw.query ?? raw.q,
    doc_type: raw.doc_type ?? raw.docType,
    level: raw.level,
    validity: raw.validity ?? raw.status,
    preset: raw.preset ?? raw.caliber_preset,
    caliber: raw.caliber,
  };
}

function sendError(res, err) {
  if (err instanceof LegalTextCaliberError) {
    const status = err.code === "INVALID_FILTER" ? 400 : 500;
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
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerLegalTextRoutes(ctx) {
  const { app } = ctx;
  const corpus = ctx.legalTextCorpus
    ?? loadCorpusFile(process.env.LEGAL_TEXT_CORPUS_FILE)
    ?? loadDefaultCorpus();

  app.get("/api/legal-text/calibers", (_req, res) => {
    res.json({
      ok: true,
      schema: SCHEMA,
      ...caliberVocabularies(),
      corpus: { name: corpus.name, as_of: corpus.as_of },
    });
  });

  const handleSearch = (raw, res) => {
    try {
      const result = searchLegalText(corpus, pickParams(raw));
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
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
    return searchLegalText(corpus, pickParams(raw));
  };

  const handleExport = async (raw, res) => {
    try {
      const resultSet = resolveExportInput(raw);
      const checkSource = ctx.citationSourceChecker ?? ctx.legalTextSourceChecker;
      const exported = await exportCitationList(resultSet, { checkSource });
      const format = raw.format ?? "markdown";
      const content = renderCitationList(exported, format);
      res.json({ ok: true, ...exported, format: String(format).trim().toLowerCase() || "markdown", content });
    } catch (err) {
      sendError(res, err);
    }
  };

  app.get("/api/legal-text/search", (req, res) => handleSearch(req.query ?? {}, res));
  app.post("/api/legal-text/search", (req, res) => handleSearch(req.body ?? {}, res));
  app.get("/api/legal-text/citations/export", (req, res) => handleExport(req.query ?? {}, res));
  app.post("/api/legal-text/citations/export", (req, res) => handleExport(req.body ?? {}, res));
}

export default { registerLegalTextRoutes };