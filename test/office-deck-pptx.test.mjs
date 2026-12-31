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
    { type: "animation", frames: [] },
  ]);
  const { spec, skipped } = exportDeck(m);
  assert.equal(spec.slides[0].elements.length, 1, "只导出认得的");
  assert.deepEqual(skipped, [{ slide: 1, type: "animation" }]);
});

test("导出：图表元素保留（不再被跳过），样式引用原样带出", () => {
  const m = {
    kind: "deck",
    styles: { title: { fontSize: 24, bold: true } },
    slides: [{
      elements: [
        { type: "text", text: "标题", style: "title" },
        { type: "chart", chartType: "bar", title: "销量", range: "Sheet1!A1:B4", series: [{ name: "Q1", values: [1, 2] }], x: 1, y: 1, w: 5, h: 3, style: "title" },
      ],
    }],
  };
  const { spec, skipped } = exportDeck(m);
  assert.deepEqual(skipped, [], "图表是支持的元素，不应被跳过");
  const els = spec.slides[0].elements;
  assert.equal(els[0].style, "title");
  assert.equal(els[1].kind, "chart");
  assert.equal(els[1].chartType, "bar");
  assert.equal(els[1].range, "Sheet1!A1:B4");
  assert.deepEqual(els[1].series, [{ name: "Q1", values: [1, 2] }]);
  assert.equal(els[1].style, "title");
});

test("导入：图表元素进模型且不被降级，引用/样式保留", () => {
  const pages = [{
    elements: [{
      type: "chart", chartType: "line", title: "趋势", range: "Sheet1!A1:B3",
      series: [{ name: "销量", values: [3, 5] }], style: "s1", x: 1, y: 2, w: 5, h: 3,
    }],
  }];
  const { model, degraded } = importDeck(pages);
  const el = model.slides[0].elements[0];
  assert.equal(el.type, "chart");
  assert.equal(el.chartType, "line");
  assert.equal(el.range, "Sheet1!A1:B3");
  assert.equal(el.style, "s1");
  assert.deepEqual(el.series, [{ name: "销量", values: [3, 5] }]);
  assert.deepEqual(degraded, [], "图表不是降级项");
});

test("导出：缺省坐标/尺寸有兜底，不会产出 NaN", () => {
  const { spec } = exportDeck(deck([{ type: "text", text: "x" }]));
  const el = spec.slides[0].elements[0];
  for (const k of ["x", "y", "w", "h"]) assert.ok(Number.isFinite(el[k]), `${k} 必须是有限数`);
  assert.equal(spec.slides[0].elements[0].text, "x");
});

test("导入：基本元素进模型，动画/图表降级说明/母版/切换进降级清单", () => {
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

test("表格元素：模型 → 页描述保留真实 rows，导出不跳过，导入读回", () => {
  const m = deck([
    { type: "table", rows: [["品名", "数量"], ["矿泉水", 12]], header: true, x: 0.5, y: 1.5, w: 9, h: 2 },
    { type: "animation", frames: [] },
  ]);
  const { spec, skipped } = exportDeck(m);
  assert.deepEqual(skipped, [{ slide: 1, type: "animation" }], "table 是支持的元素");
  const tableEl = spec.slides[0].elements[0];
  assert.equal(tableEl.kind, "table");
  assert.deepEqual(tableEl.rows, [["品名", "数量"], ["矿泉水", 12]]);
  assert.equal(tableEl.header, true);

  const { model: back } = importDeck([{ elements: [{ type: "table", rows: tableEl.rows, x: 0.5, y: 1.5, w: 9, h: 2 }] }]);
  assert.equal(back.slides[0].elements[0].type, "table");
  assert.deepEqual(back.slides[0].elements[0].rows, [["品名", "数量"], ["矿泉水", 12]]);
});
