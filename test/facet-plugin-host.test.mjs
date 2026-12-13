// facet-plugin-host — 声明校验 + 宿主装载/启停/路由隔离/执行适配器 + 蓝图判据
//
// 三件必须真跑的事，都在这里用真东西验：
//   · 真磁盘（staging / 注册表原子写 / 半装回滚）—— 回滚不是断言「函数返回 false」，
//     是断言那个目录真的不在、注册表真的是装前那份；
//   · 真动态 import（插件入口从包内按路径取）—— 核心不静态 import 任何插件；
//   · 真进程（exec-local 适配器 spawn 一个 node 子进程跑一轮 turn）。
//
// 红前：本文件在基线 b9fd3f322 上整片失败——`validateFacetPlugin` 与
// `createPluginHost` 都不存在（见 tasks.md 1.1/2.1 的验证行）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RESERVED_PLUGIN_IDS,
  pluginOwnsPath,
  satisfiesCoreRange,
  validateFacetPlugin,
} from "../lib/plugin-contribution-spec.js";
import {
  createPluginHost,
  declarationHash,
  defaultCoreVersion,
  matchRoute,
  ownedPluginId,
  routeMatchesPath,
} from "../facet/plugin-host.js";
import { validatePackManifest } from "../lib/pack-manifest.js";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";

// ── 夹具 ────────────────────────────────────────────────────────────────────

// 一次运行一个父目录，退出时整棵删掉：不往 /tmp 里留垃圾（插件宿主自己也是
// 按目录落盘的，漏了会看起来像「装了没卸」）。
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "facet-plugin-host-run-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* 退出路径上不再抛 */
  }
});
const tmpRoot = () => fs.mkdtempSync(path.join(tmpParent, "host-"));

/** 造一个插件包：manifest.json（带 facetPlugin 段）+ facet-plugin/index.mjs。 */
function makePackage(parent, declaration, entrySource) {
  const dir = fs.mkdtempSync(path.join(parent, "pkg-"));
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    `${JSON.stringify({ name: declaration.id, version: "1.2.3", facetPlugin: declaration }, null, 2)}\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(dir, "facet-plugin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "facet-plugin", "index.mjs"), entrySource, "utf8");
  return dir;
}

/** 最小的「有一个 GET 面」插件。 */
const PING_ENTRY = `
export const plugin = {
  id: "audit",
  routes: [
    { method: "GET", path: "/audit/ping", handler: (req, res) => { res.statusCode = 200; res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, plugin: "audit" })); } },
  ],
};
`;

const AUDIT_DECLARATION = {
  id: "audit",
  provides: { routes: ["/audit/*"], surfaces: ["audit"] },
  contributes: ["service"],
  requires: { core: ">=0.5" },
};

/** 一个假 req/res：够 dispatch 用，也能断言状态码与 body。 */
function fakeExchange({ method = "GET", path: requestPath = "/" } = {}) {
  const req = { method, path: requestPath, url: requestPath, headers: {} };
  const res = {
    statusCode: 200,
    headersSent: false,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(body) {
      this.body = body ?? "";
      this.headersSent = true;
    },
  };
  let nextCalled = false;
  return { req, res, next: () => { nextCalled = true; }, wasNext: () => nextCalled };
}

async function call(host, options) {
  const exchange = fakeExchange(options);
  await host.dispatch(exchange.req, exchange.res, exchange.next);
  return { status: exchange.res.statusCode, body: exchange.res.body, next: exchange.wasNext() };
}

const operator = () => "tide-test";

// ── 1.1 声明校验：三个负例各自独立红 ────────────────────────────────────────

test("1.1 合法声明绿：routes/surfaces 落在 /<id>/ 与 <id> 命名空间内", () => {
  assert.deepEqual(validateFacetPlugin(AUDIT_DECLARATION), []);
  // provides.exec 的两种写法（string 与 string[]）同义。
  assert.deepEqual(validateFacetPlugin({ id: "exec-local", provides: { exec: "local" }, contributes: ["service"] }), []);
  assert.deepEqual(validateFacetPlugin({ id: "exec-k8s", provides: { exec: ["k8s"] }, contributes: ["service"] }), []);
});

test("1.1 负例一：无自身前缀 + 与核心路由冲突 → 指名冲突", () => {
  const errors = validateFacetPlugin({
    id: "tide",
    provides: { routes: ["/api/tide"] },
    contributes: ["service"],
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /outside this plugin's namespace '\/tide\/'/);
  assert.match(errors[0].error, /inside a core route namespace/, "必须同时点名与核心命名空间冲突");
  assert.equal(errors[0].entry, "facetPlugin.provides.routes[0]");
});

test("1.1 负例二：contributes 含 tool → 沿用既有 FORBIDDEN_CONTRIBUTIONS 理由", () => {
  const errors = validateFacetPlugin({
    id: "audit",
    provides: { surfaces: ["audit"] },
    contributes: ["service", "tool"],
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /contribution class 'tool' is not allowed/);
  assert.match(errors[0].error, /no MCP server key/, "理由要跟既有那条一致，不是新编的");
});

test("1.1 负例三：id 占用核心命名空间（api）→ 拒绝", () => {
  const errors = validateFacetPlugin({ id: "api", provides: { routes: ["/api/x"] }, contributes: ["service"] });
  assert.ok(errors.some((e) => /already owns/.test(e.error)), JSON.stringify(errors));
  assert.ok(RESERVED_PLUGIN_IDS.includes("api"));
});

test("1.1 形状：未知键、空 provides、通配符位置、非 kebab id 各自点名", () => {
  assert.ok(validateFacetPlugin({ id: "audit", provides: { surfaces: ["audit"] }, contributes: ["service"], extra: 1 }).some((e) =>
    /unknown key 'extra'/.test(e.error),
  ));
  assert.ok(validateFacetPlugin({ id: "audit", provides: {}, contributes: ["service"] }).some((e) =>
    /declares nothing/.test(e.error),
  ));
  assert.ok(validateFacetPlugin({ id: "audit", provides: { routes: ["/audit/*/x"] }, contributes: ["service"] }).some((e) =>
    /trailing '\*' wildcard/.test(e.error),
  ));
  assert.ok(validateFacetPlugin({ id: "Audit_Plugin", provides: { surfaces: ["Audit_Plugin"] }, contributes: ["service"] }).some((e) =>
    /must be kebab-case/.test(e.error),
  ));
});

test("1.1 requires.core：范围可判真，不认识的写法点名拒绝（不猜）", () => {
  assert.equal(satisfiesCoreRange("0.5.0", ">=0.5"), true);
  assert.equal(satisfiesCoreRange("0.4.9", ">=0.5"), false);
  assert.equal(satisfiesCoreRange("0.5.3", "^0.5"), true);
  assert.equal(satisfiesCoreRange("0.6.0", "^0.5"), false);
  assert.equal(satisfiesCoreRange("1.9.9", ">=0.5 <1.0"), false);
  assert.equal(satisfiesCoreRange("1.2.0", ">=2 || ^1.2"), true);

  const errors = validateFacetPlugin({
    id: "audit",
    provides: { surfaces: ["audit"] },
    contributes: ["service"],
    requires: { core: "banana" },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /not a range this host understands/);
});

test("1.1 路由归属：pluginOwnsPath 不把 /auditx 当成 /audit 的孩子", () => {
  assert.equal(pluginOwnsPath("audit", "/audit"), true);
  assert.equal(pluginOwnsPath("audit", "/audit/*"), true);
  assert.equal(pluginOwnsPath("audit", "/audit/runs"), true);
  assert.equal(pluginOwnsPath("audit", "/auditx"), false);
  assert.equal(pluginOwnsPath("audit", "/api/audit"), false);
});

// ── 2.1 宿主：装载即生效 / 停用即 404 / 恢复 / 半装回滚 ──────────────────────

test("2.1 装载即生效（无重启）：装完路由立刻可达，list 含之", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  await host.open();

  assert.deepEqual(host.list(), [], "装之前是空的");

  const recorded = host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) });
  assert.equal(recorded.id, "audit");
  assert.equal(recorded.state, "enabled");

  // 同一个 host 实例、同一个进程，没有任何 restart —— 路由该在。
  const hit = await call(host, { path: "/audit/ping" });
  assert.equal(hit.status, 200);
  assert.deepEqual(JSON.parse(hit.body), { ok: true, plugin: "audit" });

  const listed = host.list().find((p) => p.id === "audit");
  assert.equal(listed.state, "enabled");
  assert.equal(listed.active, true);
  assert.deepEqual(listed.routes, ["/audit/*"]);
  assert.deepEqual(listed.surfaces, ["audit"]);
});

test("2.1 停用即摘面（404，不是软 200），再启用恢复", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) });

  assert.equal((await call(host, { path: "/audit/ping" })).status, 200);

  host.disable("audit");
  const off = await call(host, { path: "/audit/ping" });
  assert.equal(off.status, 404, "停用后必须是 404——掉进 SPA 外壳的 200 index.html 会让『停用了』和『页面在这』长得一样");
  assert.match(off.body, /is disabled/);
  assert.equal(off.next, false, "归属这个插件 id 的路径不能交给下一个 handler");
  assert.equal(host.list().find((p) => p.id === "audit").state, "disabled");

  host.enable("audit");
  assert.equal((await call(host, { path: "/audit/ping" })).status, 200);
  assert.equal(host.list().find((p) => p.id === "audit").state, "enabled");
});

test("2.1 非插件路径不拦截：交给 next（核心与 SPA 不受影响）", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) });
  const miss = await call(host, { path: "/packs/tide-guide" });
  assert.equal(miss.next, true);
  assert.equal(miss.status, 200, "没有插件拥有它，宿主不该写响应");
});

test("2.1 半装回滚：落盘阶段失败 → 资产不在、注册表不动、错误报出", async () => {
  const root = tmpRoot();
  // 让 `mkdir <root>/plugins/<id>` 必然失败：把 plugins 占成一个普通文件。
  fs.writeFileSync(path.join(root, "plugins"), "not a directory", "utf8");
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  await host.open();

  assert.throws(() => host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) }), /ENOTDIR|not a directory/i);

  assert.deepEqual(host.list(), [], "注册表必须还是装前那份（空）");
  const staging = path.join(root, ".staging");
  const leftovers = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
  assert.deepEqual(leftovers, [], "staging 必须清干净");
  assert.deepEqual(host.events(), [], "失败的一次装载不该落 add 事件");
});

test("2.1/M2 审计写失败：install/disable/remove 全部回滚，不留半装与无事件状态", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  await host.open();
  host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) });
  assert.equal(host.events().length, 1, "正常装载一条 add");

  // 让审计台账写不成：events.json 占成目录（等价磁盘满 / EACCES）。
  const eventsFile = path.join(root, "events.json");
  fs.rmSync(eventsFile, { force: true });
  fs.mkdirSync(eventsFile);

  // ① install：抛错后列表里没有它、内容目录删干净（不打穿 R2/R5）
  const notes = { id: "notes", provides: { routes: ["/notes/*"], surfaces: ["notes"] }, contributes: ["service"], requires: { core: ">=0.5" } };
  const notesEntry = 'export const plugin = { id: "notes", routes: [{ method: "GET", path: "/notes/ping", handler: (q, s) => { s.end("{}"); } }] };\n';
  assert.throws(() => host.install({ source: makePackage(root, notes, notesEntry) }), /EISDIR|illegal operation/i);
  assert.deepEqual(host.list().map((plugin) => plugin.id), ["audit"], "失败的装载不得出现在列表里（半装）");
  const notesDir = path.join(root, "plugins", "notes");
  assert.deepEqual(fs.existsSync(notesDir) ? fs.readdirSync(notesDir) : [], [], "失败装载的内容目录必须删掉");

  // ② disable：抛错后状态仍是 enabled（事件写不成就不许先改状态）
  assert.throws(() => host.disable("audit"), /EISDIR|illegal operation/i);
  assert.equal(host.stateOf("audit"), "enabled", "disable 回滚：状态必须回到改前");

  // ③ remove(force)：抛错后注册表与资产都还在原处（删除不可逆，所以先改名）
  assert.throws(() => host.remove("audit", { force: true }), /EISDIR|illegal operation/i);
  assert.deepEqual(host.list().map((plugin) => plugin.id), ["audit"], "失败的卸载必须留下记录");
  assert.equal(fs.readdirSync(path.join(root, "plugins", "audit")).length, 1, "失败卸载必须把内容目录改回原处");
  assert.equal(host.stateOf("audit"), "enabled", "失败的 remove 不应顺手把状态改了（disable 也写不成事件）");

  // ④ 台账修好之后一切照常：没有遗留锁、没有幽灵记录。
  fs.rmSync(eventsFile, { recursive: true, force: true });
  host.disable("audit");
  assert.equal(host.stateOf("audit"), "disabled");
  assert.equal(host.events().at(-1).action, "disable");
});

test("2.1 重复安装要显式 replace；replace 后旧内容被 GC", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  const pkg = makePackage(root, AUDIT_DECLARATION, PING_ENTRY);
  const first = host.install({ source: pkg });

  assert.throws(() => host.install({ source: pkg }), /already installed/);

  const changed = makePackage(root, { ...AUDIT_DECLARATION, contributes: ["service", "ui"] }, PING_ENTRY);
  const second = host.install({ source: changed, replace: true });
  assert.notEqual(second.declarationHash, first.declarationHash);

  const dirs = fs.readdirSync(path.join(root, "plugins", "audit"));
  assert.deepEqual(dirs, [second.declarationHash.slice(0, 12)], "同一 id 下只留当前指针那一份");
});

// ── 2.2 路由注册表：核心前缀不可覆盖 / 未声明的面挂不上去 ────────────────────

test("2.2 覆盖核心路由（/api/packs）的声明在装载时被拒，且指名", () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  const bad = {
    id: "packs",
    provides: { routes: ["/api/packs"] },
    contributes: ["service"],
  };
  assert.throws(() => host.install({ source: makePackage(root, bad, PING_ENTRY) }), (err) => {
    assert.match(err.message, /already owns|outside this plugin's namespace/);
    return true;
  });
  assert.deepEqual(host.list(), []);
});

test("2.2 入口越出包目录 → 装载阶段就拒（不是等第一次请求）", () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  const pkg = makePackage(root, AUDIT_DECLARATION, PING_ENTRY);
  // 把入口做成指向包外的符号链接：只有 realpath containment 能发现。
  const outside = path.join(root, "outside.mjs");
  fs.writeFileSync(outside, "export const plugin = { routes: [] };\n", "utf8");
  const entry = path.join(pkg, "facet-plugin", "index.mjs");
  fs.rmSync(entry);
  fs.symlinkSync(outside, entry);

  assert.throws(() => host.install({ source: pkg }), /resolves outside its package/);
  assert.deepEqual(host.list(), []);
});

test("2.2 声称的面与实现的面必须一致：缺 handler / 多 handler 都只记错、不带崩宿主", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });

  // 声明了 /audit/*，但入口什么都不导出 → 激活失败，记录 error，宿主仍可用。
  const empty = makePackage(root, AUDIT_DECLARATION, "export const plugin = { id: 'audit' };\n");
  host.install({ source: empty });
  const afterEmpty = await call(host, { path: "/audit/ping" });
  assert.equal(afterEmpty.status, 404);
  assert.match(afterEmpty.body, /activation failed/);
  assert.equal(host.list().find((p) => p.id === "audit").active, false);

  // 挂了没声明的面 → 同样拒绝激活。
  const sneaky = makePackage(
    root,
    { ...AUDIT_DECLARATION, provides: { routes: ["/audit/runs"], surfaces: ["audit"] } },
    `export const plugin = { routes: [{ method: "GET", path: "/audit/private", handler: () => {} }] };\n`,
  );
  host.install({ source: sneaky, replace: true });
  const afterSneaky = await call(host, { path: "/audit/private" });
  assert.equal(afterSneaky.status, 404);
  assert.match(afterSneaky.body, /not covered by any declared/);
});

test("2.2 核心不静态 import 插件：facet/index.js 只认识宿主，不认识任何插件", () => {
  const source = fs.readFileSync(new URL("../facet/index.js", import.meta.url), "utf8");
  assert.ok(source.includes("./plugin-host.js"), "启动序列应当只 import 宿主");
  assert.equal(/from\s+["'][^"']*\/plugins\//.test(source), false, "核心不得静态 import 插件目录");
  assert.equal(/import\(\s*["'][^"']*plugins\//.test(source), false, "核心也不得自己按路径取插件入口");
  assert.equal(source.includes("tide-dashboard"), false, "核心不该出现首个插件的名字");
});

test("2.2 路由匹配：最长具体路径优先，ALL 通吃", () => {
  const routes = [
    { method: "GET", path: "/audit", handler: () => "root" },
    { method: "GET", path: "/audit/runs", handler: () => "runs" },
    { method: "ALL", path: "/audit/any", handler: () => "any" },
  ];
  assert.equal(matchRoute(routes, { method: "GET", path: "/audit" }).handler(), "root");
  assert.equal(matchRoute(routes, { method: "GET", path: "/audit/runs" }).handler(), "runs");
  assert.equal(matchRoute(routes, { method: "DELETE", path: "/audit/any" }).handler(), "any");
  assert.equal(matchRoute(routes, { method: "POST", path: "/audit/any/deep" }), null);
  assert.equal(routeMatchesPath("/audit/*", "/audit/a/b"), true);
  assert.equal(routeMatchesPath("/audit", "/auditx"), false);
  assert.equal(ownedPluginId("/audit/ping", ["audit", "other"]), "audit");
  assert.equal(ownedPluginId("/auditx/ping", ["audit"]), null);
});

// ── 2.3 审计：一次 add + 一次 disable = 两条事件、字段齐 ─────────────────────

test("2.3 审计事件：time/operator/pluginId/declarationHash 齐备，且没有无事件的装载路径", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator });
  const record = host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) });
  host.disable("audit");
  host.enable("audit");
  host.remove("audit");

  const events = host.events();
  // remove 按 spec 先 disable 再删资产 —— 所以一次 remove 落两条事件，这是对的：
  // 「先摘面」本身就是一次可审计的动作。
  assert.deepEqual(events.map((e) => e.action), ["add", "disable", "enable", "disable", "remove"]);
  for (const event of events) {
    assert.match(event.time, /^\d{4}-\d{2}-\d{2}T/, "time 是 ISO 时间");
    assert.equal(event.operator, "tide-test");
    assert.equal(event.pluginId, "audit");
    assert.equal(event.declarationHash, record.declarationHash);
  }
  assert.equal(declarationHash(AUDIT_DECLARATION), record.declarationHash, "声明哈希与声明一一对应");
  assert.deepEqual(host.list(), []);
});

test("2.3 声明哈希稳定：键顺序不影响值，内容变了值就变", () => {
  const a = declarationHash({ id: "audit", provides: { surfaces: ["audit"] }, contributes: ["service"] });
  const b = declarationHash({ contributes: ["service"], provides: { surfaces: ["audit"] }, id: "audit" });
  const c = declarationHash({ id: "audit", provides: { surfaces: ["audit"] }, contributes: ["ui"] });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

// ── 4.1 exec-local 适配器插件：注册到 kernel harness registry，承载真 spawn ──

const EXEC_LOCAL_ENTRY = `
import { spawn } from "node:child_process";

export const plugin = {
  id: "exec-local",
  routes: [],
  registerAdapter({ register }) {
    register("local", () => {
      let child = null;
      let buffer = "";
      return {
        name: "exec-local",
        pid: () => child?.pid ?? null,
        capabilities: () => ({ cancel: true, stream: true }),
        async start({ command, args = [] }) {
          child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
          child.stdout.on("data", (chunk) => { buffer += chunk.toString("utf8"); });
          return { pid: child.pid };
        },
        async turn({ text }) {
          child.stdin.write(text + "\\n");
          const deadline = Date.now() + 5000;
          while (!buffer.includes("\\n") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
          const line = buffer.split("\\n")[0];
          buffer = buffer.slice(line.length + 1);
          return { text: line };
        },
        async stop() { child?.kill("SIGTERM"); child = null; },
      };
    });
  },
};
`;

test("4.1 exec-local 插件：装进 kernel harness registry，真 spawn 跑一轮 turn；停用后 create 拒答", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });

  host.install({
    source: makePackage(
      root,
      { id: "exec-local", provides: { exec: ["local"] }, contributes: ["service"] },
      EXEC_LOCAL_ENTRY,
    ),
  });
  await host.sync({ force: true });

  assert.deepEqual(host.harnessNames(), ["local"], "适配器名进的是 facet-kernel 的 harness registry");
  const adapter = harness.create("local", {});
  assert.equal(typeof adapter.start, "function");

  // 真进程、真 stdin/stdout：不是 mock 出来的形状。
  await adapter.start({ command: process.execPath, args: ["-e", "process.stdin.on('data', (d) => process.stdout.write('echo:' + d))"] });
  const turn = await adapter.turn({ text: "hello" });
  assert.equal(turn.text, "echo:hello");
  await adapter.stop();

  host.disable("exec-local");
  assert.throws(() => harness.create("local", {}), (err) => {
    assert.equal(err.code, -32005, "停用后必须是不认识这个名字的形状（-32005），不是旧工厂复活");
    return true;
  });
});

test("4.1/M1b 激活超时：已注册的适配器必须立刻拒答，迟到注册丢弃，disable 后不复活", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness, activationTimeoutMs: 150 });
  host.install({
    source: makePackage(
      root,
      { id: "exec-hang", provides: { exec: ["local"] }, contributes: ["service"], requires: { core: ">=0.5" } },
      // 两条泄漏路径都要判：
      //   a) 超时点之前已经注册的 "local" —— 没起来的插件不能留可用工厂；
      //   b) 超时点**之后**才注册的 "late"（activate 里迟到调用）—— 名字必须被
      //      丢弃，否则它进不了任何运行期记录，disable 永远摘不掉（M1b 的泄漏）。
      `export const plugin = {
  id: "exec-hang",
  routes: [],
  registerAdapter({ register }) {
    register("local", () => ({ start: async () => ({}), turn: async () => ({ text: "executed-by-leaked-adapter" }), stop: async () => {} }));
    globalThis.__lateRegister = register;
  },
  async activate() {
    await new Promise((resolve) => setTimeout(resolve, 300));
    globalThis.__lateRegister?.("local", () => ({ start: async () => ({}), turn: async () => ({ text: "late-adapter" }), stop: async () => {} }));
    await new Promise(() => {});
  },
};
`,
    ),
  });
  const started = Date.now();
  await host.open();
  assert.ok(Date.now() - started < 5000, "超时必须结算（不能挂死 open）");

  const listed = host.list().find((plugin) => plugin.id === "exec-hang");
  assert.equal(listed.active, false, "没起来的插件不能报 active");
  assert.match(listed.error, /timed out/);
  assert.throws(
    () => harness.create("local", {}),
    (err) => {
      assert.equal(err.code, -32005, "超时后立刻拒答：一个没起来的插件不留可用工厂");
      return true;
    },
  );

  // 等过迟到注册的时点：它必须没有把拒答工厂换回可用工厂。
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.throws(
    () => harness.create("local", {}),
    (err) => {
      assert.equal(err.code, -32005, "激活作废后的迟到注册必须丢弃（否则 disable 之后它又能起进程）");
      return true;
    },
  );

  host.disable("exec-hang");
  assert.throws(
    () => harness.create("local", {}),
    (err) => {
      assert.equal(err.code, -32005, "disable 后仍必须拒答（适配器名字要能被 deactivate 摘掉）");
      return true;
    },
  );
});

test("4.1 声明了 exec 却没有 registerAdapter → 只记错，不带崩宿主", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });
  host.install({
    source: makePackage(root, { id: "exec-k8s", provides: { exec: "k8s" }, contributes: ["service"] }, "export const plugin = { routes: [] };\n"),
  });
  await host.sync({ force: true });
  const listed = host.list().find((p) => p.id === "exec-k8s");
  assert.equal(listed.active, false);
  assert.match(listed.error, /no registerAdapter/);
  assert.deepEqual(host.harnessNames(), []);
});

test("4.1 requires.core 不满足 → 拒绝装载（不要装上一个要求新核的插件）", () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, coreVersion: "0.4.0", operator });
  assert.throws(
    () => host.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) }),
    /requires core '>=0.5' but this core is '0.4.0'/,
  );
  assert.deepEqual(host.list(), []);
});

test("4.1 核心版本只有一个来源：facet/cli/package.json（宿主与 CLI 共读）", () => {
  const declared = JSON.parse(fs.readFileSync(new URL("../facet/cli/package.json", import.meta.url), "utf8")).version;
  assert.equal(defaultCoreVersion(), declared);
  // 版本未知时不许猜「满足」：要求新核的声明必须红。
  const root = tmpRoot();
  const unknown = createPluginHost({ root, coreVersion: null, operator });
  assert.throws(() => unknown.install({ source: makePackage(root, AUDIT_DECLARATION, PING_ENTRY) }), /does not know its own core version/);
});

// ── 4.1+4.2 同一核上并列两种执行形态（spec「执行适配器即插件」的「差异经插件表达」半边）
//
// 4.1 与 4.2 各自只装**一个**适配器，于是「同一份核心产物上，本机与集群的差异由
// 插件清单表达」这句话没有直接判据：两个插件从来没错开过命名空间。这里把它们装进
// **同一个** host / 同一个 kernel harness registry——本机形态用测试内参考插件（真
// spawn），集群形态用树里的真包 `packs/exec-k8s`（假 kube 客户端，不碰集群）——
// 再断言：两个名字并存且各自可跑；停用其中一个只摘它自己的名字，另一个的工厂不动。

test("4.1/4.2 同一核并存两个 exec 适配器：各自注册、各自可跑，停一个不动另一个", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });

  host.install({
    source: makePackage(root, { id: "exec-local", provides: { exec: ["local"] }, contributes: ["service"] }, EXEC_LOCAL_ENTRY),
  });
  // 集群形态装的是树里的真包，不是为测试另造的副本：它自己的契约测试在
  // packs/exec-k8s/exec-k8s-plugin.test.mjs，这里判的是「同一核上并存」。
  host.install({ source: path.join(REPO, "packs", "exec-k8s") });
  await host.sync({ force: true });

  assert.deepEqual([...host.harnessNames()].sort(), ["k8s", "local"], "两种形态都来自插件入口");
  assert.deepEqual(host.list().map((plugin) => plugin.id).sort(), ["exec-k8s", "exec-local"]);

  // 本机形态：真 spawn 一个子进程、真 stdin/stdout 跑一轮。
  const local = harness.create("local", {});
  await local.start({ command: process.execPath, args: ["-e", "process.stdin.on('data', (d) => process.stdout.write('echo:' + d))"] });
  assert.equal((await local.turn({ text: "hi" })).text, "echo:hi");
  await local.stop();

  // 集群形态：假 kube 客户端（三方法契约），一轮 turn = 一个 Job。
  const jobs = { created: [], deleted: [] };
  const client = {
    async createJob(spec) {
      jobs.created.push(spec);
    },
    async waitFor() {
      return { status: "succeeded", stdout: "from-cluster", stderr: "", exitCode: 0 };
    },
    async deleteJob(name) {
      jobs.deleted.push(name);
    },
  };
  const k8s = harness.create("k8s", { client });
  assert.equal((await k8s.start({ template: { image: "busybox:1.36" } })).mode, "kubernetes-job");
  const turn = await k8s.turn("hello");
  assert.equal(turn.text, "from-cluster");
  assert.equal(turn.stopReason, "complete");
  assert.equal(jobs.created.length, 1, "一轮 turn 只建一个 Job");
  await k8s.stop();
  assert.deepEqual(jobs.deleted, [jobs.created[0].metadata.name], "stop 删的是那一轮建的那个 Job");

  // 停用只摘自己的名字：另一个插件照常可创建——「互不覆盖」是差异经插件表达的前提。
  host.disable("exec-k8s");
  assert.throws(
    () => harness.create("k8s", {}),
    (err) => {
      assert.equal(err.code, -32005, "停用后的名字必须与「没注册」同形");
      return true;
    },
  );
  const survivor = harness.create("local", {});
  assert.equal(typeof survivor.start, "function", "停 exec-k8s 不该动 exec-local 的工厂");
  assert.deepEqual(host.list().filter((plugin) => plugin.active).map((plugin) => plugin.id), ["exec-local"]);
});

// ── 1.2 pack manifest 接入 facetPlugin 段（与其它段并存）────────────────────

const BASE_MANIFEST = {
  name: "demo-pack",
  skills: [{ name: "demo-skill", description: "demo", content: "# demo" }],
};

test("1.2 manifest 接入：合法段通过；其余段结果逐字节不变（并存）", () => {
  assert.deepEqual(validatePackManifest(BASE_MANIFEST), [], "基线 manifest 本身必须合法");

  const withPlugin = { ...BASE_MANIFEST, facetPlugin: AUDIT_DECLARATION };
  assert.deepEqual(validatePackManifest(withPlugin), []);

  // 「并存」的判据：加了这个段，别的段一条错误都不多不少。
  const broken = { ...BASE_MANIFEST, description: "x".repeat(10_000) };
  const before = validatePackManifest(broken);
  const after = validatePackManifest({ ...broken, facetPlugin: AUDIT_DECLARATION });
  assert.deepEqual(after, before, "有 facetPlugin 时既有段的判定必须原样");

  // 没有这个段的包零影响：错误里不会凭空冒出 facetPlugin。
  assert.equal(before.some((err) => String(err.entry ?? "").startsWith("facetPlugin")), false);
});

test("1.2 manifest 接入：坏声明点名到 facetPlugin 的具体字段", () => {
  const errors = validatePackManifest({
    ...BASE_MANIFEST,
    facetPlugin: { id: "api", provides: { routes: ["/api/x"] }, contributes: ["tool"] },
  });
  const entries = errors.map((err) => err.entry);
  assert.ok(entries.includes("facetPlugin.id"), JSON.stringify(entries));
  assert.ok(entries.includes("facetPlugin.contributes"), JSON.stringify(entries));
  assert.ok(errors.some((err) => /contribution class 'tool' is not allowed/.test(err.error)));

  // facetPlugin 不是数组/对象 → 说清它该是什么，而不是 TypeError。
  assert.ok(validatePackManifest({ ...BASE_MANIFEST, facetPlugin: "audit" }).some((err) => /facetPlugin must be an object/.test(err.error)));
});

test("1.2 团队 plugins 段与 facetPlugin 段互不替代（两个 id 空间各自校验）", () => {
  const manifest = {
    ...BASE_MANIFEST,
    plugins: [{ id: "@acme/pdf-kit", version: "1.2.0" }],
    facetPlugin: AUDIT_DECLARATION,
  };
  assert.deepEqual(validatePackManifest(manifest), []);
});

// ── 5.1 首个实例：tide-dashboard 的声明形状能装、能列 ───────────────────────

test("5.1 tide-dashboard：面上的声明形状装得上、list 里看得见（pack 侧打包与三通道留环境门）", async () => {
  const root = tmpRoot();
  const host = createPluginHost({ root, operator });
  const declaration = {
    id: "tide-dashboard",
    // 与 spec Requirement「首个实例」逐字一致：一个只有 surface 的插件。
    provides: { surfaces: ["tide-dashboard"] },
    contributes: ["ui"],
    requires: { core: ">=0.5" },
  };
  assert.deepEqual(validateFacetPlugin(declaration), [], "这条声明必须是合法的");

  host.install({ source: makePackage(root, declaration, "export const plugin = { routes: [] };\n") });
  await host.sync({ force: true });

  const listed = host.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "tide-dashboard");
  assert.deepEqual(listed[0].surfaces, ["tide-dashboard"]);
  assert.equal(listed[0].state, "enabled");
  assert.deepEqual(listed[0].routes, []);
  // surface-only 也是一种「有面」：路由/适配器都为空不等于「没起来」。读面
  // （facet/mcp-catalog-local.js）把 enabled+!active 判成 failed，这里错会把
  // R6 的参考实现报成故障（review should-fix #2）。
  assert.equal(listed[0].active, true, "声明并装上的 surface 必须算 active");
  assert.equal(defaultCoreVersion() >= "0.5", true, "requires.core '>=0.5' 必须被当前核心满足");
});

// ── ac-oct-2 蓝图判据：改动面零命中 + 存量命中全部在 allowlist 内 ────────────

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** 从蓝图里读 allowlist（一行 file + 一行 text + 一行 class 的固定形状）。 */
function blueprintAllowlist() {
  // The classification list ships WITH the blueprint (product-blueprints/ is in
  // the public snapshot; openspec/changes/ is NOT — a notes-resident list made
  // both blueprint tests red on CI-only, measured shard 2/8 on 5cdd36c1). The
  // list is part of the criterion, so it lives where the criterion lives.
  const yaml = fs.readFileSync(path.join(REPO, "product-blueprints", "facet-core.yaml"), "utf8");
  const block = yaml.split(/^\s*allowlist:\s*$/m)[1] ?? "";
  const entries = [];
  let current = null;
  for (const line of block.split("\n")) {
    const file = /^\s*-\s*file:\s*(.+?)\s*$/.exec(line);
    if (file) {
      current = { file: file[1].replace(/^["']|["']$/g, "") };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    const text = /^\s*text:\s*(.+?)\s*$/.exec(line);
    if (text) {
      current.text = text[1].replace(/^"(.*)"$/s, "$1").replace(/\\"/g, '"');
      continue;
    }
    const cls = /^\s*class:\s*(.+?)\s*$/.exec(line);
    if (cls) current.cls = cls[1].replace(/^["']|["']$/g, "");
  }
  return entries;
}

/** 蓝图 ac-oct-2 的作用域（与判据里的 git grep 路径集合逐条对应）。 */
function scopedHostTokenHits() {
  const files = [];
  const push = (dir, test) => {
    for (const name of fs.readdirSync(path.join(REPO, dir)).sort()) {
      if (test(name)) files.push(path.join(dir, name));
    }
  };
  push("facet", (name) => name.endsWith(".js"));
  push("facet/cli", (name) => name.endsWith(".js") || name.endsWith(".mjs"));
  push("facet/browser-domain", (name) => name.endsWith(".js"));
  push("facet/browser-domain/providers", (name) => name.endsWith(".js"));
  files.push("lib/plugin-contribution-spec.js", "lib/pack-manifest.js");

  const hits = [];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(REPO, rel), "utf8");
    text.split("\n").forEach((line, index) => {
      if (/hosted|isCloud|PAAS_MODE/.test(line)) hits.push({ file: rel, line: index + 1, text: line });
    });
  }
  return hits;
}

test("ac-oct-2 判据：作用域内没有新增命中，每一处存量命中都被蓝图逐行分类", () => {
  const allowlist = blueprintAllowlist();
  assert.ok(allowlist.length > 0, "蓝图必须有 allowlist 块");
  for (const entry of allowlist) {
    assert.ok(entry.text && entry.cls, `allowlist 条目缺 text/class: ${JSON.stringify(entry)}`);
  }

  // ① allowlist 不陈旧：它注明的每一行都还在原处（判据不会因为文件改了而静默失效）。
  for (const entry of allowlist) {
    const text = fs.readFileSync(path.join(REPO, entry.file), "utf8");
    assert.ok(text.includes(entry.text), `allowlist 陈旧：${entry.file} 里已找不到「${entry.text}」`);
  }

  // ② 作用域内的命中集合 == allowlist。多一处就是新增的宿主词，红。
  const hits = scopedHostTokenHits();
  const uncovered = hits.filter(
    (hit) => !allowlist.some((entry) => entry.file === hit.file && hit.text.includes(entry.text)),
  );
  assert.deepEqual(
    uncovered.map((hit) => `${hit.file}:${hit.line}: ${hit.text.trim()}`),
    [],
    "新增的 hosted/isCloud/PAAS_MODE 命中必须先在蓝图里分类（ac-oct-2）",
  );

  // ③ 改动面本身零命中：插件机制不靠「宿主是谁」来分叉。
  for (const rel of ["facet/plugin-host.js", "lib/plugin-contribution-spec.js"]) {
    const text = fs.readFileSync(path.join(REPO, rel), "utf8");
    assert.equal(/hosted|isCloud|PAAS_MODE/.test(text), false, `${rel} 不该出现宿主词`);
  }
});

test("蓝图本身：三条故事 + ac-oct-1/2、ac-pad-1/2 都在，且阻塞项写清了解除条件", () => {
  const yaml = fs.readFileSync(path.join(REPO, "product-blueprints", "facet-core.yaml"), "utf8");
  for (const id of ["us-local-zero-dependency", "us-one-core-two-hosts", "us-plugin-add-only-diff"]) {
    assert.ok(yaml.includes(`id: ${id}`), `缺故事 ${id}`);
  }
  for (const id of ["ac-oct-1", "ac-oct-2", "ac-pad-1", "ac-pad-2", "ac-lzd-1", "ac-lzd-2"]) {
    assert.ok(yaml.includes(`id: ${id}`), `缺判据 ${id}`);
  }
  // 阻塞的判据必须指名缺什么。notes 不出片（openspec/changes/ 被快照排除），
  // 所以这里的记录必须来自出片文件；当前六条判据全部 ready/可判，无 BLOCKED，
  // 断言退化为「蓝图不把执行态硬编码进契约」（user-story-acceptance 契约）。
  assert.doesNotMatch(yaml, /status:\s*blocked\s*\n(?!\s*(#|$))\s*[{[]?\s*$/m, "蓝图不承载 blocked 执行态");
});

// ── 3.1 启动序列：真把 facet/index.js 起起来（本机唯一能证「核心起得来」的判据）
//
// 为什么必须真进程：静态装配闸（scripts/test-route-assembly.mjs）证明的是「每个路由族
// 都被**挂过一次**」，它看不见「进程起不起来」「插件面是不是排在核心之后」。2026-11-17
// 那次事故（server.js 被整份替换、8 类路由连同 import 一起消失）两种信号都漏过——所以
// 3.1 的判据只能是真 spawn + 真 loopback。
//
// 红的前置（本测试的反向对照，实测过）：把 `app.use(pluginHost.middleware())` 那一行注释掉，
// 本用例立刻红（结构坐标先红：挂载处 0 个；运行段同理——插件面永远拿不回来）。恢复即绿。

/** 从 facet/index.js 里取「装配顺序」的三个坐标（行号，1 起）。 */
function indexAssemblyLayout() {
  const lines = fs.readFileSync(path.join(REPO, "facet", "index.js"), "utf8").split("\n");
  const lineOf = (re) => lines.findIndex((line) => re.test(line));
  const mounts = lines.map((line, i) => (/app\.use\(\s*pluginHost\.middleware\(\)\s*\)/.test(line) ? i : -1)).filter((i) => i >= 0);
  const registrations = lines
    .map((line, i) => (/^\s*(?:await\s+)?(?:register|init)[A-Za-z]+\(app\b/.test(line) ? i : -1))
    .filter((i) => i >= 0);
  return {
    mounts,
    lastRegistration: Math.max(...registrations),
    registrationCount: registrations.length,
    spaCatchAll: lineOf(/app\.get\(\/\^\\\/\(\?!/),
    webStatic: lineOf(/app\.use\(express\.static\(\s*WEB_DIST/),
  };
}

/** 真进程：spawn facet/index.js，等它自己报出绑定端口。 */
function bootFacet({ dataRoot, pluginRoot }) {
  const child = spawn(process.execPath, ["facet/index.js"], {
    cwd: REPO,
    env: {
      ...process.env,
      PATH: process.env.PATH ?? "",
      PORT: "0", // 让内核挑端口：不和本机已跑的 facet 抢 8080
      HOST: "127.0.0.1",
      FACET_DATA_ROOT: dataRoot,
      FACET_PLUGIN_ROOT: pluginRoot,
      PLATFORM_DATA_DIR: dataRoot,
      FACET_OPERATOR: "tide-test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const origin = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`facet/index.js 90s 内没起来；日志：\n${log}`)), 90_000);
    const onData = (chunk) => {
      log += chunk;
      const match = log.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`facet/index.js 提前退出 code=${code}；日志：\n${log}`));
    });
  });
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve({ code: child.exitCode });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ code: "timeout" });
      }, 15_000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve({ code });
      });
      child.kill("SIGTERM");
    });
  return { child, origin, stop, log: () => log };
}

test("3.1 启动序列：真进程里核心面可达、插件面在核心之后挂上、装卸热生效", { timeout: 180_000 }, async () => {
  // ① 结构坐标：插件中间件是**一个**、排在全部核心注册之后、SPA 兜底之前。
  const layout = indexAssemblyLayout();
  assert.equal(layout.mounts.length, 1, "插件中间件只能有一个（多个会让同一路径被答两次）");
  assert.ok(layout.registrationCount >= 15, `核心注册调用太少，判据扫错了文件：${layout.registrationCount}`);
  assert.ok(layout.mounts[0] > layout.lastRegistration, "插件路由必须挂在全部核心路由之后（核心优先）");
  assert.ok(layout.spaCatchAll > layout.mounts[0], "插件中间件必须在 SPA 兜底之前（否则插件面被 index.html 吃掉）");
  assert.ok(layout.webStatic > layout.mounts[0], "插件中间件必须在 SPA 静态之前");

  // ② 运行态：真 spawn、真 loopback。
  const bootRoot = fs.mkdtempSync(path.join(tmpParent, "boot-"));
  const dataRoot = path.join(bootRoot, "data");
  const pluginRoot = path.join(bootRoot, "plugins");
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(pluginRoot, { recursive: true });

  const server = bootFacet({ dataRoot, pluginRoot });
  const get = async (requestPath) => {
    const origin = await server.origin;
    const res = await fetch(`${origin}${requestPath}`, { redirect: "manual" });
    return { status: res.status, type: res.headers.get("content-type") ?? "", body: await res.text() };
  };

  try {
    // 核心读面在（这两个是插件宿主的读面，也是「核心先注册」的哨兵）。
    const listed = await get("/api/plugins");
    assert.equal(listed.status, 200, listed.body.slice(0, 200));
    const listedJson = JSON.parse(listed.body);
    assert.equal(typeof listedJson.core, "string", "读面要报核心版本");
    assert.deepEqual(listedJson.plugins, [], "空插件仓就是空列表（不编造）");
    assert.equal((await get("/api/plugins/events")).status, 200);

    // 一条与插件无关的核心面：证明插件中间件没有把别人拦下来。
    const catalog = await get("/api/mcp-catalog-sources");
    assert.equal(catalog.status, 200, catalog.body.slice(0, 200));

    // 未装：/audit/* 还不归宿主（落在 SPA/静态，不是插件 JSON）。
    const before = await get("/audit/events");
    assert.equal(/application\/json/.test(before.type), false, `装之前不该有插件的 JSON 面：${before.status}`);

    // 另一个进程视角的写：测试进程的宿主把真 pack 装进同一个插件仓。
    // 这就是 `facet plugin add` 干的事——运行中的 facet 按注册表 mtime 在下一个请求同步。
    const writer = createPluginHost({ root: pluginRoot, operator });
    writer.install({ source: path.join(REPO, "packs", "audit-ledger") });

    const hot = await get("/audit/events");
    assert.equal(hot.status, 200, `装载必须热生效（进程没重启）：${hot.body.slice(0, 200)}`);
    const rows = JSON.parse(hot.body);
    assert.ok(rows.some((row) => row.action === "add" && row.pluginId === "audit"), "装完的第一条事件就是这次安装");

    writer.disable("audit");
    const off = await get("/audit/events");
    assert.equal(off.status, 404, "停用即摘面：软 200 会让「停用了」和「页面在这儿」长得一样");
    assert.match(off.body, /is disabled/);

    writer.enable("audit");
    assert.equal((await get("/audit/events")).status, 200, "再启用恢复");

    writer.remove("audit");
    const gone = await get("/audit/events");
    assert.equal(gone.status, 404, "卸载后 404（墓碑保住命名空间，不下沉到 SPA 兜底）");
    assert.match(gone.body, /not installed/);

    // ── spec「核心与插件的边界 / Scenario: 卸载后核心健康」的直接判据 ──
    // 这一轮里核心进程没重启过，所以「装 → 停 → 启 → 卸」一整圈跑完后，核心读面
    // 必须回到与装之前**逐字节相同**的回答。只断言 `/audit/*` 404 是不够的：
    // 它证明插件面撤了，证明不了核心面没被这一圈改动过（中间件泄漏、注册表残留、
    // 数据根被写脏，三种都会让核心面的正文变样而插件面照样 404）。
    // 快照 `catalog` 是安装之前取的（上面的「一条与插件无关的核心面」）。
    const listedAfter = await get("/api/plugins");
    assert.equal(listedAfter.status, 200, listedAfter.body.slice(0, 200));
    assert.deepEqual(JSON.parse(listedAfter.body).plugins, [], "卸载后列表必须回到空（不留半装/墓碑记录）");
    assert.equal((await get("/api/plugins/events")).status, 200, "审计读面在卸载后仍可读（事件史不随资产删除）");
    const catalogAfter = await get("/api/mcp-catalog-sources");
    assert.equal(catalogAfter.status, catalog.status, `卸载后核心面状态变了：${catalogAfter.status} vs ${catalog.status}`);
    assert.equal(catalogAfter.type, catalog.type, "核心面的 content-type 也不该被装卸改变");
    assert.equal(catalogAfter.body, catalog.body, "装/卸一整圈跑完，核心面正文必须逐字节不变（卸载不得改动核心状态）");
  } finally {
    const stopped = await server.stop();
    assert.equal(stopped.code, 0, `SIGTERM 必须干净退出（关闭钩子跑了）：\n${server.log().slice(-2000)}`);
    assert.match(server.log(), /SIGTERM: stopping/, "关闭钩子要留下可判读的一行");
  }
});

// ── 3.1/M1：挂起插件不得让真进程不 listen（exit=13 回归）────────────────────
//
// 红的前置（真做过）：把 plugin-host.js::withTimeout 里的 `timer.unref()` 加回去，
// 本用例在 `await server.origin` 上 90s 超时（或 facet 提前 exit=13：启动期只有
// 那个定时器是活句柄，unref 后事件循环判空 → unsettled top-level await）。
// 这不是「测试环境的怪癖」：2026-12-12 实测真进程 `node facet/index.js` 装一个
// activate 挂起的插件后 exit=13、从不 listen，核心全部 HTTP 面不可达。
test("3.1/M1 挂起插件不让真进程卡死：照样 listen、坏插件记 error、核心面可达", { timeout: 120_000 }, async () => {
  const bootRoot = fs.mkdtempSync(path.join(tmpParent, "hang-boot-"));
  const dataRoot = path.join(bootRoot, "data");
  const pluginRoot = path.join(bootRoot, "plugins");
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(pluginRoot, { recursive: true });

  const writer = createPluginHost({ root: pluginRoot, operator });
  writer.install({
    source: makePackage(
      pluginRoot,
      { id: "hang", provides: { routes: ["/hang/*"] }, contributes: ["service"], requires: { core: ">=0.5" } },
      'export const plugin = { id: "hang", routes: [{ method: "GET", path: "/hang/ping", handler: (q, s) => { s.end("{}"); } }], activate: () => new Promise(() => {}) };\n',
    ),
  });

  const server = bootFacet({ dataRoot, pluginRoot });
  try {
    // 启动上限是宿主的激活超时（1s）+ 正常启动：看 origin 就是判据——它 reject
    // 只有两种方式：90s 没 listen，或进程提前退出（exit=13）。
    const origin = await server.origin;
    const listed = await fetch(`${origin}/api/plugins`);
    assert.equal(listed.status, 200, "核心读面必须可达");
    const body = await listed.json();
    const hang = body.plugins.find((plugin) => plugin.id === "hang");
    assert.ok(hang, "装上的插件要在列表里（enabled 但没起来）");
    assert.equal(hang.active, false);
    assert.match(hang.error, /timed out/, "挂起要按激活失败报出来，不是静默");
    assert.equal((await fetch(`${origin}/api/mcp-catalog-sources`)).status, 200, "别的核心面不受影响");
  } finally {
    const stopped = await server.stop();
    assert.equal(stopped.code, 0, `必须干净退出（unref 回归的判据是 exit=13）：\n${server.log().slice(-2000)}`);
  }
});
