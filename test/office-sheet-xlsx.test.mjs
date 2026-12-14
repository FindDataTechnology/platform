// office-sheet-xlsx 单测：用「假工作簿」钉住映射逻辑（真 exceljs 在 CI 跑）。
// 假件严格按 exceljs 的接口形状实现：worksheets / columns / eachRow(opts, cb) /
// eachCell(opts, cb) / getCell / getColumn / mergeCells / model.merges。
import { test } from "node:test";
import assert from "node:assert/strict";
import { workbookToModel, modelToWorkbook } from "../lib/office-sheet-xlsx.js";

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
      const all = Object.assign({}, data);
      for (const [addr, cell] of Object.entries(sheet.__cells || {})) {
        if (cell && cell.value !== null && cell.value !== undefined) all[addr] = cell.value;
      }
      const rows = new Map();
      for (const [ref, v] of Object.entries(all)) {
        const m = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!m) continue;
        const row = Number(m[2]);
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push([colNum(m[1]), v]);
      }
      for (const [row, cells] of rows) {
        cb(
          {
            eachCell(_opts, fn) {
              for (const [c, v] of cells) fn({ value: v }, c);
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
