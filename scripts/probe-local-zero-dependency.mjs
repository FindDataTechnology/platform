#!/usr/bin/env node
// ── 零依赖链探针（openspec: decouple-local-from-registry 3.1/3.2）─────────────
//
// 判据来源是产品蓝图 `product-blueprints/facet-core.yaml` 的 ac-lzd-1 / ac-lzd-2，
// 探针就是这两条判据的**执行体**——不另写一套更弱的判据（「判据域不得比名声窄」）：
//
//   ac-lzd-1  封掉 *.finddatatech.cloud（DNS 黑洞）时，本地 facet 全链可用
//   ac-lzd-2  全断网时，同一条链仍可用
//
// 链（3.1 原文）：目录面非空 → 列 pack → 装夹具 → 聚合可见 → 出口调用 → 看板读数。
// 每一步都在本进程真跑；HTTP 服务面只在 `--boot` 里起（见下），数据面与路由面不需要
// express，于是 8GB 本机也能给出真红真绿，而不是「环境起不来所以算通过」。
//
// 网络拦截是**真拦截**（不是断言源码里没有 URL）：DNS lookup / fetch / TCP connect
// 三个口都在本进程打桩，命中即记账并失败。命中记录就是「泄漏请求」清单。
//
// 退出码（四态契约里本探针占三态 + 0）：
//   0  判据成立（目录非空 + 链跑通 + 零泄漏）
//   1  判据不成立（有泄漏请求 / 目录为空 / 链上某步失败）
//   2  判不出（环境无法起服务、夹具写不下、没有可判模式）
//
// 用法：
//   node scripts/probe-local-zero-dependency.mjs --dns-block     # 默认
//   node scripts/probe-local-zero-dependency.mjs --offline
//   node scripts/probe-local-zero-dependency.mjs --dns-block --json
//   node scripts/probe-local-zero-dependency.mjs --dns-block --boot   # 另起 HTTP 服务面
//
// 负例（判据真的会红）：
//   REGISTRY_URL=https://registry.finddatatech.cloud node scripts/probe-local-zero-dependency.mjs --dns-block
//   → exit 1，泄漏清单里有 registry.finddatatech.cloud 的 DNS/fetch 记录

import dns from "node:dns";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

// 本组织的服务域名（判据域）。子域全收：registry./mcp./facet./api. 都算。
const OUR_DOMAIN = /(^|\.)finddatatech\.cloud$/i;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i;

const EXIT = { PASS: 0, FAIL: 1, UNJUDGEABLE: 2 };

// ── 参数 ────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const mode = flags.has("--offline") ? "offline" : flags.has("--dns-block") ? "dns-block" : null;
  return {
    mode,
    boot: flags.has("--boot"),
    json: flags.has("--json"),
    help: flags.has("--help"),
  };
}

// ── 网络闸（真拦截：DNS / fetch / TCP 三个口）────────────────────────────────

function installNetworkGuard(mode) {
  const attempts = [];
  const blocked = (host) => (mode === "offline" ? !LOOPBACK.test(String(host ?? "")) : OUR_DOMAIN.test(String(host ?? "")));
  const record = (kind, host, detail) => {
    attempts.push({ kind, host, detail, at: new Date().toISOString() });
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    let host = "";
    let url = "";
    try {
      url = typeof input === "string" ? input : input?.url ?? String(input);
      host = new URL(url).hostname;
    } catch {
      /* 非 URL 形状的 fetch 调用不参与域名判定（也不常见） */
    }
    if (host && blocked(host)) {
      record("fetch", host, url);
      throw Object.assign(new Error(`probe-blackhole(${mode}): ${host}`), { code: "ENOTFOUND" });
    }
    return realFetch(input, init);
  };

  const deny = (host, kind, detail) => {
    record(kind, host, detail);
    const err = Object.assign(new Error(`probe-blackhole(${mode}): ${host}`), { code: "ENOTFOUND" });
    return err;
  };

  const realLookup = dns.lookup;
  dns.lookup = function patchedLookup(hostname, options, callback) {
    const cb = typeof options === "function" ? options : callback;
    if (blocked(hostname)) {
      const err = deny(hostname, "dns", `dns.lookup(${hostname})`);
      if (typeof cb === "function") process.nextTick(() => cb(err));
      return {};
    }
    return realLookup.call(dns, hostname, options, callback);
  };

  const realPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = async function patchedPromiseLookup(hostname, options) {
    if (blocked(hostname)) throw deny(hostname, "dns", `dns.promises.lookup(${hostname})`);
    return realPromiseLookup.call(dns.promises, hostname, options);
  };

  // 直连 IP（tailnet CGNAT / 内网段）不经 DNS：在 socket 这一层再看一眼。
  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function patchedConnect(...args) {
    let host = "";
    const first = args[0];
    if (first && typeof first === "object" && !Array.isArray(first)) host = first.host ?? "";
    else if (typeof first === "number" && typeof args[1] === "string") host = args[1];
    if (host && blocked(host)) {
      const err = deny(host, "tcp", `net.connect(${host})`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return realConnect.apply(this, args);
  };

  return { attempts, blocked };
}

// ── 夹具：装一个声明了本地 MCP 的 pack ──────────────────────────────────────

const FIXTURE_PACK = {
  schema: "pack/v1",
  id: "probe-local-echo-pack",
  name: "probe-local-echo-pack",
  version: "0.0.1",
  description: "零依赖探针夹具：声明一个本机 stdio MCP server，证明「装 → 聚合 → 出口调用」不碰网络。",
  mcpServers: [{ registryName: "probe-local-echo", description: "fixture stdio server (loopback)" }],
};

// 出口调用的 MCP server：一个真的 stdio JSON-RPC 进程（initialize / tools/list / tools/call）。
const STDIO_SERVER_SRC = `
process.stdin.setEncoding("utf8");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const tools = [{ name: "probe_echo", description: "echoes text back" }];
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe-local-echo", version: "0.0.1" } } });
    } else if (msg.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
    } else if (msg.method === "tools/call") {
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + (msg.params?.arguments?.text ?? "") }] } });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  }
});
`;

function installFixture(root) {
  const packDir = path.join(root, "installed", FIXTURE_PACK.id);
  fs.mkdirSync(packDir, { recursive: true });
  const manifestPath = path.join(packDir, "manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(FIXTURE_PACK, null, 2));
  // 「装」这一步走真实清单校验：夹具形状不合法就在这里红，而不是让下游猜。
  // （validate 在下面 runChain 里调，这里只负责落盘 + 返回行形状。）
  return {
    manifestPath,
    row: {
      packId: FIXTURE_PACK.id,
      name: FIXTURE_PACK.name,
      version: FIXTURE_PACK.version,
      manifest: FIXTURE_PACK,
      report: { skills: [], agents: [{ id: "__pack_face__", status: "installed" }] },
      source: "probe",
    },
  };
}

// ── 出口调用：真 spawn 一个本地 stdio MCP，跑一轮 JSON-RPC ──────────────────

function callLocalStdioServer({ timeoutMs = 8_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", STDIO_SERVER_SRC], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
    });
    const transcript = [];
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("stdio MCP server timed out"));
    }, timeoutMs);
    const done = (err, value) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      if (err) reject(err);
      else resolve({ value, transcript });
    };
    const rpc = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      let i = out.indexOf("\n");
      while (i >= 0) {
        const line = out.slice(0, i);
        out = out.slice(i + 1);
        i = out.indexOf("\n");
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        transcript.push(msg);
        if (msg.id === 1) rpc(2, "tools/list", {});
        else if (msg.id === 2) rpc(3, "tools/call", { name: "probe_echo", arguments: { text: "offline" } });
        else if (msg.id === 3) done(null, msg.result);
      }
    });
    child.on("error", (err) => done(err));
    child.on("exit", (code) => {
      if (code !== 0 && code !== null) done(new Error(`stdio MCP server exited ${code}`));
    });
    rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "0" } });
  });
}

// ── 看板读数：用真的路由处理器，不另写一份投影 ──────────────────────────────

function fakeApp() {
  const routes = new Map();
  return {
    routes,
    get(p, handler) {
      routes.set(p, handler);
    },
    use() {},
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    type() {
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
}

async function readBoard({ entries }) {
  // 真模块：facet/mcp-catalog.js 的注册函数 + 它自己的 visibleTo 闸。
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const app = fakeApp();
  registerFacetMcpRoutes(app, { resolveUser: () => ({ id: "probe", groups: [] }), entriesFn: () => entries });
  const list = app.routes.get("/api/mcp-catalog");
  const depth = app.routes.get("/api/mcp-catalog/:name");
  if (typeof list !== "function" || typeof depth !== "function") throw new Error("catalog routes missing");
  const req = { query: {}, headers: {} };
  const listRes = fakeRes();
  await list(req, listRes);
  const servers = listRes.body?.servers ?? [];
  const depthRes = fakeRes();
  await depth({ ...req, params: { name: "probe-local-echo" } }, depthRes);
  return { servers, listStatus: listRes.statusCode, depthStatus: depthRes.statusCode, depth: depthRes.body };
}

// ── 链 ──────────────────────────────────────────────────────────────────────

async function runChain({ mode: _mode, root }) {
  const steps = [];
  const mark = (id, ok, detail) => steps.push({ id, ok, detail });

  const { createLocalMcpCatalogSource } = await import("../facet/mcp-catalog-local.js");
  const { validatePackManifest } = await import("../lib/pack-manifest.js");

  // ① 装夹具：清单校验 → 落盘 → 已装行
  const fixture = installFixture(root);
  const manifestErrors = validatePackManifest(fixture.row.manifest);
  if (manifestErrors.length > 0) {
    mark("install", false, `fixture manifest invalid: ${JSON.stringify(manifestErrors.slice(0, 3))}`);
    return { steps };
  }
  mark("install", true, `${fixture.row.packId} → ${fixture.manifestPath}`);

  // ② 列 pack（本机真实已装存储读不到时，探针用夹具行 + 随包 pack，仍算「列 pack」）
  const installed = [fixture.row];
  let bundled = [];
  try {
    const { readBundledPacks } = await import("../facet/mcp-catalog-local.js");
    bundled = readBundledPacks(path.join(REPO, "packs"));
  } catch (err) {
    mark("list-packs", false, `bundled packs unreadable: ${err?.message ?? err}`);
    return { steps };
  }
  mark("list-packs", true, `installed 1 + bundled ${bundled.length}`);

  // ③ 目录源：REGISTRY_URL 未设 = 纯本地；设了 = 并远程（这一步正是负例要红的地方）
  const registryUrl = (process.env.REGISTRY_URL || process.env.MARKET_REGISTRY_URL || "").trim();
  let remoteEntriesFn = null;
  if (registryUrl) {
    remoteEntriesFn = () => {
      // 同步取快照：bridge 的 init 已经触发过一轮（探针在下面等它落地）。
      const bridge = globalThis.__probeBridge;
      const entries = bridge ? bridge.getMarketEntries().mcpServers ?? [] : [];
      return { entries, error: entries.length ? undefined : new Error("registry snapshot is empty") };
    };
  }
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => installed,
    bundledPacksDir: path.join(REPO, "packs"),
    snapshotPaths: [path.join(REPO, "market-catalog.json")],
    operatorServersFn: () => ({}),
    registryUrl,
    remoteEntriesFn,
  });
  const composed = source.snapshot();
  mark("catalog-source", composed.entries.length > 0, `${composed.entries.length} entries; registry=${composed.sources.registry?.state ?? "?"}`);

  // ④ 聚合可见：夹具声明的 server 出现在投影里，且来源标 installed
  const fixtureEntry = composed.entries.find((e) => e.name === "probe-local-echo");
  mark(
    "aggregate",
    Boolean(fixtureEntry) && fixtureEntry.origin === "local-installed",
    fixtureEntry ? `origin=${fixtureEntry.origin}` : "fixture declaration missing from projection",
  );

  // ⑤ 出口调用：真 spawn 本地 stdio MCP，跑 initialize → tools/list → tools/call
  let exitCall = null;
  try {
    const { value, transcript } = await callLocalStdioServer();
    exitCall = value;
    const toolNames = (value?.content?.[0]?.text ?? "").startsWith("echo:offline");
    mark("exit-call", transcript.length >= 3 && toolNames, `stdout frames=${transcript.length}; text=${value?.content?.[0]?.text ?? ""}`);
  } catch (err) {
    mark("exit-call", false, String(err?.message ?? err));
  }

  // ⑥ 看板读数：真路由处理器返回的卡片列表
  try {
    const board = await readBoard({ entries: composed.entries });
    const visible = board.servers.some((s) => s.name === "probe-local-echo");
    mark("board", visible && board.depthStatus === 200, `servers=${board.servers.length}; depth=${board.depthStatus}`);
  } catch (err) {
    mark("board", false, String(err?.message ?? err));
  }

  return { steps, composed, fixture, exitCall };
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    [
      "零依赖链探针（ac-lzd-1 / ac-lzd-2）",
      "  --dns-block   *.finddatatech.cloud 黑洞（默认）",
      "  --offline     全断网（非 loopback 全拦）",
      "  --boot        另起 facet HTTP 服务面（需要 express / node_modules）",
      "  --json        机器可读输出",
    ].join("\n"),
  );
  process.exit(EXIT.PASS);
}

const mode = args.mode;
if (!mode) {
  console.error("判不出（exit 2）：没有指定 --dns-block 或 --offline");
  process.exit(EXIT.UNJUDGEABLE);
}

const guard = installNetworkGuard(mode);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-probe-zero-dep-"));
let report = { mode, exitCode: null, steps: [], leaks: [], entries: 0, blueprint: {} };

const cleanup = () => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* 临时目录清不掉不改变判据 */
  }
};

try {
  // 远程配置时先让 bridge 拉一轮（负例路径）：bridge 的 fetch 已经是我们打桩的那个。
  const registryUrl = (process.env.REGISTRY_URL || process.env.MARKET_REGISTRY_URL || "").trim();
  if (registryUrl) {
    try {
      const bridge = await import("../registry-bridge.js");
      globalThis.__probeBridge = bridge;
      bridge.initRegistryBridge({ fetchImpl: globalThis.fetch });
      await new Promise((r) => setTimeout(r, 400));
      bridge.stopRegistryBridge?.();
    } catch (err) {
      // bridge 起不来不算判不出：本地源仍然可判；记一条步骤供人看。
      report.steps.push({ id: "registry-bridge", ok: false, detail: String(err?.message ?? err) });
    }
  }

  const chain = await runChain({ mode, root });
  report.steps = [...report.steps, ...chain.steps];
  report.entries = chain.composed?.entries?.length ?? 0;

  // --boot：真起 HTTP 服务面（express 不在 = 判不出，不是通过）
  if (args.boot) {
    try {
      await import("../facet/index.js");
      report.steps.push({ id: "boot", ok: true, detail: "facet/index.js imported" });
    } catch (err) {
      report.steps.push({ id: "boot", ok: false, detail: `${err?.code ?? ""} ${err?.message ?? err}`.trim() });
      throw Object.assign(new Error(`环境起不来（--boot）：${err?.message ?? err}`), { unjudgeable: true });
    }
  }
} catch (err) {
  report.steps.push({ id: "chain", ok: false, detail: String(err?.message ?? err) });
  report.exitCode = err?.unjudgeable ? EXIT.UNJUDGEABLE : EXIT.FAIL;
}

// 泄漏判定：dns-block 只判我们域名；offline 判一切非 loopback。
const leaks = guard.attempts.filter((a) => (mode === "offline" ? !LOOPBACK.test(a.host) : OUR_DOMAIN.test(a.host)));
report.leaks = leaks;
const chainOk = report.steps.length > 0 && report.steps.every((s) => s.ok);
const nonEmpty = report.entries > 0;
const noLeak = leaks.length === 0;

if (report.exitCode === null) {
  report.exitCode = chainOk && nonEmpty && noLeak ? EXIT.PASS : EXIT.FAIL;
}

// 蓝图逐条标注（3.2）：当前模式判哪一条，另一条如实写「未执行」。
const verdict = report.exitCode === EXIT.PASS ? "PASS" : report.exitCode === EXIT.UNJUDGEABLE ? "UNJUDGEABLE" : "FAIL";
const judged = mode === "dns-block" ? "ac-lzd-1" : "ac-lzd-2";
const other = mode === "dns-block" ? "ac-lzd-2" : "ac-lzd-1";
report.blueprint = {
  [judged]: { exercised: true, pass: report.exitCode === EXIT.PASS, judge: mode === "dns-block" ? "封 *.finddatatech.cloud" : "全断网" },
  [other]: { exercised: false, pass: null, judge: "另一模式未执行（用 --offline / --dns-block 跑）" },
};

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`零依赖链探针 — 模式 ${mode}（${judged}）`);
  for (const s of report.steps) console.log(`  ${s.ok ? "PASS" : "FAIL"}  ${s.id.padEnd(16)} ${s.detail}`);
  console.log(`  目录条目数: ${report.entries}`);
  console.log(`  外部请求记录: ${guard.attempts.length} 条（其中泄漏 ${leaks.length} 条）`);
  for (const a of leaks) console.log(`    LEAK ${a.kind} ${a.host} ← ${a.detail}`);
  for (const a of guard.attempts.filter((x) => !leaks.includes(x))) console.log(`    note ${a.kind} ${a.host} ← ${a.detail}`);
  console.log(
    `  [ac-lzd-1] ${mode === "dns-block" ? verdict : "NOT-EXERCISED"}  ` +
      `封 *.finddatatech.cloud 时目录面=${report.entries} 条、泄漏=${leaks.length} 条`,
  );
  console.log(
    `  [ac-lzd-2] ${mode === "offline" ? verdict : "NOT-EXERCISED"}  ` +
      `全断网时同一条链（切换模式再跑一次才算数）`,
  );
  console.log(
    report.exitCode === EXIT.PASS
      ? "结果: PASS（零外部请求 + 全链可用）"
      : report.exitCode === EXIT.UNJUDGEABLE
        ? "结果: UNJUDGEABLE（环境起不来，判不出）"
        : "结果: FAIL（见上面 FAIL / LEAK 行）",
  );
}

cleanup();
process.exit(report.exitCode);
