// office-ooxml 单测：零依赖写出器产出的 docx/xlsx/pptx 是真正可解包、可打开的 OOXML。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipEntries, docxFromSpec, xlsxFromModel, pptxFromSpec, readImageAsset, escapeXml } from "../lib/office-ooxml.js";
import { readZipEntries, zipText, countMatches } from "./office-zip-helper.mjs";

test("zipEntries：deflate 压缩、UTF-8 文件名、内容可原样读回", () => {
  const buf = zipEntries([
    { name: "a.txt", data: "hello 世界" },
    { name: "dir/b.bin", data: Buffer.from([1, 2, 3, 4]) },
  ]);
  const entries = readZipEntries(buf);
  assert.equal(zipText(entries, "a.txt"), "hello 世界");
  assert.deepEqual([...entries.get("dir/b.bin")], [1, 2, 3, 4]);
});

test("escapeXml：特殊字符全部转义", () => {
  assert.equal(escapeXml(`a & b <c> "d" 'e'`), "a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;");
});

test("docxFromSpec：段落/标题/列表/真实 w:tbl 表格/图表说明都写出", () => {
  const buf = docxFromSpec({
    sections: [{
      children: [
        { heading: 1, children: [{ text: "季度报告" }] },
        { children: [{ text: "正文", bold: true }] },
        { bullet: { level: 0 }, children: [{ text: "条目" }] },
        { table: { header: true, rows: [["品名", "数量"], ["矿泉水", 12], ["饼干", 3]] } },
        { chart: { title: "销量", chartType: "bar", categories: ["Q1"], series: [{ name: "销量", values: [10] }] } },
      ],
    }],
  });
  const entries = readZipEntries(buf);
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml"]) {
    assert.ok(entries.has(part), `缺少 OOXML 部件 ${part}`);
  }
  const xml = zipText(entries, "word/document.xml");
  assert.match(xml, /<w:tbl>/);
  assert.equal(countMatches(xml, /<w:tc>/g), 6, "3 行 × 2 列 = 6 个真实单元格");
  assert.match(xml, /<w:gridCol w:w="\d+"\/>/);
  assert.match(xml, /<w:tblHeader\/>/);
  assert.match(xml, /矿泉水/);
  assert.match(xml, /Heading1/);
  assert.match(xml, /w:numPr/);
  assert.match(xml, /\[图表：销量（bar）\]/);
  assert.doesNotMatch(xml, /<w:drawing>/, "表格不是图片化");
  assert.equal([...entries.keys()].some((k) => k.startsWith("word/media/")), false, "无图片部件");
});

test("docxFromSpec：XML 特殊字符转义不破坏文档", () => {
  const buf = docxFromSpec({ sections: [{ children: [{ table: { rows: [["a<b & c", "d>e"]] } }] }] });
  const xml = zipText(readZipEntries(buf), "word/document.xml");
  assert.match(xml, /a&lt;b &amp; c/);
  assert.match(xml, /d&gt;e/);
});

test("xlsxFromModel：真实单元格（内联字符串/数字/公式/合并/列宽/样式）与图表数据表", () => {
  const buf = xlsxFromModel({
    kind: "sheet",
    styles: { header: { font: { bold: true }, fill: { fgColor: { argb: "FFEEEEEE" } } } },
    sheets: [{
      name: "价格表",
      cells: {
        A1: { v: "品名", style: "header" },
        B1: { v: "数量", style: "header" },
        A2: { v: "矿泉水" },
        B2: { v: 12 },
        B3: { f: "SUM(B2:B2)" },
      },
      colWidths: { A: 20 },
      merges: ["A4:B4"],
      charts: [{ type: "bar", title: "销量", categories: ["Q1", "Q2"], series: [{ name: "销量", values: [10, 20] }] }],
    }],
  });
  const entries = readZipEntries(buf);
  for (const part of ["[Content_Types].xml", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml"]) {
    assert.ok(entries.has(part), `缺少 xlsx 部件 ${part}`);
  }
  const wb = zipText(entries, "xl/workbook.xml");
  assert.match(wb, /name="价格表"/);
  assert.match(wb, /name="价格表 图表"/);
  const sheet = zipText(entries, "xl/worksheets/sheet1.xml");
  assert.match(sheet, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">品名<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B2"><v>12<\/v><\/c>/, "数字保持数值单元格而不是字符串");
  assert.match(sheet, /<c r="B3"><f>SUM\(B2:B2\)<\/f><\/c>/, "公式保留为真实公式");
  assert.match(sheet, /<col min="1" max="1" width="20" customWidth="1"\/>/);
  assert.match(sheet, /<mergeCell ref="A4:B4"\/>/);
  assert.doesNotMatch(sheet, /drawing|media/, "表格不是图片化");
  assert.equal([...entries.keys()].some((k) => k.startsWith("xl/media/")), false);
  const styles = zipText(entries, "xl/styles.xml");
  assert.match(styles, /<b\/>/);
  assert.match(styles, /FFEEEEEE/);
  const chartSheet = zipText(entries, "xl/worksheets/sheet2.xml");
  assert.match(chartSheet, /销量/);
  assert.match(chartSheet, />10</);
  assert.match(chartSheet, />20</);
});

test("xlsxFromModel：断链样式引用抛出 BAD_MODEL，不静默丢样式", () => {
  assert.throws(
    () => xlsxFromModel({ kind: "sheet", sheets: [{ name: "S", cells: { A1: { v: 1, style: "missing" } } }] }),
    (e) => e.code === "BAD_MODEL" && /missing/.test(e.message),
  );
});

test("pptxFromSpec：文本/真实 a:tbl 表格/图表降级表格/形状都写出且部件齐全", () => {
  const buf = pptxFromSpec({
    layout: "LAYOUT_16x9",
    slides: [{
      elements: [
        { kind: "text", text: "季度报告", x: 0.5, y: 0.4, w: 9, h: 1, fontSize: 28, bold: true },
        { kind: "table", rows: [["品名", "数量"], ["矿泉水", 12]], x: 0.5, y: 1.6, w: 8, h: 2 },
        { kind: "chart", chartType: "bar", title: "销量", description: "各季度走势", categories: ["Q1"], series: [{ name: "销量", values: [10, 20] }], x: 0.5, y: 4, w: 6, h: 2.5 },
        { kind: "shape", shape: "rect", x: 8, y: 1, w: 2, h: 1, fill: "156082" },
      ],
    }],
  });
  const entries = readZipEntries(buf);
  for (const part of [
    "[Content_Types].xml", "ppt/presentation.xml", "ppt/slideMasters/slideMaster1.xml",
    "ppt/slideLayouts/slideLayout1.xml", "ppt/theme/theme1.xml", "ppt/slides/slide1.xml",
  ]) {
    assert.ok(entries.has(part), `缺少 pptx 部件 ${part}`);
  }
  const slide = zipText(entries, "ppt/slides/slide1.xml");
  assert.match(slide, /<a:tbl>/);
  assert.equal(countMatches(slide, /<a:tc>/g), 14, "原生表格 2×2=4 + 图表降级表格 5×2=10（含标题/描述行）= 14 个单元格");
  assert.match(slide, /季度报告/);
  assert.match(slide, /矿泉水/);
  assert.match(slide, /销量/);
  assert.match(slide, /各季度走势/);
  assert.match(slide, /<a:solidFill><a:srgbClr val="156082"\/><\/a:solidFill>/);
  assert.doesNotMatch(slide, /<c:chart/, "不假装写了原生图表");
  const pres = zipText(entries, "ppt/presentation.xml");
  assert.match(pres, /<p:sldId id="256"/);
});

test("pptxFromSpec：空 slides 仍产出合法的一页空幻灯片", () => {
  const entries = readZipEntries(pptxFromSpec({ slides: [] }));
  assert.ok(entries.has("ppt/slides/slide1.xml"));
});

test("pptxFromSpec：可读本地 PNG 图片写原生 p:pic + media；不可读图片写占位文字", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "office-img-"));
  try {
    // 1x1 透明 PNG
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==", "base64");
    const file = path.join(dir, "dot.png");
    writeFileSync(file, png);
    assert.ok(readImageAsset(file));
    assert.ok(!readImageAsset(path.join(dir, "missing.png")));
    const ok = readZipEntries(pptxFromSpec({ slides: [{ elements: [{ kind: "image", path: file, x: 1, y: 1, w: 1, h: 1 }] }] }));
    assert.ok(ok.has("ppt/media/image1.png"));
    assert.equal(ok.has("[Content_Types].xml"), true);
    assert.match(zipText(ok, "[Content_Types].xml"), /Extension="png"/);
    assert.match(zipText(ok, "ppt/slides/slide1.xml"), /<p:pic>/);
    assert.match(zipText(ok, "ppt/slides/_rels/slide1.xml.rels"), /media\/image1\.png/);
    const missing = readZipEntries(pptxFromSpec({ slides: [{ elements: [{ kind: "image", path: path.join(dir, "missing.png") }] }] }));
    assert.match(zipText(missing, "ppt/slides/slide1.xml"), /\[图片: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});