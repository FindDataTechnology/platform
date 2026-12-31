// lib/office-ooxml.js
//
// 零依赖 OOXML 写出器：把 docx / xlsx / pptx 模型或描述写成真正的
// Open XML（ZIP 包），标准办公软件（Word / Excel / PowerPoint / LibreOffice）
// 打开即可编辑。
//
// 为什么自己写而不直接依赖 npm 库：
//   - 本地/精简镜像没有 node_modules（8GB 本机禁 npm i），但「生成即可打开」
//     不能因此变成 501 或只回一份 JSON spec；
//   - 用到的 OOXML 子集很小：段落/标题/列表/表格/单元格/公式/合并/文本/表格/形状/图片。
//     这里只写模型能表达的东西，写不了的由调用方在 degradations 里明确报告。
//
// ZIP 用 node:zlib 的 deflateRaw 手写（store 之外的最小合法 zip，无 zip64）。

import fs from "node:fs";
import zlib from "node:zlib";
import { chartDescriptionText } from "./office-doc-model.js";

// ── ZIP ─────────────────────────────────────────────────────────────────────

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 打包成 ZIP。entries: [{ name: string, data: string|Buffer }]
 * 每个条目用 deflate 压缩；文件名带 UTF-8 标记（0x0800）。
 */
export function zipEntries(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name), "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), "utf8");
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

// ── XML helpers ─────────────────────────────────────────────────────────────

export function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function colToNum(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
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

// ── DOCX ────────────────────────────────────────────────────────────────────

function docxRun(run) {
  const text = escapeXml(run?.text ?? "");
  const props = [];
  if (run?.bold) props.push("<w:b/>");
  if (run?.italics || run?.italic) props.push("<w:i/>");
  return `<w:r>${props.length ? `<w:rPr>${props.join("")}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
}

function docxParagraph(p) {
  const pPr = [];
  if (p?.heading) pPr.push(`<w:pStyle w:val="Heading${Number(p.heading)}"/>`);
  if (p?.bullet) {
    const level = Number(p.bullet.level) || 0;
    pPr.push(`<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`);
    pPr.push('<w:pStyle w:val="ListParagraph"/>');
  }
  const runs = Array.isArray(p?.children) ? p.children : [];
  const body = runs.length ? runs.map(docxRun).join("") : "";
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join("")}</w:pPr>` : ""}${body}</w:p>`;
}

function docxChartParagraph(chart) {
  return docxParagraph({ children: [{ text: chartDescriptionText(chart) }] });
}

function docxTable(table) {
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const colCount = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 1), 0) || 1;
  const totalWidth = 9360; // 6.5in in twips
  const colWidth = Math.max(600, Math.floor(totalWidth / colCount));
  const grid = `<w:tblGrid>${Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join("")}</w:tblGrid>`;
  const isHeader = table?.header !== false;
  const trs = rows.map((row, ri) => {
    const cells = Array.isArray(row) ? row.slice() : [row];
    while (cells.length < colCount) cells.push("");
    const tcs = cells.map((cell) => {
      const value = cell === null || cell === undefined ? "" : cell;
      const bold = ri === 0 && isHeader && rows.length > 1 ? "<w:rPr><w:b/></w:rPr>" : "";
      return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/></w:tcPr><w:p><w:r>${bold}<w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r></w:p></w:tc>`;
    }).join("");
    const trPr = ri === 0 && isHeader ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
    return `<w:tr>${trPr}${tcs}</w:tr>`;
  }).join("");
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="9CA3AF"/>`)
    .join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${borders}</w:tblBorders><w:tblLook w:val="04A0" w:firstRow="${isHeader ? 1 : 0}" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>${grid}${trs}</w:tbl>`;
}

function docxStylesXml() {
  const headingSizes = [32, 28, 26, 24, 22, 22];
  const headings = headingSizes.map((size, i) => {
    const level = i + 1;
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  }).join("");
  return `${XML_DECL}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:cs="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>'
    + '<w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + headings
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>'
    + "</w:styles>";
}

function docxNumberingXml() {
  return `${XML_DECL}<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl></w:abstractNum>'
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
}

/**
 * docx 描述 → .docx 字节。
 * spec.sections[].children 支持：
 *   - 段落：{ children: [{ text, bold?, italics? }], heading?, bullet? }
 *   - 表格：{ table: { rows: [[...]], header? } }（真实 w:tbl / w:tc 单元格）
 *   - 图表：{ chart: {...} }（Word 原生图表不生成 → 写成图表说明文字，调用方报告降级）
 */
export function docxFromSpec(spec) {
  const bodyParts = [];
  for (const section of spec?.sections || []) {
    for (const child of section.children || []) {
      if (child?.table) bodyParts.push(docxTable(child.table));
      else if (child?.chart) bodyParts.push(docxChartParagraph(child.chart));
      else bodyParts.push(docxParagraph(child));
    }
  }
  const sectPr = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const documentXml = `${XML_DECL}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${bodyParts.join("")}${sectPr}</w:body></w:document>`;
  const contentTypes = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + "</Types>";
  const rootRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + "</Relationships>";
  const docRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
    + "</Relationships>";
  return zipEntries([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "word/document.xml", data: documentXml },
    { name: "word/_rels/document.xml.rels", data: docRels },
    { name: "word/styles.xml", data: docxStylesXml() },
    { name: "word/numbering.xml", data: docxNumberingXml() },
  ]);
}

// ── XLSX ────────────────────────────────────────────────────────────────────

function argb(value) {
  if (!value) return null;
  const s = typeof value === "string" ? value : (value.argb || value.rgb || "");
  const hex = String(s).replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{6}$/.test(hex)) return `FF${hex}`;
  if (/^[0-9A-F]{8}$/.test(hex)) return hex;
  return null;
}

function buildXlsxStyles(model) {
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const styleIdToXf = new Map();
  const styles = model?.styles && typeof model.styles === "object" ? model.styles : {};
  for (const [id, def] of Object.entries(styles)) {
    if (!def || typeof def !== "object") continue;
    let fontId = 0;
    const font = def.font;
    if (font && typeof font === "object") {
      const parts = [];
      if (font.bold) parts.push("<b/>");
      if (font.italic) parts.push("<i/>");
      if (typeof font.size === "number" && font.size > 0) parts.push(`<sz val="${font.size}"/>`);
      const rgb = argb(font.color);
      if (rgb) parts.push(`<color rgb="${rgb}"/>`);
      if (parts.length) {
        parts.push('<name val="Calibri"/>');
        fonts.push(`<font>${parts.join("")}</font>`);
        fontId = fonts.length - 1;
      }
    }
    let fillId = 0;
    const fill = def.fill;
    if (fill && typeof fill === "object") {
      const rgb = argb(fill.fgColor) || argb(fill.color);
      if (rgb) {
        fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`);
        fillId = fills.length - 1;
      }
    }
    xfs.push(`<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="${fontId ? 1 : 0}" applyFill="${fillId ? 1 : 0}"/>`);
    styleIdToXf.set(id, xfs.length - 1);
  }
  const xml = `${XML_DECL}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<fonts count="${fonts.length}">${fonts.join("")}</fonts>`
    + `<fills count="${fills.length}">${fills.join("")}</fills>`
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + "</styleSheet>";
  return { xml, styleIdToXf };
}

function sanitizeSheetName(name, used) {
  let base = String(name || "").replace(/[\[\]:*?/\\]/g, " ").trim() || "Sheet";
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

function xlsxCellXml(ref, entry, styleIdToXf) {
  const attrs = [`r="${ref}"`];
  if (entry.style !== undefined && entry.style !== null) {
    const xf = styleIdToXf.get(entry.style);
    if (xf === undefined) {
      throw Object.assign(new Error(`单元格 ${ref} 引用了不存在的样式 "${entry.style}"`), { code: "BAD_MODEL" });
    }
    attrs.push(`s="${xf}"`);
  }
  if (entry.f !== undefined) {
    return `<c ${attrs.join(" ")}><f>${escapeXml(entry.f)}</f></c>`;
  }
  const v = entry.v;
  if (typeof v === "number" && Number.isFinite(v)) return `<c ${attrs.join(" ")}><v>${v}</v></c>`;
  if (typeof v === "boolean") return `<c ${attrs.join(" ")} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c ${attrs.join(" ")} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v ?? "")}</t></is></c>`;
}

function xlsxSheetXml(sheet, styleIdToXf) {
  const cells = sheet?.cells && typeof sheet.cells === "object" ? sheet.cells : {};
  const rowMap = new Map();
  for (const [ref, entry] of Object.entries(cells)) {
    if (!entry || typeof entry !== "object") continue;
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) continue;
    const rowNum = Number(m[2]);
    if (!rowMap.has(rowNum)) rowMap.set(rowNum, []);
    rowMap.get(rowNum).push({ ref, col: colToNum(m[1]), entry });
  }
  const rowNums = [...rowMap.keys()].sort((a, b) => a - b);
  const sheetData = rowNums.map((rowNum) => {
    const items = rowMap.get(rowNum).sort((a, b) => a.col - b.col);
    return `<row r="${rowNum}">${items.map((it) => xlsxCellXml(it.ref, it.entry, styleIdToXf)).join("")}</row>`;
  }).join("");
  let maxCol = 0;
  let maxRow = 0;
  for (const ref of Object.keys(cells)) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) continue;
    maxCol = Math.max(maxCol, colToNum(m[1]));
    maxRow = Math.max(maxRow, Number(m[2]));
  }
  const dimension = maxRow > 0 ? `<dimension ref="A1:${numToCol(Math.max(1, maxCol))}${maxRow}"/>` : "";
  const cols = [];
  const colWidths = sheet?.colWidths && typeof sheet.colWidths === "object" ? sheet.colWidths : {};
  const widthEntries = Object.entries(colWidths)
    .map(([col, w]) => ({ n: colToNum(col), w }))
    .filter((it) => it.n > 0 && typeof it.w === "number" && it.w > 0)
    .sort((a, b) => a.n - b.n);
  if (widthEntries.length) {
    cols.push(`<cols>${widthEntries.map((it) => `<col min="${it.n}" max="${it.n}" width="${it.w}" customWidth="1"/>`).join("")}</cols>`);
  }
  const merges = Array.isArray(sheet?.merges) ? sheet.merges.filter((m) => typeof m === "string" && /^[A-Z]+\d+:[A-Z]+\d+$/.test(m)) : [];
  const mergeXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
  return `${XML_DECL}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `${dimension}${cols.join("")}<sheetData>${sheetData}</sheetData>${mergeXml}</worksheet>`;
}

function chartDataRows(chart) {
  const rows = [];
  const title = chart?.title ? String(chart.title) : "";
  const type = chart?.chartType || chart?.type || "";
  rows.push([title || "图表", type]);
  if (chart?.description) rows.push(["说明", String(chart.description)]);
  const series = Array.isArray(chart?.series) ? chart.series : [];
  if (series.length) {
    const categories = Array.isArray(chart.categories)
      ? chart.categories
      : (Array.isArray(chart.labels) ? chart.labels : []);
    const maxLen = series.reduce((m, s) => Math.max(m, Array.isArray(s?.values) ? s.values.length : 0), 0);
    rows.push(["类别", ...series.map((s, i) => (s?.name ? String(s.name) : `系列${i + 1}`))]);
    for (let i = 0; i < maxLen; i += 1) {
      rows.push([categories[i] !== undefined ? String(categories[i]) : i + 1, ...series.map((s) => (Array.isArray(s?.values) ? (s.values[i] ?? "") : ""))]);
    }
  } else if (Array.isArray(chart?.data)) {
    rows.push(["数据"]);
    for (const v of chart.data) rows.push([typeof v === "object" ? JSON.stringify(v) : v]);
  } else if (typeof chart?.range === "string") {
    rows.push(["数据引用", chart.range]);
  }
  return rows;
}

function rowsToCells(rows) {
  const cells = {};
  rows.forEach((row, ri) => {
    (Array.isArray(row) ? row : [row]).forEach((value, ci) => {
      if (value === null || value === undefined) return;
      cells[`${numToCol(ci + 1)}${ri + 1}`] = { v: value };
    });
  });
  return cells;
}

/** 表格模型 → .xlsx 字节。单元格/公式/合并/列宽/简单样式写为真实工作表；图表数据落到数据表。 */
export function xlsxFromModel(model) {
  if (model?.kind !== "sheet") throw new Error("xlsxFromModel 需要 sheet 模型");
  const { xml: stylesXml, styleIdToXf } = buildXlsxStyles(model);
  const used = new Set();
  const sheetsOut = [];
  for (const sheet of model.sheets || []) {
    const name = sanitizeSheetName(sheet?.name, used);
    sheetsOut.push({ name, xml: xlsxSheetXml(sheet, styleIdToXf) });
    const charts = Array.isArray(sheet?.charts) ? sheet.charts : [];
    charts.forEach((chart, ci) => {
      const chartName = sanitizeSheetName(`${name} 图表${charts.length > 1 ? ci + 1 : ""}`, used);
      const cells = rowsToCells(chartDataRows(chart));
      sheetsOut.push({ name: chartName, xml: xlsxSheetXml({ cells }, styleIdToXf) });
    });
  }
  if (!sheetsOut.length) {
    const name = sanitizeSheetName("Sheet1", used);
    sheetsOut.push({ name, xml: xlsxSheetXml({ cells: {} }, styleIdToXf) });
  }
  const overrides = sheetsOut.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
  const contentTypes = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + overrides + "</Types>";
  const rootRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + "</Relationships>";
  const sheetEntries = sheetsOut.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
  const workbookXml = `${XML_DECL}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets>${sheetEntries}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`;
  const wbRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + sheetsOut.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
    + `<Relationship Id="rId${sheetsOut.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + "</Relationships>";
  return zipEntries([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: wbRels },
    { name: "xl/styles.xml", data: stylesXml },
    ...sheetsOut.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml })),
  ]);
}

// ── PPTX ────────────────────────────────────────────────────────────────────

const EMU_PER_INCH = 914400;
const SLIDE_CX = 12192000; // 13.333in
const SLIDE_CY = 6858000; // 7.5in

const pptEmu = (inches) => Math.round(Number(inches) * EMU_PER_INCH);

function pptTextShape(el, id) {
  const x = pptEmu(el.x ?? 0.5);
  const y = pptEmu(el.y ?? 0.5);
  const cx = pptEmu(el.w ?? 9);
  const cy = pptEmu(el.h ?? 1);
  const size = Math.round((Number(el.fontSize) || 18) * 100);
  const attrs = [`lang="zh-CN"`, `sz="${size}"`];
  if (el.bold) attrs.push('b="1"');
  const align = el.align ? `<a:pPr algn="${el.align === "center" ? "ctr" : el.align === "right" ? "r" : "l"}"/>` : "";
  const lines = String(el.text ?? "").split(/\r?\n/);
  const paras = lines.map((line) => `<a:p>${align}<a:r><a:rPr ${attrs.join(" ")}/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`).join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}

function pptTable(el, id) {
  const rows = Array.isArray(el.rows) ? el.rows : [];
  const colCount = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 1), 0) || 1;
  const x = pptEmu(el.x ?? 0.5);
  const y = pptEmu(el.y ?? 1.5);
  const cx = pptEmu(el.w ?? 9);
  const cy = pptEmu(el.h ?? 3);
  const colW = Math.floor(cx / colCount);
  const rowH = Math.floor(cy / Math.max(1, rows.length));
  const grid = Array.from({ length: colCount }, () => `<a:gridCol w="${colW}"/>`).join("");
  const trs = rows.map((row, ri) => {
    const cells = Array.isArray(row) ? row.slice() : [row];
    while (cells.length < colCount) cells.push("");
    const tcs = cells.map((cell) => {
      const text = cell === null || cell === undefined ? "" : String(cell);
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1400"/><a:t>${escapeXml(text)}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
    }).join("");
    return `<a:tr h="${rowH}">${tcs}</a:tr>`;
  }).join("");
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
    + `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></p:xfrm>`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function pptShape(el, id) {
  const x = pptEmu(el.x ?? 0.5);
  const y = pptEmu(el.y ?? 0.5);
  const cx = pptEmu(el.w ?? 2);
  const cy = pptEmu(el.h ?? 1);
  const shape = el.shape || "rect";
  const fill = el.fill ? `<a:solidFill><a:srgbClr val="${escapeXml(String(el.fill).replace(/^#/, ""))}"/></a:solidFill>` : "";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="${escapeXml(shape)}"><a:avLst/></a:prstGeom>${fill}</p:spPr></p:sp>`;
}

function pptPic(el, id, rid) {
  const x = pptEmu(el.x ?? 0.5);
  const y = pptEmu(el.y ?? 0.5);
  const cx = pptEmu(el.w ?? 4);
  const cy = pptEmu(el.h ?? 3);
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
    + `<p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
    + `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

/**
 * 读取图片素材：data URL 或本地路径（png/jpeg）。读不到返回 null（调用方报告降级）。
 * 返回 { data: Buffer, ext: "png"|"jpeg", mime }。
 */
export function readImageAsset(src) {
  if (typeof src !== "string" || !src.trim()) return null;
  const s = src.trim();
  const dataUrl = /^data:image\/(png|jpe?g);base64,([\s\S]+)$/i.exec(s);
  if (dataUrl) {
    try {
      const ext = /^png$/i.test(dataUrl[1]) ? "png" : "jpeg";
      return { data: Buffer.from(dataUrl[2], "base64"), ext, mime: ext === "png" ? "image/png" : "image/jpeg" };
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(s)) return null; // 不抓网络：离线生成不隐式发请求
  try {
    if (!fs.existsSync(s)) return null;
    const ext = /\.jpe?g$/i.test(s) ? "jpeg" : (/\.png$/i.test(s) ? "png" : null);
    if (!ext) return null;
    return { data: fs.readFileSync(s), ext, mime: ext === "png" ? "image/png" : "image/jpeg" };
  } catch {
    return null;
  }
}

function pptChartFallback(el) {
  // 图表不写原生 chart part：有系列数据 → 降级成真实表格（保留标题/描述/引用）；否则 → 文本说明。
  const series = Array.isArray(el.series) ? el.series : [];
  const data = Array.isArray(el.data) ? el.data : [];
  const range = typeof el.range === "string" && el.range.trim() ? el.range.trim() : "";
  const metaRows = [];
  if (el.title) metaRows.push(["图表", String(el.title)]);
  if (el.description) metaRows.push(["说明", String(el.description)]);
  if (series.length) {
    const maxLen = series.reduce((m, s) => Math.max(m, Array.isArray(s?.values) ? s.values.length : 0), 0);
    const categories = Array.isArray(el.categories) ? el.categories : [];
    const rows = [...metaRows, ["类别", ...series.map((s, i) => (s?.name ? String(s.name) : `系列${i + 1}`))]];
    for (let i = 0; i < maxLen; i += 1) {
      rows.push([categories[i] !== undefined ? String(categories[i]) : i + 1, ...series.map((s) => (Array.isArray(s?.values) ? (s.values[i] ?? "") : ""))]);
    }
    if (range) rows.push(["数据引用", range]);
    return { kind: "table", rows, x: el.x, y: el.y, w: el.w ?? 6, h: el.h ?? 3.5 };
  }
  if (data.length) {
    const rows = [...metaRows, ["数据"]];
    for (const v of data) rows.push([typeof v === "object" ? JSON.stringify(v) : v]);
    if (range) rows.push(["数据引用", range]);
    return { kind: "table", rows, x: el.x, y: el.y, w: el.w ?? 6, h: el.h ?? 3.5 };
  }
  return { kind: "text", text: chartDescriptionText(el), x: el.x, y: el.y, w: el.w ?? 9, h: el.h ?? 1.5, fontSize: el.fontSize || 14 };
}

function pptThemeXml() {
  const accents = ["156082", "E97132", "196B24", "0F9ED5", "A02B93", "4EA72E"];
  const clr = `<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="0E2841"/></a:dk2><a:lt2><a:srgbClr val="E8E8E8"/></a:lt2>`
    + accents.map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join("")
    + '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>';
  const font = '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>';
  const fill = '<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>';
  const ln = '<a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>';
  const eff = '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>';
  const bg = '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>';
  return `${XML_DECL}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements>${clr}${font}<a:fmtScheme name="Office">${fill}${ln}${eff}${bg}</a:fmtScheme></a:themeElements></a:theme>`;
}

const PPT_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function pptEmptySpTree() {
  return '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';
}

function pptSlideXml(elements, images) {
  const parts = [];
  let id = 2;
  for (const el of elements) {
    if (el.kind === "text") {
      parts.push(pptTextShape(el, id));
    } else if (el.kind === "table") {
      parts.push(pptTable(el, id));
    } else if (el.kind === "shape") {
      parts.push(pptShape(el, id));
    } else if (el.kind === "image") {
      const img = el.__asset;
      if (img) {
        const rid = `rIdImg${images.indexOf(img) + 10}`;
        parts.push(pptPic(el, id, rid));
      } else {
        parts.push(pptTextShape({ ...el, text: `[图片: ${el.path || ""}]`, fontSize: 12 }, id));
      }
    } else if (el.kind === "chart") {
      const fb = pptChartFallback(el);
      parts.push(fb.kind === "table" ? pptTable(fb, id) : pptTextShape(fb, id));
    }
    id += 1;
  }
  return `${XML_DECL}<p:sld ${PPT_NS}><p:cSld>${pptEmptySpTree().replace("</p:spTree>", `${parts.join("")}</p:spTree>`)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

/** 幻灯片描述（modelToDeckSpec 的输出）→ .pptx 字节。文本/表格/形状/图片写原生结构；图表降级为表格或说明文字。 */
export function pptxFromSpec(spec) {
  const slides = Array.isArray(spec?.slides) ? spec.slides : [];
  const slideList = slides.length ? slides : [{ elements: [] }];
  const media = []; // { name, data, ext }
  const perSlide = slideList.map((slide) => {
    const elements = (slide?.elements || []).map((el) => {
      if (el.kind === "image") {
        const asset = readImageAsset(el.path);
        if (asset) {
          const idx = media.length + 1;
          const name = `image${idx}.${asset.ext === "jpeg" ? "jpg" : "png"}`;
          media.push({ name, data: asset.data, ext: asset.ext });
          return { ...el, __asset: media[media.length - 1] };
        }
      }
      return el;
    });
    return elements;
  });

  const contentTypes = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + (media.some((m) => m.ext === "png") ? '<Default Extension="png" ContentType="image/png"/>' : "")
    + (media.some((m) => m.ext === "jpeg") ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : "")
    + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
    + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
    + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
    + slideList.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")
    + "</Types>";

  const rootRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
    + "</Relationships>";

  const presRelParts = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>'];
  slideList.forEach((_, i) => {
    presRelParts.push(`<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`);
  });
  const presRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRelParts.join("")}</Relationships>`;
  const sldIds = slideList.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("");
  const presentationXml = `${XML_DECL}<p:presentation ${PPT_NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="${SLIDE_CX}" cy="${SLIDE_CY}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;

  const masterXml = `${XML_DECL}<p:sldMaster ${PPT_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${pptEmptySpTree()}</p:cSld>`
    + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
    + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
    + '<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4400" b="1"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:defRPr sz="1800"/></p:otherStyle></p:txStyles>'
    + "</p:sldMaster>";
  const masterRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>'
    + "</Relationships>";
  const layoutXml = `${XML_DECL}<p:sldLayout ${PPT_NS} type="blank" preserve="1"><p:cSld name="Blank">${pptEmptySpTree()}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const layoutRels = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>'
    + "</Relationships>";

  const entries = [
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "ppt/presentation.xml", data: presentationXml },
    { name: "ppt/_rels/presentation.xml.rels", data: presRels },
    { name: "ppt/slideMasters/slideMaster1.xml", data: masterXml },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: masterRels },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: layoutXml },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: layoutRels },
    { name: "ppt/theme/theme1.xml", data: pptThemeXml() },
  ];
  perSlide.forEach((elements, i) => {
    const slideImages = elements.filter((el) => el.kind === "image" && el.__asset);
    const relParts = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'];
    slideImages.forEach((el) => {
      const idx = media.indexOf(el.__asset) + 1;
      relParts.push(`<Relationship Id="rIdImg${idx + 9}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${el.__asset.name}"/>`);
    });
    entries.push({ name: `ppt/slides/slide${i + 1}.xml`, data: pptSlideXml(elements, media) });
    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relParts.join("")}</Relationships>`,
    });
  });
  for (const m of media) entries.push({ name: `ppt/media/${m.name}`, data: m.data });
  return zipEntries(entries);
}