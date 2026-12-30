// office-doc-generate 单测：us-dp-generate-editable（A1 生成可编辑三类文档 / A2 降级或拒绝不静默丢）
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateDocumentFile,
  exportModelFile,
  normalizeStructuredContent,
  OfficeGenerateError,
} from "../lib/office-doc-generate.js";
import { validateModel, applyOperations } from "../lib/office-doc-model.js";
import { readZipEntries, zipText, countMatches } from "./office-zip-helper.mjs";

const SAMPLE = {
  title: "季度报告",
  blocks: [
    { type: "heading", level: 2, text: "要点" },
    { type: "paragraph", text: "营收增长 20%，<重点> & 说明" },
    { type: "list", items: ["收入上升", "成本稳定"] },
    { type: "table", name: "价格表", header: true, rows: [["品名", "数量"], ["矿泉水", 12], ["饼干", 3]] },
    { type: "chart", chartType: "bar", title: "销量", categories: ["Q1", "Q2"], series: [{ name: "销量", values: [10, 20] }] },
  ],
};

test("normalizeStructuredContent：标题/段落/表格/图表/列表规范化，字符串与数组也接受", () => {
  const n = normalizeStructuredContent(SAMPLE);
  assert.equal(n.title, "季度报告");
  assert.deepEqual(n.elements.map((e) => e.kind), ["heading", "heading", "paragraph", "list", "table", "chart"]);
  assert.equal(n.elements[0].fromTitle, true);
  assert.equal(normalizeStructuredContent([{ type: "paragraph", text: "a" }]).elements.length, 1);
  assert.equal(normalizeStructuredContent("一段文字").elements[0].kind, "paragraph");
  assert.equal(normalizeStructuredContent({ sheets: [{ name: "S", rows: [["a", 1]] }] }).elements[0].kind, "table");
});

test("A1 docx：结构化内容 → 真实 .docx，表格为 w:tbl 真实单元格，图表降级明确报告", () => {
  const r = generateDocumentFile({ format: "docx", content: SAMPLE });
  assert.equal(r.format, "docx");
  assert.equal(r.fileName, "季度报告.docx");
  assert.equal(r.mimeType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(r.buffer.readUInt32LE(0), 0x04034b50, "是 ZIP 容器");
  assert.doesNotThrow(() => validateModel(r.model));
  assert.equal(r.model.kind, "doc");

  const entries = readZipEntries(r.buffer);
  const xml = zipText(entries, "word/document.xml");
  assert.match(xml, /<w:tbl>/);
  assert.equal(countMatches(xml, /<w:tc>/g), 6, "表格 3×2 = 6 个真实单元格");
  assert.match(xml, /矿泉水/);
  assert.match(xml, /<w:gridCol /);
  assert.doesNotMatch(xml, /<w:drawing>/);
  assert.match(xml, /Heading1/);
  assert.match(xml, /Heading2/);
  assert.match(xml, /w:numPr/);
  assert.match(xml, /营收增长 20%，&lt;重点&gt; &amp; 说明/, "XML 特殊字符被转义");
  assert.match(xml, /\[图表：销量（bar）\]/, "图表描述没有丢，降级成正文文字");
  assert.equal([...entries.keys()].some((k) => k.startsWith("word/media/")), false);

  assert.equal(r.degradations.length, 1);
  assert.deepEqual(
    { type: r.degradations[0].type, action: r.degradations[0].action, fallback: r.degradations[0].fallback },
    { type: "chart", action: "degraded", fallback: "text" },
  );
  assert.ok(r.degradations[0].reason.includes("docx"));
  // 模型的图表块保留下来（可继续编辑模型再导出）
  assert.ok(r.model.blocks.some((b) => b.type === "table" && b.rows.length === 3));
  assert.ok(r.model.blocks.some((b) => b.type === "chart" && b.title === "销量"));
});

test("A1 xlsx：表格为真实工作表单元格（数字/标题样式/无图片），文字与图表降级逐条报告", () => {
  const r = generateDocumentFile({ format: "xlsx", content: SAMPLE });
  assert.equal(r.fileName, "季度报告.xlsx");
  assert.equal(r.buffer.readUInt32LE(0), 0x04034b50);
  assert.doesNotThrow(() => validateModel(r.model));
  assert.equal(r.model.kind, "sheet");
  assert.deepEqual(r.model.sheets.map((s) => s.name), ["说明", "价格表", "销量 数据"]);

  const entries = readZipEntries(r.buffer);
  const wb = zipText(entries, "xl/workbook.xml");
  assert.match(wb, /name="价格表"/);
  const s1 = zipText(entries, "xl/worksheets/sheet1.xml");
  assert.match(s1, /季度报告/);
  assert.match(s1, /营收增长 20%，&lt;重点&gt; &amp; 说明/);
  assert.match(s1, /收入上升/);
  const s2 = zipText(entries, "xl/worksheets/sheet2.xml");
  assert.match(s2, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">品名<\/t><\/is><\/c>/);
  assert.match(s2, /<c r="B2"><v>12<\/v><\/c>/, "数字写入数值单元格");
  assert.match(s2, /<c r="B3"><v>3<\/v><\/c>/);
  assert.doesNotMatch(s2, /drawing|media/, "表格不是图片化");
  assert.equal([...entries.keys()].some((k) => k.startsWith("xl/media/")), false);
  assert.match(zipText(entries, "xl/styles.xml"), /<b\/>/, "表头粗体样式");
  const s3 = zipText(entries, "xl/worksheets/sheet3.xml");
  assert.match(s3, /销量/);
  assert.match(s3, />10</);
  assert.match(s3, />20</);

  const types = r.degradations.map((d) => d.type);
  assert.deepEqual(types, ["heading", "heading", "paragraph", "list", "chart"]);
  for (const d of r.degradations) {
    assert.equal(d.action, "degraded");
    assert.ok(d.reason && d.fallback, "每条降级都带原因和落点");
  }
  const chartDeg = r.degradations.find((d) => d.type === "chart");
  assert.equal(chartDeg.fallback, "cells");
  assert.equal(chartDeg.sheet, "销量 数据");
});

test("A1 pptx：标题/段落/真实 a:tbl 表格写出，图表降级为表格并报告", () => {
  const r = generateDocumentFile({ format: "pptx", content: SAMPLE });
  assert.equal(r.fileName, "季度报告.pptx");
  assert.equal(r.buffer.readUInt32LE(0), 0x04034b50);
  assert.doesNotThrow(() => validateModel(r.model));
  assert.equal(r.model.kind, "deck");
  assert.ok(r.model.slides.length >= 2, "标题一页 + 二级标题另起一页");
  assert.ok(r.model.slides.some((s) => s.elements.some((el) => el.type === "table" && el.rows.length === 3)));

  const entries = readZipEntries(r.buffer);
  for (const part of ["ppt/presentation.xml", "ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/theme/theme1.xml"]) {
    assert.ok(entries.has(part), `缺少 pptx 部件 ${part}`);
  }
  const allSlides = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .map((k) => zipText(entries, k))
    .join("\n");
  assert.match(allSlides, /季度报告/);
  assert.match(allSlides, /营收增长 20%，&lt;重点&gt; &amp; 说明/);
  assert.match(allSlides, /<a:tbl>/);
  assert.equal(countMatches(allSlides, /<a:tc>/g), 14, "价格表 3×2=6 单元格 + 图表降级表 4×2=8 单元格（含图表标题行）");
  assert.match(allSlides, /矿泉水/);
  assert.doesNotMatch(allSlides, /<c:chart/);
  assert.equal(r.degradations.length, 1);
  assert.equal(r.degradations[0].type, "chart");
  assert.equal(r.degradations[0].fallback, "table");
  assert.ok(r.degradations[0].reason.includes("pptx"));
});

test("A2 拒绝：不认识的元素类型直接 422 语义抛错，不回半份文档", () => {
  const content = {
    title: "报告",
    blocks: [
      { type: "paragraph", text: "正常内容" },
      { type: "video", src: "demo.mp4" },
    ],
  };
  for (const format of ["docx", "xlsx", "pptx"]) {
    assert.throws(
      () => generateDocumentFile({ format, content }),
      (e) => e instanceof OfficeGenerateError
        && e.code === "UNSUPPORTED_ELEMENT"
        && e.details?.[0]?.index === 1
        && e.details?.[0]?.type === "video"
        && /video/.test(e.message) && /第 2 项/.test(e.message),
      `${format} 应拒绝未知元素`,
    );
  }
});

test("A2 拒绝：不支持的输出格式 / 空内容 明确报错", () => {
  assert.throws(
    () => generateDocumentFile({ format: "pdf", content: SAMPLE }),
    (e) => e.code === "UNSUPPORTED_FORMAT" && /docx \/ xlsx \/ pptx/.test(e.message),
  );
  assert.throws(() => generateDocumentFile({ format: "docx", content: {} }), (e) => e.code === "BAD_CONTENT");
  assert.throws(() => generateDocumentFile({ format: "docx", content: { blocks: [{ type: "table", rows: [] }] } }), (e) => e.code === "BAD_CONTENT");
  assert.throws(() => generateDocumentFile({ format: "pptx", content: { blocks: [{ type: "chart", title: "" }] } }), (e) => e.code === "BAD_CONTENT");
});

test("A2 降级不静默丢：只有描述没有数据的图表描述，三种格式都把文字写进产物并报告", () => {
  const content = {
    title: "复盘",
    blocks: [{ type: "chart", chartType: "line", title: "留存", description: "次日留存 42%，持续上升" }],
  };
  const docx = generateDocumentFile({ format: "docx", content });
  assert.match(zipText(readZipEntries(docx.buffer), "word/document.xml"), /次日留存 42%，持续上升/);
  assert.equal(docx.degradations[0].fallback, "text");

  const xlsx = generateDocumentFile({ format: "xlsx", content });
  const sheets = [...readZipEntries(xlsx.buffer).keys()].filter((k) => k.startsWith("xl/worksheets/"));
  const all = sheets.map((k) => zipText(readZipEntries(xlsx.buffer), k)).join("\n");
  assert.match(all, /次日留存 42%，持续上升/);
  assert.equal(xlsx.degradations.find((d) => d.type === "chart").fallback, "cells");

  const pptx = generateDocumentFile({ format: "pptx", content });
  const slide = zipText(readZipEntries(pptx.buffer), "ppt/slides/slide1.xml");
  assert.match(slide, /次日留存 42%，持续上升/);
  assert.equal(pptx.degradations.find((d) => d.type === "chart").fallback, "text");
});

test("A1 公式：xlsx 保留真实公式；docx 公式降级为文字并明确报告", () => {
  const content = {
    blocks: [{ type: "table", rows: [["项目", "数量"], ["合计", { formula: "SUM(1,2)" }]] }],
  };
  const xlsx = generateDocumentFile({ format: "xlsx", content });
  assert.equal(xlsx.degradations.length, 0, "xlsx 原生支持公式，无需降级");
  assert.match(zipText(readZipEntries(xlsx.buffer), "xl/worksheets/sheet1.xml"), /<c r="B2"><f>SUM\(1,2\)<\/f><\/c>/);

  const docx = generateDocumentFile({ format: "docx", content });
  assert.match(zipText(readZipEntries(docx.buffer), "word/document.xml"), /=SUM\(1,2\)/);
  assert.ok(docx.degradations.some((d) => d.type === "table.formula" && d.fallback === "text"));
});

test("生成后可继续编辑模型再导出：doc 段落替换 / sheet 改单元格 / deck 改文字都落到产物", () => {
  const docx = generateDocumentFile({ format: "docx", content: SAMPLE });
  const paragraphIndex = docx.model.blocks.findIndex((b) => b.text && b.text.startsWith("营收增长"));
  const docNext = applyOperations(docx.model, [{ op: "replace_text", block: paragraphIndex, text: "改后的正文" }]).model;
  const docRe = exportModelFile(docNext);
  assert.equal(docRe.format, "docx");
  assert.match(zipText(readZipEntries(docRe.buffer), "word/document.xml"), /改后的正文/);
  assert.ok(docRe.degradations.some((d) => d.type === "chart"));
  const tableIndex = docNext.blocks.findIndex((b) => b.type === "table");
  assert.throws(
    () => applyOperations(docNext, [{ op: "replace_text", block: tableIndex, text: "x" }]),
    (e) => e.code === "BAD_OPERATION" && /table/.test(e.message),
  );

  const xlsx = generateDocumentFile({ format: "xlsx", content: SAMPLE });
  const sheetIdx = xlsx.model.sheets.findIndex((s) => s.name === "价格表");
  const sheetNext = applyOperations(xlsx.model, [{ op: "set_cell", sheet: sheetIdx, cell: "B2", value: 99 }]).model;
  const xlsxRe = exportModelFile(sheetNext);
  assert.equal(xlsxRe.format, "xlsx");
  assert.match(zipText(readZipEntries(xlsxRe.buffer), "xl/worksheets/sheet2.xml"), /<c r="B2"><v>99<\/v><\/c>/);

  const pptx = generateDocumentFile({ format: "pptx", content: SAMPLE });
  const deckNext = applyOperations(pptx.model, [{ op: "set_slide_text", slide: 0, element: 0, text: "新的标题" }]).model;
  const pptxRe = exportModelFile(deckNext);
  assert.equal(pptxRe.format, "pptx");
  assert.match(zipText(readZipEntries(pptxRe.buffer), "ppt/slides/slide1.xml"), /新的标题/);
});

test("exportModelFile：deck 图表/未知元素/缺图逐条降级报告；非法模型拒绝", () => {
  const model = {
    kind: "deck",
    slides: [{
      elements: [
        { type: "text", text: "页一", x: 0.5, y: 0.4, w: 8, h: 1 },
        { type: "table", rows: [["a", "b"], [1, 2]], x: 0.5, y: 1.6, w: 8, h: 1.5 },
        { type: "chart", chartType: "bar", title: "销量", series: [{ name: "销量", values: [1, 2] }], x: 0.5, y: 3.5, w: 6, h: 2 },
        { type: "animation", name: "spin" },
        { type: "image", path: "/nonexistent/pic.png", x: 0.5, y: 5.5, w: 1, h: 1 },
      ],
    }],
  };
  const r = exportModelFile(model);
  assert.equal(r.format, "pptx");
  const types = r.degradations.map((d) => d.type).sort();
  assert.deepEqual(types, ["animation", "chart", "image"]);
  assert.equal(r.degradations.find((d) => d.type === "chart").fallback, "table");
  assert.equal(r.degradations.find((d) => d.type === "image").fallback, "text");
  const slide = zipText(readZipEntries(r.buffer), "ppt/slides/slide1.xml");
  assert.match(slide, /<a:tbl>/);
  assert.match(slide, /\[图片: \/nonexistent\/pic\.png\]/);

  assert.throws(() => exportModelFile({ kind: "doc", blocks: [{ type: "table", rows: "bad" }] }), (e) => e.code === "BAD_MODEL");
});

test("exportModelFile：sheet 含图表时内置写出器落到数据表并报告降级", () => {
  const model = {
    kind: "sheet",
    sheets: [{
      name: "数据",
      cells: { A1: { v: "类别" }, A2: { v: "Q1" }, B1: { v: "销量" }, B2: { v: 10 } },
      charts: [{ type: "bar", title: "销量", range: "数据!B2:B2" }],
    }],
  };
  const r = exportModelFile(model);
  assert.equal(r.format, "xlsx");
  assert.equal(r.degradations.length, 1);
  assert.equal(r.degradations[0].type, "chart");
  assert.equal(r.degradations[0].fallback, "cells");
  const entries = readZipEntries(r.buffer);
  assert.match(zipText(entries, "xl/workbook.xml"), /name="数据 图表"/);
  assert.match(zipText(entries, "xl/worksheets/sheet2.xml"), /数据引用/);
});

test("A2 降级不丢内容：pptx 图表降级表格保留标题/描述/引用，表格公式与范围引用都有明确报告", () => {
  const content = {
    title: "报告",
    blocks: [
      { type: "table", rows: [["项目", "数值"], ["合计", { formula: "SUM(1,2)" }]] },
      {
        type: "chart", chartType: "bar", title: "月度销量", description: "各季度销量持续上升",
        range: "Sheet1!A1:B4", categories: ["Q1", "Q2"], series: [{ name: "销量", values: [10, 20] }],
      },
      { type: "chart", range: "Sheet1!C1:C4" },
    ],
  };
  const pptx = generateDocumentFile({ format: "pptx", content });
  const types = pptx.degradations.map((d) => `${d.type}:${d.fallback}`);
  assert.deepEqual(types, ["table.formula:text", "chart:table", "chart:text"]);
  for (const d of pptx.degradations) {
    assert.equal(d.action, "degraded");
    assert.ok(d.reason, "每条降级都带原因");
  }
  for (const d of pptx.degradations.filter((x) => x.type === "chart")) {
    assert.ok(d.preview, "图表降级报告带可追溯预览");
  }
  const entries = readZipEntries(pptx.buffer);
  const allSlides = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .map((k) => zipText(entries, k))
    .join("\n");
  for (const needle of ["月度销量", "各季度销量持续上升", "Sheet1!A1:B4", "Sheet1!C1:C4", "=SUM(1,2)", "Q1", "10", "20"]) {
    assert.ok(allSlides.includes(needle), `pptx 降级产物缺少内容：${needle}`);
  }

  for (const format of ["docx", "pptx"]) {
    const r = generateDocumentFile({ format, content: { blocks: [{ type: "chart", range: "Sheet1!A1:B4" }] } });
    const xml = format === "docx"
      ? zipText(readZipEntries(r.buffer), "word/document.xml")
      : zipText(readZipEntries(r.buffer), "ppt/slides/slide1.xml");
    assert.ok(xml.includes("Sheet1!A1:B4"), `${format} 纯范围图表降级文本应保留 range`);
    assert.equal(r.degradations.length, 1);
    assert.ok(r.degradations[0].preview.includes("Sheet1!A1:B4"), `${format} 降级报告应带 range 预览`);
  }
});