#!/usr/bin/env node
// ── 2.2 线上行为回归（本机可复现版）─────────────────────────────────────────
//
// 判据（openspec: decouple-local-from-registry 2.2）：有 REGISTRY_URL 时，
// 目录条目与变更前逐字段一致（差异只能落在白名单列）。
//
// 做法：起一个本地 HTTP 测试桩（返回固定 JSON 的 registry API），把 REGISTRY_URL
// 指到桩上，然后对**同一份桩数据**跑两条装配：
//
//   before —— 变更前基线（2e44ee74c^，即本地目录源落地前）的 registry-bridge
//             直接产出的 mcpServers（等价于旧 facet/index.js 的
//             entriesFn = () => registryBridge.getMarketEntries().mcpServers）；
//   after  —— 当前工作树的组合源 createLocalMcpCatalogSource（本地优先 + 远程可选）
//             在 REGISTRY_URL 已配置时产出的 entries。
//
// 基线代码用 `git show <ref>:<file>` 抽到临时目录，独立进程运行（两个模块实例，
// 不共享内存状态），所以这是真的 A/B，不是「读代码相信」。
//
// 输出：逐条远程条目逐字段对拍（18 键 + 键序），追加的本地独有条目、被压掉的
// 同名条目（shadowed）逐列记录；同时对比 `/api/mcp-catalog` 卡片面的前后 payload。
//
// 用法：
//   node openspec/changes/decouple-local-from-registry/notes/registry-parity-stub.mjs
//   node …/registry-parity-stub.mjs --out /tmp/parity.json
//   node …/registry-parity-stub.mjs --registry https://registry.example   # 对部署侧真 registry 同一套对比
//
// 退出码：0 一致（差异只有白名单列）/ 1 有未列白名单的差异 / 2 跑不起来（判不出）

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const BASELINE_REF = "2e44ee74c^"; // 本地目录源落地前（2e44ee74c 的父提交）

const EXIT = { PASS: 0, FAIL: 1, UNJUDGEABLE: 2 };

// 基线 registry-bridge 的 import 闭包（无 node_modules 依赖）。
const BASELINE_FILES = [
  "registry-bridge.js",
  "paths.js",
  "lib/persistence.js",
  "lib/supply-annotations.js",
  "lib/pack-locale.js",
  "lib/market-annotations.js",
  "lib/builtin-capabilities.js",
  "packages/core/src/api/market-origin.ts",
];
// 模块加载即读的数据文件：两边都用同一份，避免「基线骨架缺文件」造成假差异。
const BASELINE_DATA_FILES = ["market-annotations.json", "lib/builtin-capabilities.json"];

// ── 测试桩数据（固定 JSON；覆盖 mapServer 的每个字段分支）───────────────────

const STUB_SERVERS = [
  {
    path: "/parity-alpha",
    display_name: "Parity Alpha",
    description: "full-field fixture: tags/tool_list/license/provider/credential/annotation",
    is_enabled: true,
    visibility: "public",
    tags: ["Finance", "Payments"],
    tool_list: [
      { name: "alpha_one", description: "first tool", schema: { type: "object" } },
      { name: "alpha_two", description: "second tool" },
      "alpha_three",
    ],
    license: "Apache-2.0",
    provider_organization: "Acme Labs",
    num_tools: 3,
    deployment: "remote",
    metadata: {
      credential_ref: "parity-alpha-cred",
      annotations: { human: { zh: { name: "阿尔法", summary: "全字段夹具" } } },
    },
  },
  {
    // 最小行：无 display_name / tags / tool_list / provider；license=N/A 必须映射成 null
    path: "/parity-beta",
    is_enabled: true,
    license: "N/A",
  },
  {
    // 禁用行：mapServer 过滤，变更前后都不得出现
    path: "/parity-hidden",
    display_name: "Parity Hidden",
    is_enabled: false,
  },
  {
    // 无 path：mapServer 过滤
    display_name: "Parity No Path",
    is_enabled: true,
  },
  {
    // 组限制 + registry 自带 mcp_endpoint（公开形态要原样保留）
    path: "/parity-gamma",
    display_name: "Parity Gamma",
    is_enabled: true,
    visibility: "group-restricted",
    allowed_groups: ["ops"],
    mcp_endpoint: "https://mcp.example.com/parity-gamma/mcp",
    metadata: { surface: { commercial_tools: ["gamma_one"] } },
  },
];

const STUB_AGENTS = [
  {
    path: "/agents/parity-chat",
    name: "Parity Chat Agent",
    description: "a2a fixture",
    supported_protocol: "a2a",
    is_enabled: true,
  },
  {
    path: "/agents/parity-link",
    name: "Parity Link Agent",
    description: "link fixture",
    url: "https://agents.example.com/parity-link",
    is_enabled: true,
  },
];

// ── 测试桩 HTTP 服务 ────────────────────────────────────────────────────────

function startStub() {
  const requestLog = [];
  const page = (key, rows) => ({
    [key]: rows,
    total_count: rows.length,
    limit: 500,
    offset: 0,
    has_next: false,
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requestLog.push({ method: req.method, path: url.pathname, query: url.search, auth: Boolean(req.headers.authorization) });
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    switch (url.pathname) {
      case "/api/servers":
        return send(200, page("servers", STUB_SERVERS));
      case "/api/skills":
        return send(200, page("skills", []));
      case "/api/agents":
        return send(200, page("agents", STUB_AGENTS));
      case "/api/virtual-servers":
        return send(200, { virtual_servers: [] });
      default:
        return send(404, { error: `stub has no route for ${url.pathname}` });
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        requestLog,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// ── 基线代码抽取 ────────────────────────────────────────────────────────────

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}

function resolveBaselineSha() {
  return sh("git", ["rev-parse", BASELINE_REF]).trim();
}

function extractBaseline(sha, dir) {
  for (const file of [...BASELINE_FILES, ...BASELINE_DATA_FILES]) {
    let body;
    try {
      body = sh("git", ["show", `${sha}:${file}`]);
    } catch {
      if (BASELINE_DATA_FILES.includes(file)) continue; // 数据文件可选
      throw new Error(`baseline file missing: ${file}`);
    }
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  fs.writeFileSync(
    path.join(dir, "runner.mjs"),
    `import fs from "node:fs";
import { initRegistryBridge, getMarketEntries, getAgentEntries, stopRegistryBridge, getCatalogSource, getRegistryUrl } from "./registry-bridge.js";

const out = process.argv[2];
initRegistryBridge({});
const deadline = Date.now() + 10000;
let market = { mcpServers: [], skills: [] };
let agents = [];
while (Date.now() < deadline) {
  market = getMarketEntries();
  agents = getAgentEntries();
  if ((market.mcpServers ?? []).length > 0) break;
  await new Promise((r) => setTimeout(r, 50));
}
fs.writeFileSync(
  out,
  JSON.stringify({ market, agents, debug: { source: getCatalogSource(), registryUrl: getRegistryUrl() } }, null, 2),
);
stopRegistryBridge();
`,
  );
}

// 必须异步 spawn：测试桩跑在本进程里，execFileSync 会阻塞事件循环让桩回不了包。
function runBaseline(dir, stubUrl) {
  const outFile = path.join(dir, "snapshot.json");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(dir, "runner.mjs"), outFile], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, REGISTRY_URL: stubUrl, MARKET_REGISTRY_URL: "", FACET_CATALOG_URL: "" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`baseline runner timed out; stderr: ${stderr}`));
    }, 20_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`baseline runner exited ${code}: ${stderr || stdout}`));
        return;
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(outFile, "utf8"));
        parsed.stderr = stderr.trim();
        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    });
  });
}

// ── 对拍工具 ────────────────────────────────────────────────────────────────

function diffValues(before, after, at, out) {
  if (Array.isArray(before) || Array.isArray(after)) {
    if (JSON.stringify(before) !== JSON.stringify(after)) out.push({ path: at, before, after });
    return;
  }
  if (before && after && typeof before === "object" && typeof after === "object") {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const key of keys) diffValues(before[key], after[key], at ? `${at}.${key}` : key, out);
    return;
  }
  if (!Object.is(before, after)) out.push({ path: at, before, after });
}

function fieldDiff(before, after) {
  const out = [];
  diffValues(before, after, "", out);
  const keysBefore = Object.keys(before ?? {});
  const keysAfter = Object.keys(after ?? {});
  const keyOrderSame = JSON.stringify(keysBefore) === JSON.stringify(keysAfter);
  return { fields: out, keyOrderSame, keyCountBefore: keysBefore.length, keyCountAfter: keysAfter.length };
}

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

async function apiServers(register, entries) {
  const app = fakeApp();
  register(app, { resolveUser: () => ({ id: "parity", groups: ["ops"] }), entriesFn: () => entries });
  const handler = app.routes.get("/api/mcp-catalog");
  if (typeof handler !== "function") throw new Error("catalog route missing");
  const res = fakeRes();
  await handler({ query: {}, headers: {} }, res);
  return res.body?.servers ?? [];
}

async function waitForBridge(bridge, { timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let market = { mcpServers: [], skills: [] };
  let agents = [];
  while (Date.now() < deadline) {
    market = bridge.getMarketEntries();
    agents = bridge.getAgentEntries();
    if ((market.mcpServers ?? []).length > 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { market, agents };
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const outFile = outArg >= 0 ? path.resolve(args[outArg + 1]) : path.join(HERE, "registry-parity-2026-12-11.json");
const registryArg = args.indexOf("--registry");
// 默认起本地测试桩；`--registry <url>` 可直接对部署侧真 registry 做同一套 dump 对比。
const externalRegistry = registryArg >= 0 ? (args[registryArg + 1] ?? "").trim() : "";

let stub = null;
let registryUrl = "";
let tmpRoot = null;

try {
  const baselineSha = resolveBaselineSha();
  const bridgeBlobBaseline = sh("git", ["rev-parse", `${baselineSha}:registry-bridge.js`]).trim();
  const bridgeBlobHead = sh("git", ["rev-parse", "HEAD:registry-bridge.js"]).trim();

  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "decouple2-parity-"));
  const baseDir = path.join(tmpRoot, "baseline");
  extractBaseline(baselineSha, baseDir);

  if (externalRegistry) {
    registryUrl = externalRegistry;
  } else {
    stub = await startStub();
    registryUrl = stub.url;
  }
  process.env.REGISTRY_URL = registryUrl;
  process.env.MARKET_REGISTRY_URL = "";
  process.env.FACET_CATALOG_URL = "";

  const baseline = await runBaseline(baseDir, registryUrl);

  // ── after：当前工作树的装配（facet/index.js 的同一条缝）─────────────────
  const bridge = await import(pathToFileURL(path.join(REPO, "registry-bridge.js")).href);
  bridge.initRegistryBridge({ fetchImpl: globalThis.fetch });
  const current = await waitForBridge(bridge);

  const { createLocalMcpCatalogSource } = await import(
    pathToFileURL(path.join(REPO, "facet/mcp-catalog-local.js")).href
  );
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [], // 干净机器口径：无已装 pack（随包 + 快照仍构成目录面）
    bundledPacksDir: path.join(REPO, "packs"),
    snapshotPaths: [path.join(REPO, "market-catalog.json")],
    operatorServersFn: () => ({}),
    registryUrl,
    remoteEntriesFn: () => {
      const entries = bridge.getMarketEntries().mcpServers ?? [];
      return { entries, error: entries.length ? undefined : new Error("registry snapshot is empty") };
    },
  });
  const composed = source.snapshot();

  const beforeEntries = baseline.market.mcpServers ?? [];
  const beforeNames = beforeEntries.map((e) => e.name);
  const afterEntries = composed.entries ?? [];
  const afterRemote = afterEntries.filter((e) => beforeNames.includes(e.name));
  const afterNames = new Set(afterEntries.map((e) => e.name));
  const appended = afterEntries.filter((e) => !beforeNames.includes(e.name));
  const missingRemote = beforeNames.filter((n) => !afterNames.has(n));

  // 远程条目：逐条逐字段（18 键 + 键序）
  const perEntry = beforeEntries.map((before) => {
    const at = afterEntries.findIndex((e) => e.name === before.name);
    const after = at >= 0 ? afterEntries[at] : null;
    return {
      name: before.name,
      indexBefore: beforeNames.indexOf(before.name),
      indexAfter: at,
      byteIdentical: JSON.stringify(before) === JSON.stringify(after),
      ...fieldDiff(before, after),
    };
  });
  const remotePrefixByteIdentical =
    JSON.stringify(afterEntries.slice(0, beforeEntries.length)) === JSON.stringify(beforeEntries);
  const fieldDiffs = perEntry.flatMap((e) => e.fields.map((d) => ({ name: e.name, ...d })));
  const keyOrderDiffs = perEntry.filter((e) => !e.keyOrderSame).map((e) => e.name);

  // 追加的本地独有条目：按 origin 统计（白名单差异列）
  const appendedByOrigin = {};
  for (const e of appended) appendedByOrigin[e.origin] = (appendedByOrigin[e.origin] ?? 0) + 1;

  // agents 腿（bridge 未改，应逐字段一致）
  const agentsBefore = baseline.agents ?? [];
  const agentsAfter = current.agents ?? [];
  const agentsIdentical = JSON.stringify(agentsBefore) === JSON.stringify(agentsAfter);

  // ── 卡片面：/api/mcp-catalog 前后 payload ───────────────────────────────
  const { registerFacetMcpRoutes } = await import(
    pathToFileURL(path.join(REPO, "facet/mcp-catalog.js")).href
  );
  const apiBefore = await apiServers(registerFacetMcpRoutes, beforeEntries);
  const apiAfter = await apiServers(registerFacetMcpRoutes, afterEntries);
  const apiBeforeByName = new Map(apiBefore.map((r) => [r.name, r]));
  const apiRemoteDiffs = [];
  for (const row of apiBefore) {
    const mirror = apiAfter.find((r) => r.name === row.name);
    diffValues(row, mirror, row.name, apiRemoteDiffs);
  }
  const apiAppended = apiAfter.filter((r) => !apiBeforeByName.has(r.name));

  const pass =
    remotePrefixByteIdentical &&
    fieldDiffs.length === 0 &&
    keyOrderDiffs.length === 0 &&
    missingRemote.length === 0 &&
    agentsIdentical &&
    apiRemoteDiffs.length === 0;

  const report = {
    generatedAt: new Date().toISOString(),
    background: `2.2 online-behaviour regression against ${externalRegistry ? "a real registry" : "a local stub registry"}`,
    baselineRef: BASELINE_REF,
    baselineSha,
    headSha: sh("git", ["rev-parse", "HEAD"]).trim(),
    registryUrl,
    registryBridgeBlob: { baseline: bridgeBlobBaseline, head: bridgeBlobHead, identical: bridgeBlobBaseline === bridgeBlobHead },
    registryUrl,
    stub: stub ? { url: stub.url, requests: stub.requestLog } : null,
    before: {
      remoteCount: beforeEntries.length,
      names: beforeNames,
      entries: beforeEntries,
      agents: agentsBefore,
      apiRowCount: apiBefore.length,
      apiRows: apiBefore,
      debug: baseline.debug ?? null,
      stderr: baseline.stderr ?? "",
    },
    after: {
      totalEntries: afterEntries.length,
      remoteCount: afterRemote.length,
      remoteEntries: afterRemote,
      appended,
      appendedByOrigin,
      shadowed: composed.sources?.shadowed ?? [],
      registrySource: composed.sources?.registry ?? null,
      agents: agentsAfter,
      apiRowCount: apiAfter.length,
      apiAppended: apiAppended.map((r) => r.name),
    },
    parity: {
      pass,
      remotePrefixByteIdentical,
      perEntry,
      fieldDiffs,
      keyOrderDiffs,
      missingRemote,
      agentsIdentical,
      apiRemoteDiffs,
    },
  };
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log(`registry-parity — REGISTRY_URL=${registryUrl}`);
  console.log(`  baseline            ${baselineSha} (${BASELINE_REF})`);
  console.log(
    `  bridge blob         ${bridgeBlobBaseline.slice(0, 12)} vs HEAD ${bridgeBlobHead.slice(0, 12)} ` +
      (bridgeBlobBaseline === bridgeBlobHead ? "(identical — 差异只可能来自装配)" : "(DIFFERS)"),
  );
  if (stub) console.log(`  stub requests       ${stub.requestLog.map((r) => r.path).join(", ")}`);
  if (!beforeEntries.length) {
    console.log(`  baseline debug      ${JSON.stringify(baseline.debug ?? null)}`);
    if (baseline.stderr) console.log(`  baseline stderr     ${baseline.stderr.replace(/\n/g, " | ")}`);
  }
  console.log(`  remote entries      before ${beforeEntries.length} / after ${afterRemote.length}; appended local ${appended.length} ` +
    `(${Object.entries(appendedByOrigin).map(([k, v]) => `${k}:${v}`).join(", ") || "none"})`);
  console.log(`  field diffs         ${fieldDiffs.length}${fieldDiffs.length ? " → " + fieldDiffs.map((d) => `${d.name}.${d.path}`).join(", ") : ""}`);
  console.log(`  key order           ${keyOrderDiffs.length ? "DIFFERS: " + keyOrderDiffs.join(", ") : "same"}`);
  console.log(`  shadowed            ${(composed.sources?.shadowed ?? []).length}`);
  console.log(`  agents              before ${agentsBefore.length} / after ${agentsAfter.length}; ${agentsIdentical ? "identical" : "DIFFERS"}`);
  console.log(`  api rows            before ${apiBefore.length} / after ${apiAfter.length}; remote diffs ${apiRemoteDiffs.length}; appended ${apiAppended.length}`);
  console.log(`  json                ${outFile}`);
  console.log(pass ? "结果: PASS（远程条目逐字段一致；差异只有本地追加）" : "结果: FAIL（见 field diffs / missing）");
  process.exitCode = pass ? EXIT.PASS : EXIT.FAIL;
} catch (err) {
  console.error(`结果: UNJUDGEABLE（跑不起来，判不出）\n${err?.stack ?? err}`);
  process.exitCode = EXIT.UNJUDGEABLE;
} finally {
  try {
    if (stub) await stub.close();
  } catch {
    /* ignore */
  }
  try {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
