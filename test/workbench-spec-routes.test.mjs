// facet/workbench-spec-routes.js 单测（add-workbench-runtime 4.1）：
// 两个宿主读同一份 spec 目录；列表只给摘要，单份返回原 spec + digest；未知 id 404；损坏文件不进列表。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerWorkbenchSpecRoutes, loadWorkbenchSpecs } from "../facet/workbench-spec-routes.js";

function fakeApp() {
  const routes = new Map();
  return {
    get: (p, h) => routes.set(`GET ${p}`, h),
    call(method, p) {
      for (const [key, h] of routes.entries()) {
        const [m, pattern] = key.split(" ");
        if (m !== method) continue;
        const ps = pattern.split("/");
        const es = p.split("/");
        if (ps.length !== es.length) continue;
        const params = {};
        let matched = true;
        for (let i = 0; i < ps.length; i += 1) {
          if (ps[i].startsWith(":")) params[ps[i].slice(1)] = es[i];
          else if (ps[i] !== es[i]) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
        const res = fakeRes();
        h({ query: {}, params }, res);
        return res.result();
      }
      throw new Error(`no route ${method} ${p}`);
    },
  };
}

function fakeRes() {
  let status = 200;
  let body = null;
  const headers = {};
  return {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(n) {
      status = n;
      return this;
    },
    json(v) {
      body = v;
      return this;
    },
    sendStatus(n) {
      status = n;
      return this;
    },
    result() {
      return { status, body, headers };
    },
  };
}

function spec(id, extra = {}) {
  return {
    schema: "workbench-spec/1",
    id,
    title: `T ${id}`,
    surface: "dashboard",
    groups: [{ id: "g1", widgets: [{ id: "w1", type: "text", text: "hello" }] }],
    ...extra,
  };
}

function tmpDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-specs-"));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

test("GET /api/workbench-specs 返回摘要列表并带 digest", () => {
  const dir = tmpDir({ "a.json": spec("alpha"), "b.json": spec("beta", { surface: "workbench", groups: [{ id: "g1", widgets: [] }, { id: "g2", widgets: [] }] }) });
  const app = fakeApp();
  registerWorkbenchSpecRoutes(app, { dir });
  const res = app.call("GET", "/api/workbench-specs");
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "workbench-specs/1");
  assert.equal(res.body.count, 2);
  const beta = res.body.specs.find((s) => s.id === "beta");
  assert.equal(beta.surface, "workbench");
  assert.equal(beta.groups, 2);
  assert.match(beta.digest, /^wspec_[0-9a-f]{8}$/);
  assert.equal(res.headers["cache-control"], "no-store");
});

test("GET /api/workbench-specs/:id 返回原 spec 与 digest，且 digest 与列表一致", () => {
  const dir = tmpDir({ "a.json": spec("alpha") });
  const app = fakeApp();
  registerWorkbenchSpecRoutes(app, { dir });
  const list = app.call("GET", "/api/workbench-specs");
  const one = app.call("GET", "/api/workbench-specs/alpha");
  assert.equal(one.status, 200);
  assert.equal(one.body.ok, true);
  assert.equal(one.body.spec.id, "alpha");
  assert.equal(one.body.digest, list.body.specs[0].digest);
});

test("未知 id 返回 404 workbench_spec_not_found", () => {
  const dir = tmpDir({ "a.json": spec("alpha") });
  const app = fakeApp();
  registerWorkbenchSpecRoutes(app, { dir });
  const res = app.call("GET", "/api/workbench-specs/nope");
  assert.equal(res.status, 404);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "workbench_spec_not_found");
});

test("损坏 JSON 或缺 id 的 spec 不进列表（宁缺勿假）", () => {
  const dir = tmpDir({ "a.json": spec("alpha"), "broken.json": "{not json", "noid.json": { title: "x" }, "note.txt": "ignored" });
  assert.equal(loadWorkbenchSpecs(dir).length, 1);
});

test("目录不存在时列表为空而不是抛错", () => {
  const dir = path.join(os.tmpdir(), `wb-missing-${process.pid}-${Date.now()}`);
  const app = fakeApp();
  registerWorkbenchSpecRoutes(app, { dir });
  const res = app.call("GET", "/api/workbench-specs");
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 0);
});

test("仓库自带样板目录可被读面加载（三份 spec）", () => {
  const specs = loadWorkbenchSpecs();
  const ids = specs.map((s) => s.id).sort();
  assert.deepEqual(ids, ["investment-research-board", "knowledge-board", "serious-text-board"]);
});
