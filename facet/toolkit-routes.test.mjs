// ── Facet toolkit catalog route tests ─────────────────────────────────────
import test from "node:test";
import assert from "node:assert/strict";
import { packToolkitEntries } from "./toolkit-catalog.js";
import { registerToolkitRoutes } from "./toolkit-routes.js";

const PACKS = [
  {
    packId: "domain-pack",
    name: "Domain Pack",
    version: "1.0.0",
    manifest: {
      toolkits: [
        {
          id: "research",
          title: "调研工具包",
          description: "检索",
          mcpServers: ["fd-info", { registryName: "fd-memory", allowTools: ["memory_query"] }],
        },
        { id: "publish", title: "发布工具包", mcpServers: ["fd-publish"] },
      ],
    },
  },
  { packId: "plain", name: "Plain", version: "0.1.0", manifest: {} },
];

function fakeApp() {
  const routes = [];
  return { routes, get(path, handler) { routes.push({ path, handler }); } };
}
function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(data) { this.body = data; return this; },
  };
}
function call({ db, resolveUser = () => ({ email: "owner@local" }) } = {}) {
  const app = fakeApp();
  registerToolkitRoutes(app, { resolveUser, db });
  assert.equal(app.routes.length, 1);
  assert.equal(app.routes[0].path, "/api/toolkits");
  const res = fakeRes();
  app.routes[0].handler({}, res);
  return res;
}

test("one pack's multiple toolkits all appear with stable keys and selected servers", () => {
  const db = { isDbReady: () => true, listInstalledPacks: () => PACKS };
  const res = call({ db });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store");
  const packToolkits = res.body.toolkits.filter((t) => t.source === "pack");
  assert.deepEqual(packToolkits.map((t) => t.key), ["pack:domain-pack:research", "pack:domain-pack:publish"]);
  assert.deepEqual(packToolkits.map((t) => t.toolkitId), ["research", "publish"]);
  assert.equal(packToolkits[0].title, "调研工具包");
  assert.equal(packToolkits[0].packName, "Domain Pack");
  assert.deepEqual(packToolkits[0].mcpServers, [
    { registryName: "fd-info", allowTools: null },
    { registryName: "fd-memory", allowTools: ["memory_query"] },
  ]);
  const layerToolkits = res.body.toolkits.filter((t) => t.source === "layer");
  assert.ok(layerToolkits.some((t) => t.key === "layer:memory:memory-recall"));
  assert.ok(layerToolkits.some((t) => t.key === "layer:knowledge:knowledge-read"));
  assert.equal(packToolkitEntries(PACKS).length, 2);
});

test("store not ready → platform layer toolkits still listed, pack list empty, store reason honest", () => {
  const db = { isDbReady: () => false, listInstalledPacks: () => { throw new Error("should not call"); } };
  const res = call({ db });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.toolkits.filter((t) => t.source === "layer").length, 3);
  assert.equal(res.body.toolkits.filter((t) => t.source === "pack").length, 0);
  assert.deepEqual(res.body.store, { ready: false, reason: "store_not_ready" });
});

test("read failure → ok true with error reason, platform layer toolkits intact, details bounded", () => {
  const db = { isDbReady: () => true, listInstalledPacks: () => { throw new Error("disk I/O error"); } };
  const res = call({ db });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.toolkits.filter((t) => t.source === "pack").length, 0);
  assert.equal(res.body.toolkits.filter((t) => t.source === "layer").length, 3);
  assert.equal(res.body.error?.reason, "installed_packs_unreadable");
  assert.equal(typeof res.body.error?.detail, "string");
});

test("hosted anonymous request → 401", () => {
  const res = call({ db: { isDbReady: () => true, listInstalledPacks: () => [] }, resolveUser: () => null });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.loginUrl, "/auth/login");
});
