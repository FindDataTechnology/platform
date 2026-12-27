// server/routes/office-docs.js
//
// Office 文档 REST 面（openspec: ai-editable-office-docs）。
//
// 职责边界：路由只做「取模型 → 交给 lib 里的纯逻辑 → 回结果」；模型与操作集的
// 全部规则在 lib/office-* 里，已被单测钉住。路由层不重复业务判断。
//
// 安全：文档 id 由 office-docs 的仓库校验（白名单正则），路由不拼路径。

import { createOfficeDocs } from "../office-docs.js";
import { createOfficeProposals } from "../../lib/office-doc-proposals.js";
import { applyOperations } from "../../lib/office-doc-model.js";
import { modelToWorkbook } from "../../lib/office-sheet-xlsx.js";
import { generateDocumentFile, exportModelFile } from "../../lib/office-doc-generate.js";

const KINDS = new Set(["sheet", "doc", "deck"]);

/** 错误回传：校验失败时带上断链位置、完整错误清单与拒绝/降级明细，调用方不用猜。 */
function errorPayload(e, fallback) {
  const body = { error: (e && e.message) || fallback };
  if (e && e.code) body.code = e.code;
  if (e && e.location) body.location = e.location;
  if (e && Array.isArray(e.errors)) body.errors = e.errors;
  if (e && Array.isArray(e.details)) body.details = e.details;
  if (e && Array.isArray(e.degradations)) body.degradations = e.degradations;
  return body;
}

/** Content-Disposition：ASCII 兜底文件名 + RFC 5987 UTF-8 文件名。 */
function contentDisposition(fileName, ext) {
  const ascii = `document.${ext}`;
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** 降级报告放响应头（URI 编码，避免非 ASCII 头值被 Node 拒绝）。 */
function setDegradationHeaders(res, degradations) {
  const list = Array.isArray(degradations) ? degradations : [];
  res.setHeader("X-Office-Degradations", encodeURIComponent(JSON.stringify(list)));
  if (list.length) res.setHeader("X-Office-Degraded", "1");
}

export function registerOfficeDocRoutes(ctx) {
  const { app } = ctx;
  const docs = createOfficeDocs({});
  const proposals = createOfficeProposals({ docs });

  // 所有端点都在 /api 下，走既有全局会话闸（auth.js 的 AUTH_EXEMPT_PREFIXES 不含 /api/office，
  // 因此未登录一律 401）——不另开匿名面。

  app.get("/api/office/docs", (_req, res) => {
    res.json({ documents: docs.list() });
  });

  app.post("/api/office/docs", (req, res) => {
    const kind = String(req.body?.kind || "");
    if (!KINDS.has(kind)) return res.status(400).json({ error: "kind 必须是 sheet|doc|deck" });
    try {
      const model = req.body?.model;
      const doc = docs.save({ kind, title: String(req.body?.title || "未命名"), model });
      res.status(201).json({ document: { id: doc.id, kind: doc.kind, title: doc.title, rev: doc.rev } });
    } catch (e) {
      res.status(400).json(errorPayload(e, "创建失败"));
    }
  });

  // 一次生成可编辑 docx/xlsx/pptx：结构化内容（标题/段落/表格/图表描述）→ 真实文件字节。
  // 降级在 X-Office-Degradations 头里逐条回报；不支持的內容元素 422 拒绝（不产出半份文档）。
  app.post("/api/office/docs/generate", (req, res) => {
    try {
      const r = generateDocumentFile({
        format: req.body?.format,
        content: req.body?.content,
        title: req.body?.title,
        fileName: req.body?.fileName,
      });
      let docId = null;
      if (req.body?.persist) {
        const saved = docs.save({ kind: r.kind, title: String(req.body?.title || req.body?.content?.title || "未命名"), model: r.model });
        docId = saved.id;
      }
      res.setHeader("Content-Type", r.mimeType);
      res.setHeader("Content-Disposition", contentDisposition(r.fileName, r.ext));
      setDegradationHeaders(res, r.degradations);
      if (docId) res.setHeader("X-Office-Doc-Id", docId);
      return res.send(r.buffer);
    } catch (e) {
      const status = e && e.code === "UNSUPPORTED_ELEMENT" ? 422 : 400;
      return res.status(status).json(errorPayload(e, "生成失败"));
    }
  });

  app.get("/api/office/docs/:id", (req, res) => {
    const doc = docs.read(req.params.id);
    if (!doc) return res.status(404).json({ error: "文档不存在" });
    res.json({ document: doc });
  });

  // 直接应用操作（人改，或 AI 改动已被批准后落库）——不经过提案
  app.post("/api/office/docs/:id/apply", (req, res) => {
    const doc = docs.read(req.params.id);
    if (!doc) return res.status(404).json({ error: "文档不存在" });
    try {
      const { model, summary } = applyOperations(doc.model, req.body?.operations);
      const saved = docs.save({ id: doc.id, kind: model.kind, title: doc.title, model });
      res.json({ rev: saved.rev, summary });
    } catch (e) {
      res.status(400).json(errorPayload(e, "操作失败"));
    }
  });

  // 人改：整体替换模型（编辑器的拖动/改字直接落库，不走提案）。仍需过模型校验。
  app.post("/api/office/docs/:id/replace", (req, res) => {
    const doc = docs.read(req.params.id);
    if (!doc) return res.status(404).json({ error: "文档不存在" });
    try {
      const model = req.body?.model;
      const saved = docs.save({ id: doc.id, kind: doc.kind, title: doc.title, model });
      res.json({ rev: saved.rev });
    } catch (e) {
      res.status(400).json(errorPayload(e, "写入失败"));
    }
  });

  // AI 提案：不落库，只回预览 + 摘要
  app.post("/api/office/docs/:id/propose", (req, res) => {
    try {
      const p = proposals.propose({ docId: req.params.id, ops: req.body?.operations, by: String(req.body?.by || "ai") });
      res.status(201).json({ proposal: { id: p.id, summary: p.summary, stale: p.stale, previewModel: p.previewModel } });
    } catch (e) {
      const code = e && e.code;
      res.status(code === "NO_DOC" ? 404 : 400).json(errorPayload(e, "提案失败"));
    }
  });

  app.get("/api/office/proposals", (req, res) => {
    res.json({ proposals: proposals.list(req.query.docId ? String(req.query.docId) : null) });
  });

  app.get("/api/office/proposals/:id", (req, res) => {
    const p = proposals.get(req.params.id);
    if (!p) return res.status(404).json({ error: "提案不存在或已过期" });
    res.json({ proposal: p });
  });

  // 人审：批准/拒绝
  app.post("/api/office/proposals/:id/decide", (req, res) => {
    try {
      const r = proposals.decide(req.params.id, { approve: Boolean(req.body?.approve), by: "human" });
      res.json(r);
    } catch (e) {
      const code = e && e.code;
      res.status(code === "NO_PROPOSAL" || code === "NO_DOC" ? 404 : code === "CONFLICT" ? 409 : 400)
        .json(errorPayload(e, "审批失败"));
    }
  });

  // 导出：模型 → 真实文件。docx/xlsx/pptx 都用内置零依赖写出器；
  // exceljs 装着时 sheet 走它，没装则退内置写出器（降级项显式回报，不假装什么都没发生）。
  app.post("/api/office/docs/:id/export", async (req, res) => {
    const doc = docs.read(req.params.id);
    if (!doc) return res.status(404).json({ error: "文档不存在" });
    try {
      if (doc.kind === "sheet") {
        let ExcelJS = null;
        try {
          ExcelJS = await import("exceljs");
        } catch (e) {
          const msg = String((e && e.message) || e);
          if (!/Cannot find (module|package)/i.test(msg)) throw e;
        }
        if (ExcelJS) {
          const wb = new ExcelJS.default.Workbook();
          modelToWorkbook(doc.model, wb);
          const buf = await wb.xlsx.writeBuffer();
          res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
          res.setHeader("Content-Disposition", contentDisposition(`${doc.id}.xlsx`, "xlsx"));
          res.setHeader("X-Office-Export-Mode", "exceljs");
          return res.send(Buffer.from(buf));
        }
        const r = exportModelFile(doc.model);
        res.setHeader("Content-Type", r.mimeType);
        res.setHeader("Content-Disposition", contentDisposition(`${doc.id}.${r.ext}`, r.ext));
        res.setHeader("X-Office-Export-Mode", "builtin");
        setDegradationHeaders(res, r.degradations);
        return res.send(r.buffer);
      }
      const r = exportModelFile(doc.model);
      res.setHeader("Content-Type", r.mimeType);
      res.setHeader("Content-Disposition", contentDisposition(`${doc.id}.${r.ext}`, r.ext));
      setDegradationHeaders(res, r.degradations);
      return res.send(r.buffer);
    } catch (e) {
      if (e && e.code === "BAD_MODEL") return res.status(400).json(errorPayload(e, "导出失败"));
      res.status(500).json({ error: String((e && e.message) || e) });
    }
  });

  return { docs, proposals };
}