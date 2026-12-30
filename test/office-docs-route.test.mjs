// server/routes/office-docs.js 的轻量接口测试：用一个最小 express 桩跑真路由。
// 目的：钉住「AI 提案不落库 / 批准才落库 / 导出缺依赖回 501」这三条行为。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerOfficeDocRoutes } from "../server/routes/office-docs.js";

/** 极简 express 桩：只支持本路由用到的 get/post + json 体 + res 链式方法。 */
function miniApp() {
  const routes = [];
  const app = {
    get(p, h) { routes.push({ method: "get", path: p, h }); },
    post(p, h) { routes.push({ method: "post", path: p, h }); },
  };
  async function call(method, url, body) {
    const [rawPath, qs] = url.split("?");
    const route = routes.find((r) => r.method === method && match(r.path, rawPath));
    if (!route) return { status: 404, body: { error: "no route" } };
    const params = match(route.path, rawPath);
    const req = { params, query: Object.fromEntries(new URLSearchParams(qs || "")), body };
    let status = 200;
    let payload = null;
    let headers = {};
    const res = {
      status(c) { status = c; return res; },
      json(b) { payload = b; return res; },
      setHeader(k, v) { headers[k] = v; },
      send(b) { payload = b; return res; },
    };
    await route.h(req, res);
    return { status, body: payload, headers };
  }
  return { app, call };
}

function match(pattern, actual) {
  const pp = pattern.split("/");
  const ap = actual.split("/");
  if (pp.length !== ap.length) return null;
  const params = {};
  for (let i = 0; i < pp.length; i += 1) {
    if (pp[i].startsWith(":")) params[pp[i].slice(1)] = decodeURIComponent(ap[i]);
    else if (pp[i] !== ap[i]) return null;
  }
  return params;
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "office-route-"));
  process.env.OFFICE_DOCS_DIR = dir;
  const { app, call } = miniApp();
  registerOfficeDocRoutes({ app });
  return { call, cleanup: () => { delete process.env.OFFICE_DOCS_DIR; rmSync(dir, { recursive: true, force: true }); } };
}

test("建文档 → 列表 → 读回", async () => {
  const s = setup();
  try {
    const c = await s.call("post", "/api/office/docs", { kind: "sheet", title: "T", model: { kind: "sheet", sheets: [{ name: "S", cells: {} }] } });
    assert.equal(c.status, 201);
    const id = c.body.document.id;
    const list = await s.call("get", "/api/office/docs");
    assert.equal(list.body.documents.length, 1);
    const got = await s.call("get", `/api/office/docs/${id}`);
    assert.equal(got.body.document.title, "T");
  } finally { s.cleanup(); }
});

test("AI 提案不落库；拒绝后模型不变；批准后才变", async () => {
  const s = setup();
  try {
    const created = await s.call("post", "/api/office/docs", { kind: "sheet", title: "P", model: { kind: "sheet", sheets: [{ name: "S", cells: {} }] } });
    const id = created.body.document.id;

    const p = await s.call("post", `/api/office/docs/${id}/propose`, { operations: [{ op: "set_cell", cell: "A1", value: 7 }] });
    assert.equal(p.status, 201);
    assert.ok(p.body.proposal.summary.length);
    const before = await s.call("get", `/api/office/docs/${id}`);
    assert.deepEqual(before.body.document.model.sheets[0].cells, {}, "提案不得落库");

    const rej = await s.call("post", `/api/office/proposals/${p.body.proposal.id}/decide`, { approve: false });
    assert.equal(rej.body.approved, false);
    const afterRej = await s.call("get", `/api/office/docs/${id}`);
    assert.deepEqual(afterRej.body.document.model.sheets[0].cells, {}, "拒绝后模型不变");

    const p2 = await s.call("post", `/api/office/docs/${id}/propose`, { operations: [{ op: "set_cell", cell: "A1", value: 7 }] });
    const ok = await s.call("post", `/api/office/proposals/${p2.body.proposal.id}/decide`, { approve: true });
    assert.equal(ok.body.approved, true);
    const after = await s.call("get", `/api/office/docs/${id}`);
    assert.equal(after.body.document.model.sheets[0].cells.A1.v, 7, "批准后落库");
  } finally { s.cleanup(); }
});

test("非法操作提 400，且不产生提案", async () => {
  const s = setup();
  try {
    const created = await s.call("post", "/api/office/docs", { kind: "sheet", title: "X", model: { kind: "sheet", sheets: [{ name: "S", cells: {} }] } });
    const id = created.body.document.id;
    const bad = await s.call("post", `/api/office/docs/${id}/propose`, { operations: [{ op: "set_cell", cell: "??", value: 1 }] });
    assert.equal(bad.status, 400);
    const list = await s.call("get", `/api/office/proposals?docId=${id}`);
    assert.equal(list.body.proposals.length, 0);
  } finally { s.cleanup(); }
});

test("kind 非法被拒 400", async () => {
  const s = setup();
  try {
    const c = await s.call("post", "/api/office/docs", { kind: "pdf", model: {} });
    assert.equal(c.status, 400);
  } finally { s.cleanup(); }
});

test("A2 断链保存：400 指出断链位置，且不产出损坏文档", async () => {
  const s = setup();
  try {
    const model = {
      kind: "sheet",
      styles: { header: { bold: true } },
      sheets: [{
        name: "S",
        cells: { A1: { v: 1, style: "header" }, B1: { f: "A1*2" } },
        charts: [{ type: "bar", range: "S!A1:B1" }],
      }],
    };
    const created = await s.call("post", "/api/office/docs", { kind: "sheet", title: "A", model });
    assert.equal(created.status, 201);
    const id = created.body.document.id;

    const brokenStyle = structuredClone(model);
    brokenStyle.sheets[0].cells.A1.style = "ghost";
    const r1 = await s.call("post", `/api/office/docs/${id}/replace`, { model: brokenStyle });
    assert.equal(r1.status, 400);
    assert.equal(r1.body.location, "sheets[0].cells.A1.style");
    assert.match(String(r1.body.error), /ghost/);

    const r2 = await s.call("post", `/api/office/docs/${id}/apply`, {
      operations: [{ op: "set_cell", cell: "B1", formula: "Ghost!A1+1" }],
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.body.location, "sheets[0].cells.B1.f");
    assert.match(String(r2.body.error), /Ghost/);

    const got = await s.call("get", `/api/office/docs/${id}`);
    assert.equal(got.body.document.rev, 1, "校验失败不落库");
    assert.equal(got.body.document.model.sheets[0].cells.A1.style, "header");
    assert.equal(got.body.document.model.sheets[0].cells.B1.f, "A1*2");
    assert.equal(got.body.document.model.sheets[0].charts[0].range, "S!A1:B1", "图表仍在");
  } finally { s.cleanup(); }
});

test("导出：依赖未安装时明确 501，不假装成功", async () => {
  const s = setup();
  try {
    const created = await s.call("post", "/api/office/docs", { kind: "sheet", title: "E", model: { kind: "sheet", sheets: [{ name: "S", cells: { A1: { v: 1 } } }] } });
    const id = created.body.document.id;
    const ex = await s.call("post", `/api/office/docs/${id}/export`);
    // 本机未装 exceljs → 501；若 CI 装了则是 200 二进制。两种都合法，但不能是 500 或静默成功。
    assert.ok([200, 501].includes(ex.status), `导出应是 200 或 501，实际 ${ex.status}`);
    if (ex.status === 501) assert.match(String(ex.body.error), /依赖未安装/);
  } finally { s.cleanup(); }
});