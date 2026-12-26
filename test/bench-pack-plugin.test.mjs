// bench-pack-plugin —— `packs/bench` 的 facet 插件面（openspec: bench-as-facet-pack 1.2）
// Run: node --test test/bench-pack-plugin.test.mjs
//
// 这份测试的对象是**真包 + 真宿主**：`createPluginHost`（临时 root）从
// `packs/bench` 拷贝、注册、import、activate，然后一个真 node:http 服务把
// `host.middleware()` 挂上去，请求走真 HTTP。判据逐条对应本卡的验收：
//
//   · 装 → `GET /bench/assets` 200，ontology/ruler/gold/eval-suite 四类各带
//     version + digest；
//   · 读面不发起网络请求：入口静态面上没有任何网络模块/`fetch(`，且把
//     `globalThis.fetch` 换成抛错桩之后同一请求仍 200、载荷逐字段一致；
//   · `GET /bench/status` 的 state ∈ `BENCH_REPORT_STATES`（与 lib/pack-bench.js
//     逐项对比，不只是「看着像」）；
//   · `store.home=customer` 无绑定 → `awaiting-store-binding`，且平台存储零新增
//     （stateDir 里一个新文件都没有）；同一形状 `store.home=platform` → `bound`；
//   · 卸 → `/bench/*` 404，`stateDir` 台账保留；重装同版本读回同 version+digest。
//
// 负例（红的前置，不是补丁说明）：把 `bench` 块从副本 manifest 里删掉 → 面仍能装上
// （facetPlugin 合法），但 `/bench/status` 必须是 `missing`，不能是 `bound`；这就是
// 「声明缺了不许报好」那条断言会红的入口。

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createPluginHost } from "../facet/plugin-host.js";

const {
  BENCH_REPORT_STATES: REAL_STATES,
  BENCH_ASSETS: REAL_ASSET_CLASSES,
} = await import("../lib/pack-bench.js");

const ENTRY = await import("../packs/bench/facet-plugin/index.mjs");
const {
  BENCH_REPORT_STATES,
  BENCH_ASSETS,
  LEDGER_BASENAME,
  assetRows,
  benchBlockOf,
  benchState,
  ensureLedger,
  envStoreBinding,
  ledgerFromDeclaration,
  readLedger,
} = ENTRY;

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "bench");
const PACK_MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

// 环境隔离：store 绑定读的是部署侧环境（与 lib/bench-store.js 同一组变量）。测试
// 进程里清空，跑完还回去——否则 CI 上谁设过一个 BENCH_STORE_URL，customer 负例就
// 会莫名其妙变绿。
const SAVED_ENV = { url: process.env.BENCH_STORE_URL, home: process.env.BENCH_STORE_HOME };
delete process.env.BENCH_STORE_URL;
delete process.env.BENCH_STORE_HOME;

const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "bench-pack-plugin-run-"));
process.on("exit", () => {
  for (const [key, value] of [
    ["BENCH_STORE_URL", SAVED_ENV.url],
    ["BENCH_STORE_HOME", SAVED_ENV.home],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* 退出路径上不再抛 */
  }
});

const tmpRoot = () => fs.mkdtempSync(path.join(tmpParent, "host-"));

/** 核心最后一棒：没人认领 → 404（不是 SPA 的软 200）。 */
function notFoundTerminal(_req, res) {
  res.statusCode = 404;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end("not found");
}

function listen(host, terminal = notFoundTerminal) {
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

/**
 * 同一请求走 node:http（不是 fetch）：断网用例要能把 `globalThis.fetch` 换成抛错桩，
 * 而「客户端」这一侧不能因此失效——否则测的是桩，不是被测面。
 */
function httpGet(origin, requestPath) {
  const url = new URL(requestPath, origin);
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
}

/** 把真包拷一份、改 manifest 的某个路径：负例从真形状出发，而不是另造一个假包。 */
function packVariant(name, mutate) {
  const dir = fs.mkdtempSync(path.join(tmpParent, `pack-${name}-`));
  fs.cpSync(PACK_DIR, dir, { recursive: true });
  const manifestFile = path.join(dir, "manifest.json");
  const doc = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  mutate(doc);
  fs.writeFileSync(manifestFile, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return dir;
}

const ledgerPath = (root) => path.join(root, "state", "bench", LEDGER_BASENAME);

/** stateDir 里的文件清单（递归、相对路径）：用来证明「平台存储零新增」。 */
function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(abs).map((child) => `${entry.name}/${child}`));
    else out.push(entry.name);
  }
  return out.sort();
}

// ── 1. 真包与声明形状 ───────────────────────────────────────────────────────

test("1.2 真包：plugin.id=bench、只读 GET + 工作台 + 内核代理路由都在 /bench/*、activate 就位", async () => {
  assert.equal(ENTRY.plugin.id, "bench");
  assert.deepEqual(
    ENTRY.plugin.routes.map((route) => `${route.method} ${route.path}`),
    ["GET /bench/status", "GET /bench/assets", "GET /bench/workbench", "* /bench/kernel/*"],
  );
  assert.equal(typeof ENTRY.plugin.activate, "function", "没有 activate 就拿不到 stateDir，台账无处可落");

  // 入口自带的闭集副本必须与 lib/pack-bench.js 逐项一致（复制的是值，不是记忆）。
  assert.deepEqual([...BENCH_REPORT_STATES], [...REAL_STATES], "state 闭集与 lib/pack-bench.js 漂移了");
  assert.deepEqual([...BENCH_ASSETS], [...REAL_ASSET_CLASSES], "资产类与 lib/pack-bench.js 漂移了");

  const bench = benchBlockOf(PACK_MANIFEST);
  assert.ok(bench, "真包必须带 bench 块");
  assert.equal(bench.store.home, "platform");
  assert.deepEqual(bench.assets, [...REAL_ASSET_CLASSES], "声明顺序就是清单顺序");
});

// ── 2. 装 → /bench/assets 200 + 四类各带 version/digest ──────────────────────

test("1.2 装真包 → GET /bench/assets 200，四类各带 version+digest（取自声明钉）", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  await host.open();
  assert.deepEqual(host.list(), [], "装之前插件仓是空的");

  const record = host.install({ source: PACK_DIR });
  assert.equal(record.id, "bench", "插件 id 决定 /bench/ 命名空间");
  assert.equal(record.packId, PACK_MANIFEST.name, "宿主把 manifest.name 记成 packId（人读名，不是插件 id）");

  const server = await listen(host);
  try {
    const res = await get(server.origin, "/bench/assets");
    assert.equal(res.status, 200, res.body);
    assert.match(res.type, /application\/json/);

    const body = JSON.parse(res.body);
    assert.equal(body.plugin, "bench");
    assert.equal(body.surface, "bench-assets");
    assert.deepEqual(
      body.assets.map((row) => row.class),
      [...REAL_ASSET_CLASSES],
      "四类必须按声明顺序齐全",
    );
    for (const row of body.assets) {
      assert.equal(row.version, PACK_MANIFEST.bench.source.version, `${row.class} 的 version 必须来自声明的钉子`);
      assert.match(row.digest, /^(?:sha256:)?[0-9a-f]{64}$/, `${row.class} 的 digest 不是合法摘要：${row.digest}`);
      assert.equal(row.digest, PACK_MANIFEST.bench.source.digest, `${row.class} 的 digest 必须是声明里那一枚`);
    }
    // 台账落在插件自己的 stateDir（不在核心树、不在内容树）。
    assert.ok(fs.existsSync(ledgerPath(root)), "台账必须在 <root>/state/bench/");
    assert.equal(JSON.parse(fs.readFileSync(ledgerPath(root), "utf8")).assets.length, REAL_ASSET_CLASSES.length);
  } finally {
    await server.close();
    await host.close();
  }
});

// ── 3. /bench/status：state ∈ 闭集，platform → bound ────────────────────────

test("1.2 GET /bench/status：state ∈ BENCH_REPORT_STATES，platform → bound", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: PACK_DIR });
  const server = await listen(host);
  try {
    const res = await get(server.origin, "/bench/status");
    assert.equal(res.status, 200, res.body);
    const body = JSON.parse(res.body);
    assert.ok(REAL_STATES.includes(body.state), `state 落在闭集外：${body.state}`);
    assert.equal(body.state, "bound", "platform 存储可用就必须报 bound");
    assert.deepEqual(body.store, { home: "platform", bound: true, resolvedBy: "declaration" });
    assert.equal(body.assets.length, REAL_ASSET_CLASSES.length);
  } finally {
    await server.close();
    await host.close();
  }
});

// ── 4. 断网可读：入口不触网 + fetch 桩不被调用 + 载荷逐字段一致 ──────────────

test("1.2 断网可读：入口无网络模块、fetch 桩零调用，载荷与联网时逐字段一致", async () => {
  // ① 静态面：入口自己一行网络调用都没有——这是「断网可读」的结构证据，不是
  //    靠超时/重试跑出来的巧合。
  const source = fs.readFileSync(path.join(PACK_DIR, "facet-plugin", "index.mjs"), "utf8");
  for (const forbidden of ["node:http", "node:https", "node:net", "node:dns", "node:tls"]) {
    assert.equal(source.includes(forbidden), false, `入口 import 了 ${forbidden}：读面就不再是本地台账的投影`);
  }
  assert.equal(/(^|[^.\w])fetch\s*\(/.test(source), false, "入口调用了 fetch：断网时这一面会哑");

  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: PACK_DIR });
  const server = await listen(host);
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    const online = JSON.parse((await httpGet(server.origin, "/bench/assets")).body);

    // ② 动态面：把 fetch 换成抛错桩。若被测面偷偷发请求，这里会 500 或计数非 0。
    globalThis.fetch = () => {
      fetchCalls += 1;
      throw new Error("network disabled by test");
    };
    const offline = await httpGet(server.origin, "/bench/assets");
    assert.equal(offline.status, 200, offline.body);
    assert.equal(fetchCalls, 0, "读面发起过 fetch");
    assert.deepEqual(JSON.parse(offline.body), online, "断网与联网的载荷必须逐字段一致");
  } finally {
    globalThis.fetch = realFetch;
    await server.close();
    await host.close();
  }
});

// ── 5. store.home=customer 无绑定 → awaiting-store-binding，平台存储零新增 ────

test("1.2 store.home=customer 且无绑定 → awaiting-store-binding，平台存储零新增", async () => {
  const root = tmpRoot();
  const pack = packVariant("customer", (doc) => {
    doc.bench.store.home = "customer";
  });
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: pack });
  const server = await listen(host);
  try {
    const status = JSON.parse((await get(server.origin, "/bench/status")).body);
    assert.ok(REAL_STATES.includes(status.state), `state 落在闭集外：${status.state}`);
    assert.equal(status.state, "awaiting-store-binding", "customer 无绑定必须报等待绑定");
    assert.deepEqual(status.store, { home: "customer", bound: false, resolvedBy: null });
    assert.deepEqual(status.assets, [], "没有绑定就没有资产可报");

    // 「平台存储无新增」的可观测面：stateDir 里一个新文件都没有（连台账都没种）。
    assert.deepEqual(filesUnder(path.join(root, "state", "bench")), [], "customer 无绑定时不许落任何资产");
    assert.equal(fs.existsSync(ledgerPath(root)), false, "台账没有被种——这就是「不回落平台存储」");

    const assets = JSON.parse((await get(server.origin, "/bench/assets")).body);
    assert.equal(assets.state, "awaiting-store-binding");
    assert.deepEqual(assets.assets, []);
  } finally {
    await server.close();
    await host.close();
  }
});

test("1.2 同一形状 store.home=platform → bound（与 customer 负例成对照）", async () => {
  const root = tmpRoot();
  const pack = packVariant("platform", (doc) => {
    doc.bench.store.home = "platform";
  });
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: pack });
  const server = await listen(host);
  try {
    const status = JSON.parse((await get(server.origin, "/bench/status")).body);
    assert.equal(status.state, "bound", "同一份声明只改 store.home，结果必须翻过来");
    assert.equal(status.assets.length, REAL_ASSET_CLASSES.length);
    assert.deepEqual(filesUnder(path.join(root, "state", "bench")), [LEDGER_BASENAME], "platform 才种台账");
  } finally {
    await server.close();
    await host.close();
  }
});

test("1.2 customer 有部署侧绑定 → bound（绑定的判定与 lib/bench-store.js 同一组环境变量）", async () => {
  const root = tmpRoot();
  const pack = packVariant("customer-bound", (doc) => {
    doc.bench.store.home = "customer";
  });
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: pack });
  const server = await listen(host);
  process.env.BENCH_STORE_URL = "https://bench.example.invalid";
  process.env.BENCH_STORE_HOME = "customer";
  try {
    const status = JSON.parse((await get(server.origin, "/bench/status")).body);
    assert.deepEqual(status.store, { home: "customer", bound: true, resolvedBy: "env" });
    // 绑定存在但本地台账还空：说 missing，不冒充 bound + 空清单。
    assert.equal(status.state, "missing", "绑上有店但本地还没有资产，报 missing 而不是 bound");
  } finally {
    delete process.env.BENCH_STORE_URL;
    delete process.env.BENCH_STORE_HOME;
    await server.close();
    await host.close();
  }
});

// ── 6. 卸 → 404 且台账保留；重装同版本读回同 version+digest ────────────────

test("1.2 卸 → /bench/* 404 且台账保留；重装同版本读回同一 version+digest", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator: () => "tide-test" });
  host.install({ source: PACK_DIR });
  const server = await listen(host);
  try {
    const before = JSON.parse((await get(server.origin, "/bench/assets")).body);
    assert.equal(before.assets.length, REAL_ASSET_CLASSES.length);
    const ledgerBefore = fs.readFileSync(ledgerPath(root), "utf8");

    host.remove("bench");
    // 墓碑保住命名空间：卸载后面不存在，但不能下沉到 SPA 兜底拿一个软 200。
    const gone = await get(server.origin, "/bench/assets");
    assert.equal(gone.status, 404, "卸载后必须 404");
    assert.equal(JSON.parse(gone.body).plugin, "bench");
    assert.equal((await get(server.origin, "/bench/status")).status, 404);
    assert.ok(fs.existsSync(ledgerPath(root)), "台账必须留在 stateDir（装/卸 GC 内容树，不 GC 台账）");
    assert.equal(fs.readFileSync(ledgerPath(root), "utf8"), ledgerBefore, "卸载不改台账");

    // 重装同版本：面回来，读回的资产与卸载前逐字段一致，且没有重写台账。
    host.install({ source: PACK_DIR });
    const back = JSON.parse((await get(server.origin, "/bench/assets")).body);
    assert.deepEqual(back.assets, before.assets, "重装必须读回同一 version+digest");
    assert.deepEqual(
      { version: back.source.version, digest: back.source.digest },
      { version: before.source.version, digest: before.source.digest },
    );
    assert.equal(fs.readFileSync(ledgerPath(root), "utf8"), ledgerBefore, "台账已就绪就不重种（seededAt 也不该动）");
  } finally {
    await server.close();
    await host.close();
  }
});

// ── 7. 负例：声明缺了不许报好 ───────────────────────────────────────────────

test("1.2 负例：副本删掉 bench 块 → 面仍能装，但 /bench/status 必须报 missing", async () => {
  const root = tmpRoot();
  const pack = packVariant("no-bench", (doc) => {
    delete doc.bench;
  });
  const host = createPluginHost({ root, operator: () => "tide-test" });
  // facetPlugin 段仍然合法，所以装载本身会成功——「装上了」不等于「声明还在」。
  const record = host.install({ source: pack });
  assert.equal(record.id, "bench");

  const server = await listen(host);
  try {
    const status = JSON.parse((await get(server.origin, "/bench/status")).body);
    assert.ok(REAL_STATES.includes(status.state));
    assert.equal(status.state, "missing", "没有 bench 声明就只能报 missing");
    assert.notEqual(status.state, "bound", "缺声明却报 bound = 这一面在说谎");
    assert.equal(status.store.home, null);
    const assets = JSON.parse((await get(server.origin, "/bench/assets")).body);
    assert.deepEqual(assets.assets, []);
  } finally {
    await server.close();
    await host.close();
  }
});

// ── 8. 纯函数：状态机与台账（无盘无网）─────────────────────────────────────

test("纯函数：benchState 走闭集、envStoreBinding 分 home、台账种子与坏文件容错", () => {
  const bench = PACK_MANIFEST.bench;

  // 状态机：每个 return 都必须在闭集里。
  const cases = [
    [{ bench: null }, "missing"],
    [{ bench }, "unreachable"],
    [{ bench, hasAssets: true }, "bound"],
    [{ bench: { ...bench, store: { home: "customer" } } }, "awaiting-store-binding"],
    [{ bench: { ...bench, store: { home: "customer" } }, storeBound: true, hasAssets: true }, "bound"],
    [{ bench: { ...bench, store: { home: "customer" } }, storeBound: true }, "missing"],
    [{ bench: { ...bench, store: { home: "postgres://db" } } }, "missing"],
  ];
  for (const [input, expected] of cases) {
    const state = benchState(input);
    assert.equal(state, expected, `benchState(${JSON.stringify(input)}) → ${state}`);
    assert.ok(REAL_STATES.includes(state), `${state} 不在闭集里`);
  }

  // 绑定：customer 与 platform 是两件事，不是「有 URL 就算绑上」。
  assert.deepEqual(envStoreBinding({ home: "customer", env: {} }), { bound: false, resolvedBy: null, envHome: "platform" });
  assert.equal(envStoreBinding({ home: "customer", env: { BENCH_STORE_URL: "https://x" } }).bound, false, "默认 home=platform，不能替 customer 顶包");
  assert.equal(envStoreBinding({ home: "platform", env: { BENCH_STORE_URL: "https://x" } }).bound, true);
  assert.deepEqual(
    envStoreBinding({ home: "customer", env: { BENCH_STORE_URL: "https://x", BENCH_STORE_HOME: "customer" } }),
    { bound: true, resolvedBy: "env", envHome: "customer" },
  );

  // 种子：四类齐全、version/digest 就是声明里那两枚；assetRows 丢掉不完整的行。
  const ledger = ledgerFromDeclaration(bench, { seededAt: "2026-12-22T00:00:00.000Z" });
  assert.deepEqual(ledger.assets.map((row) => row.class), [...REAL_ASSET_CLASSES]);
  assert.deepEqual(assetRows(ledger), REAL_ASSET_CLASSES.map((cls) => ({ class: cls, version: bench.source.version, digest: bench.source.digest })));
  assert.deepEqual(assetRows({ assets: [{ class: "gold" }, { class: "ruler", version: 1, digest: "x" }] }), [{ class: "ruler", version: 1, digest: "x" }]);
  assert.deepEqual(assetRows(null), []);

  // 台账读写：坏 JSON 读成 null（不是抛，也不是假装空表），ensureLedger 只给 platform 种。
  const dir = fs.mkdtempSync(path.join(tmpParent, "ledger-"));
  assert.equal(readLedger(dir), null, "文件不存在 = 还没有台账");
  assert.deepEqual(ensureLedger({ bench: { ...bench, store: { home: "customer" } }, stateDir: dir }).seeded, false);
  assert.equal(fs.existsSync(path.join(dir, LEDGER_BASENAME)), false, "customer 不种台账");
  assert.equal(ensureLedger({ bench, stateDir: dir }).seeded, true);
  assert.equal(ensureLedger({ bench, stateDir: dir }).seeded, false, "已就绪就不重种");
  fs.writeFileSync(path.join(dir, LEDGER_BASENAME), "{半份\n", "utf8");
  assert.equal(readLedger(dir), null, "半写的台账读成没有台账（下次激活会重种）");
  assert.equal(ensureLedger({ bench, stateDir: dir }).seeded, true, "坏台账要能被重种覆盖");
});

// ── 9. 入口可直接 import（宿主用的是 default 或 plugin 导出）────────────────

test("入口默认导出与具名导出是同一个 plugin 对象", async () => {
  const mod = await import(pathToFileURL(path.join(PACK_DIR, "facet-plugin", "index.mjs")).href);
  assert.equal(mod.default, mod.plugin);
  assert.equal(typeof mod.plugin.activate, "function");
});
