// audit-ledger-plugin —— 蓝图 ac-pad-1/2 的**真执行对象**（openspec: audit-ledger-plugin）
//
// 与 test/facet-plugin-host.test.mjs 的分工：那份用内联假插件证明宿主机制；这份用
// **真 pack 目录**（packs/audit-ledger）+ 真 `createPluginHost`（tmpdir 插件仓）+
// 真 loopback HTTP 证明「装即多一面、卸即摘面、核心零写入」这条产品判据本身。
// 判据里的三个词各对应一条真东西：
//   · 「装」   = host.install 从 packs/audit-ledger 拷贝 → 注册表 → import → activate；
//   · 「200」  = 一个真 node:http 服务把 host.middleware() 挂上去，用 fetch 打；
//   · 「核心零写入」 = 跑完整条链前后 `git status --porcelain` 逐行相同。
//
// 红的前置（tasks 3.1 的负例）：把 packs/audit-ledger 改名 → install 抛
// 「not a directory」→ 本文件第一条断言就红。负例在这里是「入口消失的副本」，
// 因为它可复跑、不用动真目录。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

import { createPluginHost, declarationHash } from "../facet/plugin-host.js";
import { validateFacetPlugin } from "../lib/plugin-contribution-spec.js";
import { validatePackManifest } from "../lib/pack-manifest.js";
import { appendRows, readLedger, rowKey, toLedgerRow } from "../packs/audit-ledger/facet-plugin/index.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "audit-ledger");
const PACK_MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

// 一次运行一个父目录，退出整棵删掉：插件仓、state dir、负例副本都在里面。
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "audit-ledger-plugin-run-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* 退出路径上不再抛 */
  }
});
const tmpRoot = () => fs.mkdtempSync(path.join(tmpParent, "host-"));

/** 核心的最后一棒（express 的 404 收尾）：没人认领 → 404。 */
function notFoundTerminal(_req, res) {
  res.statusCode = 404;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end("not found");
}

/** 与 facet/index.js:711-712 同形的收尾棒：静态没命中 → SPA 外壳 200 index.html。 */
function spaTerminal(_req, res) {
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end("<!doctype html><html><body>facet shell</body></html>");
}

/** 真 loopback 服务：host.middleware() 挂上去，后面接一个收尾棒。 */
function listen(host, terminal) {
  const middleware = host.middleware();
  const server = http.createServer((req, res) => middleware(req, res, () => terminal(req, res)));
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: async () => {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function get(origin, requestPath) {
  const res = await fetch(`${origin}${requestPath}`);
  return { status: res.status, body: await res.text(), type: res.headers.get("content-type") ?? "" };
}

/** 一个只有 surface 的插件包：给「订阅能看到别的插件」当对照组。 */
function makeSurfacePackage(parent, id) {
  const dir = fs.mkdtempSync(path.join(parent, `pkg-${id}-`));
  const declaration = { id, provides: { surfaces: [id] }, contributes: ["service"], requires: { core: ">=0.5" } };
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ name: id, version: "0.0.1", facetPlugin: declaration }, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.join(dir, "facet-plugin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "facet-plugin", "index.mjs"), 'export const plugin = { routes: [] };\n', "utf8");
  return dir;
}

/** 核心树的 git 视角：运行时写一个字节都会在这里多一行。 */
function porcelain() {
  try {
    return execFileSync("git", ["status", "--porcelain"], { cwd: REPO, encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .sort();
  } catch (err) {
    // 这条判据的对象就是「核心包的 git 视角」，必须真在带 .git 的工作树里跑
    // （CI 的 actions/checkout 满足；从 tarball 解出来的目录不满足，那是环境问题，
    // 不许悄悄降级成「跳过」）。
    throw new Error(`ac-pad 的核心零写入判据需要带 .git 的工作树：${err?.message ?? err}`);
  }
}

// ── 1.1 真包目录：声明与入口形状 ────────────────────────────────────────────

test("1.1 真 pack：manifest 合法、facetPlugin 段合法、entry 落在 PLUGIN_ENTRY_CANDIDATES 上", async () => {
  assert.deepEqual(validatePackManifest(PACK_MANIFEST), [], "pack 段必须绿（否则 pack 安装路径装的是一份坏包）");
  assert.deepEqual(validateFacetPlugin(PACK_MANIFEST.facetPlugin), []);
  assert.ok(fs.existsSync(path.join(PACK_DIR, "facet-plugin", "index.mjs")), "entry 必须在候选路径上");

  const impl = await import(pathToFileURL(path.join(PACK_DIR, "facet-plugin", "index.mjs")).href);
  assert.equal(impl.plugin.id, PACK_MANIFEST.facetPlugin.id, "entry 的 id 与声明 id 必须同一个值（包名另算）");
  assert.deepEqual(
    impl.plugin.routes.map((route) => `${route.method} ${route.path}`),
    ["GET /audit/events", "GET /audit/ping"],
  );
  assert.equal(typeof impl.plugin.activate, "function", "没有 activate 就订阅不到审计事件");

  // spec Scenario「越界声明被拒」：声明改到核心前缀 → 装载声明本身就被点名拒绝。
  const trespass = validateFacetPlugin({
    ...PACK_MANIFEST.facetPlugin,
    provides: { ...PACK_MANIFEST.facetPlugin.provides, routes: ["/api/packs"] },
  });
  assert.ok(trespass.some((e) => /outside this plugin's namespace/.test(e.error)), JSON.stringify(trespass));
});

// ── ac-pad-1：装 → /audit/events 200 + 本次安装事件 ──────────────────────────

test("ac-pad-1 装真包 → GET /audit/events 200，且第一条就是本次安装事件", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  await host.open();
  assert.deepEqual(host.list(), [], "装之前插件仓是空的");

  const record = host.install({ source: PACK_DIR });
  assert.equal(record.id, "audit");
  assert.equal(record.packId, "audit-ledger", "包名是 audit-ledger（plugin list 里看得见）");
  assert.equal(record.state, "enabled");

  const server = await listen(host, notFoundTerminal);
  try {
    const res = await get(server.origin, "/audit/events");
    assert.equal(res.status, 200, res.body);
    assert.match(res.type, /application\/json/);

    const rows = JSON.parse(res.body);
    assert.ok(Array.isArray(rows), "台帐必须是 JSON 数组");
    assert.ok(rows.length >= 1, "装完至少有一条事件——本次安装");

    const added = rows.find((row) => row.action === "add" && row.pluginId === "audit");
    assert.ok(added, `台账里没有本次安装事件：${res.body}`);
    assert.equal(added.declarationHash, record.declarationHash);
    assert.equal(added.declarationHash, declarationHash(PACK_MANIFEST.facetPlugin), "哈希就是这份声明的 sha256");
    assert.equal(added.operator, "tide-test");
    assert.match(added.at, /^\d{4}-\d{2}-\d{2}T/, "at 是 ISO 时间");
    assert.deepEqual(Object.keys(added).sort(), ["action", "at", "declarationHash", "operator", "pluginId"]);

    // 存活探针，以及宿主自己的读面（`facet plugin list` 读同一份投影）。
    assert.equal((await get(server.origin, "/audit/ping")).status, 200);
    const listed = host.list().find((plugin) => plugin.id === "audit");
    assert.equal(listed.state, "enabled");
    assert.equal(listed.active, true);
    assert.deepEqual(listed.routes, ["/audit/*"]);
    assert.deepEqual(listed.surfaces, ["audit-events"]);

    // 台账落在插件自己的 state dir（不在核心树、不在内容树）。
    assert.ok(fs.existsSync(path.join(root, "state", "audit", "events.jsonl")), "台账必须在 <root>/state/<id>/");
  } finally {
    await server.close();
    await host.close();
  }
});

// ── ac-pad-2（上半）：停用即 404 —— 宿主自己答，不掉进 SPA 软 200 ─────────────

test("ac-pad-2 停用 → 404（宿主答，不是 SPA 的软 200）；启用恢复且台账不重复记账", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: PACK_DIR });

  // 注意收尾棒是 SPA 那种「一律 200 index.html」：404 若出现，只可能是宿主自己答的。
  const server = await listen(host, spaTerminal);
  try {
    assert.equal((await get(server.origin, "/audit/events")).status, 200);

    host.disable("audit");
    const off = await get(server.origin, "/audit/events");
    assert.equal(off.status, 404, "停用即摘面：软 200 会让『停用了』和『页面在这儿』长得一样");
    assert.match(off.body, /is disabled/);

    host.enable("audit");
    const back = await get(server.origin, "/audit/events");
    assert.equal(back.status, 200);
    const rows = JSON.parse(back.body);
    const keys = rows.map(rowKey);
    assert.equal(new Set(keys).size, keys.length, `重新激活把历史补回来时不能重复记账：${back.body}`);
    assert.ok(rows.some((row) => row.action === "disable"), "停用事件在下次激活时由历史快照补上");
  } finally {
    await server.close();
    await host.close();
  }
});

// ── ac-pad-2（下半）：卸载 → 宿主不再拥有该面；核心链路把缺口放在明面上 ───────

test("ac-pad-2 卸载 → 404（墓碑保住命名空间；不下沉到 SPA 兜底）", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: PACK_DIR });
  const server = await listen(host, notFoundTerminal);
  try {
    assert.equal((await get(server.origin, "/audit/events")).status, 200);
    host.remove("audit");

    // ① 宿主层：卸载后宿主仍认这个命名空间（墓碑），答 404 而不是下沉。
    const miss = await get(server.origin, "/audit/events");
    assert.equal(miss.status, 404, "卸载后宿主该答 404");
    const body = JSON.parse(miss.body);
    assert.equal(body.plugin, "audit");
    assert.match(body.error, /not installed/);

    // ② 真链路层（SPA 兜底在后）：墓碑让 404 先于 SPA 兜底——同一请求穿到
    //    SPA 收尾棒面前就被宿主拦下了。
    const spa = await listen(host, spaTerminal);
    try {
      const shell = await get(spa.origin, "/audit/events");
      assert.equal(shell.status, 404, "墓碑认领命名空间后，SPA 兜底不会看到这个请求");
    } finally {
      await spa.close();
    }

    // ③ 重装同 id → 墓碑清除，面恢复 200。
    host.install({ source: PACK_DIR, replace: true });
    const back = await get(server.origin, "/audit/events");
    assert.equal(back.status, 200, "重装后命名空间归还插件");
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("3.1 核心零写入：装/卸全链跑完，仓根 git status --porcelain 逐行不变", async () => {
  const before = porcelain();
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  const server = await listen(host, notFoundTerminal);
  try {
    host.install({ source: PACK_DIR });
    assert.equal((await get(server.origin, "/audit/events")).status, 200);
    host.remove("audit");
  } finally {
    await server.close();
    await host.close();
  }
  const after = porcelain();
  assert.deepEqual(after, before, "插件只写自己的 state dir；核心树多一行就是判据破了");
  assert.equal(after.some((line) => /\bstate\/audit\/|\bevents\.jsonl\b/.test(line)), false, "台账不在仓内");
});

// ── 3.1 负例：包不见了 / 入口没了 → 装载失败（判据红的前置）───────────────────

test("3.1 负例：pack 目录改名（不存在）→ install 抛错；入口缺失的副本同样装不上", () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });

  assert.throws(() => host.install({ source: path.join(REPO, "packs", "audit-ledger-renamed") }), /not a directory/);
  assert.deepEqual(host.list(), []);

  const copy = fs.mkdtempSync(path.join(tmpParent, "no-entry-"));
  fs.cpSync(PACK_DIR, copy, { recursive: true });
  fs.rmSync(path.join(copy, "facet-plugin"), { recursive: true, force: true });
  assert.throws(() => host.install({ source: copy }), /no entry/);
  assert.deepEqual(host.list(), [], "半装不留痕：注册表还是装前那份");
});

// ── 2.1 订阅：别的插件的事件进台账；本插件停用后静默；再激活补历史 ────────────

test("2.1 订阅点：别的插件 add/disable 进台账；停用后静默；再启用补历史且不重账", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  const ledger = path.join(root, "state", "audit", "events.jsonl");
  const actionsOf = () => readLedger(path.dirname(ledger)).map((row) => `${row.action}:${row.pluginId}`);

  host.install({ source: PACK_DIR });
  await host.sync({ force: true }); // 激活：订阅挂上、历史补上
  assert.deepEqual(actionsOf(), ["add:audit"], "激活时先把自己那条 add 补进台账");

  host.install({ source: makeSurfacePackage(tmpParent, "demo-a") });
  assert.deepEqual(actionsOf(), ["add:audit", "add:demo-a"], "订阅者看到的是**别的插件**的安装事件");

  host.disable("demo-a");
  assert.deepEqual(actionsOf(), ["add:audit", "add:demo-a", "disable:demo-a"]);

  // 停用本插件 → 订阅整组摘掉 → 此后的事件不该再进来。
  host.disable("audit");
  host.install({ source: makeSurfacePackage(tmpParent, "demo-b") });
  assert.deepEqual(actionsOf(), ["add:audit", "add:demo-a", "disable:demo-a"], "停用后必须静默");

  // 再启用：历史快照把错过的事件补上，且不重复记账。
  host.enable("audit");
  await host.sync({ force: true });
  const actions = actionsOf();
  assert.ok(actions.includes("add:demo-b"), `再激活要把错过的事件补回来：${actions.join(", ")}`);
  assert.equal(new Set(actions).size, actions.length, `补历史必须去重：${actions.join(", ")}`);
});

// ── 纯函数：台账读写（半行不毁整表、去重、坏输入不抛）────────────────────────

test("台账纯函数：toLedgerRow 字段映射、坏行跳过、追加去重、无 stateDir 不抛", () => {
  const dir = fs.mkdtempSync(path.join(tmpParent, "ledger-"));

  assert.deepEqual(
    toLedgerRow({ time: "2026-12-11T00:00:00.000Z", action: "add", pluginId: "audit", declarationHash: "abc", operator: "op", detail: { x: 1 } }),
    { at: "2026-12-11T00:00:00.000Z", action: "add", pluginId: "audit", declarationHash: "abc", operator: "op" },
    "detail 不进台账行：spec 只要五个字段",
  );
  assert.deepEqual(readLedger(undefined), [], "没有 state dir 就是没有台账，不抛");
  assert.deepEqual(readLedger(dir), [], "文件不存在 = 还没有事件");

  const row = toLedgerRow({ time: "2026-12-11T00:00:00.000Z", action: "add", pluginId: "audit", declarationHash: "abc", operator: "op" });
  assert.equal(appendRows(dir, [row]), 1);
  assert.equal(appendRows(dir, [row]), 0, "同一条第二次追加 = 0 条新事件");
  assert.equal(appendRows(dir, [row, { ...row, action: "disable" }]), 1);

  fs.appendFileSync(path.join(dir, "events.jsonl"), "{半行\n", "utf8");
  const rows = readLedger(dir);
  assert.equal(rows.length, 2, "崩在写中间的那半行不毁掉整份台账");
  assert.deepEqual(rows.map((r) => r.action), ["add", "disable"]);
  assert.equal(rows[0].at, "2026-12-11T00:00:00.000Z", "宿主 time → 台账 at");
});
