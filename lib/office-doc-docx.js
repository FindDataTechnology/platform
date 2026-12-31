// lib/office-doc-docx.js
//
// 文档模型 ↔ .docx（openspec: ai-editable-office-docs 3.1）。
//
// 与 office-sheet-xlsx.js 同构：库以「已解析/已构造的对象」注入 —— mammoth 给
// { value: html }，docx 给 { sections }。本机 8GB 禁 npm i，所以用按真库输出形状
// 造的假件单测；CI/镜像里换真库。
//
// 只迁模型能表达的东西：段落文字 + 标题层级 + 粗/斜着重（按 run 粗粒度）。
// 图片、页眉页脚、脚注、复杂样式首版不迁 —— 不假装迁了。

// ── html（mammoth 的输出）→ 模型 ───────────────────────────────────────────
// 只认 p / h1-h6 / strong / em / br。不引 DOM 依赖：手写一个够用的扫描器，
// 并把它做成纯字符串处理（Node 与浏览器同一份行为）。

/** mammoth 输出 { value: "<h1>..</h1><p>..</p>" } → doc 模型。 */
export function htmlToModel(html) {
  const blocks = [];
  const src = String(html || "");
  const re = /<(p|h[1-6]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m = re.exec(src);
  while (m) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    blocks.push({
      text: decodeEntities(stripTags(inner)),
      style: styleOfTag(tag),
      ...(hasStrong(inner) ? { bold: true } : {}),
      ...(hasEm(inner) ? { italic: true } : {}),
    });
    m = re.exec(src);
  }
  return { kind: "doc", blocks };
}

function styleOfTag(tag) {
  if (tag === "li") return "list-item";
  const h = /^h([1-6])$/.exec(tag);
  return h ? `heading-${h[1]}` : null;
}
function stripTags(s) {
  // 先解实体再压缩空白：否则 &nbsp; 会被 /s+/ 当成普通空格吃掉，丢信息。
  return decodeEntities(String(s).replace(/<[^>]*>/g, "")).replace(/[ \t\r\n]+/g, " ").trim();
}
function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
const hasStrong = (s) => /<(strong|b)\b/i.test(s);
const hasEm = (s) => /<(em|i)\b/i.test(s);

// ── 模型 → docx 描述 ───────────────────────────────────────────────────────
// 不直接调 docx 库：产出一份「docx paragraphs 描述」，由调用方交给
// new Document({ sections: [{ children }] })。这样本机可单测，且与库解耦。
export const HEADING_LEVEL = Object.freeze({
  "heading-1": 1, "heading-2": 2, "heading-3": 3,
  "heading-4": 4, "heading-5": 5, "heading-6": 6,
});

export function modelToDocxSpec(model) {
  if (model?.kind !== "doc") throw new Error("modelToDocxSpec 需要 doc 模型");
  const children = [];
  for (const b of model.blocks || []) {
    if (b?.type === "table") {
      children.push({
        table: {
          rows: (b.rows || []).map((row) => (Array.isArray(row) ? row.slice() : [row])),
          header: b.header !== false,
        },
      });
      continue;
    }
    if (b?.type === "chart") {
      children.push({ chart: structuredClone(b) });
      continue;
    }
    const text = String(b.text ?? "");
    const level = HEADING_LEVEL[b.style];
    const run = { text };
    if (b.bold) run.bold = true;
    if (b.italic) run.italics = true;
    const para = { children: [run] };
    if (level) para.heading = level;
    if (b.style === "list-item") para.bullet = { level: 0 };
    children.push(para);
  }
  return { sections: [{ children }] };
}

/** 反向：把「已构造的 docx sections」读回近似模型（用于自检，不替代 mammoth）。 */
export function docxSpecToModel(spec) {
  const blocks = [];
  for (const sec of spec?.sections || []) {
    for (const p of sec.children || []) {
      if (p.table) {
        blocks.push({
          type: "table",
          rows: (p.table.rows || []).map((row) => (Array.isArray(row) ? row.slice() : [row])),
          ...(p.table.header === false ? { header: false } : {}),
        });
        continue;
      }
      if (p.chart) {
        blocks.push({ type: "chart", ...structuredClone(p.chart) });
        continue;
      }
      const runs = Array.isArray(p.children) ? p.children : [];
      const text = runs.map((r) => String(r.text ?? "")).join("");
      const block = { text, style: p.heading ? `heading-${p.heading}` : (p.bullet ? "list-item" : null) };
      if (runs.some((r) => r.bold)) block.bold = true;
      if (runs.some((r) => r.italics || r.italic)) block.italic = true;
      blocks.push(block);
    }
  }
  return { kind: "doc", blocks };
}