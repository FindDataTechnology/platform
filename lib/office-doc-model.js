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

  /** sheet: 设一个单元格的值或公式。 */
  set_cell(model, op) {
    if (model.kind !== "sheet") throw opError("set_cell 只适用于 sheet");
    const { cell, value, formula, sheet = 0 } = op;
    if (!isValidCellRef(cell)) throw opError(`非法单元格引用: ${cell}`);
    if (value === undefined && formula === undefined) throw opError("set_cell 需要 value 或 formula");
    const next = clone(model);
    const s = sheetOf(next, sheet);
    s.cells[cell] = formula !== undefined ? { f: String(formula) } : { v: value };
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
    for (const cell of expandRange(a, b)) s.cells[cell] = { f: String(formula) };
    return next;
  },

  /** doc: 把某段落的文字整体替换（段落按 blocks 下标）。 */
  replace_text(model, op) {
    if (model.kind !== "doc") throw opError("replace_text 只适用于 doc");
    const { block, text } = op;
    if (!Number.isInteger(block) || block < 0) throw opError(`非法块下标: ${block}`);
    if (typeof text !== "string") throw opError("replace_text 需要 text 字符串");
    const next = clone(model);
    const b = next.blocks?.[block];
    if (!b) throw opError(`块 ${block} 不存在`);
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
    default: return op.op;
  }
}

/** 结构校验：外部（导入/前端）来的模型先过这一关。 */
export function validateModel(model) {
  if (!isObj(model)) throw Object.assign(new Error("model 必须是对象"), { code: "BAD_MODEL" });
  if (!DOC_KINDS.includes(model.kind)) throw Object.assign(new Error(`未知 kind: ${model.kind}`), { code: "BAD_MODEL" });
  if (model.kind === "sheet" && !Array.isArray(model.sheets)) throw Object.assign(new Error("sheet 模型缺少 sheets"), { code: "BAD_MODEL" });
  if (model.kind === "doc" && !Array.isArray(model.blocks)) throw Object.assign(new Error("doc 模型缺少 blocks"), { code: "BAD_MODEL" });
  if (model.kind === "deck" && !Array.isArray(model.slides)) throw Object.assign(new Error("deck 模型缺少 slides"), { code: "BAD_MODEL" });
  return model;
}
