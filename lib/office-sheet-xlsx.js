// lib/office-sheet-xlsx.js
//
// 表格模型 ↔ .xlsx（openspec: ai-editable-office-docs 2.1）。
//
// 为什么 exceljs 是注入的：本机 8GB 禁 npm i，但映射逻辑本身与库实现无关——
// 注入一个"假工作簿"就能把「读哪几样、写哪几样」钉死并单测。CI/镜像里有真
// exceljs 时，同一份逻辑跑在真库上。
//
// 只迁我们模型能表达的东西：值 / 公式 / 合并 / 列宽 / 样式 / 图表。
// 样式以“样式表 + 引用”保存（sheet 持有 styles 映射，单元格/图表用 style 引用），
// 图表描述原样挂在 sheet.charts；两者在「改单元格 → 保存 → 再读回」后都必须还在。

/** 列宽换算：exceljs 的 width ≈ 字符数；模型存同一量纲，避免两次转换丢精度。 */
export const DEFAULT_COL_WIDTH = 8.43;

const isPlainObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function cloneJson(v) {
  if (v === undefined) return undefined;
  return typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

function cleanStyle(style) {
  const out = {};
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined || typeof v === "function") continue;
    if (v !== null && typeof v === "object") {
      const child = Array.isArray(v) ? v.map((x) => cloneJson(x)) : cleanStyle(v);
      if (Array.isArray(v) || Object.keys(child).length) out[k] = child;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function stableKey(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableKey).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableKey(v[k])}`).join(",")}}`;
}

/** 工作簿里的样式对象 → 模型里的具名样式引用（同内容复用同一个 id）。 */
function createStyleInterner() {
  const styles = {};
  const keyToId = new Map();
  let seq = 0;
  return {
    styles,
    refFor(style) {
      if (style === undefined || style === null) return undefined;
      if (typeof style === "string") {
        const s = style.trim();
        return s || undefined;
      }
      if (!isPlainObj(style)) return undefined;
      const clean = cleanStyle(style);
      if (!Object.keys(clean).length) return undefined;
      const key = stableKey(clean);
      if (keyToId.has(key)) return keyToId.get(key);
      seq += 1;
      const id = `s${seq}`;
      keyToId.set(key, id);
      styles[id] = clean;
      return id;
    },
  };
}

function normalizeChart(raw, interner) {
  if (!isPlainObj(raw)) return cloneJson(raw);
  const chart = cloneJson(raw);
  if (chart.style !== undefined) {
    const ref = interner.refFor(chart.style);
    if (ref) chart.style = ref;
    else delete chart.style;
  }
  return chart;
}

/**
 * exceljs Workbook → 表格模型。
 * 入参是「已经加载过的 workbook」（调用方负责 exceljs.xlsx.load 或构造假件）。
 */
export function workbookToModel(workbook) {
  const interner = createStyleInterner();
  const sheets = [];
  for (const ws of workbook.worksheets) {
    const cells = {};
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const ref = `${numToCol(colNumber)}${rowNumber}`;
        const entry = cellToEntry(cell, interner);
        if (entry) cells[ref] = entry;
      });
    });
    const widths = {};
    // exceljs 的列宽在 ws.columns[*].width（getColumn 只是另一个入口）。
    // 两条路都试：不假设调用方给的是哪一种。
    const cols = Array.isArray(ws.columns) ? ws.columns : [];
    for (let i = 1; i <= cols.length; i += 1) {
      const w = cols[i - 1]?.width;
      if (typeof w === "number" && w > 0) widths[numToCol(i)] = w;
    }
    if (!Object.keys(widths).length) {
      const columnCount = ws.columnCount || 0;
      for (let i = 1; i <= columnCount; i += 1) {
        const w = safeWidth(ws, i);
        if (typeof w === "number" && w > 0) widths[numToCol(i)] = w;
      }
    }
    const merges = Array.isArray(ws.model?.merges) ? ws.model.merges.slice() : [];
    const sheet = { name: ws.name || `Sheet${sheets.length + 1}`, cells, colWidths: widths, merges };
    const charts = Array.isArray(ws.charts) ? ws.charts.map((c) => normalizeChart(c, interner)) : [];
    if (charts.length) sheet.charts = charts;
    sheets.push(sheet);
  }
  if (!sheets.length) sheets.push({ name: "Sheet1", cells: {}, colWidths: {}, merges: [] });
  const model = { kind: "sheet", sheets };
  if (Object.keys(interner.styles).length) model.styles = interner.styles;
  return model;
}

function safeWidth(ws, i) {
  try {
    const col = ws.getColumn(i);
    return col && typeof col.width === "number" ? col.width : undefined;
  } catch {
    return undefined;
  }
}

function cellToEntry(cell, interner) {
  const v = cell?.value;
  if (v === null || v === undefined) return null;
  let entry = null;
  // 公式：exceljs 用 { formula, result }
  if (typeof v === "object" && !(v instanceof Date) && typeof v.formula === "string") {
    entry = { f: v.formula };
  } else if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") {
    entry = { v };
  } else if (v instanceof Date) {
    entry = { v: v.toISOString() };
  } else if (typeof v === "object" && typeof v.text === "string") {
    // 富文本 / 超链接等：取纯文本，不静默丢内容
    entry = { v: v.text };
  }
  if (!entry) return null;
  const styleRef = interner?.refFor(cell?.style);
  if (styleRef) entry.style = styleRef;
  return entry;
}

/**
 * 表格模型 → 写入给定的 workbook（调用方负责 create/writeBuffer）。
 * 返回统计，供调用方核对"迁了多少"。
 */
export function modelToWorkbook(model, workbook) {
  if (model?.kind !== "sheet") throw new Error("modelToWorkbook 需要 sheet 模型");
  // 清掉已有 sheet，避免重名/残留
  while (workbook.worksheets.length) workbook.removeWorksheet(workbook.worksheets[0].id);
  let written = 0;
  let chartsWritten = 0;
  for (const s of model.sheets) {
    const sheetName = s.name || "Sheet";
    const ws = workbook.addWorksheet(sheetName);
    for (const [ref, entry] of Object.entries(s.cells || {})) {
      const m = /^([A-Z]+)(\d+)$/.exec(ref);
      if (!m) continue;
      const addr = `${m[1]}${m[2]}`;
      const target = ws.getCell(addr);
      if (entry.f !== undefined) {
        target.value = { formula: entry.f };
      } else if (entry.v !== undefined) {
        target.value = entry.v;
      } else {
        continue;
      }
      if (entry.style !== undefined && entry.style !== null) {
        const styleDef = isPlainObj(model.styles) && Object.prototype.hasOwnProperty.call(model.styles, entry.style)
          ? model.styles[entry.style]
          : undefined;
        if (!isPlainObj(styleDef)) {
          // 断链样式绝不静默丢掉：直接报错，不产出缺样式的文档
          throw Object.assign(new Error(`工作表 "${sheetName}" 单元格 ${addr} 引用了不存在的样式 "${entry.style}"`), { code: "BAD_MODEL" });
        }
        target.style = cloneJson(styleDef);
      }
      written += 1;
    }
    for (const [col, width] of Object.entries(s.colWidths || {})) {
      ws.getColumn(colToNum(col)).width = width;
    }
    for (const range of s.merges || []) {
      try { ws.mergeCells(range); } catch { /* 重叠/非法的合并跳过，不让一个坏范围炸掉整份 */ }
    }
    const chartsOut = [];
    for (const chart of s.charts || []) {
      const out = cloneJson(chart);
      if (typeof chart.style === "string") {
        const styleDef = isPlainObj(model.styles) && Object.prototype.hasOwnProperty.call(model.styles, chart.style)
          ? model.styles[chart.style]
          : undefined;
        if (!isPlainObj(styleDef)) {
          throw Object.assign(new Error(`工作表 "${sheetName}" 图表引用了不存在的样式 "${chart.style}"`), { code: "BAD_MODEL" });
        }
        out.style = cloneJson(styleDef);
      }
      chartsOut.push(out);
    }
    if (chartsOut.length) {
      if (typeof ws.setCharts === "function") ws.setCharts(cloneJson(chartsOut));
      else ws.charts = chartsOut;
      chartsWritten += chartsOut.length;
    }
  }
  const stat = { sheets: model.sheets.length, cells: written };
  if (chartsWritten) stat.charts = chartsWritten;
  return stat;
}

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