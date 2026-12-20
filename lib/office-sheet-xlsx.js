// lib/office-sheet-xlsx.js
//
// 表格模型 ↔ .xlsx（openspec: ai-editable-office-docs 2.1）。
//
// 为什么 exceljs 是注入的：本机 8GB 禁 npm i，但映射逻辑本身与库实现无关——
// 注入一个"假工作簿"就能把「读哪几样、写哪几样」钉死并单测。CI/镜像里有真
// exceljs 时，同一份逻辑跑在真库上。
//
// 只迁我们模型能表达的东西：值 / 公式 / 合并 / 列宽。样式（字体、颜色、边框）
// 首版不迁——宁可承认不保真，也不假装迁了。

/** 列宽换算：exceljs 的 width ≈ 字符数；模型存同一量纲，避免两次转换丢精度。 */
export const DEFAULT_COL_WIDTH = 8.43;

/**
 * exceljs Workbook → 表格模型。
 * 入参是「已经加载过的 workbook」（调用方负责 exceljs.xlsx.load 或构造假件）。
 */
export function workbookToModel(workbook) {
  const sheets = [];
  for (const ws of workbook.worksheets) {
    const cells = {};
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const ref = `${numToCol(colNumber)}${rowNumber}`;
        const entry = cellToEntry(cell);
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
    sheets.push({ name: ws.name || `Sheet${sheets.length + 1}`, cells, colWidths: widths, merges });
  }
  if (!sheets.length) sheets.push({ name: "Sheet1", cells: {}, colWidths: {}, merges: [] });
  return { kind: "sheet", sheets };
}

function safeWidth(ws, i) {
  try {
    const col = ws.getColumn(i);
    return col && typeof col.width === "number" ? col.width : undefined;
  } catch {
    return undefined;
  }
}

function cellToEntry(cell) {
  const v = cell.value;
  if (v === null || v === undefined) return null;
  // 公式：exceljs 用 { formula, result }
  if (typeof v === "object" && !(v instanceof Date) && typeof v.formula === "string") {
    return { f: v.formula };
  }
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return { v };
  if (v instanceof Date) return { v: v.toISOString() };
  // 富文本 / 超链接等：取纯文本，不静默丢内容
  if (typeof v === "object" && typeof v.text === "string") return { v: v.text };
  return null;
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
  for (const s of model.sheets) {
    const ws = workbook.addWorksheet(s.name || "Sheet");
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
      written += 1;
    }
    for (const [col, width] of Object.entries(s.colWidths || {})) {
      ws.getColumn(colToNum(col)).width = width;
    }
    for (const range of s.merges || []) {
      try { ws.mergeCells(range); } catch { /* 重叠/非法的合并跳过，不让一个坏范围炸掉整份 */ }
    }
  }
  return { sheets: model.sheets.length, cells: written };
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