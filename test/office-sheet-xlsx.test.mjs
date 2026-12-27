// office-sheet-xlsx 单测：用「假工作簿」钉住映射逻辑（真 exceljs 在 CI 跑）。
// 假件严格按 exceljs 的接口形状实现：worksheets / columns / eachRow(opts, cb) /
// eachCell(opts, cb) / getCell / getColumn / mergeCells / model.merges。
import { test } from "node:test";
import assert from "node:assert/strict";
import { workbookToModel, modelToWorkbook } from "../lib/office-sheet-xlsx.js";
import { applyOperations, validateModel } from "../lib/office-doc-model.js";

const colNum = (c) => {
  let n = 0;
  for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
};

function makeSheet(opts = {}) {
  const name = opts.name || "Sheet1";
  const data = opts.data || {};
  const widths = opts.widths || {};
  const merges = opts.merges || [];
  const columnDefs = Object.entries(widths).map(([, w]) => ({ width: w }));
  const colHandles = {};
  const sheet = {
    name,
    columns: columnDefs,
    get columnCount() {
      return columnDefs.length;
    },
    eachRow(_o, cb) {
      // 真 exceljs 会把 getCell 写进去的内容也遍历出来
      const all = new Map();
      for (const [addr, v] of Object.entries(data)) all.set(addr, { value: v });
      for (const [addr, cell] of Object.entries(sheet.__cells || {})) {
        if (cell && ((cell.value !== null && cell.value !== undefined) || cell.style !== undefined)) all.set(addr, cell);
      }
      const rows = new Map();
      for (const [ref, cell] of all) {
        const m = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!m) continue;
        const row = Number(m[2]);
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push([colNum(m[1]), cell]);
      }
      for (const [row, cells] of rows) {
        cb(
          {
            eachCell(_opts, fn) {
              for (const [c, cell] of cells) fn(cell, c);
            },
          },
          row,
        );
      }
    },
    getColumn(i) {
      if (!colHandles[i]) {
        colHandles[i] = {
          get width() {
            return columnDefs[i - 1] && columnDefs[i - 1].width;
          },
          set width(v) {
            while (columnDefs.length < i) columnDefs.push({});
            columnDefs[i - 1] = Object.assign({}, columnDefs[i - 1], { width: v });
          },
        };
      }
      return colHandles[i];
    },
    getCell(addr) {
      if (!sheet.__cells) sheet.__cells = {};
      if (!sheet.__cells[addr]) sheet.__cells[addr] = { value: null };
      return sheet.__cells[addr];
    },
    mergeCells(range) {
      if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(range)) throw new Error("bad range");
      if (!sheet.__merges) sheet.__merges = [];
      sheet.__merges.push(range);
    },
    model: { merges },
  };
  if (Array.isArray(opts.charts)) sheet.charts = opts.charts.map((c) => JSON.parse(JSON.stringify(c)));
  return sheet;
}

function makeWorkbook() {
  const sheets = [];
  return {
    get worksheets() {
      return sheets;
    },
    removeWorksheet(id) {
      const i = sheets.findIndex((s) => s.id === id);
      if (i >= 0) sheets.splice(i, 1);
    },
    addWorksheet(name) {
      const s = makeSheet({ name });
      s.id = sheets.length + 1;
      sheets.push(s);
      return s;
    },
    _sheets: sheets,
  };
}

test("workbookToModel：迁值、公式、列宽、合并", () => {
  const ws = makeSheet({
    name: "价格表",
    data: { A1: "品名", B1: 128, A2: "矿泉水", B2: { formula: "B1*2", result: 256 } },
    widths: { 1: 20, 2: 12 },
    merges: ["A1:B1"],
  });
  const model = workbookToModel({ worksheets: [ws] });
  assert.equal(model.kind, "sheet");
  const s = model.sheets[0];
  assert.equal(s.name, "价格表");
  assert.deepEqual(s.cells.A1, { v: "品名" });
  assert.deepEqual(s.cells.B1, { v: 128 });
  assert.deepEqual(s.cells.B2, { f: "B1*2" }, "公式保留为 f，不取 result");
  assert.deepEqual(s.colWidths, { A: 20, B: 12 });
  assert.deepEqual(s.merges, ["A1:B1"]);
});

test("workbookToModel：空工作簿兜底一个空 Sheet1", () => {
  const model = workbookToModel({ worksheets: [] });
  assert.equal(model.sheets.length, 1);
  assert.deepEqual(model.sheets[0].cells, {});
});

test("modelToWorkbook：模型 → 工作簿，返回写入统计", () => {
  const model = {
    kind: "sheet",
    sheets: [{ name: "S1", cells: { A1: { v: 1 }, B2: { f: "A1+1" } }, colWidths: { C: 30 }, merges: ["A1:A2"] }],
  };
  const wb = makeWorkbook();
  const stat = modelToWorkbook(model, wb);
  assert.deepEqual(stat, { sheets: 1, cells: 2 });
  const ws = wb._sheets[0];
  assert.equal(ws.getCell("A1").value, 1);
  assert.deepEqual(ws.getCell("B2").value, { formula: "A1+1" });
  assert.equal(ws.getColumn(3).width, 30);
  assert.deepEqual(ws.__merges, ["A1:A2"]);
});

test("往返：模型 → 工作簿 → 模型，值与公式不丢", () => {
  const model = {
    kind: "sheet",
    sheets: [{ name: "S", cells: { A1: { v: "x" }, B1: { f: "LEN(A1)" } }, colWidths: {}, merges: [] }],
  };
  const wb = makeWorkbook();
  modelToWorkbook(model, wb);
  const back = workbookToModel({ worksheets: wb._sheets });
  assert.deepEqual(back.sheets[0].cells.A1, { v: "x" });
  assert.deepEqual(back.sheets[0].cells.B1, { f: "LEN(A1)" });
});

test("模型 → 工作簿：坏合并范围被跳过，好的照常、单元格不受影响", () => {
  const model = {
    kind: "sheet",
    sheets: [{ name: "S", cells: { A1: { v: 1 } }, merges: ["???", "A1:B1"] }],
  };
  const wb = makeWorkbook();
  const stat = modelToWorkbook(model, wb);
  assert.equal(stat.cells, 1);
  assert.deepEqual(wb._sheets[0].__merges, ["A1:B1"]);
});

test("A1 原地修改：样式/公式/图表保留，引用校验通过", () => {
  const model = {
    kind: "sheet",
    styles: { header: { font: { bold: true }, fill: { fgColor: "FFEEEEEE" } } },
    sheets: [{
      name: "销售",
      cells: { A1: { v: 10, style: "header" }, B1: { f: "A1*2" }, C1: { f: "销售!A1+B1" } },
      charts: [{ id: "chart1", type: "bar", title: "销量", range: "销售!A1:B1", anchor: "D2", style: "header" }],
    }],
  };
  validateModel(model);

  const wb = makeWorkbook();
  const stat = modelToWorkbook(model, wb);
  assert.equal(stat.charts, 1, "图表被写入工作簿");
  const ws = wb._sheets[0];
  assert.deepEqual(ws.getCell("A1").style, { font: { bold: true }, fill: { fgColor: "FFEEEEEE" } });

  // 读回模型：命名样式、公式、图表引用都还在
  const back = workbookToModel({ worksheets: wb._sheets });
  validateModel(back);
  const cellA1 = back.sheets[0].cells.A1;
  assert.equal(cellA1.v, 10);
  assert.equal(typeof cellA1.style, "string");
  assert.deepEqual(back.styles[cellA1.style], { font: { bold: true }, fill: { fgColor: "FFEEEEEE" } });
  assert.deepEqual(back.sheets[0].cells.B1, { f: "A1*2" });
  assert.equal(back.sheets[0].charts.length, 1);
  assert.equal(back.sheets[0].charts[0].range, "销售!A1:B1");
  assert.equal(back.sheets[0].charts[0].anchor, "D2");
  assert.equal(typeof back.sheets[0].charts[0].style, "string");

  // 原地改单元格值：原样式保留，图表与公式不变，校验仍通过
  const edited = applyOperations(back, [{ op: "set_cell", cell: "A1", value: 20 }]).model;
  validateModel(edited);
  assert.equal(edited.sheets[0].cells.A1.v, 20);
  assert.equal(edited.sheets[0].cells.A1.style, cellA1.style, "改值不丢样式");
  assert.deepEqual(edited.sheets[0].cells.B1, { f: "A1*2" });
  assert.equal(edited.sheets[0].charts[0].range, "销售!A1:B1");

  // 再落回工作簿并读回：改后的值与图表/公式/样式仍在
  const wb2 = makeWorkbook();
  modelToWorkbook(edited, wb2);
  const back2 = workbookToModel({ worksheets: wb2._sheets });
  validateModel(back2);
  assert.equal(back2.sheets[0].cells.A1.v, 20);
  assert.equal(typeof back2.sheets[0].cells.A1.style, "string");
  assert.deepEqual(back2.sheets[0].cells.B1, { f: "A1*2" });
  assert.equal(back2.sheets[0].charts[0].range, "销售!A1:B1");
});

test("A2 断链：样式/图表引用缺失时模型映射拒绝，不静默丢样式", () => {
  const brokenStyle = {
    kind: "sheet",
    sheets: [{ name: "S", cells: { A1: { v: 1, style: "missing" } } }],
  };
  assert.throws(() => validateModel(brokenStyle), (e) => e.code === "BAD_MODEL" && e.location === "sheets[0].cells.A1.style");
  assert.throws(() => modelToWorkbook(brokenStyle, makeWorkbook()), (e) => e.code === "BAD_MODEL" && /不存在的样式/.test(e.message));

  const brokenChart = {
    kind: "sheet",
    sheets: [{
      name: "S",
      cells: { A1: { v: 1 } },
      charts: [{ type: "bar", range: "不存在!A1:B2" }],
    }],
  };
  assert.throws(() => validateModel(brokenChart), (e) =>
    e.code === "BAD_MODEL" && e.location === "sheets[0].charts[0].range" && /不存在的工作表/.test(e.message));
});
