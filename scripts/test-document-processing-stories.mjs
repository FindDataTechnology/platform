#!/usr/bin/env node
// lane-skip: parameterized probe -- requires --story/--scenario（无参被单元分片收集不算失败）
// document-processing 故事场景判据（product-blueprints/document-processing.yaml us-dp-edit-in-place）。
//
// 直接调用仓内真实实现执行两条验收场景，不读静态文件充数：
//   - lib/office-doc-model.js：模型受控操作 + 结构校验（样式/公式/图表引用）
//   - lib/office-sheet-xlsx.js：工作簿 ↔ 模型双向映射（注入按 exceljs 形状的假工作簿）
//   - lib/office-deck-pptx.js：幻灯片导入/导出声明式映射
//   - server/office-docs.js：真实磁盘文档仓库（保存前 validateModel，tmp + rename 原子写）
//   - server/routes/office-docs.js：真实 REST 保存（apply / replace 返回断链位置）
//
// 能力缺失 / 校验漏报 / 断链未定位时具名报红（exit 1），不伪造通过。

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateModel } from "../lib/office-doc-model.js";
import { workbookToModel, modelToWorkbook } from "../lib/office-sheet-xlsx.js";
import { importDeck, exportDeck } from "../lib/office-deck-pptx.js";
import { createOfficeDocs } from "../server/office-docs.js";
import { registerOfficeDocRoutes } from "../server/routes/office-docs.js";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-document-processing-stories.mjs --story us-dp-edit-in-place --scenario A1|A2");
  process.exit(0);
}
const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};
const expectThrows = (fn, predicate, what) => {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  if (!thrown) fail(`${what}：预期抛错但成功返回`);
  if (!predicate(thrown)) {
    fail(`${what}：错误形状不符（code=${thrown.code} location=${thrown.location} message=${thrown.message}）`);
  }
  return thrown;
};

// ── 表格假工作簿（严格按 exceljs 的接口形状，仓库既有的注入式映射边界）────────
const colNum = (letters) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);

function makeFakeSheet({ name = "Sheet1", cells = {}, widths = {}, merges = [], charts = [] } = {}) {
  const store = {};
  for (const [addr, spec] of Object.entries(cells)) {
    store[addr] = {
      value: spec?.value ?? null,
      ...(spec?.style ? { style: structuredClone(spec.style) } : {}),
    };
  }
  const columnDefs = Object.entries(widths).map(([, w]) => ({ width: w }));
  const colHandles = {};
  const sheet = {
    name,
    columns: columnDefs,
    charts: charts.map((c) => structuredClone(c)),
    model: { merges: merges.slice() },
    eachRow(_opts, cb) {
      const rows = new Map();
      for (const [ref, cell] of Object.entries(store)) {
        if (!cell || ((cell.value === null || cell.value === undefined) && cell.style === undefined)) continue;
        const m = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!m) continue;
        const row = Number(m[2]);
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push([colNum(m[1]), cell]);
      }
      for (const [row, inRow] of rows) {
        cb({ eachCell(_o, fn) { for (const [c, cell] of inRow) fn(cell, c); } }, row);
      }
    },
    getCell(addr) {
      if (!store[addr]) store[addr] = { value: null };
      return store[addr];
    },
    getColumn(i) {
      if (!colHandles[i]) {
        colHandles[i] = {
          get width() { return columnDefs[i - 1] && columnDefs[i - 1].width; },
          set width(v) {
            while (columnDefs.length < i) columnDefs.push({});
            columnDefs[i - 1] = Object.assign({}, columnDefs[i - 1], { width: v });
          },
        };
      }
      return colHandles[i];
    },
    mergeCells(range) {
      if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(range)) throw new Error(`bad range: ${range}`);
      sheet.model.merges.push(range);
    },
  };
  return sheet;
}

function makeFakeWorkbook(initialSheets = []) {
  const sheets = initialSheets.slice();
  let seq = 100;
  return {
    get worksheets() { return sheets; },
    removeWorksheet(id) { const i = sheets.findIndex((s) => s.id === id); if (i >= 0) sheets.splice(i, 1); },
    addWorksheet(name) {
      const s = makeFakeSheet({ name });
      s.id = (seq += 1);
      sheets.push(s);
      return s;
    },
  };
}

// ── 真实 REST 路由桩（只实现本路由用到的 get/post + json 体 + res 链式方法）───
function makeRouteHarness() {
  const dir = mkdtempSync(path.join(tmpdir(), "office-dp-stories-"));
  const prevDir = process.env.OFFICE_DOCS_DIR;
  process.env.OFFICE_DOCS_DIR = dir;
  const routes = [];
  const app = {
    get(p, h) { routes.push({ method: "get", pattern: p, h }); },
    post(p, h) { routes.push({ method: "post", pattern: p, h }); },
  };
  registerOfficeDocRoutes({ app });

  const match = (pattern, actual) => {
    const pp = pattern.split("/");
    const ap = actual.split("/");
    if (pp.length !== ap.length) return null;
    const params = {};
    for (let i = 0; i < pp.length; i += 1) {
      if (pp[i].startsWith(":")) params[pp[i].slice(1)] = decodeURIComponent(ap[i]);
      else if (pp[i] !== ap[i]) return null;
    }
    return params;
  };

  async function call(method, url, body) {
    const [rawPath, qs] = url.split("?");
    const route = routes.find((r) => r.method === method && match(r.pattern, rawPath));
    if (!route) return { status: 404, body: { error: "no route" } };
    const req = {
      params: match(route.pattern, rawPath),
      query: Object.fromEntries(new URLSearchParams(qs || "")),
      body,
    };
    let status = 200;
    let payload = null;
    const res = {
      status(c) { status = c; return res; },
      json(b) { payload = b; return res; },
      setHeader() { return res; },
      send(b) { payload = b; return res; },
    };
    await route.h(req, res);
    return { status, body: payload };
  }

  return {
    dir,
    call,
    cleanup() {
      if (prevDir === undefined) delete process.env.OFFICE_DOCS_DIR;
      else process.env.OFFICE_DOCS_DIR = prevDir;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ── 场景夹具（含样式、公式、跨表引用与图表的初始文档）────────────────────────
const STYLE_HEADER = { font: { bold: true }, fill: { fgColor: { argb: "FFEEEEEE" } } };
const STYLE_CHART = { font: { bold: true, color: { argb: "FF334455" } } };

function initialSheetModel() {
  const sheet = makeFakeSheet({
    name: "销售",
    cells: {
      A1: { value: "品名", style: STYLE_HEADER },
      B1: { value: 128 },
      A2: { value: "矿泉水", style: STYLE_HEADER },
      B2: { value: { formula: "B1*2", result: 256 } },
      C2: { value: { formula: "销售!B2+B1" } },
    },
    widths: { A: 20, B: 12 },
    merges: ["A1:B1"],
    charts: [{ type: "bar", title: "销量", range: "销售!A1:B2", anchor: "D2", style: STYLE_CHART }],
  });
  const model = workbookToModel({ worksheets: [sheet] });
  validateModel(model);
  return model;
}

function initialDeckModel() {
  const pages = [{
    elements: [
      { type: "text", text: "旧标题", style: "title", x: 1, y: 0.8, w: 8, h: 1 },
      {
        type: "chart", chartType: "bar", title: "销量", range: "Sheet1!A1:B4",
        series: [{ name: "Q1", values: [10, 20] }], style: "chartStyle",
        x: 1, y: 2, w: 6, h: 3,
      },
    ],
  }];
  const { model, degraded } = importDeck(pages);
  assert.deepEqual(degraded, [], "pptx 导入不应把图表记为降级");
  model.styles = {
    title: { fontSize: 28, bold: true },
    chartStyle: { font: { name: "Arial" } },
  };
  validateModel(model);
  return model;
}

const CHECKS = {
  // ── A1：含图表与公式的 xlsx/pptx 原地修改后保存 → 结构校验通过，样式/公式/图表引用仍在 ──
  "us-dp-edit-in-place.A1": async () => {
    const h = makeRouteHarness();
    try {
      // ── xlsx：映射进来的模型 → REST 原地改两个单元格 → 读回 → 再映射回工作簿 ──
      const imported = initialSheetModel();
      assert.ok(imported.styles && Object.keys(imported.styles).length >= 2, "导入模型应含命名样式表");
      assert.equal(imported.sheets[0].cells.B2.f, "B1*2");
      assert.equal(imported.sheets[0].cells.C2.f, "销售!B2+B1");
      assert.equal(imported.sheets[0].charts[0].range, "销售!A1:B2");

      const created = await h.call("post", "/api/office/docs", { kind: "sheet", title: "A1 销售表", model: imported });
      assert.equal(created.status, 201, `创建文档失败: ${JSON.stringify(created.body)}`);
      const sheetId = created.body.document.id;

      const applied = await h.call("post", `/api/office/docs/${sheetId}/apply`, {
        operations: [
          { op: "set_cell", cell: "B1", value: 256 },
          { op: "set_cell", cell: "A2", value: "苏打水" },
        ],
      });
      assert.equal(applied.status, 200, `原地修改保存失败: ${JSON.stringify(applied.body)}`);
      assert.equal(applied.body.rev, 2);
      assert.equal(applied.body.summary.length, 2);

      const gotSheet = await h.call("get", `/api/office/docs/${sheetId}`);
      assert.equal(gotSheet.status, 200);
      const sheetDoc = gotSheet.body.document;
      validateModel(sheetDoc.model); // 保存后的模型结构校验必须通过

      const s = sheetDoc.model.sheets[0];
      assert.equal(s.cells.B1.v, 256, "改过的单元格值应落盘");
      assert.equal(s.cells.A2.v, "苏打水", "第二个单元格改动应落盘");
      assert.ok(s.cells.A1.style && sheetDoc.model.styles[s.cells.A1.style], "改值后样式引用应仍可解析");
      assert.deepEqual(sheetDoc.model.styles[s.cells.A1.style], STYLE_HEADER, "单元格样式定义不丢");
      assert.equal(s.cells.A2.style, s.cells.A1.style, "未改样式的单元格保留原样式引用");
      assert.deepEqual(s.cells.B2, { f: "B1*2" }, "公式原样保留");
      assert.deepEqual(s.cells.C2, { f: "销售!B2+B1" }, "跨表公式原样保留");
      assert.equal(s.charts.length, 1, "图表仍在");
      assert.equal(s.charts[0].range, "销售!A1:B2", "图表数据引用不变");
      assert.equal(s.charts[0].anchor, "D2", "图表锚点不变");
      assert.ok(s.charts[0].style && sheetDoc.model.styles[s.charts[0].style], "图表样式引用仍可解析");
      assert.deepEqual(sheetDoc.model.styles[s.charts[0].style], STYLE_CHART);

      // 模型再映射回工作簿并读回：结构校验仍通过，公式/样式/图表引用仍在
      const wb2 = makeFakeWorkbook();
      const stat = modelToWorkbook(sheetDoc.model, wb2);
      assert.equal(stat.charts, 1, "图表应写入工作簿");
      const ws2 = wb2.worksheets[0];
      assert.equal(ws2.getCell("B1").value, 256);
      assert.deepEqual(ws2.getCell("A1").style, STYLE_HEADER);
      assert.deepEqual(ws2.getCell("B2").value, { formula: "B1*2" });
      assert.deepEqual(ws2.getCell("C2").value, { formula: "销售!B2+B1" });
      assert.equal(ws2.charts.length, 1);
      assert.equal(ws2.charts[0].range, "销售!A1:B2");
      assert.equal(ws2.charts[0].anchor, "D2");
      assert.deepEqual(ws2.charts[0].style, STYLE_CHART);

      const back = workbookToModel(wb2);
      validateModel(back);
      assert.equal(back.sheets[0].name, "销售");
      assert.equal(back.sheets[0].cells.B1.v, 256);
      assert.deepEqual(back.sheets[0].cells.B2, { f: "B1*2" });
      assert.deepEqual(back.sheets[0].cells.C2, { f: "销售!B2+B1" });
      assert.deepEqual(back.styles[back.sheets[0].cells.A1.style], STYLE_HEADER);
      assert.equal(back.sheets[0].charts.length, 1);
      assert.equal(back.sheets[0].charts[0].range, "销售!A1:B2");
      assert.equal(back.sheets[0].charts[0].anchor, "D2");
      assert.deepEqual(back.styles[back.sheets[0].charts[0].style], STYLE_CHART);

      // ── pptx：导入含图表与样式的页 → REST 原地改文本 → 读回 → 导出声明式描述 ──
      const deckModel = initialDeckModel();
      const deckCreated = await h.call("post", "/api/office/docs", { kind: "deck", title: "A1 幻灯片", model: deckModel });
      assert.equal(deckCreated.status, 201, `创建 deck 失败: ${JSON.stringify(deckCreated.body)}`);
      const deckId = deckCreated.body.document.id;

      const deckApplied = await h.call("post", `/api/office/docs/${deckId}/apply`, {
        operations: [{ op: "set_slide_text", slide: 0, element: 0, text: "新标题" }],
      });
      assert.equal(deckApplied.status, 200, `deck 原地改文本保存失败: ${JSON.stringify(deckApplied.body)}`);

      const gotDeck = await h.call("get", `/api/office/docs/${deckId}`);
      const savedDeck = gotDeck.body.document;
      validateModel(savedDeck.model);
      const slide = savedDeck.model.slides[0];
      assert.equal(slide.elements[0].text, "新标题");
      assert.equal(slide.elements[0].style, "title", "改文本不丢样式引用");
      assert.deepEqual(savedDeck.model.styles.title, { fontSize: 28, bold: true });
      assert.equal(slide.elements[1].type, "chart", "图表元素仍在");
      assert.equal(slide.elements[1].chartType, "bar");
      assert.equal(slide.elements[1].range, "Sheet1!A1:B4", "图表引用不变");
      assert.deepEqual(slide.elements[1].series, [{ name: "Q1", values: [10, 20] }]);
      assert.equal(slide.elements[1].style, "chartStyle");
      assert.deepEqual(savedDeck.model.styles.chartStyle, { font: { name: "Arial" } });

      const { spec, skipped } = exportDeck(savedDeck.model);
      assert.deepEqual(skipped, [], "导出不应把图表/文本记为 skipped");
      const outText = spec.slides[0].elements[0];
      const outChart = spec.slides[0].elements[1];
      assert.equal(outText.kind, "text");
      assert.equal(outText.text, "新标题");
      assert.equal(outText.style, "title");
      assert.equal(outChart.kind, "chart");
      assert.equal(outChart.chartType, "bar");
      assert.equal(outChart.range, "Sheet1!A1:B4");
      assert.deepEqual(outChart.series, [{ name: "Q1", values: [10, 20] }]);
      assert.equal(outChart.style, "chartStyle");

      return "xlsx 改 B1/A2 保存后 rev=2 且样式/公式/跨表引用/图表(range=销售!A1:B2,anchor=D2) 往返仍在；pptx 改文本后样式保留、图表(range=Sheet1!A1:B4,series) 未被跳过";
    } finally {
      h.cleanup();
    }
  },

  // ── A2：引用不存在的样式/引用 → 保存失败并指出断链位置，不产出损坏文档 ──
  "us-dp-edit-in-place.A2": async () => {
    const h = makeRouteHarness();
    try {
      const created = await h.call("post", "/api/office/docs", { kind: "sheet", title: "A2 原表", model: initialSheetModel() });
      assert.equal(created.status, 201);
      const sheetId = created.body.document.id;
      const original = (await h.call("get", `/api/office/docs/${sheetId}`)).body.document;
      const sheetFile = path.join(h.dir, `${sheetId}.json`);
      const rawBefore = readFileSync(sheetFile, "utf8");
      const filesBefore = readdirSync(h.dir).sort();

      // 1) 不存在的样式引用：校验失败并报告精确位置；路由 400；原文档不变
      const brokenStyle = structuredClone(original.model);
      brokenStyle.sheets[0].cells.A1.style = "ghost";
      expectThrows(() => validateModel(brokenStyle), (e) =>
        e.code === "BAD_MODEL" && e.location === "sheets[0].cells.A1.style" && /ghost/.test(e.message)
        && Array.isArray(e.errors) && e.errors.some((x) => x.code === "BROKEN_STYLE_REF" && x.location === "sheets[0].cells.A1.style"),
      "样式断链校验");
      const r1 = await h.call("post", `/api/office/docs/${sheetId}/replace`, { model: brokenStyle });
      assert.equal(r1.status, 400, "断链样式保存必须 400");
      assert.equal(r1.body.location, "sheets[0].cells.A1.style");
      assert.match(String(r1.body.error), /ghost/);
      assert.ok(Array.isArray(r1.body.errors) && r1.body.errors.length >= 1, "错误响应应带完整错误清单");

      // 1b) 通过受控操作把样式改成不存在的引用：同样在保存前被拒
      const r1b = await h.call("post", `/api/office/docs/${sheetId}/apply`, {
        operations: [{ op: "set_cell", cell: "A1", value: 1, style: "ghost" }],
      });
      assert.equal(r1b.status, 400, "断链样式操作保存必须 400");
      assert.equal(r1b.body.location, "sheets[0].cells.A1.style");
      assert.match(String(r1b.body.error), /ghost/);

      // 2) 公式引用不存在的工作表：apply 保存被拒并定位到公式字段
      const r2 = await h.call("post", `/api/office/docs/${sheetId}/apply`, {
        operations: [{ op: "set_cell", cell: "B1", formula: "Ghost!A1*2" }],
      });
      assert.equal(r2.status, 400, "断链公式保存必须 400");
      assert.equal(r2.body.location, "sheets[0].cells.B1.f");
      assert.match(String(r2.body.error), /Ghost/);

      // 3) 图表引用不存在的工作表：replace 保存被拒并定位到图表 range
      const brokenChart = structuredClone(original.model);
      brokenChart.sheets[0].charts[0].range = "Ghost!A1:B2";
      expectThrows(() => validateModel(brokenChart), (e) =>
        e.code === "BAD_MODEL" && e.location === "sheets[0].charts[0].range" && /Ghost/.test(e.message),
      "图表断链校验");
      const r3 = await h.call("post", `/api/office/docs/${sheetId}/replace`, { model: brokenChart });
      assert.equal(r3.status, 400, "断链图表保存必须 400");
      assert.equal(r3.body.location, "sheets[0].charts[0].range");
      assert.match(String(r3.body.error), /Ghost/);

      // 原文档保持不变：rev、模型、磁盘内容、目录清单（无 tmp 残留）
      const afterSheet = (await h.call("get", `/api/office/docs/${sheetId}`)).body.document;
      assert.equal(afterSheet.rev, original.rev, "校验失败不改 rev");
      assert.deepEqual(afterSheet.model, original.model, "原模型一个字节都不动");
      assert.equal(readFileSync(sheetFile, "utf8"), rawBefore, "磁盘文件未被改写");
      assert.deepEqual(readdirSync(h.dir).sort(), filesBefore, "不留下 tmp 文件");

      // 4) 直接走文档仓库保存坏模型：拒绝且不落盘（真 fs 验证）
      const repoDir = path.join(h.dir, "direct-repo");
      const docs = createOfficeDocs({ dir: repoDir });
      const saved = docs.save({ kind: "sheet", title: "直存", model: original.model });
      const directRawBefore = readFileSync(path.join(repoDir, `${saved.id}.json`), "utf8");
      expectThrows(() => docs.save({ id: saved.id, kind: "sheet", model: brokenStyle }), (e) =>
        e.code === "BAD_MODEL" && e.location === "sheets[0].cells.A1.style",
      "仓库直存断链校验");
      assert.equal(readFileSync(path.join(repoDir, `${saved.id}.json`), "utf8"), directRawBefore);
      assert.deepEqual(readdirSync(repoDir), [`${saved.id}.json`], "失败保存不留下 tmp/新文件");
      assert.equal(docs.read(saved.id).rev, saved.rev);

      // 5) pptx（deck）：不存在的样式 / 非法图表引用同样被拒并定位，原文档不变
      const deckCreated = await h.call("post", "/api/office/docs", { kind: "deck", title: "A2 幻灯片", model: initialDeckModel() });
      assert.equal(deckCreated.status, 201);
      const deckId = deckCreated.body.document.id;
      const originalDeck = (await h.call("get", `/api/office/docs/${deckId}`)).body.document;
      const deckFile = path.join(h.dir, `${deckId}.json`);
      const deckRawBefore = readFileSync(deckFile, "utf8");

      const brokenDeckStyle = structuredClone(originalDeck.model);
      brokenDeckStyle.slides[0].elements[0].style = "ghost";
      expectThrows(() => validateModel(brokenDeckStyle), (e) =>
        e.code === "BAD_MODEL" && e.location === "slides[0].elements[0].style" && /ghost/.test(e.message),
      "deck 样式断链校验");
      const d1 = await h.call("post", `/api/office/docs/${deckId}/replace`, { model: brokenDeckStyle });
      assert.equal(d1.status, 400, "deck 断链样式保存必须 400");
      assert.equal(d1.body.location, "slides[0].elements[0].style");
      assert.match(String(d1.body.error), /ghost/);

      const brokenDeckChart = structuredClone(originalDeck.model);
      brokenDeckChart.slides[0].elements[1].range = "Sheet1!A0:B4";
      expectThrows(() => validateModel(brokenDeckChart), (e) =>
        e.code === "BAD_MODEL" && e.location === "slides[0].elements[1].range",
      "deck 图表断链校验");
      const d2 = await h.call("post", `/api/office/docs/${deckId}/replace`, { model: brokenDeckChart });
      assert.equal(d2.status, 400, "deck 断链图表保存必须 400");
      assert.equal(d2.body.location, "slides[0].elements[1].range");

      const afterDeck = (await h.call("get", `/api/office/docs/${deckId}`)).body.document;
      assert.equal(afterDeck.rev, originalDeck.rev);
      assert.deepEqual(afterDeck.model, originalDeck.model, "deck 原模型不变");
      assert.equal(readFileSync(deckFile, "utf8"), deckRawBefore);
      assert.deepEqual(readdirSync(h.dir).sort(), [...filesBefore, "direct-repo", `${deckId}.json`].sort(), "无 tmp 残留");

      return "xlsx 断链样式(sheets[0].cells.A1.style)/公式(sheets[0].cells.B1.f)/图表(sheets[0].charts[0].range) 与 deck 断链样式(slides[0].elements[0].style)/图表(slides[0].elements[1].range) 均 400 定位，原文档 rev/模型/磁盘内容不变且无 tmp";
    } finally {
      h.cleanup();
    }
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
try {
  const detail = await check();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  fail(err?.message || String(err));
}