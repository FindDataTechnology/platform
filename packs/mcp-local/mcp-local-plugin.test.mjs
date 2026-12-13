// mcp-local-plugin —— 蓝图 ac-lzd-1 的本地插件清单第一件（openspec: local-plugin-set）
//
// 与 test/facet-plugin-host.test.mjs 的分工：那份用内联假插件证明宿主机制；这份用
// **真 pack 目录**（packs/mcp-local）+ 真 `createPluginHost`（tmpdir 插件仓）+ 真
// loopback HTTP 证明「装即多一面、卸即 404、目录面诚实为空」这条产品判据本身。
//
// 判据里的三个词各对应一条真东西：
//   · 「装」    = host.install 从 packs/mcp-local 拷贝 → 注册表 → import entry →
//                 activate（entry 真的去 import 核心的 facet/mcp-catalog-local.js）；
//   · 「200」   = 一个真 node:http 服务把 host.middleware() 挂上去，用 fetch 打；
//   · 「一致」  = 路由返回的 entries 与库直调 projectLocalCatalog 逐字段 deepEqual。
//
// 红的前置（负例，可复跑、不用动真目录）：`broken-mcp-local` 副本——声明合法、
// 路由合法、activate 抛错。它证明第三种状态（装载失败）不会被说成「未装」。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPluginHost } from "../../facet/plugin-host.js";
import {
  createCatalogGateFacade,
  createLocalMcpCatalogSource,
  pluginCatalogGate,
  projectLocalCatalog,
  publishLocalCatalogEnvironment,
} from "../../facet/mcp-catalog-local.js";
import { validateFacetPlugin } from "../../lib/plugin-contribution-spec.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "mcp-local");
const PACK_MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));
const ENTRY_FILE = path.join(PACK_DIR, "facet-plugin", "index.mjs");

// 被 cpSync 装进插件仓的 entry 靠这个变量找到核心的库（facet/index.js 启动时也做同一件事）。
process.env.FACET_CORE_DIR = path.join(REPO, "facet");

// 一次运行一个父目录，退出整棵删掉：插件仓、state dir、负例副本都在里面。
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-local-plugin-run-"));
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

/** 与 facet/index.js 同形的收尾棒：静态没命中 → SPA 外壳 200 index.html。 */
function spaTerminal(_req, res) {
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end("<!doctype html><html><body>facet shell</body></html>");
}

/** 真 loopback 服务：host.middleware() 挂上去，后面接收尾棒。 */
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

/**
 * 取数夹具：一条已装 pack 声明 + 一条快照 + 一条 mcp.json 的地址。
 * 三个来源各给一条，投影的合并/优先/shadow 才有东西可判。
 */
function fixtureEnvironment(dir) {
  const snapshotFile = path.join(dir, "market-catalog.fixture.json");
  const snapshot = {
    _meta: { as_of: "2026-12-11T00:00:00.000Z", source: "fixture-snapshot" },
    mcpServers: [
      {
        name: "snapshot-only",
        displayName: "Snapshot Only",
        description: "from the bundled snapshot",
        category: "Catalog",
        icon: "box",
        configTemplate: { url: "https://snapshot.example/mcp", headers: { Authorization: "Bearer <your_token>" } },
      },
    ],
  };
  fs.writeFileSync(snapshotFile, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  const installed = [
    {
      packId: "fixture-pack",
      name: "fixture-pack",
      manifest: {
        id: "fixture-pack",
        name: "fixture-pack",
        mcpServers: [{ registryName: "fixture-server", description: "declared by an installed pack" }],
      },
      report: { skills: [] },
    },
  ];
  const operatorServers = { "fixture-server": { url: "http://127.0.0.1:9/mcp" } };
  const environment = {
    installedPacksFn: () => installed,
    bundledPacksDir: null,
    snapshotPaths: [snapshotFile],
    operatorServersFn: () => operatorServers,
    registryUrl: "",
    remoteEntriesFn: null,
  };
  return {
    environment,
    expected: {
      // 条目判据按 spec 逐字打 projectLocalCatalog 直调结果。
      entries: projectLocalCatalog({ installedPacks: installed, snapshot, operatorServers }).entries,
      // 来源报告是 compose 之后的那一份（registry/shadowed 也属于报告形状）——同一个库、同一个源。
      sources: createLocalMcpCatalogSource(environment).report(),
    },
  };
}

/** 负例：合法声明 + 合法路由 + activate 抛错（装载失败态）。 */
function writeBrokenPack(dir) {
  const packDir = path.join(dir, "broken-mcp-local");
  fs.mkdirSync(path.join(packDir, "facet-plugin"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), `${JSON.stringify(PACK_MANIFEST, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(packDir, "facet-plugin", "index.mjs"),
    [
      "export const plugin = {",
      '  id: "mcp-local",',
      "  routes: [",
      "    {",
      '      method: "GET",',
      '      path: "/mcp-local/catalog",',
      "      handler: (_req, res) => { res.statusCode = 200; res.end('{\"entries\":[]}'); },",
      "    },",
      "  ],",
      "  activate() { throw new Error('broken by test'); },",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  return packDir;
}

// ── 1.1 声明形状 + 不复制投影逻辑 ────────────────────────────────────────────

test("1.1 声明：id/routes/surfaces 逐字合规，且 entry 不复制投影（只 import 库）", () => {
  const declaration = PACK_MANIFEST.facetPlugin;
  assert.deepEqual(validateFacetPlugin(declaration), []);
  assert.equal(declaration.id, "mcp-local");
  assert.deepEqual(declaration.provides.routes, ["/mcp-local/*"]);
  assert.deepEqual(declaration.provides.surfaces, ["mcp-local-catalog"]);
  assert.deepEqual(declaration.contributes, ["service"]);

  const entrySrc = fs.readFileSync(ENTRY_FILE, "utf8");
  assert.match(entrySrc, /mcp-catalog-local\.js/, "entry 必须 import 核心库（FACET_CORE_DIR 或仓库相对路径）");
  // 「不复制投影逻辑」的静态判据：物种字段表/投影函数不许在这份文件里再定义一次。
  assert.doesNotMatch(entrySrc, /MCP_SPECIES_FIELDS\s*=/, "must not re-declare the species field table");
  assert.doesNotMatch(entrySrc, /function\s+projectLocalCatalog\b/, "must not re-implement projectLocalCatalog");
});

// ── 1.2 三态闸门（纯函数，不碰盘）────────────────────────────────────────────

test("1.2 gate 三态：未装 / 已装激活 / 装载失败；失败不能被说成未装", () => {
  const absent = pluginCatalogGate([]);
  assert.equal(absent.state, "absent");
  assert.equal(absent.pluginId, null);
  assert.match(absent.reason, /未装 mcp-local/, "启动日志照抄这句话（spec 场景二）");

  const active = pluginCatalogGate([
    { id: "mcp-local", state: "enabled", active: true, error: null, surfaces: ["mcp-local-catalog"] },
  ]);
  assert.equal(active.state, "active");
  assert.equal(active.pluginId, "mcp-local");
  assert.equal(active.reason, null);

  const failed = pluginCatalogGate([
    { id: "mcp-local", state: "enabled", active: false, error: "broken by test", surfaces: ["mcp-local-catalog"] },
  ]);
  assert.equal(failed.state, "failed");
  assert.match(failed.reason, /激活失败/);
  assert.match(failed.reason, /broken by test/, "宿主的错误原文必须出现在理由里");

  // 「启用着但没挂面」也是失败，不是活着。
  const hollow = pluginCatalogGate([
    { id: "mcp-local", state: "enabled", active: false, error: null, surfaces: ["mcp-local-catalog"] },
  ]);
  assert.equal(hollow.state, "failed");
  assert.match(hollow.reason, /没有路由/);

  // 停用 = 装了但不在：仍是 absent，但理由不许说「未装」。
  const stopped = pluginCatalogGate([
    { id: "mcp-local", state: "disabled", active: false, error: null, surfaces: ["mcp-local-catalog"] },
  ]);
  assert.equal(stopped.state, "absent");
  assert.match(stopped.reason, /停用/);
  assert.doesNotMatch(stopped.reason, /^未装/);

  // 别的 surface 不算数（surface 是声明，不是插件名的别名）。
  const other = pluginCatalogGate([{ id: "x", state: "enabled", active: true, surfaces: ["other-surface"] }]);
  assert.equal(other.state, "absent");
});

test("1.2 未装 ⇒ 目录面为空 + 报告逐条 absent（不拿快照计数冒充目录）", () => {
  const { environment } = fixtureEnvironment(tmpRoot());
  const source = createLocalMcpCatalogSource(environment);
  const facade = createCatalogGateFacade({ source, gate: () => pluginCatalogGate([]) });

  // 对照：源本身非空——证明「空」来自闸门，不是夹具本来就空。
  assert.ok(source.entries().length >= 2, "fixture must produce entries so the empty result is meaningful");

  assert.deepEqual(facade.entries(), []);
  const report = facade.report();
  assert.equal(report.plugin.state, "absent");
  assert.equal(report.installed.state, "absent");
  assert.equal(report.installed.count, 0);
  assert.equal(report.snapshot.state, "absent");
  assert.equal(report.snapshot.count, 0);
  assert.match(report.snapshot.reason, /未装 mcp-local/);
  assert.equal(report.registry.state, "skipped");

  // 注册表读不动：失败态，不 500、不假装「未装」。
  const broken = createCatalogGateFacade({
    source,
    gate: () => {
      throw new Error("registry unreadable");
    },
  });
  assert.deepEqual(broken.entries(), []);
  assert.equal(broken.report().plugin.state, "failed");
  assert.match(broken.report().plugin.reason, /registry unreadable/);
});

test("1.2 facet/index.js：目录源经宿主取（gate 读 pluginHost.list），启动日志照抄 gate 理由", () => {
  const src = fs.readFileSync(path.join(REPO, "facet", "index.js"), "utf8");
  assert.match(src, /createCatalogGateFacade\(\{/, "目录源必须包在闸门门面里");
  assert.match(src, /gate: \(\) => pluginCatalogGate\(pluginHost\.list\(\)\)/, "闸门必须读宿主列表，不是核心自己的开关");
  assert.match(src, /\[facet\] \$\{startupGate\.reason\}/, "启动日志必须把 gate 的理由说出来");
  assert.match(src, /publishLocalCatalogEnvironment\(localCatalogEnv\)/, "取数环境必须发布给同一进程里的插件");
});

// ── 1.1/1.3 真装：路由 200 + 条目逐字段一致 + 卸后 404 ───────────────────────

test("1.1 真装：GET /mcp-local/catalog 200，entries 与库直调 projectLocalCatalog 逐字段一致", async () => {
  const root = tmpRoot();
  const { environment, expected } = fixtureEnvironment(root);
  publishLocalCatalogEnvironment(environment);
  const host = createPluginHost({ root, operator: "mcp-local-test" });
  const server = await listen(host, spaTerminal);
  try {
    host.install({ source: PACK_DIR });
    await host.sync({ force: true });

    const gate = pluginCatalogGate(host.list());
    assert.equal(gate.state, "active", gate.reason);

    // 核心侧消费路径（facet/index.js 用的就是这条）：同一个 gate + 门面 ⇒ 同样的条目。
    const facade = createCatalogGateFacade({ source: createLocalMcpCatalogSource(environment), gate: () => gate });
    assert.deepEqual(facade.entries(), expected.entries, "核心门面与插件路由必须同源同值");
    assert.equal(facade.report().plugin.state, "active");

    const res = await get(server.origin, "/mcp-local/catalog");
    assert.equal(res.status, 200);
    assert.match(res.type, /application\/json/);
    const body = JSON.parse(res.body);
    assert.equal(body.plugin, "mcp-local");
    assert.equal(body.surface, "mcp-local-catalog");
    assert.deepEqual(body.entries, expected.entries, "路由条目必须与库直调逐字段一致");
    assert.equal(body.sources.installed.count, expected.sources.installed.count);
    assert.equal(body.sources.snapshot.asOf, "2026-12-11T00:00:00.000Z");

    // 服务面：同一份快照拆出来的 sources（两次调用不能漂移）。
    const sourcesRes = await get(server.origin, "/mcp-local/catalog/sources");
    assert.equal(sourcesRes.status, 200);
    assert.deepEqual(JSON.parse(sourcesRes.body).sources, expected.sources);
  } finally {
    await server.close();
    publishLocalCatalogEnvironment(null);
  }
});

test("1.1/1.3 卸即 404（墓碑，不掉进 SPA 软 200）+ 目录面回到诚实空", async () => {
  const root = tmpRoot();
  const { environment } = fixtureEnvironment(root);
  publishLocalCatalogEnvironment(environment);
  const host = createPluginHost({ root, operator: "mcp-local-test" });
  const server = await listen(host, spaTerminal);
  try {
    host.install({ source: PACK_DIR });
    await host.sync({ force: true });
    assert.equal((await get(server.origin, "/mcp-local/catalog")).status, 200);

    host.remove("mcp-local");
    await host.sync({ force: true });

    const gone = await get(server.origin, "/mcp-local/catalog");
    assert.equal(gone.status, 404, "卸载后必须是 404，不能是 SPA 外壳的 200");
    assert.match(gone.body, /not installed/);
    assert.deepEqual(host.list(), []);

    const gateAfter = pluginCatalogGate(host.list());
    assert.equal(gateAfter.state, "absent");
    const facade = createCatalogGateFacade({ source: createLocalMcpCatalogSource(environment), gate: () => gateAfter });
    assert.deepEqual(facade.entries(), [], "卸后目录面必须为空");
    assert.match(facade.report().plugin.reason, /未装 mcp-local/);
  } finally {
    await server.close();
    publishLocalCatalogEnvironment(null);
  }

  // 「重启 facet」的等价物：同一份插件仓、一个全新的宿主实例。墓碑在盘上（tombstones.json），
  // 所以 404 不依赖上一个进程的内存表——这是 ac-pad-2 的跨进程语义，这里复验一次。
  const restarted = createPluginHost({ root, operator: "mcp-local-test" });
  const restartedServer = await listen(restarted, spaTerminal);
  try {
    const afterRestart = await get(restartedServer.origin, "/mcp-local/catalog");
    assert.equal(afterRestart.status, 404, "重启后仍是 404（墓碑来自注册表旁的 tombstones.json）");
    assert.match(afterRestart.body, /not installed/);
    assert.deepEqual(restarted.list(), []);
  } finally {
    await restartedServer.close();
    publishLocalCatalogEnvironment(null);
  }
});

// ── 1.2 装载失败态：真宿主 + 坏 entry ───────────────────────────────────────

test("1.2 装了个坏插件 ≠ 未装：gate 报 failed，路由 404 且理由带宿主错误原文", async () => {
  const root = tmpRoot();
  const { environment } = fixtureEnvironment(root);
  publishLocalCatalogEnvironment(environment);
  const host = createPluginHost({ root, operator: "mcp-local-test" });
  const server = await listen(host, spaTerminal);
  try {
    host.install({ source: writeBrokenPack(root) });
    await host.sync({ force: true });

    const gate = pluginCatalogGate(host.list());
    assert.equal(gate.state, "failed");
    assert.match(gate.reason, /broken by test/);

    const res = await get(server.origin, "/mcp-local/catalog");
    assert.equal(res.status, 404);
    assert.match(res.body, /activation failed/);

    const facade = createCatalogGateFacade({ source: createLocalMcpCatalogSource(environment), gate: () => gate });
    assert.deepEqual(facade.entries(), []);
    assert.equal(facade.report().installed.state, "absent");
  } finally {
    await server.close();
    publishLocalCatalogEnvironment(null);
  }
});

// ── 「一进程一个实例」：宿主 close 后不留订阅 ─────────────────────────────────

test("1.3 宿主 close 后重启装载仍可用（entry 可重入，库只 import 一次）", async () => {
  const root = tmpRoot();
  const { environment, expected } = fixtureEnvironment(root);
  publishLocalCatalogEnvironment(environment);
  const host = createPluginHost({ root, operator: "mcp-local-test" });
  try {
    host.install({ source: PACK_DIR });
    await host.sync({ force: true });
    await host.close();
    await host.open();
    const server = await listen(host, notFoundTerminal);
    try {
      const res = await get(server.origin, "/mcp-local/catalog");
      assert.equal(res.status, 200);
      assert.deepEqual(JSON.parse(res.body).entries, expected.entries);
    } finally {
      await server.close();
    }
  } finally {
    publishLocalCatalogEnvironment(null);
  }
});
