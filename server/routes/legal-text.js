// server/routes/legal-text.js
//
// 法律文本按文书口径检索的 REST 面（product-blueprints/legal-text.yaml
// us-lt-caliber-retrieval）。规则全部在 lib/legal-text-caliber.js 的纯逻辑里，
// 路由只做参数搬运与错误映射：
//   GET  /api/legal-text/calibers  —— 口径词表（文书类型/层级/时效/预设）
//   GET  /api/legal-text/search    —— ?q=&doc_type=&level=&validity=&preset=
//   POST /api/legal-text/search    —— { query, doc_type, level, validity, preset }
//
// 语料来源：ctx.legalTextCorpus（注入，测试用）→ LEGAL_TEXT_CORPUS_FILE（部署覆盖）
// → 内置样例语料。口径过滤严格：零命中返回空态，不放宽口径回填。

import {
  SCHEMA,
  LegalTextCaliberError,
  caliberVocabularies,
  loadCorpusFile,
  loadDefaultCorpus,
  searchLegalText,
} from "../../lib/legal-text-caliber.js";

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

  app.get("/api/legal-text/search", (req, res) => handleSearch(req.query ?? {}, res));
  app.post("/api/legal-text/search", (req, res) => handleSearch(req.body ?? {}, res));
}

export default { registerLegalTextRoutes };