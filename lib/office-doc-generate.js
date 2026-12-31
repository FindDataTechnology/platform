// lib/office-doc-generate.js
//
// 结构化内容 → 可编辑 Office 文档（openspec: document-processing 蓝图
// us-dp-generate-editable）。
//
// 输入是一份结构化内容：标题 / 段落（含列表、标题层级）/ 表格 / 图表描述。
// 输出是真正的 docx / xlsx / pptx 字节（lib/office-ooxml.js 零依赖写出），
// 标准办公软件打开即可继续编辑；表格是真实单元格/表格结构，不是图片。
//
// A2（不静默丢内容）：
//   - 完全不认识的内容元素 → 直接拒绝（抛 OfficeGenerateError，code=UNSUPPORTED_ELEMENT，
//     details 带第几项与类型），不产出半份文档；
//   - 目标格式不支持、但有合理落点的元素 → 降级写出并在返回值的 degradations 里
//     逐条列明（第几项、类型、原因、降级成什么），调用方/响应头显式回报。

import { validateModel, chartDescriptionText } from "./office-doc-model.js";
import { modelToDocxSpec } from "./office-doc-docx.js";
import { modelToDeckSpec, exportDeck } from "./office-deck-pptx.js";
import { docxFromSpec, xlsxFromModel, pptxFromSpec, readImageAsset } from "./office-ooxml.js";

export const GENERATE_FORMATS = Object.freeze({
  docx: Object.freeze({
    kind: "doc",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
    defaultName: "document",
  }),
  xlsx: Object.freeze({
    kind: "sheet",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: "xlsx",
    defaultName: "sheet",
  }),
  pptx: Object.freeze({
    kind: "deck",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ext: "pptx",
    defaultName: "presentation",
  }),
});

export class OfficeGenerateError extends Error {
  constructor(message, { code = "BAD_CONTENT", details, degradations } = {}) {
    super(message);
    this.name = "OfficeGenerateError";
    this.code = code;
    if (details !== undefined) this.details = details;
    if (degradations !== undefined) this.degradations = degradations;
  }
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? "" : String(v));

// ── 结构化内容规范化 ───────────────────────────────────────────────────────

function normalizeHeadingLevel(rawType, block, index) {
  const fromType = /^h([1-6])$/.exec(rawType);
  const level = Number(block.level ?? (fromType ? fromType[1] : 1));
  if (!Number.isInteger(level) || level < 1 || level > 6) {
    throw new OfficeGenerateError(`第 ${index + 1} 项标题层级非法: ${block.level ?? rawType}（应为 1-6）`, {
      code: "BAD_CONTENT", details: [{ index, type: rawType }],
    });
  }
  return level;
}

function normalizeSeries(rawSeries) {
  if (!Array.isArray(rawSeries)) return [];
  return rawSeries.map((s, i) => {
    if (!isObj(s)) {
      return { name: `系列${i + 1}`, values: Array.isArray(s) ? s.slice() : [s] };
    }
    const values = Array.isArray(s.values) ? s.values.slice()
      : (Array.isArray(s.data) ? s.data.slice() : []);
    return { name: s.name !== undefined ? str(s.name) : `系列${i + 1}`, values };
  });
}

function normalizeTable(block, index, rawType) {
  const rawRows = block.rows ?? block.data ?? block.cells;
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new OfficeGenerateError(`第 ${index + 1} 项 table 缺少 rows（非空二维数组）`, {
      code: "BAD_CONTENT", details: [{ index, type: rawType }],
    });
  }
  const rows = rawRows.map((row, ri) => {
    if (!Array.isArray(row)) {
      throw new OfficeGenerateError(`第 ${index + 1} 项 table 第 ${ri + 1} 行必须是数组`, {
        code: "BAD_CONTENT", details: [{ index, type: rawType, row: ri }],
      });
    }
    return row.map((cell) => {
      if (cell === null || cell === undefined) return "";
      if (isObj(cell)) {
        if (cell.formula !== undefined || cell.f !== undefined) {
          return { formula: str(cell.formula ?? cell.f) };
        }
        if (cell.value !== undefined || cell.v !== undefined) return cell.value ?? cell.v;
        return JSON.stringify(cell);
      }
      if (typeof cell === "number" || typeof cell === "boolean" || typeof cell === "string") return cell;
      return String(cell);
    });
  });
  return {
    kind: "table",
    name: block.name !== undefined ? str(block.name) : "",
    header: block.header !== false,
    rows,
    sourceIndex: index,
  };
}

function normalizeChart(block, index, rawType) {
  const chartType = str(block.chartType ?? block.chart_type ?? "bar").trim() || "bar";
  const title = block.title !== undefined ? str(block.title) : "";
  const description = block.description !== undefined ? str(block.description) : "";
  const categories = Array.isArray(block.categories) ? block.categories.slice()
    : (Array.isArray(block.labels) ? block.labels.slice() : undefined);
  let series = normalizeSeries(block.series);
  if (!series.length && Array.isArray(block.values)) series = [{ name: "系列1", values: block.values.slice() }];
  const data = Array.isArray(block.data) ? block.data.slice() : undefined;
  const range = typeof block.range === "string" ? block.range : undefined;
  if (!title && !description && !series.length && !data && !range) {
    throw new OfficeGenerateError(`第 ${index + 1} 项图表描述缺少内容（title/description/series/data 至少一项）`, {
      code: "BAD_CONTENT", details: [{ index, type: rawType }],
    });
  }
  const chart = {
    kind: "chart",
    chartType,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(categories ? { categories } : {}),
    ...(series.length ? { series } : {}),
    ...(data ? { data } : {}),
    ...(range ? { range } : {}),
    sourceIndex: index,
  };
  return chart;
}

function normalizeList(block, index, rawType) {
  const items = Array.isArray(block.items) ? block.items.map(str) : null;
  if (items) return { kind: "list", items, sourceIndex: index, rawType };
  return { kind: "list", items: [str(block.text ?? block.content ?? "")], sourceIndex: index, rawType };
}

/**
 * 校验并规范化任意结构化内容为统一元素列表。
 * 返回 { title, elements }；elements 每项 kind ∈ heading|paragraph|list|table|chart。
 */
export function normalizeStructuredContent(content) {
  if (typeof content === "string") {
    if (!content.trim()) throw new OfficeGenerateError("结构化内容为空", { code: "BAD_CONTENT" });
    return { title: "", elements: [{ kind: "paragraph", text: content, sourceIndex: 0 }] };
  }
  if (Array.isArray(content)) content = { blocks: content };
  if (!isObj(content)) throw new OfficeGenerateError("结构化内容必须是对象（含 title/blocks）或字符串", { code: "BAD_CONTENT" });

  const title = content.title !== undefined ? str(content.title) : "";
  const rawBlocks = [];
  if (Array.isArray(content.blocks)) rawBlocks.push(...content.blocks);
  else if (Array.isArray(content.elements)) rawBlocks.push(...content.elements);
  if (Array.isArray(content.paragraphs)) {
    for (const p of content.paragraphs) rawBlocks.push(typeof p === "string" ? { type: "paragraph", text: p } : p);
  }
  if (Array.isArray(content.tables)) rawBlocks.push(...content.tables.map((t) => ({ ...t, type: "table" })));
  if (Array.isArray(content.charts)) rawBlocks.push(...content.charts.map((c) => ({ ...c, type: "chart" })));
  if (Array.isArray(content.sheets)) {
    for (const s of content.sheets) {
      if (!isObj(s)) throw new OfficeGenerateError("sheets 每项必须是 { name, rows } 对象", { code: "BAD_CONTENT" });
      rawBlocks.push({ ...s, type: "table" });
    }
  }
  if (!title && rawBlocks.length === 0) throw new OfficeGenerateError("结构化内容为空（需要 title 或 blocks/tables/sheets/charts）", { code: "BAD_CONTENT" });

  const elements = [];
  if (title) {
    elements.push({ kind: "heading", level: 1, text: title, sourceIndex: -1, fromTitle: true });
  }
  rawBlocks.forEach((raw, i) => {
    if (typeof raw === "string") {
      elements.push({ kind: "paragraph", text: raw, sourceIndex: i });
      return;
    }
    if (!isObj(raw)) {
      throw new OfficeGenerateError(`第 ${i + 1} 项内容元素必须是对象或字符串`, { code: "BAD_CONTENT", details: [{ index: i }] });
    }
    const rawType = str(raw.type ?? raw.kind ?? "").trim().toLowerCase();
    if (!rawType || rawType === "paragraph" || rawType === "text" || rawType === "p" || rawType === "body") {
      elements.push({ kind: "paragraph", text: str(raw.text ?? raw.content ?? ""), sourceIndex: i });
      return;
    }
    if (rawType === "title") {
      elements.push({ kind: "heading", level: 1, text: str(raw.text ?? raw.content ?? ""), sourceIndex: i });
      return;
    }
    if (rawType === "heading" || rawType === "h1" || rawType === "h2" || rawType === "h3" || rawType === "h4" || rawType === "h5" || rawType === "h6") {
      const level = normalizeHeadingLevel(rawType, raw, i);
      elements.push({ kind: "heading", level, text: str(raw.text ?? raw.content ?? ""), sourceIndex: i });
      return;
    }
    if (rawType === "list" || rawType === "list-item" || rawType === "list_item" || rawType === "bullet" || rawType === "bullets") {
      elements.push(normalizeList(raw, i, rawType));
      return;
    }
    if (rawType === "table") {
      elements.push(normalizeTable(raw, i, rawType));
      return;
    }
    if (rawType === "chart") {
      elements.push(normalizeChart(raw, i, rawType));
      return;
    }
    // 不认识的元素：明确拒绝，绝不静默跳过
    throw new OfficeGenerateError(`不支持的内容元素类型 "${rawType}"（第 ${i + 1} 项）`, {
      code: "UNSUPPORTED_ELEMENT",
      details: [{ index: i, type: rawType, element: raw }],
    });
  });
  return { title, elements };
}

// ── 各格式模型构造 ─────────────────────────────────────────────────────────

function toDocModel(elements) {
  const blocks = [];
  const degradations = [];
  for (const el of elements) {
    const index = el.sourceIndex;
    if (el.kind === "heading") {
      blocks.push({ text: el.text, style: `heading-${el.level}` });
    } else if (el.kind === "paragraph") {
      blocks.push({ text: el.text });
    } else if (el.kind === "list") {
      for (const item of el.items) blocks.push({ text: item, style: "list-item" });
    } else if (el.kind === "table") {
      let hadFormula = false;
      const rows = el.rows.map((row) => row.map((cell) => {
        if (isObj(cell) && cell.formula !== undefined) {
          hadFormula = true;
          return `=${cell.formula}`;
        }
        return cell === null || cell === undefined ? "" : cell;
      }));
      if (hadFormula) {
        degradations.push({
          format: "docx", index, type: "table.formula", action: "degraded",
          reason: "docx 表格不执行公式，公式已降级为等号开头的文字", fallback: "text",
        });
      }
      blocks.push({ type: "table", rows, header: el.header });
    } else if (el.kind === "chart") {
      const chart = { ...el };
      delete chart.kind;
      blocks.push({ type: "chart", ...chart });
      degradations.push({
        format: "docx", index, type: "chart", action: "degraded",
        reason: "docx 不生成 Word 原生图表对象，图表描述已降级为正文说明文字", fallback: "text",
        preview: chartDescriptionText(el),
      });
    }
  }
  return { model: { kind: "doc", blocks }, degradations };
}

function sanitizeSheetName(name, used) {
  let base = str(name).replace(/[\[\]:*?/\\]/g, " ").trim() || "Sheet";
  base = base.slice(0, 31) || "Sheet";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function numToCol(n) {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function tableRowsToCells(rows, styleRef) {
  const cells = {};
  rows.forEach((row, ri) => {
    row.forEach((raw, ci) => {
      let entry = null;
      if (isObj(raw) && raw.formula !== undefined) entry = { f: String(raw.formula) };
      else if (raw === null || raw === undefined || raw === "") entry = null;
      else if (typeof raw === "number" || typeof raw === "boolean" || typeof raw === "string") entry = { v: raw };
      else entry = { v: String(raw) };
      if (!entry) return;
      if (ri === 0 && styleRef) entry.style = styleRef;
      cells[`${numToCol(ci + 1)}${ri + 1}`] = entry;
    });
  });
  return cells;
}

function chartToSheetRows(chart) {
  const rows = [[chart.title || "图表", chart.chartType]];
  if (chart.description) rows.push(["说明", chart.description]);
  const series = Array.isArray(chart.series) ? chart.series : [];
  if (series.length) {
    const categories = Array.isArray(chart.categories) ? chart.categories : [];
    const maxLen = series.reduce((m, s) => Math.max(m, Array.isArray(s.values) ? s.values.length : 0), 0);
    rows.push(["类别", ...series.map((s, i) => (s.name ? String(s.name) : `系列${i + 1}`))]);
    for (let i = 0; i < maxLen; i += 1) {
      rows.push([categories[i] !== undefined ? categories[i] : i + 1, ...series.map((s) => (s.values[i] ?? ""))]);
    }
  } else if (Array.isArray(chart.data)) {
    rows.push(["数据"]);
    for (const v of chart.data) rows.push([isObj(v) ? JSON.stringify(v) : v]);
  } else if (chart.range) {
    rows.push(["数据引用", chart.range]);
  }
  return rows;
}

function toSheetModel(elements) {
  const sheets = [];
  const degradations = [];
  const used = new Set();
  let headerStyle = false;
  const textRows = [];

  for (const el of elements) {
    const index = el.sourceIndex;
    if (el.kind === "table") {
      const name = sanitizeSheetName(el.name || `Sheet${sheets.length + 1}`, used);
      const styleRef = el.header && el.rows.length > 1 ? "header" : undefined;
      if (styleRef) headerStyle = true;
      sheets.push({ name, cells: tableRowsToCells(el.rows, styleRef), colWidths: {}, merges: [] });
    } else if (el.kind === "chart") {
      const name = sanitizeSheetName(el.title ? `${el.title} 数据` : `图表${sheets.length + 1}`, used);
      const rows = chartToSheetRows(el);
      sheets.push({ name, cells: tableRowsToCells(rows, null), colWidths: {}, merges: [] });
      degradations.push({
        format: "xlsx", index, type: "chart", action: "degraded",
        reason: "xlsx 不生成原生图表对象，图表描述与数据已降级为独立数据表（真实单元格）", fallback: "cells",
        sheet: name,
      });
    } else {
      const label = el.kind === "heading" ? el.text : (el.kind === "list" ? el.items.join(" / ") : el.text);
      if (el.kind === "list") {
        for (const item of el.items) textRows.push([item]);
      } else if (label !== "") {
        textRows.push([label]);
      }
      degradations.push({
        format: "xlsx", index, type: el.kind, action: "degraded",
        reason: "xlsx 没有段落/标题/列表文档元素，文字已写入说明工作表的单元格", fallback: "cells",
      });
    }
  }

  if (textRows.length) {
    const baseName = sheets.length ? "说明" : "Sheet1";
    const name = sanitizeSheetName(baseName, used);
    sheets.unshift({ name, cells: tableRowsToCells(textRows, null), colWidths: {}, merges: [] });
  }
  if (!sheets.length) {
    sheets.push({ name: sanitizeSheetName("Sheet1", used), cells: {}, colWidths: {}, merges: [] });
  }
  const model = { kind: "sheet", sheets };
  if (headerStyle) model.styles = { header: { font: { bold: true } } };
  return { model, degradations };
}

function deckChartMetaRows(el) {
  const rows = [];
  if (el.title) rows.push(["图表", String(el.title)]);
  if (el.description) rows.push(["说明", String(el.description)]);
  return rows;
}

function deckChartFallback(el) {
  const series = Array.isArray(el.series) ? el.series : [];
  const range = typeof el.range === "string" && el.range.trim() ? el.range.trim() : "";
  if (series.length) {
    const categories = Array.isArray(el.categories) ? el.categories : [];
    const maxLen = series.reduce((m, s) => Math.max(m, Array.isArray(s.values) ? s.values.length : 0), 0);
    const rows = [...deckChartMetaRows(el), ["类别", ...series.map((s, i) => (s.name ? String(s.name) : `系列${i + 1}`))]];
    for (let i = 0; i < maxLen; i += 1) {
      rows.push([categories[i] !== undefined ? categories[i] : i + 1, ...series.map((s) => (s.values[i] ?? ""))]);
    }
    if (range) rows.push(["数据引用", range]);
    return { type: "table", rows, fallback: "table" };
  }
  if (Array.isArray(el.data) && el.data.length) {
    const rows = [...deckChartMetaRows(el), ["数据"]];
    for (const v of el.data) rows.push([isObj(v) ? JSON.stringify(v) : v]);
    if (range) rows.push(["数据引用", range]);
    return { type: "table", rows, fallback: "table" };
  }
  return { type: "text", text: chartDescriptionText(el), fallback: "text" };
}

function toDeckModel(elements) {
  const slides = [];
  const degradations = [];
  let current = null;
  let y = 0.4;

  const newSlide = () => {
    current = { elements: [] };
    slides.push(current);
    y = 0.4;
    return current;
  };
  const ensureSlide = () => current || newSlide();
  const pushText = (text, { fontSize = 16, bold = false, h } = {}) => {
    const slide = ensureSlide();
    const lines = String(text).split(/\r?\n/).length;
    const height = h ?? Math.max(0.5, 0.38 * lines + 0.15);
    if (y > 0.4 && y + height > 7.1) newSlide();
    const target = current || slide;
    target.elements.push({
      type: "text", text: String(text), x: 0.5, y: round2(y), w: 9, h: round2(height),
      ...(fontSize ? { fontSize } : {}), ...(bold ? { bold: true } : {}),
    });
    y = round2(y + height + 0.2);
  };

  for (const el of elements) {
    const index = el.sourceIndex;
    if (el.kind === "heading") {
      newSlide();
      const isTitle = el.fromTitle || el.level === 1;
      pushText(el.text, { fontSize: isTitle ? 30 : 24, bold: true, h: isTitle ? 1 : 0.8 });
    } else if (el.kind === "paragraph") {
      pushText(el.text, { fontSize: 16 });
    } else if (el.kind === "list") {
      pushText(el.items.map((item) => `• ${item}`).join("\n"), { fontSize: 16 });
    } else if (el.kind === "table") {
      let hadFormula = false;
      const rows = el.rows.map((row) => row.map((cell) => {
        if (isObj(cell) && cell.formula !== undefined) {
          hadFormula = true;
          return `=${cell.formula}`;
        }
        return cell ?? "";
      }));
      if (hadFormula) {
        degradations.push({
          format: "pptx", index, type: "table.formula", action: "degraded",
          reason: "pptx 表格不执行公式，公式已降级为等号开头的文字", fallback: "text",
        });
      }
      const height = Math.max(0.6, rows.length * 0.4);
      if (y > 0.4 && y + height > 7.1) newSlide();
      const slide = ensureSlide();
      slide.elements.push({
        type: "table", rows, header: el.header,
        x: 0.5, y: round2(y), w: 9, h: round2(height),
      });
      y = round2(y + height + 0.25);
    } else if (el.kind === "chart") {
      const fb = deckChartFallback(el);
      if (fb.type === "table") {
        const height = Math.max(0.9, fb.rows.length * 0.4);
        if (y > 0.4 && y + height > 7.1) newSlide();
        ensureSlide().elements.push({
          type: "table", rows: fb.rows, header: true,
          x: 0.5, y: round2(y), w: 9, h: round2(height),
        });
        y = round2(y + height + 0.25);
      } else {
        pushText(fb.text, { fontSize: 14 });
      }
      degradations.push({
        format: "pptx", index, type: "chart", action: "degraded",
        reason: fb.fallback === "table"
          ? "pptx 不生成原生图表对象，图表数据已降级为幻灯片表格（真实单元格）"
          : "pptx 不生成原生图表对象，图表描述已降级为文字说明",
        fallback: fb.fallback,
        preview: chartDescriptionText(el),
      });
    }
  }
  if (!slides.length) newSlide();
  return { model: { kind: "deck", slides }, degradations };
}

const round2 = (n) => Math.round(n * 100) / 100;

// ── 对外入口 ───────────────────────────────────────────────────────────────

const ILLEGAL_FILE_CHARS_RE = /[\\/:*?"<>|]/g;
const CONTROL_CHAR_RE = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}]`, "g");

function sanitizeFileName(name, fallback) {
  const cleaned = str(name)
    .replace(ILLEGAL_FILE_CHARS_RE, "_")
    .replace(CONTROL_CHAR_RE, "_")
    .trim()
    .replace(/\.+$/, "");
  return (cleaned || fallback).slice(0, 120);
}

/**
 * 一次生成 docx / xlsx / pptx。
 * @returns {{ format, kind, mimeType, ext, fileName, buffer, model, degradations }}
 * 未知元素/空内容/未知格式抛 OfficeGenerateError（拒绝，不产出文件）。
 */
export function generateDocumentFile({ format, content, title, fileName } = {}) {
  const fmt = str(format).trim().toLowerCase();
  const spec = GENERATE_FORMATS[fmt];
  if (!spec) {
    throw new OfficeGenerateError(`不支持的输出格式 "${format}"（只支持 docx / xlsx / pptx）`, {
      code: "UNSUPPORTED_FORMAT", details: [{ format }],
    });
  }
  const normalized = normalizeStructuredContent(content);
  const docTitle = title !== undefined && title !== null && str(title).trim() ? str(title) : normalized.title;
  const built = fmt === "docx"
    ? toDocModel(normalized.elements)
    : (fmt === "xlsx" ? toSheetModel(normalized.elements) : toDeckModel(normalized.elements));
  validateModel(built.model);

  let buffer;
  if (fmt === "docx") buffer = docxFromSpec(modelToDocxSpec(built.model));
  else if (fmt === "xlsx") buffer = xlsxFromModel(built.model);
  else buffer = pptxFromSpec(modelToDeckSpec(built.model));

  const name = sanitizeFileName(fileName || docTitle || normalized.title, spec.defaultName);
  return {
    format: fmt,
    kind: spec.kind,
    mimeType: spec.mimeType,
    ext: spec.ext,
    fileName: `${name}.${spec.ext}`,
    buffer,
    model: built.model,
    degradations: built.degradations,
  };
}

/** 已有模型导出为真实文件（供 /api/office/docs/:id/export 使用）。 */
export function exportModelFile(model) {
  validateModel(model);
  if (model.kind === "doc") {
    const degradations = [];
    (model.blocks || []).forEach((b, i) => {
      if (b?.type === "chart") {
        degradations.push({
          format: "docx", index: i, type: "chart", action: "degraded",
          reason: "docx 不生成 Word 原生图表对象，图表描述已降级为正文说明文字", fallback: "text",
        });
      }
    });
    const buffer = docxFromSpec(modelToDocxSpec(model));
    return { format: "docx", mimeType: GENERATE_FORMATS.docx.mimeType, ext: "docx", buffer, degradations };
  }
  if (model.kind === "sheet") {
    const degradations = [];
    (model.sheets || []).forEach((sheet, si) => {
      (sheet?.charts || []).forEach((chart, ci) => {
        degradations.push({
          format: "xlsx", type: "chart", sheetIndex: si, chartIndex: ci, action: "degraded",
          reason: "内置 xlsx 写出器不生成原生图表对象，图表描述/数据已降级为独立数据表（真实单元格）",
          fallback: "cells", sheetName: sheet.name,
        });
      });
    });
    const buffer = xlsxFromModel(model);
    return { format: "xlsx", mimeType: GENERATE_FORMATS.xlsx.mimeType, ext: "xlsx", buffer, degradations };
  }
  // deck：exportDeck 已给出被跳过的未知元素；图表/不可读图片同样逐条报告降级
  const { skipped, spec } = exportDeck(model);
  const degradations = skipped.map((s) => ({
    format: "pptx", slide: s.slide, type: s.type, action: "degraded",
    reason: "该幻灯片元素类型不支持写出，已跳过", fallback: "none",
  }));
  (model.slides || []).forEach((slide, si) => {
    (slide?.elements || []).forEach((el, ei) => {
      if (el?.type === "chart") {
        const hasSeries = Array.isArray(el.series) && el.series.length > 0;
        const hasData = Array.isArray(el.data) && el.data.length > 0;
        degradations.push({
          format: "pptx", slide: si + 1, element: ei, type: "chart", action: "degraded",
          reason: hasSeries || hasData
            ? "pptx 不生成原生图表对象，图表数据已降级为幻灯片表格（真实单元格）"
            : "pptx 不生成原生图表对象，图表描述已降级为文字说明",
          fallback: hasSeries || hasData ? "table" : "text",
        });
      } else if (el?.type === "image" && !readImageAsset(el.path || el.src)) {
        degradations.push({
          format: "pptx", slide: si + 1, element: ei, type: "image", action: "degraded",
          reason: "图片素材不可读（本地路径不存在或不是 png/jpeg），已降级为占位文字", fallback: "text",
        });
      }
    });
  });
  const buffer = pptxFromSpec(spec);
  return { format: "pptx", mimeType: GENERATE_FORMATS.pptx.mimeType, ext: "pptx", buffer, degradations };
}