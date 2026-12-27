// lib/office-deck-pptx.js
//
// 幻灯片模型 ↔ .pptx（openspec: ai-editable-office-docs 4.2/4.3）。
//
// PptxGenJS 以「已构造的实例」注入（它是个 builder：pptx.addSlide()…
// slide.addText(…), pptx.write()）。这里不碰它的 API 细节，只产出**声明式的
// 页/元素描述**，由调用方翻译成 PptxGenJS 调用 —— 本机可单测，库在 CI。
//
// 只迁模型能表达的：文本框 / 图片 / 形状 / 图表，样式引用原样保留。
// 动画、母版、主题不迁，导入时**如实列出降级项**（spec 硬要求：不许静默丢）。

const clone = (v) => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/** 模型 → 声明式页描述（调用方按此调 pptxgenjs）。 */
export function modelToDeckSpec(model) {
  if (model?.kind !== "deck") throw new Error("modelToDeckSpec 需要 deck 模型");
  const slides = [];
  for (const s of model.slides || []) {
    const elements = [];
    for (const el of s.elements || []) {
      const type = el.type;
      const styleRef = el.style ? { style: el.style } : {};
      if (type === "text") {
        elements.push({
          kind: "text",
          text: String(el.text ?? ""),
          x: num(el.x, 0.5), y: num(el.y, 0.5),
          w: num(el.w, 9), h: num(el.h, 1),
          ...(el.fontSize ? { fontSize: Number(el.fontSize) } : {}),
          ...(el.bold ? { bold: true } : {}),
          ...(el.align ? { align: el.align } : {}),
          ...styleRef,
        });
      } else if (type === "image") {
        elements.push({
          kind: "image",
          path: el.path || el.src,
          x: num(el.x, 0.5), y: num(el.y, 0.5),
          w: num(el.w, 4), h: num(el.h, 3),
          ...styleRef,
        });
      } else if (type === "shape") {
        elements.push({
          kind: "shape",
          shape: el.shape || "rect",
          x: num(el.x, 0.5), y: num(el.y, 0.5),
          w: num(el.w, 2), h: num(el.h, 1),
          ...(el.fill ? { fill: el.fill } : {}),
          ...styleRef,
        });
      } else if (type === "table") {
        elements.push({
          kind: "table",
          rows: clone(Array.isArray(el.rows) ? el.rows : []),
          header: el.header !== false,
          x: num(el.x, 0.5), y: num(el.y, 1.5),
          w: num(el.w, 9), h: num(el.h, 3),
          ...styleRef,
        });
      } else if (type === "chart") {
        elements.push({
          kind: "chart",
          chartType: String(el.chartType || "bar"),
          ...(el.title !== undefined ? { title: String(el.title) } : {}),
          ...(el.range !== undefined ? { range: el.range } : {}),
          ...(el.dataRange !== undefined ? { dataRange: el.dataRange } : {}),
          ...(Array.isArray(el.series) ? { series: clone(el.series) } : {}),
          ...(el.data !== undefined ? { data: clone(el.data) } : {}),
          x: num(el.x, 0.5), y: num(el.y, 0.5),
          w: num(el.w, 6), h: num(el.h, 3.5),
          ...styleRef,
        });
      }
      // 不认识的元素类型不硬塞：由 modelToDeckSpec 返回的 skipped 交代
    }
    slides.push({ elements });
  }
  return { layout: "LAYOUT_16x9", slides };
}

/** 模型 → 导出结果 + 被跳过的元素（诚实交代）。 */
export function exportDeck(model) {
  const spec = modelToDeckSpec(model);
  const skipped = [];
  (model.slides || []).forEach((s, i) => {
    for (const el of s.elements || []) {
      if (!["text", "image", "shape", "table", "chart"].includes(el.type)) {
        skipped.push({ slide: i + 1, type: el.type || "(unknown)" });
      }
    }
  });
  return { spec, skipped };
}

const num = (v, dflt) => (typeof v === "number" && Number.isFinite(v) ? v : dflt);

// ── 导入：外部解析结果 → 模型 + 降级清单 ────────────────────────────────────
/**
 * 外部（如 pptxtojson）解析出的页数组 → 模型。
 * 每页形如 { elements: [{type,text,x,y,w,h,...}] }。
 * 认不得的元素/属性进 degradations，**不静默丢**。
 */
export function importDeck(pages) {
  const slides = [];
  const degraded = [];
  (pages || []).forEach((page, pi) => {
    const elements = [];
    for (const el of page?.elements || []) {
      const t = String(el?.type || "").toLowerCase();
      if (t === "text") {
        elements.push({ type: "text", text: String(el.text ?? ""),
          x: num(el.x, 0.5), y: num(el.y, 0.5), w: num(el.w, 9), h: num(el.h, 1),
          ...(el.style ? { style: String(el.style) } : {}) });
        if (el.animation) degraded.push({ slide: pi + 1, item: "text.animation", note: "动画不迁" });
        if (el.chart) degraded.push({ slide: pi + 1, item: "text.chart", note: "图表降级为文本，不迁" });
      } else if (t === "image") {
        elements.push({ type: "image", path: el.src || el.path,
          x: num(el.x, 0.5), y: num(el.y, 0.5), w: num(el.w, 4), h: num(el.h, 3),
          ...(el.style ? { style: String(el.style) } : {}) });
      } else if (t === "shape") {
        elements.push({ type: "shape", shape: el.shape || "rect",
          x: num(el.x, 0.5), y: num(el.y, 0.5), w: num(el.w, 2), h: num(el.h, 1),
          ...(el.fill ? { fill: el.fill } : {}),
          ...(el.style ? { style: String(el.style) } : {}) });
      } else if (t === "table" && Array.isArray(el.rows)) {
        elements.push({ type: "table", rows: clone(el.rows), header: el.header !== false,
          x: num(el.x, 0.5), y: num(el.y, 1.5), w: num(el.w, 9), h: num(el.h, 3),
          ...(el.style ? { style: String(el.style) } : {}) });
        if (el.animation) degraded.push({ slide: pi + 1, item: "table.animation", note: "动画不迁" });
      } else if (t === "chart") {
        elements.push({
          type: "chart",
          chartType: String(el.chartType || el.chartTypeName || "bar"),
          ...(el.title !== undefined ? { title: String(el.title) } : {}),
          ...(el.range !== undefined ? { range: el.range } : {}),
          ...(el.dataRange !== undefined ? { dataRange: el.dataRange } : {}),
          ...(Array.isArray(el.series) ? { series: clone(el.series) } : {}),
          ...(el.data !== undefined ? { data: clone(el.data) } : {}),
          ...(el.style ? { style: String(el.style) } : {}),
          x: num(el.x, 0.5), y: num(el.y, 0.5), w: num(el.w, 6), h: num(el.h, 3.5),
        });
      } else {
        degraded.push({ slide: pi + 1, item: t || "(unknown)", note: "该元素类型不支持" });
      }
    }
    if (page?.transition) degraded.push({ slide: pi + 1, item: "transition", note: "切换效果不迁" });
    if (page?.master) degraded.push({ slide: pi + 1, item: "master", note: "母版样式不迁" });
    slides.push({ elements });
  });
  return { model: { kind: "deck", slides }, degraded };
}