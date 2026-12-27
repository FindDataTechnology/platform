// ai-editable-office-docs 1.x 的模型层单测（node --test 本机可跑）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyModel, applyOperations, expandRange, validateModel, isValidCellRef,
} from "../lib/office-doc-model.js";

test("emptyModel 有对应 kind 的形状；未知 kind 抛错", () => {
  assert.deepEqual(emptyModel("sheet").sheets[0].cells, {});
  assert.equal(emptyModel("doc").blocks.length, 0);
  assert.equal(emptyModel("deck").slides.length, 0);
  assert.throws(() => emptyModel("pdf"), (e) => e.code === "BAD_KIND");
});

test("set_cell 设值/设公式，且不可变（原模型不动）", () => {
  const m = emptyModel("sheet");
  const r1 = applyOperations(m, [{ op: "set_cell", cell: "A1", value: 42 }]);
  assert.deepEqual(r1.model.sheets[0].cells.A1, { v: 42 });
  assert.deepEqual(m.sheets[0].cells, {}, "原模型必须不变");
  const r2 = applyOperations(r1.model, [{ op: "set_cell", cell: "B1", formula: "A1*2" }]);
  assert.deepEqual(r2.model.sheets[0].cells.B1, { f: "A1*2" });
  assert.deepEqual(r1.model.sheets[0].cells.B1, undefined, "前一个模型不变");
});

test("set_cell 拒绝非法单元格引用", () => {
  assert.throws(() => applyOperations(emptyModel("sheet"), [{ op: "set_cell", cell: "1A", value: 1 }]),
    (e) => e.code === "BAD_OPERATION");
  assert.equal(isValidCellRef("AA100"), true);
  assert.equal(isValidCellRef("A0"), false);
});

test("set_range_formula 覆盖整个区域", () => {
  const r = applyOperations(emptyModel("sheet"), [{ op: "set_range_formula", range: "A1:B2", formula: "1" }]);
  const cells = r.model.sheets[0].cells;
  assert.deepEqual(Object.keys(cells).sort(), ["A1", "A2", "B1", "B2"]);
});

test("expandRange 防超大区域", () => {
  assert.deepEqual(expandRange("A1", "B2"), ["A1", "B1", "A2", "B2"]);
  assert.throws(() => expandRange("A1", "ZZ9999"), (e) => /区域过大/.test(e.message));
});

test("doc: replace_text / insert_block", () => {
  const m = { kind: "doc", blocks: [{ text: "旧" }, { text: "第二段" }] };
  const r = applyOperations(m, [{ op: "replace_text", block: 0, text: "新" }]);
  assert.equal(r.model.blocks[0].text, "新");
  assert.equal(m.blocks[0].text, "旧", "不可变");
  const r2 = applyOperations(r.model, [{ op: "insert_block", at: 1, text: "插入" }]);
  assert.deepEqual(r2.model.blocks.map((b) => b.text), ["新", "插入", "第二段"]);
  assert.throws(() => applyOperations(m, [{ op: "replace_text", block: 9, text: "x" }]), (e) => e.code === "BAD_OPERATION");
  assert.throws(() => applyOperations(m, [{ op: "insert_block", at: 99 }]), (e) => e.code === "BAD_OPERATION");
});

test("deck: add_slide / add_slide_element", () => {
  const m = emptyModel("deck");
  const r = applyOperations(m, [{ op: "add_slide" }]);
  assert.equal(r.model.slides.length, 1);
  const r2 = applyOperations(r.model, [{ op: "add_slide_element", slide: 0, element: { type: "text", text: "标题" } }]);
  assert.equal(r2.model.slides[0].elements[0].text, "标题");
  assert.equal(r.model.slides[0].elements.length, 0, "不可变");
  assert.throws(() => applyOperations(m, [{ op: "add_slide_element", slide: 0, element: { type: "text" } }]),
    (e) => e.code === "BAD_OPERATION");
});

test("applyOperations：批量原子性 + 变更摘要", () => {
  const m = emptyModel("sheet");
  const r = applyOperations(m, [
    { op: "set_cell", cell: "A1", value: 1 },
    { op: "set_cell", cell: "A2", formula: "A1+1" },
  ]);
  assert.equal(r.summary.length, 2);
  assert.match(r.summary[0], /A1/);
  // 第二条非法 ⇒ 整体失败，原模型一个字节都不动
  assert.throws(() => applyOperations(m, [
    { op: "set_cell", cell: "A1", value: 1 },
    { op: "set_cell", cell: "坏", value: 2 },
  ]));
  assert.deepEqual(m.sheets[0].cells, {});
});

test("未知操作 / 空操作集被拒（绝不静默跳过）", () => {
  assert.throws(() => applyOperations(emptyModel("doc"), [{ op: "explode" }]), (e) => /未知操作/.test(e.message));
  assert.throws(() => applyOperations(emptyModel("doc"), []), (e) => e.code === "BAD_OPERATION");
});

test("跨 kind 的操作被拒", () => {
  assert.throws(() => applyOperations(emptyModel("doc"), [{ op: "set_cell", cell: "A1", value: 1 }]),
    (e) => /只适用于 sheet/.test(e.message));
  assert.throws(() => applyOperations(emptyModel("sheet"), [{ op: "add_slide" }]),
    (e) => /只适用于 deck/.test(e.message));
});

test("validateModel 拦下形状不对的模型", () => {
  assert.throws(() => validateModel({ kind: "sheet" }), (e) => e.code === "BAD_MODEL");
  assert.throws(() => validateModel({ kind: "nope", sheets: [] }), (e) => e.code === "BAD_MODEL");
  assert.equal(validateModel(emptyModel("deck")).kind, "deck");
});

test("set_cell / set_range_formula 保留原有样式；可显式覆盖", () => {
  const m = {
    kind: "sheet",
    styles: { h: { bold: true }, n: { italic: true } },
    sheets: [{ name: "S", cells: { A1: { v: 1, style: "h" }, B1: { f: "A1", style: "h" } } }],
  };
  const r1 = applyOperations(m, [{ op: "set_cell", cell: "A1", value: 2 }]);
  assert.deepEqual(r1.model.sheets[0].cells.A1, { v: 2, style: "h" });
  const r2 = applyOperations(m, [{ op: "set_cell", cell: "A1", value: 2, style: "n" }]);
  assert.deepEqual(r2.model.sheets[0].cells.A1, { v: 2, style: "n" });
  const r3 = applyOperations(m, [{ op: "set_range_formula", range: "A1:B1", formula: "9" }]);
  assert.deepEqual(r3.model.sheets[0].cells.A1, { f: "9", style: "h" });
  assert.deepEqual(r3.model.sheets[0].cells.B1, { f: "9", style: "h" });
});

test("deck: set_slide_text 原地改文本，样式与图表元素保留", () => {
  const m = {
    kind: "deck",
    styles: { title: { fontSize: 20 } },
    slides: [{
      elements: [
        { type: "text", text: "旧", style: "title" },
        { type: "chart", chartType: "bar", range: "Sheet1!A1:B2", series: [{ values: [1, 2] }], style: "title" },
      ],
    }],
  };
  const r = applyOperations(m, [{ op: "set_slide_text", slide: 0, element: 0, text: "新" }]);
  validateModel(r.model);
  assert.equal(r.model.slides[0].elements[0].text, "新");
  assert.equal(r.model.slides[0].elements[0].style, "title");
  assert.equal(r.model.slides[0].elements[1].type, "chart");
  assert.equal(r.model.slides[0].elements[1].range, "Sheet1!A1:B2");
  assert.equal(m.slides[0].elements[0].text, "旧", "不可变");
  assert.throws(() => applyOperations(m, [{ op: "set_slide_text", slide: 0, element: 1, text: "x" }]),
    (e) => e.code === "BAD_OPERATION");
});

test("A1/A2 结构校验：公式/图表/样式引用正确则过，断链指出位置", () => {
  const okSheet = {
    kind: "sheet",
    styles: { header: { bold: true } },
    sheets: [
      {
        name: "数据",
        cells: { A1: { v: 1, style: "header" }, B1: { f: "A1*2" }, C1: { f: "SUM(数据!A1:B1)" } },
        charts: [{ type: "bar", range: "数据!A1:B1", anchor: "D2", style: "header" }],
      },
      { name: "汇总", cells: { A1: { f: "数据!B1+1" } } },
    ],
  };
  assert.equal(validateModel(okSheet), okSheet);

  const badStyle = structuredClone(okSheet);
  badStyle.sheets[0].cells.A1.style = "missing";
  assert.throws(() => validateModel(badStyle), (e) =>
    e.code === "BAD_MODEL" && e.location === "sheets[0].cells.A1.style" && /missing/.test(e.message));

  const badFormula = structuredClone(okSheet);
  badFormula.sheets[1].cells.A1.f = "Ghost!A1+1";
  assert.throws(() => validateModel(badFormula), (e) =>
    e.code === "BAD_MODEL" && e.location === "sheets[1].cells.A1.f" && /Ghost/.test(e.message));

  const badChart = structuredClone(okSheet);
  badChart.sheets[0].charts[0].range = "Ghost!A1:B2";
  assert.throws(() => validateModel(badChart), (e) =>
    e.code === "BAD_MODEL" && e.location === "sheets[0].charts[0].range" && /Ghost/.test(e.message));

  const badCellRef = structuredClone(okSheet);
  badCellRef.sheets[0].cells.B1.f = "A0*2";
  assert.throws(() => validateModel(badCellRef), (e) =>
    e.code === "BAD_MODEL" && e.location === "sheets[0].cells.B1.f" && /A0/.test(e.message));

  assert.ok(validateModel({ kind: "doc", blocks: [{ text: "标题", style: "heading-1" }, { text: "正文" }] }));
  assert.throws(() => validateModel({ kind: "doc", blocks: [{ text: "x", style: "missing" }] }), (e) =>
    e.code === "BAD_MODEL" && e.location === "blocks[0].style");

  const okDeck = {
    kind: "deck",
    styles: { title: { fontSize: 20 } },
    slides: [{
      elements: [
        { type: "text", text: "x", style: "title" },
        { type: "chart", chartType: "bar", range: "Sheet1!A1:B2", series: [{ name: "s", values: [1] }], style: "title" },
      ],
    }],
  };
  assert.equal(validateModel(okDeck), okDeck);
  const badDeck = structuredClone(okDeck);
  badDeck.slides[0].elements[0].style = "missing";
  assert.throws(() => validateModel(badDeck), (e) =>
    e.code === "BAD_MODEL" && e.location === "slides[0].elements[0].style" && /missing/.test(e.message));
  const badDeckChart = structuredClone(okDeck);
  badDeckChart.slides[0].elements[1].range = "Sheet1!A0:B2";
  assert.throws(() => validateModel(badDeckChart), (e) =>
    e.code === "BAD_MODEL" && e.location === "slides[0].elements[1].range");
});

// ── 1.3 文档仓库（真 fs，用 tmp 目录）──────────────────────────────────────
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOfficeDocs, isValidDocId, newDocId } from "../server/office-docs.js";

test("仓库：存→读回一致，rev 递增", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "office-"));
  try {
    const docs = createOfficeDocs({ dir });
    const m = emptyModel("sheet");
    m.sheets[0].cells.A1 = { v: 1 };
    const saved = docs.save({ kind: "sheet", title: "价格表", model: m });
    assert.ok(isValidDocId(saved.id));
    const back = docs.read(saved.id);
    assert.equal(back.title, "价格表");
    assert.deepEqual(back.model.sheets[0].cells.A1, { v: 1 });
    const saved2 = docs.save({ id: saved.id, kind: "sheet", model: { ...m, sheets: [{ name: "S", cells: { A1: { v: 2 } } }] } });
    assert.equal(saved2.rev, 2);
    assert.equal(docs.read(saved.id).model.sheets[0].cells.A1.v, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("仓库：非法 id / 非法模型被拒，且不落盘", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "office-"));
  try {
    const docs = createOfficeDocs({ dir });
    assert.throws(() => docs.save({ id: "../../etc/passwd", kind: "doc", model: emptyModel("doc") }),
      (e) => e.code === "BAD_ID");
    assert.throws(() => docs.save({ kind: "doc", model: { kind: "doc" } }), (e) => e.code === "BAD_MODEL");
    assert.deepEqual(readdirSync(dir), [], "失败不能留下文件（含 tmp）");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("仓库：断链模型被拒且不落盘，已有文档保持不变", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "office-"));
  try {
    const docs = createOfficeDocs({ dir });
    const model = {
      kind: "sheet",
      styles: { header: { bold: true } },
      sheets: [{
        name: "S",
        cells: { A1: { v: 1, style: "header" }, B1: { f: "A1*2" } },
        charts: [{ type: "bar", range: "S!A1:B1" }],
      }],
    };
    const saved = docs.save({ kind: "sheet", title: "表", model });
    const before = docs.read(saved.id);

    const broken = structuredClone(before.model);
    broken.sheets[0].cells.A1.style = "missing";
    broken.sheets[0].charts[0].range = "Ghost!A1:B1";
    assert.throws(() => docs.save({ id: saved.id, kind: "sheet", model: broken }), (e) =>
      e.code === "BAD_MODEL" && e.location === "sheets[0].cells.A1.style" && e.errors.length >= 2);

    const after = docs.read(saved.id);
    assert.equal(after.rev, before.rev, "校验失败不改 rev");
    assert.deepEqual(after.model, before.model, "原文档一个字节都不动");
    assert.deepEqual(readdirSync(dir), [`${saved.id}.json`], "不能留下 tmp 文件");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("仓库：读不存在/坏文件返回 null；list 不含模型本体；remove 生效", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "office-"));
  try {
    const docs = createOfficeDocs({ dir });
    assert.equal(docs.read("doc_notexist000"), null);
    const s = docs.save({ kind: "deck", model: emptyModel("deck") });
    const rows = docs.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].model, undefined, "list 不带模型本体");
    assert.equal(docs.remove(s.id), true);
    assert.equal(docs.list().length, 0);
    assert.match(newDocId("sheet"), /^sheet_[A-Za-z0-9_-]+$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("doc 模型：table/chart 块通过校验；非法表格/图表断链带位置拒绝", () => {
  const ok = {
    kind: "doc",
    blocks: [
      { text: "标题", style: "heading-1" },
      { type: "table", header: true, rows: [["品名", "数量"], ["矿泉水", 12], ["饼干", 3]] },
      { type: "chart", chartType: "bar", title: "销量", categories: ["Q1"], series: [{ name: "销量", values: [10] }] },
      { type: "chart", description: "只有文字描述的图表" },
    ],
  };
  assert.doesNotThrow(() => validateModel(ok));

  const emptyRows = { kind: "doc", blocks: [{ type: "table", rows: [] }] };
  assert.throws(() => validateModel(emptyRows), (e) => e.code === "BAD_MODEL" && e.location === "blocks[0].rows");

  const badCell = { kind: "doc", blocks: [{ type: "table", rows: [["a", { nested: 1 }]] }] };
  assert.throws(() => validateModel(badCell), (e) => e.code === "BAD_MODEL" && e.location === "blocks[0].rows[0][1]");

  const badChart = { kind: "doc", blocks: [{ type: "chart", series: "not-array" }] };
  assert.throws(() => validateModel(badChart), (e) => e.code === "BAD_MODEL" && e.location === "blocks[0].series");

  const noBody = { kind: "doc", blocks: [{ type: "chart", chartType: "bar" }] };
  assert.throws(() => validateModel(noBody), (e) => e.code === "BAD_MODEL" && e.location === "blocks[0].title");
});

test("replace_text 只改文本块：表格/图表块明确拒绝，不静默改成空文本", () => {
  const m = {
    kind: "doc",
    blocks: [{ text: "段落" }, { type: "table", rows: [["a", "b"]] }],
  };
  const r = applyOperations(m, [{ op: "replace_text", block: 0, text: "新段落" }]);
  assert.equal(r.model.blocks[0].text, "新段落");
  assert.throws(
    () => applyOperations(m, [{ op: "replace_text", block: 1, text: "x" }]),
    (e) => e.code === "BAD_OPERATION" && /table/.test(e.message),
  );
});

test("deck 模型：table 元素通过校验，坏 rows 带位置拒绝", () => {
  const ok = { kind: "deck", slides: [{ elements: [{ type: "table", rows: [["a", 1], ["b", null]] }] }] };
  assert.doesNotThrow(() => validateModel(ok));
  const bad = { kind: "deck", slides: [{ elements: [{ type: "table", rows: "oops" }] }] };
  assert.throws(() => validateModel(bad), (e) => e.code === "BAD_MODEL" && e.location === "slides[0].elements[0].rows");
  const badCell = { kind: "deck", slides: [{ elements: [{ type: "table", rows: [[{ x: 1 }]] }] }] };
  assert.throws(() => validateModel(badCell), (e) => e.code === "BAD_MODEL" && e.location === "slides[0].elements[0].rows[0][0]");
});
