// 4.2/4.3：幻灯片模型 ↔ .pptx（纯逻辑；真 pptxgenjs 在 CI）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelToDeckSpec, exportDeck, importDeck } from "../lib/office-deck-pptx.js";

const deck = (elements) => ({ kind: "deck", slides: [{ elements }] });

test("模型 → 页描述：文本框 / 图片 / 形状", () => {
  const m = deck([
    { type: "text", text: "标题", x: 0.5, y: 0.4, w: 9, h: 1, fontSize: 28, bold: true },
    { type: "image", path: "/img/a.png", x: 1, y: 2, w: 4, h: 3 },
    { type: "shape", shape: "ellipse", x: 5, y: 5, w: 2, h: 2, fill: "FF0000" },
  ]);
  const spec = modelToDeckSpec(m);
  assert.equal(spec.layout, "LAYOUT_16x9");
  const e = spec.slides[0].elements;
  assert.equal(e[0].kind, "text");
  assert.equal(e[0].fontSize, 28);
  assert.equal(e[0].bold, true);
  assert.equal(e[1].kind, "image");
  assert.equal(e[1].path, "/img/a.png");
  assert.equal(e[2].kind, "shape");
  assert.equal(e[2].fill, "FF0000");
});

test("导出：不认识的元素类型进 skipped，不静默丢", () => {
  const m = deck([
    { type: "text", text: "ok" },
    { type: "chart", series: [] },
  ]);
  const { spec, skipped } = exportDeck(m);
  assert.equal(spec.slides[0].elements.length, 1, "只导出认得的");
  assert.deepEqual(skipped, [{ slide: 1, type: "chart" }]);
});

test("导出：缺省坐标/尺寸有兜底，不会产出 NaN", () => {
  const { spec } = exportDeck(deck([{ type: "text", text: "x" }]));
  const el = spec.slides[0].elements[0];
  for (const k of ["x", "y", "w", "h"]) assert.ok(Number.isFinite(el[k]), `${k} 必须是有限数`);
  assert.equal(spec.slides[0].elements[0].text, "x");
});

test("导入：基本元素进模型，动画/图表/母版/切换进降级清单", () => {
  const pages = [
    { elements: [
      { type: "text", text: "标题", x: 1, y: 1, animation: true },
      { type: "image", src: "/i.png" },
      { type: "unknown-widget" },
    ], transition: true, master: "theme1" },
  ];
  const { model, degraded } = importDeck(pages);
  assert.equal(model.kind, "deck");
  const els = model.slides[0].elements;
  assert.equal(els.length, 2, "只收 text/image");
  assert.equal(els[0].text, "标题");
  assert.equal(els[1].path, "/i.png");
  const items = degraded.map((d) => d.item).sort();
  assert.deepEqual(items, ["master", "text.animation", "transition", "unknown-widget"]);
});

test("导入空/无页：不抛，得到空 deck", () => {
  assert.deepEqual(importDeck([]).model.slides, []);
  assert.deepEqual(importDeck(undefined).model.slides, []);
});

test("跨 kind 被拒", () => {
  assert.throws(() => modelToDeckSpec({ kind: "sheet", sheets: [] }), /需要 deck 模型/);
});

test("往返：模型 → 页描述 → 导入，文字与位置保留", () => {
  const m = deck([{ type: "text", text: "往返", x: 2, y: 3, w: 5, h: 1 }]);
  const spec = modelToDeckSpec(m);
  const pages = spec.slides.map((s) => ({
    elements: s.elements.map((e) => (e.kind === "text" ? { type: "text", text: e.text, x: e.x, y: e.y, w: e.w, h: e.h } : { type: e.kind, src: e.path, x: e.x, y: e.y, w: e.w, h: e.h })),
  }));
  const { model: back, degraded } = importDeck(pages);
  assert.equal(back.slides[0].elements[0].text, "往返");
  assert.equal(back.slides[0].elements[0].x, 2);
  assert.deepEqual(degraded, []);
});
