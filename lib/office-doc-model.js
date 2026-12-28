// lib/office-doc-model.js
//
// 三种 Office 文档的统一结构化模型（openspec: ai-editable-office-docs D1）。
//
// 为什么模型是唯一真源：AI 要精确改内容，二进制改不动；且预览与导出若各自
// 维护一份，迟早"看到的"和"导出的"不一致。所以这里只有模型 + 一族受控操作，
// 预览与导出都从模型派生。
//
// 设计纪律：操作是**不可变**的（返回新模型，不改入参），便于「AI 提案 → 人审 →
// 才提交」——审批被拒时原模型一个字节都不动。

export const DOC_KINDS = Object.freeze(["sheet", "doc", "deck"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = (v) => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/** 建一个空模型。 */
export function emptyModel(kind) {
  if (!DOC_KINDS.includes(kind)) throw Object.assign(new Error(`unknown doc kind: ${kind}`), { code: "BAD_KIND" });
  if (kind === "sheet") return { kind, sheets: [{ name: "Sheet1", cells: {} }] };
  if (kind === "doc") return { kind, blocks: [] };
  return { kind, slides: [] }; // deck
}

// ── sheet helpers ──────────────────────────────────────────────────────────
const CELL_RE = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
export const isValidCellRef = (ref) => typeof ref === "string" && CELL_RE.test(ref);

function sheetOf(model, index = 0) {
  const s = model.sheets?.[index];
  if (!s) throw Object.assign(new Error(`sheet ${index} not found`), { code: "NO_SHEET" });
  return s;
}

// ── 操作应用器 ─────────────────────────────────────────────────────────────
// 每个 op 返回新 model（不可变）。未知 op ⇒ 抛错，绝不静默跳过。
export const OPERATIONS = Object.freeze({

  /** sheet: 设一个单元格的值或公式；默认保留该格原有样式（原地修改不丢格式）。 */
  set_cell(model, op) {
    if (model.kind !== "sheet") throw opError("set_cell 只适用于 sheet");
    const { cell, value, formula, style, sheet = 0 } = op;
    if (!isValidCellRef(cell)) throw opError(`非法单元格引用: ${cell}`);
    if (value === undefined && formula === undefined) throw opError("set_cell 需要 value 或 formula");
    const next = clone(model);
    const s = sheetOf(next, sheet);
    const prev = s.cells[cell];
    const entry = formula !== undefined ? { f: String(formula) } : { v: value };
    const nextStyle = style !== undefined ? style : prev?.style;
    if (nextStyle !== undefined && nextStyle !== null) entry.style = nextStyle;
    s.cells[cell] = entry;
    return next;
  },

  /** sheet: 一个区域的公式（右下角填充语义由调用方决定，这里只设一个锚点公式）。 */
  set_range_formula(model, op) {
    if (model.kind !== "sheet") throw opError("set_range_formula 只适用于 sheet");
    const { range, formula, sheet = 0 } = op;
    if (typeof range !== "string" || !/^[A-Z]{1,3}[1-9][0-9]{0,6}(:[A-Z]{1,3}[1-9][0-9]{0,6})?$/.test(range)) {
      throw opError(`非法区域: ${range}`);
    }
    if (!formula) throw opError("set_range_formula 需要 formula");
    const next = clone(model);
    const s = sheetOf(next, sheet);
    const [a, b = a] = range.split(":");
    for (const cell of expandRange(a, b)) {
      const prev = s.cells[cell];
      const entry = { f: String(formula) };
      if (prev?.style !== undefined && prev.style !== null) entry.style = prev.style;
      s.cells[cell] = entry;
    }
    return next;
  },

  /** doc: 把某段落的文字整体替换（段落按 blocks 下标）。表格/图表块不是文本块，明确拒绝。 */
  replace_text(model, op) {
    if (model.kind !== "doc") throw opError("replace_text 只适用于 doc");
    const { block, text } = op;
    if (!Number.isInteger(block) || block < 0) throw opError(`非法块下标: ${block}`);
    if (typeof text !== "string") throw opError("replace_text 需要 text 字符串");
    const next = clone(model);
    const b = next.blocks?.[block];
    if (!b) throw opError(`块 ${block} 不存在`);
    if (b.type === "table" || b.type === "chart") throw opError(`块 ${block} 是 ${b.type} 块，不能用 replace_text`);
    b.text = text;
    return next;
  },

  /** doc: 在指定位置插入一个段落块。 */
  insert_block(model, op) {
    if (model.kind !== "doc") throw opError("insert_block 只适用于 doc");
    const { at, text = "", style = null } = op;
    if (!Number.isInteger(at) || at < 0) throw opError(`非法插入位置: ${at}`);
    const next = clone(model);
    if (at > next.blocks.length) throw opError(`插入位置越过末尾: ${at}`);
    next.blocks.splice(at, 0, { text: String(text), style });
    return next;
  },

  /** deck: 加一页；可选带初始元素。 */
  add_slide(model, op) {
    if (model.kind !== "deck") throw opError("add_slide 只适用于 deck");
    const next = clone(model);
    const { at, elements = [] } = op;
    const slide = { elements: clone(elements) };
    if (at === undefined) next.slides.push(slide);
    else {
      if (!Number.isInteger(at) || at < 0 || at > next.slides.length) throw opError(`非法插入位置: ${at}`);
      next.slides.splice(at, 0, slide);
    }
    return next;
  },

  /** deck: 往某页加一个元素（text/image/shape）。 */
  add_slide_element(model, op) {
    if (model.kind !== "deck") throw opError("add_slide_element 只适用于 deck");
    const { slide, element } = op;
    if (!Number.isInteger(slide) || slide < 0) throw opError(`非法页下标: ${slide}`);
    if (!isObj(element) || !element.type) throw opError("element 需要 type");
    const next = clone(model);
    const p = next.slides?.[slide];
    if (!p) throw opError(`页 ${slide} 不存在`);
    p.elements.push(clone(element));
    return next;
  },

  /** deck: 改某个文本元素的文字；元素上的样式/坐标/图表等属性原样保留。 */
  set_slide_text(model, op) {
    if (model.kind !== "deck") throw opError("set_slide_text 只适用于 deck");
    const { slide, element, text } = op;
    if (!Number.isInteger(slide) || slide < 0) throw opError(`非法页下标: ${slide}`);
    if (!Number.isInteger(element) || element < 0) throw opError(`非法元素下标: ${element}`);
    if (typeof text !== "string") throw opError("set_slide_text 需要 text 字符串");
    const next = clone(model);
    const p = next.slides?.[slide];
    if (!p) throw opError(`页 ${slide} 不存在`);
    const el = p.elements?.[element];
    if (!el) throw opError(`元素 ${element} 不存在`);
    if (el.type !== "text") throw opError(`元素 ${element} 不是文本元素`);
    el.text = text;
    return next;
  },
});

function opError(msg) {
  return Object.assign(new Error(msg), { code: "BAD_OPERATION" });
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
/** 展开 A1:B3 → 单元格列表。上限保护：超过 10000 直接拒（别让一个操作炸内存）。 */
export function expandRange(a, b) {
  const m = (r) => { const x = /^([A-Z]+)(\d+)$/.exec(r); if (!x) throw opError(`非法单元格: ${r}`); return [colToNum(x[1]), Number(x[2])]; };
  const [c1, r1] = m(a), [c2, r2] = m(b);
  const [lo1, hi1] = c1 <= c2 ? [c1, c2] : [c2, c1];
  const [lo2, hi2] = r1 <= r2 ? [r1, r2] : [r2, r1];
  const count = (hi1 - lo1 + 1) * (hi2 - lo2 + 1);
  if (count > 10000) throw opError(`区域过大: ${count} 个单元格`);
  const out = [];
  for (let r = lo2; r <= hi2; r += 1) for (let c = lo1; c <= hi1; c += 1) out.push(`${numToCol(c)}${r}`);
  return out;
}

/**
 * 应用一批操作。全成功才算：任何一步失败整体报错，原模型不动。
 * 返回 { model, summary }，summary 逐条列出做了什么（供审批卡展示）。
 */
export function applyOperations(model, ops) {
  if (!Array.isArray(ops) || !ops.length) throw opError("operations 不能为空");
  let next = model;
  const summary = [];
  ops.forEach((op, i) => {
    const fn = OPERATIONS[op?.op];
    if (!fn) throw opError(`未知操作: ${op?.op}`);
    try {
      next = fn(next, op);
    } catch (e) {
      throw Object.assign(new Error(`第 ${i + 1} 步失败: ${e.message}`), { code: e.code || "BAD_OPERATION" });
    }
    summary.push(describeOp(op));
  });
  return { model: next, summary };
}

export function describeOp(op) {
  switch (op.op) {
    case "set_cell": return `${op.cell} = ${op.formula !== undefined ? "=" + op.formula : JSON.stringify(op.value)}`;
    case "set_range_formula": return `${op.range} = ${op.formula}`;
    case "replace_text": return `第 ${op.block + 1} 段替换为「${String(op.text).slice(0, 40)}」`;
    case "insert_block": return `在第 ${op.at + 1} 处插入段落「${String(op.text ?? "").slice(0, 40)}」`;
    case "add_slide": return op.at === undefined ? "追加一页" : `在第 ${op.at + 1} 处插入一页`;
    case "add_slide_element": return `第 ${op.slide + 1} 页加 ${op.element?.type ?? "元素"}`;
    case "set_slide_text": return `第 ${op.slide + 1} 页第 ${op.element + 1} 个文本改为「${String(op.text ?? "").slice(0, 40)}」`;
    default: return op.op;
  }
}

// ── 结构校验（原地修改后仍守住样式/图表/公式引用）──────────────────────────
// 校验在落盘前执行：任何断链都带精确位置（如 sheets[0].cells.B2.style）报出来，
// 而不是把坏模型写进去等打开时才发现。

const MAX_COL = 16384; // XFD
const MAX_ROW = 1048576;
const DOC_BUILTIN_STYLES = new Set([
  "heading-1", "heading-2", "heading-3", "heading-4", "heading-5", "heading-6",
  "list-item", "normal",
]);

function colLettersToNum(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** A1 引用（允许 $ 锚定），越界（XFD/1048576 之外）返回 null。 */
function parseA1(token) {
  if (typeof token !== "string") return null;
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(token.trim());
  if (!m) return null;
  const col = colLettersToNum(m[1]);
  const row = Number(m[2]);
  if (col < 1 || col > MAX_COL || row < 1 || row > MAX_ROW) return null;
  return { col, row, ref: `${m[1].toUpperCase()}${row}` };
}

/** 解析 "Sheet!A1:B2" / "'My Sheet'!$A$1:$B$2" / "A1:B2"。 */
function parseRangeReference(raw, defaultSheet = null) {
  if (typeof raw !== "string") return { ok: false, reason: "引用必须是字符串" };
  const s = raw.trim();
  if (!s) return { ok: false, reason: "引用不能为空" };
  let explicitSheet = null;
  let body = s;
  const quoted = /^'((?:[^']|'')+)'!\s*([\s\S]+)$/.exec(s);
  if (quoted) {
    explicitSheet = quoted[1].replace(/''/g, "'");
    body = quoted[2];
  } else {
    const bareSheet = /^([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_.\u0080-\uFFFF]*)!\s*([\s\S]+)$/.exec(s);
    if (bareSheet) {
      explicitSheet = bareSheet[1];
      body = bareSheet[2];
    } else if (s.includes("!")) {
      return { ok: false, reason: `非法工作表引用 "${s}"` };
    }
  }
  const parts = body.split(":");
  if (parts.length > 2) return { ok: false, reason: `非法区域引用 "${s}"` };
  const start = parseA1(parts[0]);
  if (!start) return { ok: false, reason: `非法单元格引用 "${s}"` };
  const end = parts.length === 2 ? parseA1(parts[1]) : start;
  if (!end) return { ok: false, reason: `非法单元格引用 "${s}"` };
  return { ok: true, sheet: explicitSheet ?? defaultSheet, explicitSheet, start, end };
}

/** 公式里的单元格/工作表引用校验（不要求被引用的空单元格已存在，但表必须存在）。 */
function validateFormulaRefs(formula, { sheetNames, location, cellLabel, errors }) {
  if (typeof formula !== "string" || !formula.trim()) {
    errors.push({ code: "BROKEN_REF", location, message: `${cellLabel} 的公式必须是非空字符串` });
    return;
  }
  // 字符串字面量里的 ! 不是引用：等长替换成空格再扫。
  const stripped = formula.replace(/"(?:[^"]|"")*"/g, (m) => " ".repeat(m.length));
  const covered = [];
  const sheetRefRe = /(?:'((?:[^']|'')+)'|([A-Za-z_\u0080-\uFFFF][A-Za-z0-9_.\u0080-\uFFFF]*))!\s*(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)/g;
  for (let m = sheetRefRe.exec(stripped); m; m = sheetRefRe.exec(stripped)) {
    covered.push([m.index, m.index + m[0].length]);
    const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
    const tokens = m[3].split(":");
    if (tokens.some((t) => !parseA1(t))) {
      errors.push({ code: "BROKEN_REF", location, message: `${cellLabel} 的公式包含非法引用 "${m[0]}"` });
    } else if (!sheetNames.has(sheet)) {
      errors.push({ code: "BROKEN_REF", location, message: `${cellLabel} 的公式引用了不存在的工作表 "${sheet}"` });
    }
  }
  const bareRefRe = /(?<![A-Za-z0-9_$.])(\$?[A-Za-z]{1,3}\$?\d+)(?![\dA-Za-z_(])/g;
  for (let m = bareRefRe.exec(stripped); m; m = bareRefRe.exec(stripped)) {
    if (covered.some(([start, end]) => m.index >= start && m.index < end)) continue;
    if (!parseA1(m[1])) {
      errors.push({ code: "BROKEN_REF", location, message: `${cellLabel} 的公式包含非法单元格引用 "${m[1]}"` });
    }
  }
}

function validateStyleRef(ref, model, location, errors, { label, allowDocBuiltins = false } = {}) {
  if (ref === undefined || ref === null) return;
  if (typeof ref !== "string" || !ref.trim()) {
    errors.push({ code: "BROKEN_STYLE_REF", location, message: `${label} 的样式引用必须是非空字符串` });
    return;
  }
  if (allowDocBuiltins && DOC_BUILTIN_STYLES.has(ref)) return;
  const styles = model.styles;
  if (!isObj(styles) || !Object.prototype.hasOwnProperty.call(styles, ref)) {
    errors.push({ code: "BROKEN_STYLE_REF", location, message: `${label} 引用了不存在的样式 "${ref}"` });
    return;
  }
  if (!isObj(styles[ref])) {
    errors.push({ code: "BROKEN_STYLE_REF", location, message: `${label} 引用的样式 "${ref}" 定义必须是对象` });
  }
}

function validateChartRange(raw, { location, fieldLabel, ownerSheet, sheetNames, isDeck, errors }) {
  if (typeof raw !== "string") {
    errors.push({ code: "BROKEN_REF", location, message: `${fieldLabel} 必须是字符串` });
    return;
  }
  const parsed = parseRangeReference(raw, ownerSheet);
  if (!parsed.ok) {
    errors.push({ code: "BROKEN_REF", location, message: `${fieldLabel} 非法: ${parsed.reason}` });
    return;
  }
  if (!isDeck && (!parsed.sheet || !sheetNames.has(parsed.sheet))) {
    errors.push({ code: "BROKEN_REF", location, message: `${fieldLabel} 指向不存在的工作表 "${parsed.sheet ?? ""}"` });
  }
}

function validateChartDescriptor(chart, { location, ownerSheet, sheetNames, model, isDeck, errors }) {
  if (!isObj(chart)) {
    errors.push({ code: "BROKEN_REF", location, message: "图表描述必须是对象" });
    return;
  }
  const chartType = isDeck ? chart.chartType : (chart.type ?? chart.chartType);
  if (typeof chartType !== "string" || !chartType.trim()) {
    errors.push({ code: "BROKEN_REF", location: `${location}.${isDeck ? "chartType" : "type"}`, message: "图表缺少类型" });
  }
  validateStyleRef(chart.style, model, `${location}.style`, errors, { label: "图表" });

  let hasData = false;
  for (const [field, raw] of [["range", chart.range], ["dataRange", chart.dataRange]]) {
    if (raw === undefined) continue;
    hasData = true;
    validateChartRange(raw, {
      location: `${location}.${field}`, fieldLabel: `图表 ${field}`, ownerSheet, sheetNames, isDeck, errors,
    });
  }
  if (chart.series !== undefined) {
    if (!Array.isArray(chart.series)) {
      errors.push({ code: "BROKEN_REF", location: `${location}.series`, message: "图表 series 必须是数组" });
    } else {
      if (chart.series.length) hasData = true;
      chart.series.forEach((series, i) => {
        const sloc = `${location}.series[${i}]`;
        if (!isObj(series)) {
          errors.push({ code: "BROKEN_REF", location: sloc, message: "图表系列必须是对象" });
          return;
        }
        for (const [field, raw] of [
          ["range", series.range], ["dataRange", series.dataRange],
          ["valuesRange", series.valuesRange], ["categoriesRange", series.categoriesRange], ["nameRange", series.nameRange],
        ]) {
          if (raw === undefined) continue;
          validateChartRange(raw, {
            location: `${sloc}.${field}`, fieldLabel: `图表系列 ${field}`, ownerSheet, sheetNames, isDeck, errors,
          });
        }
      });
    }
  }
  if (chart.data !== undefined || chart.categories !== undefined || chart.values !== undefined) hasData = true;
  if (!hasData) {
    errors.push({ code: "BROKEN_REF", location: `${location}.range`, message: "图表缺少数据引用（range/dataRange/series）" });
  }
  if (chart.anchor !== undefined) {
    if (typeof chart.anchor !== "string" || !parseA1(chart.anchor)) {
      errors.push({ code: "BROKEN_REF", location: `${location}.anchor`, message: `图表锚点非法 "${String(chart.anchor)}"` });
    }
  }
}

function validateSheetModel(model, errors) {
  if (!Array.isArray(model.sheets) || !model.sheets.length) {
    errors.push({ code: "BAD_MODEL", location: "sheets", message: "sheet 模型缺少 sheets（至少一张表）" });
    return;
  }
  const sheetNames = new Set();
  model.sheets.forEach((sheet, si) => {
    const sloc = `sheets[${si}]`;
    if (!isObj(sheet)) {
      errors.push({ code: "BAD_MODEL", location: sloc, message: `工作表 ${si} 必须是对象` });
      return;
    }
    if (typeof sheet.name !== "string" || !sheet.name.trim()) {
      errors.push({ code: "BAD_MODEL", location: `${sloc}.name`, message: `工作表 ${si} 缺少 name` });
    } else if (sheetNames.has(sheet.name)) {
      errors.push({ code: "BAD_MODEL", location: `${sloc}.name`, message: `工作表名重复 "${sheet.name}"` });
    } else {
      sheetNames.add(sheet.name);
    }
  });
  model.sheets.forEach((sheet, si) => {
    if (!isObj(sheet)) return;
    const sloc = `sheets[${si}]`;
    const name = typeof sheet.name === "string" && sheet.name.trim() ? sheet.name : `Sheet${si + 1}`;
    if (!isObj(sheet.cells)) {
      errors.push({ code: "BAD_MODEL", location: `${sloc}.cells`, message: `工作表 "${name}" 缺少 cells 对象` });
    } else {
      for (const [ref, entry] of Object.entries(sheet.cells)) {
        const cellLoc = `${sloc}.cells.${ref}`;
        const cellLabel = `工作表 "${name}" 单元格 ${ref}`;
        if (!parseA1(ref) || ref.includes("$")) {
          errors.push({ code: "BAD_MODEL", location: cellLoc, message: `非法单元格引用 "${ref}"` });
          continue;
        }
        if (!isObj(entry)) {
          errors.push({ code: "BAD_MODEL", location: cellLoc, message: `${cellLabel} 的条目必须是对象` });
          continue;
        }
        if (entry.f !== undefined) {
          if (entry.v !== undefined) {
            errors.push({ code: "BAD_MODEL", location: `${cellLoc}.f`, message: `${cellLabel} 不能同时有 v 与 f` });
          }
          validateFormulaRefs(entry.f, { sheetNames, location: `${cellLoc}.f`, cellLabel, errors });
        } else if (entry.v === undefined) {
          errors.push({ code: "BAD_MODEL", location: cellLoc, message: `${cellLabel} 缺少 v 或 f` });
        }
        validateStyleRef(entry.style, model, `${cellLoc}.style`, errors, { label: cellLabel });
      }
    }
    if (sheet.colWidths !== undefined) {
      if (!isObj(sheet.colWidths)) {
        errors.push({ code: "BAD_MODEL", location: `${sloc}.colWidths`, message: "colWidths 必须是对象" });
      } else {
        for (const [col, width] of Object.entries(sheet.colWidths)) {
          const colLoc = `${sloc}.colWidths.${col}`;
          if (!/^[A-Z]{1,3}$/.test(col) || colLettersToNum(col) > MAX_COL) {
            errors.push({ code: "BAD_MODEL", location: colLoc, message: `非法列名 "${col}"` });
          } else if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) {
            errors.push({ code: "BAD_MODEL", location: colLoc, message: `列宽必须为正数（实际 ${String(width)}）` });
          }
        }
      }
    }
    if (sheet.merges !== undefined) {
      if (!Array.isArray(sheet.merges)) {
        errors.push({ code: "BAD_MODEL", location: `${sloc}.merges`, message: "merges 必须是数组" });
      } else {
        const boxes = [];
        sheet.merges.forEach((range, mi) => {
          const loc = `${sloc}.merges[${mi}]`;
          const parsed = typeof range === "string" && range.includes(":") ? parseRangeReference(range, name) : { ok: false, reason: "合并范围必须是 A1:B2" };
          if (!parsed.ok) {
            errors.push({ code: "BROKEN_REF", location: loc, message: `合并范围非法: ${parsed.reason}` });
            return;
          }
          const box = {
            c1: Math.min(parsed.start.col, parsed.end.col), c2: Math.max(parsed.start.col, parsed.end.col),
            r1: Math.min(parsed.start.row, parsed.end.row), r2: Math.max(parsed.start.row, parsed.end.row),
          };
          if (boxes.some((b) => box.c1 <= b.c2 && box.c2 >= b.c1 && box.r1 <= b.r2 && box.r2 >= b.r1)) {
            errors.push({ code: "BROKEN_REF", location: loc, message: `合并区域 "${range}" 与已有合并重叠` });
          }
          boxes.push(box);
        });
      }
    }
    if (sheet.charts !== undefined) {
      if (!Array.isArray(sheet.charts)) {
        errors.push({ code: "BAD_MODEL", location: `${sloc}.charts`, message: "charts 必须是数组" });
      } else {
        for (const [ci, chart] of sheet.charts.entries()) {
          validateChartDescriptor(chart, {
            location: `${sloc}.charts[${ci}]`, ownerSheet: name, sheetNames, model, isDeck: false, errors,
          });
        }
      }
    }
  });
}

function validateDocTableBlock(block, loc, i, errors) {
  if (!Array.isArray(block.rows) || block.rows.length === 0) {
    errors.push({ code: "BAD_MODEL", location: `${loc}.rows`, message: `第 ${i + 1} 段 table 需要非空 rows 二维数组` });
    return;
  }
  block.rows.forEach((row, ri) => {
    if (!Array.isArray(row)) {
      errors.push({ code: "BAD_MODEL", location: `${loc}.rows[${ri}]`, message: `第 ${i + 1} 段表格第 ${ri + 1} 行必须是数组` });
      return;
    }
    row.forEach((cell, ci) => {
      const t = typeof cell;
      if (cell !== null && t !== "string" && t !== "number" && t !== "boolean") {
        errors.push({ code: "BAD_MODEL", location: `${loc}.rows[${ri}][${ci}]`, message: `第 ${i + 1} 段表格单元格 (${ri + 1},${ci + 1}) 必须是字符串/数字/布尔/null` });
      }
    });
  });
  if (block.header !== undefined && typeof block.header !== "boolean") {
    errors.push({ code: "BAD_MODEL", location: `${loc}.header`, message: `第 ${i + 1} 段表格 header 必须是布尔` });
  }
}

function validateDocChartBlock(block, loc, i, errors) {
  const chartType = block.chartType ?? block.chart_type;
  if (chartType !== undefined && (typeof chartType !== "string" || !chartType.trim())) {
    errors.push({ code: "BAD_MODEL", location: `${loc}.chartType`, message: `第 ${i + 1} 段图表 chartType 必须是非空字符串` });
  }
  if (block.title !== undefined && typeof block.title !== "string") {
    errors.push({ code: "BAD_MODEL", location: `${loc}.title`, message: `第 ${i + 1} 段图表 title 必须是字符串` });
  }
  if (block.description !== undefined && typeof block.description !== "string") {
    errors.push({ code: "BAD_MODEL", location: `${loc}.description`, message: `第 ${i + 1} 段图表 description 必须是字符串` });
  }
  if (block.series !== undefined) {
    if (!Array.isArray(block.series)) {
      errors.push({ code: "BAD_MODEL", location: `${loc}.series`, message: `第 ${i + 1} 段图表 series 必须是数组` });
    } else {
      block.series.forEach((series, si) => {
        if (!isObj(series)) {
          errors.push({ code: "BAD_MODEL", location: `${loc}.series[${si}]`, message: `第 ${i + 1} 段图表 series[${si}] 必须是对象` });
          return;
        }
        if (series.values !== undefined && !Array.isArray(series.values)) {
          errors.push({ code: "BAD_MODEL", location: `${loc}.series[${si}].values`, message: `第 ${i + 1} 段图表 series[${si}].values 必须是数组` });
        }
      });
    }
  }
  if (block.categories !== undefined && !Array.isArray(block.categories)) {
    errors.push({ code: "BAD_MODEL", location: `${loc}.categories`, message: `第 ${i + 1} 段图表 categories 必须是数组` });
  }
  if (block.data !== undefined && !Array.isArray(block.data) && !isObj(block.data)) {
    errors.push({ code: "BAD_MODEL", location: `${loc}.data`, message: `第 ${i + 1} 段图表 data 必须是数组或对象` });
  }
  const hasBody = block.title !== undefined || block.description !== undefined
    || block.series !== undefined || block.data !== undefined || block.range !== undefined;
  if (!hasBody) {
    errors.push({ code: "BAD_MODEL", location: `${loc}.title`, message: `第 ${i + 1} 段图表描述缺少内容（title/description/series/data 至少一项）` });
  }
}

function validateDocModel(model, errors) {
  if (!Array.isArray(model.blocks)) {
    errors.push({ code: "BAD_MODEL", location: "blocks", message: "doc 模型缺少 blocks" });
    return;
  }
  model.blocks.forEach((block, i) => {
    const loc = `blocks[${i}]`;
    if (!isObj(block)) {
      errors.push({ code: "BAD_MODEL", location: loc, message: `第 ${i + 1} 段必须是对象` });
      return;
    }
    validateStyleRef(block.style, model, `${loc}.style`, errors, { label: `第 ${i + 1} 段`, allowDocBuiltins: true });
    if (block.type === "table") {
      validateDocTableBlock(block, loc, i, errors);
      return;
    }
    if (block.type === "chart") {
      validateDocChartBlock(block, loc, i, errors);
      return;
    }
    if (block.text !== undefined && typeof block.text !== "string") {
      errors.push({ code: "BAD_MODEL", location: `${loc}.text`, message: `第 ${i + 1} 段 text 必须是字符串` });
    }
  });
}

/** 图表描述的人可读文字（docx/降级/预览共用；不含 HTML，仅纯文本）。 */
export function chartDescriptionText(chart) {
  if (!isObj(chart)) return "图表";
  const title = chart.title ? String(chart.title) : "";
  const type = chart.chartType || chart.chart_type || "chart";
  const head = `[图表${title ? `：${title}` : ""}（${type}）]`;
  const parts = [head];
  if (chart.description) parts.push(String(chart.description));
  if (typeof chart.range === "string" && chart.range.trim()) parts.push(`数据引用: ${chart.range.trim()}`);
  if (Array.isArray(chart.categories) && chart.categories.length) {
    parts.push(`类别: ${chart.categories.map((c) => String(c)).join(", ")}`);
  }
  const series = Array.isArray(chart.series) ? chart.series : [];
  for (const s of series) {
    if (!isObj(s)) continue;
    const vals = Array.isArray(s.values) ? s.values : (Array.isArray(s.data) ? s.data : []);
    const name = s.name ? `${s.name}: ` : "";
    parts.push(`${name}${vals.map((v) => String(v)).join(", ")}`);
  }
  if (!series.length && chart.data !== undefined) {
    if (Array.isArray(chart.data)) parts.push(`数据: ${chart.data.map((v) => (isObj(v) ? JSON.stringify(v) : String(v))).join(", ")}`);
    else parts.push(`数据: ${JSON.stringify(chart.data)}`);
  }
  return parts.join(" ");
}

function validateDeckModel(model, errors) {
  if (!Array.isArray(model.slides)) {
    errors.push({ code: "BAD_MODEL", location: "slides", message: "deck 模型缺少 slides" });
    return;
  }
  const noSheets = new Set();
  model.slides.forEach((slide, si) => {
    const sloc = `slides[${si}]`;
    if (!isObj(slide)) {
      errors.push({ code: "BAD_MODEL", location: sloc, message: `第 ${si + 1} 页必须是对象` });
      return;
    }
    if (!Array.isArray(slide.elements)) {
      errors.push({ code: "BAD_MODEL", location: `${sloc}.elements`, message: `第 ${si + 1} 页缺少 elements 数组` });
      return;
    }
    slide.elements.forEach((el, ei) => {
      const eloc = `${sloc}.elements[${ei}]`;
      if (!isObj(el) || typeof el.type !== "string" || !el.type.trim()) {
        errors.push({ code: "BAD_MODEL", location: `${eloc}.type`, message: `第 ${si + 1} 页元素 ${ei + 1} 缺少 type` });
        return;
      }
      validateStyleRef(el.style, model, `${eloc}.style`, errors, { label: `第 ${si + 1} 页元素 ${ei + 1}` });
      if (el.type === "chart") {
        validateChartDescriptor(el, {
          location: eloc, ownerSheet: null, sheetNames: noSheets, model, isDeck: true, errors,
        });
      }
      if (el.type === "table") {
        if (!Array.isArray(el.rows) || el.rows.length === 0) {
          errors.push({ code: "BAD_MODEL", location: `${eloc}.rows`, message: `第 ${si + 1} 页元素 ${ei + 1} 的 table 需要非空 rows` });
        } else {
          el.rows.forEach((row, ri) => {
            if (!Array.isArray(row)) {
              errors.push({ code: "BAD_MODEL", location: `${eloc}.rows[${ri}]`, message: `第 ${si + 1} 页表格第 ${ri + 1} 行必须是数组` });
              return;
            }
            row.forEach((cell, ci) => {
              const t = typeof cell;
              if (cell !== null && t !== "string" && t !== "number" && t !== "boolean") {
                errors.push({ code: "BAD_MODEL", location: `${eloc}.rows[${ri}][${ci}]`, message: `第 ${si + 1} 页表格单元格 (${ri + 1},${ci + 1}) 必须是字符串/数字/布尔/null` });
              }
            });
          });
        }
      }
    });
  });
}

/** 收集全部结构错误（不抛错，供诊断/测试）。 */
export function collectModelErrors(model) {
  const errors = [];
  if (!isObj(model)) {
    errors.push({ code: "BAD_MODEL", location: "model", message: "model 必须是对象" });
    return errors;
  }
  if (model.styles !== undefined) {
    if (!isObj(model.styles)) {
      errors.push({ code: "BAD_MODEL", location: "styles", message: "styles 必须是对象映射" });
    } else {
      for (const [id, def] of Object.entries(model.styles)) {
        if (!isObj(def)) {
          errors.push({ code: "BROKEN_STYLE_REF", location: `styles.${id}`, message: `样式 "${id}" 定义必须是对象` });
        }
      }
    }
  }
  if (!DOC_KINDS.includes(model.kind)) {
    errors.push({ code: "BAD_MODEL", location: "kind", message: `未知 kind: ${model.kind}` });
    return errors;
  }
  if (model.kind === "sheet") validateSheetModel(model, errors);
  else if (model.kind === "doc") validateDocModel(model, errors);
  else validateDeckModel(model, errors);
  return errors;
}

/** 结构校验：外部（导入/前端）来的模型先过这一关；断链带位置抛出。 */
export function validateModel(model) {
  const errors = collectModelErrors(model);
  if (errors.length) {
    const first = errors[0];
    const suffix = errors.length > 1 ? `（共 ${errors.length} 处）` : "";
    throw Object.assign(new Error(`模型结构校验失败: ${first.location} — ${first.message}${suffix}`), {
      code: "BAD_MODEL",
      location: first.location,
      errors,
    });
  }
  return model;
}
