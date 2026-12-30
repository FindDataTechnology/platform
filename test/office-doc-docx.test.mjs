// 3.1：文档模型 ↔ .docx 映射（纯函数，本机可跑；真 mammoth/docx 在 CI）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToModel, modelToDocxSpec, docxSpecToModel } from "../lib/office-doc-docx.js";

// mammoth.convertToHtml 的输出形状就是 { value: html }
const mammothOut = { value: [
  "<h1>季度报告</h1>",
  "<p>本季度<strong>营收</strong>增长<em>显著</em>。</p>",
  "<h2>要点</h2>",
  "<p>第一点</p>",
  "<ul><li>子项 A</li></ul>",
].join("") };

test("mammoth 输出 → 模型：标题层级、段落、粗斜体", () => {
  const model = htmlToModel(mammothOut.value);
  assert.equal(model.kind, "doc");
  assert.deepEqual(model.blocks[0], { text: "季度报告", style: "heading-1" });
  const p = model.blocks[1];
  assert.equal(p.text, "本季度营收增长显著。");
  assert.equal(p.bold, true, "strong → bold");
  assert.equal(p.italic, true, "em → italic");
  assert.deepEqual(model.blocks[2], { text: "要点", style: "heading-2" });
  assert.equal(model.blocks[4].style, "list-item");
});

test("HTML 实体与标签剥离", () => {
  const m = htmlToModel("<p>a &amp; b &lt;x&gt; &nbsp;c</p>");
  assert.equal(m.blocks[0].text, "a & b <x> c");
});

test("空/无块 HTML → 空 doc 模型（不抛）", () => {
  assert.deepEqual(htmlToModel("").blocks, []);
  assert.deepEqual(htmlToModel("<div>没有段落标签</div>").blocks, []);
  assert.deepEqual(htmlToModel(undefined).blocks, []);
});

test("模型 → docx sections 描述：heading/bullet/bold/italic", () => {
  const model = { kind: "doc", blocks: [
    { text: "标题", style: "heading-1" },
    { text: "正文", style: null, bold: true },
    { text: "斜体", style: null, italic: true },
    { text: "条目", style: "list-item" },
  ] };
  const spec = modelToDocxSpec(model);
  const c = spec.sections[0].children;
  assert.equal(c[0].heading, 1);
  assert.equal(c[1].children[0].bold, true);
  assert.equal(c[2].children[0].italics, true);
  assert.deepEqual(c[3].bullet, { level: 0 });
});

test("往返：模型 → docx 描述 → 模型，文字与样式不丢", () => {
  const model = { kind: "doc", blocks: [
    { text: "标题", style: "heading-2" },
    { text: "粗", style: null, bold: true },
    { text: "条目", style: "list-item" },
  ] };
  const back = docxSpecToModel(modelToDocxSpec(model));
  assert.deepEqual(back.blocks.map((b) => b.text), ["标题", "粗", "条目"]);
  assert.equal(back.blocks[0].style, "heading-2");
  assert.equal(back.blocks[1].bold, true);
  assert.equal(back.blocks[2].style, "list-item");
});

test("跨 kind 被拒", () => {
  assert.throws(() => modelToDocxSpec({ kind: "sheet", sheets: [] }), /需要 doc 模型/);
});

test("表格与图表块：模型 → docx 描述保留结构；往返读回不丢", () => {
  const model = { kind: "doc", blocks: [
    { text: "标题", style: "heading-1" },
    { type: "table", header: true, rows: [["品名", "数量"], ["矿泉水", 12]] },
    { type: "chart", chartType: "bar", title: "销量", categories: ["Q1"], series: [{ name: "销量", values: [10] }] },
  ] };
  const spec = modelToDocxSpec(model);
  const children = spec.sections[0].children;
  assert.equal(children[0].heading, 1);
  assert.deepEqual(children[1].table, { rows: [["品名", "数量"], ["矿泉水", 12]], header: true });
  assert.equal(children[2].chart.title, "销量");
  assert.equal(children[2].chart.chartType, "bar");

  const back = docxSpecToModel(spec);
  assert.equal(back.blocks[1].type, "table");
  assert.deepEqual(back.blocks[1].rows, [["品名", "数量"], ["矿泉水", 12]]);
  assert.equal(back.blocks[2].type, "chart");
  assert.equal(back.blocks[2].chartType, "bar");
  assert.deepEqual(back.blocks[2].series, [{ name: "销量", values: [10] }]);
});
