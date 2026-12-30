// ── 本地 MCP 目录源 — 单文件测试（openspec: decouple-local-from-registry 1.1/1.2/2.1）
//
// 判据来自 tasks.md：
//   1.1 纯投影三态（仅 pack / 仅快照 / 两源同 id 冲突取 pack）
//   1.2 两源同形（本地投影的字段集 == 远程 mapServer 的字段集）
//   2.1 数据源切换三态（无配置 / 有配置可达 / 有配置不可达）
//
// 只跑本文件（8GB 机器不跑全量）：node --test facet/mcp-catalog-local.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  MCP_SPECIES_FIELDS,
  LOCAL_ORIGIN_INSTALLED,
  LOCAL_ORIGIN_SNAPSHOT,
  SOURCE_SNAPSHOT,
  speciesFieldSet,
  projectPackDeclarations,
  projectSnapshotDoc,
  snapshotConfigTemplate,
  projectLocalCatalog,
  composeCatalogSources,
  readBundledPacks,
  readSnapshotFile,
  createLocalMcpCatalogSource,
} from "./mcp-catalog-local.js";

// ── 夹具 ────────────────────────────────────────────────────────────────────

const packRow = (name, registryNames) => ({
  packId: name,
  name,
  // db.listInstalledPacks() 的行形状：manifest 是解析后的清单对象。
  manifest: {
    id: name,
    name,
    mcpServers: registryNames.map((registryName) => ({ registryName })),
  },
});

const snapshotDoc = (names) => ({
  _meta: { as_of: "2026-11-26T14:19:35.556Z", source: "supply-catalog", base: "https://facet.finddatatech.cloud" },
  mcpServers: names.map((name) => ({
    name,
    displayName: name,
    description: `snapshot ${name}`,
    category: "Catalog",
    icon: "box",
    configTemplate: { url: `https://mcp.finddatatech.cloud/${name}/mcp`, headers: { Authorization: "Bearer <your_token>" } },
    installInstructions: "Served through your MCP gateway. Fill in your gateway access token.",
    origin: "facet-catalog",
    groups: [],
  })),
});

// registry-bridge.mapServer() 的产物字段集（逐键抄自 registry-bridge.js:270-325）。
// 这是「远程」那一侧的契约样本：本地投影必须与它同形（1.2）。
const REMOTE_FIXTURE = {
  name: "wire-customer",
  displayName: "wire-customer",
  description: "remote description",
  category: "Registry",
  icon: "box",
  configTemplate: { url: "https://mcp.example.test/wire-customer/mcp", headers: { Authorization: "Bearer <your_token>" } },
  installInstructions: "Served through your MCP gateway. Fill in your gateway access token.",
  origin: "registry",
  groups: [],
  toolList: null,
  toolDetails: null,
  license: null,
  providerOrganization: null,
  numTools: null,
  tags: [],
  deployment: null,
  annotations: null,
  credentialRef: null,
};

// ── 1.1 纯投影三态 ──────────────────────────────────────────────────────────

test("1.1 仅 pack：已装声明成为目录条目，来源标 local-installed", () => {
  const { entries, sources } = projectLocalCatalog({
    installedPacks: [packRow("crm-desk-suite", ["crm-desk"])],
    snapshot: null,
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, "crm-desk");
  assert.equal(entries[0].origin, LOCAL_ORIGIN_INSTALLED);
  assert.match(entries[0].installInstructions, /crm-desk-suite/);
  assert.equal(sources.installed.state, "present");
  assert.deepEqual(sources.installed.packs, ["crm-desk-suite"]);
  assert.equal(sources.snapshot.state, "absent");
});

test("1.1 仅快照：无已装 pack 时由 market-catalog.json 兜底，来源标 local-snapshot", () => {
  const { entries, sources } = projectLocalCatalog({
    installedPacks: [],
    snapshot: snapshotDoc(["capability-catalog", "wire-customer"]),
  });
  assert.deepEqual(entries.map((e) => e.name), ["capability-catalog", "wire-customer"]);
  assert.ok(entries.every((e) => e.origin === LOCAL_ORIGIN_SNAPSHOT));
  assert.equal(sources.installed.state, "absent");
  assert.equal(sources.snapshot.state, "present");
  assert.equal(sources.snapshot.count, 2);
  assert.equal(sources.snapshot.asOf, "2026-11-26T14:19:35.556Z");
});

test("1.1 两源同 id：pack 声明优先（它在跑），快照那条进 shadowedByInstalled", () => {
  const { entries, sources } = projectLocalCatalog({
    installedPacks: [packRow("trading-pack", ["wire-customer"])],
    snapshot: snapshotDoc(["wire-customer", "capability-catalog"]),
  });
  const wire = entries.find((e) => e.name === "wire-customer");
  assert.equal(wire.origin, LOCAL_ORIGIN_INSTALLED, "同 id 必须是 pack 声明赢");
  assert.equal(wire.description, "", "胜出的是 pack 声明（无 description），不是快照的描述");
  assert.deepEqual(sources.snapshot.shadowedByInstalled, ["wire-customer"]);
  assert.equal(entries.length, 2, "另一条本地独有（capability-catalog）照常并入");
});

test("1.1 空态诚实：无 pack、无快照 ⇒ 空数组 + 两源都 absent（不伪造条目）", () => {
  const { entries, sources } = projectLocalCatalog({ installedPacks: [], snapshot: null });
  assert.deepEqual(entries, []);
  assert.equal(sources.installed.state, "absent");
  assert.equal(sources.snapshot.state, "absent");
});

test("1.1 操作者层（mcp.json）给地址：url ⇒ deployment=remote；command ⇒ local；没有 ⇒ 不编造", () => {
  const packs = [packRow("p", ["a", "b", "c"])];
  const { entries } = projectLocalCatalog({
    installedPacks: packs,
    operatorServers: { a: { url: "http://127.0.0.1:9101/mcp" }, b: { command: "node", args: ["srv.js"] } },
  });
  const byName = new Map(entries.map((e) => [e.name, e]));
  assert.equal(byName.get("a").configTemplate.url, "http://127.0.0.1:9101/mcp");
  assert.equal(byName.get("a").deployment, "remote");
  assert.equal(byName.get("b").deployment, "local");
  assert.equal(byName.get("c").configTemplate.url, "", "没声明地址就必须是空串，不是猜出来的网关路径");
  assert.equal(byName.get("c").deployment, null);
});

test("1.1 非声明形状被跳过：没有 registryName / 不是数组，都不进目录", () => {
  const entries = projectPackDeclarations([
    { name: "broken", manifest: { mcpServers: [{ description: "no registryName" }, null, "x"] } },
    { name: "no-mcp", manifest: { mcpServers: undefined } },
  ]);
  assert.deepEqual(entries, []);
});

// ── 1.2 两源同形 ────────────────────────────────────────────────────────────

test("1.2 同形：本地投影的字段集 == 物种契约 == 远程 mapServer 产物", () => {
  const local = projectPackDeclarations([packRow("p", ["wire-customer"])])[0];
  const snap = projectSnapshotDoc(snapshotDoc(["wire-customer"]))[0];
  const contract = [...MCP_SPECIES_FIELDS].sort();
  assert.deepEqual(speciesFieldSet(local), contract);
  assert.deepEqual(speciesFieldSet(snap), contract);
  assert.deepEqual(speciesFieldSet(REMOTE_FIXTURE), contract, "远程那条也是同一套键（值不同）");
});

test("1.2 本地条目不带 visibility 键：否则 visibleTo() 的 fail-closed 闸会把它判成不可见", () => {
  const entry = projectPackDeclarations([packRow("p", ["x"])])[0];
  assert.equal("visibility" in entry, false);
});

test("1.2 快照值原样带过：端点是快照声明的那个，不改写成网关推导", () => {
  const entry = projectSnapshotDoc(snapshotDoc(["capability-catalog"]))[0];
  assert.equal(entry.configTemplate.url, "https://mcp.finddatatech.cloud/capability-catalog/mcp");
  assert.deepEqual(entry.groups, []);
  assert.equal(entry.origin, LOCAL_ORIGIN_SNAPSHOT);
});

test("1.2 snapshotConfigTemplate：url 形态原样带过，缺 headers 补默认头，不混入 command 键", () => {
  const url = snapshotConfigTemplate({
    url: "https://mcp.example.test/x/mcp",
    headers: { Authorization: "Bearer abc" },
  });
  assert.deepEqual(url, {
    url: "https://mcp.example.test/x/mcp",
    headers: { Authorization: "Bearer abc" },
  });
  assert.equal("command" in url, false);
  const bare = snapshotConfigTemplate({ url: "https://mcp.example.test/y/mcp" });
  assert.deepEqual(bare.headers, { Authorization: "Bearer <your_token>" });
  // 非对象 / 数组 / 标量 ⇒ 诚实空 url + 默认头，不抛错、不编造命令
  for (const bad of [null, undefined, "npx", [], 42]) {
    const out = snapshotConfigTemplate(bad);
    assert.equal(out.url, "");
    assert.equal(out.command, undefined);
  }
});

test("1.2 snapshotConfigTemplate：stdio 形态保留 command/args/env 且不伪造 url/headers", () => {
  const src = {
    command: "npx",
    args: ["-y", "@finddatatechnology/fd-knowledge", "mcp"],
    env: { KNOWLEDGE_DATA_DIR: "/data" },
    url: "https://must-not-be-used.example.test/mcp",
    headers: { Authorization: "Bearer should-not-leak" },
  };
  const out = snapshotConfigTemplate(src);
  assert.deepEqual(out, {
    command: "npx",
    args: ["-y", "@finddatatechnology/fd-knowledge", "mcp"],
    env: { KNOWLEDGE_DATA_DIR: "/data" },
  });
  assert.equal("url" in out, false, "stdio 条目不得带编造的 url");
  assert.equal("headers" in out, false, "stdio 条目不得带伪造的 Authorization 头");
  // env 是拷贝：改投影输出不污染快照源对象
  out.env.KNOWLEDGE_DATA_DIR = "/mutated";
  assert.equal(src.env.KNOWLEDGE_DATA_DIR, "/data");
  // 空白 command 不算 stdio：退回 url 形态，不产出空命令条目
  const blank = snapshotConfigTemplate({ command: "   ", url: "https://mcp.example.test/z/mcp" });
  assert.equal(blank.command, undefined);
  assert.equal(blank.url, "https://mcp.example.test/z/mcp");
});

// ── register-memory-knowledge-mcp 1.2：真实 market-catalog 快照含永忆/知库 ──
// 判据（tasks.yaml 1.2 local-source-includes-both）：snapshot 投影含 fd-memory 与
// fd-knowledge 两条（SOURCE_SNAPSHOT 计数从 30 增至 32）；既有 30 条的投影键集不变。
// 负例：从真实快照克隆删任一条，投影断言必红并点名缺的那条。

const REQUIRED_LOCAL_SNAPSHOT_NAMES = ["fd-memory", "fd-knowledge", "fd-open-data-mcp"];
// Bundled packs (domain-mcp-* etc.) declare these servers too; same-id
// local-installed entries win and the snapshot copies are shadowed.
const BUNDLED_PACK_MCP_NAMES = [
  "edu-catalog", "edu-classroom", "edu-learning",
  "fd-cn-report", "fd-daas-mcp", "fd-erp-ledger-mcp", "fd-find-data-business-mcp",
  "fd-knowledge", "fd-legal-search-mcp", "fd-memory", "fd-open-data-mcp", "fd-text-core",
  "fd-zhengxin", "zhiyantai",
];
const readRealMarketCatalog = () =>
  JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "market-catalog.json"), "utf8"));

function requireBothSnapshotNames(entries) {
  for (const name of REQUIRED_LOCAL_SNAPSHOT_NAMES) {
    assert.ok(
      entries.some((e) => e?.name === name),
      `snapshot projection is missing '${name}'`,
    );
  }
  return REQUIRED_LOCAL_SNAPSHOT_NAMES.map((name) => entries.find((e) => e.name === name));
}

test("1.2 真实快照投影含 fd-memory 与 fd-knowledge：SOURCE_SNAPSHOT 计数 30 → 37（2026-12-17 刷新 +5）", () => {
  const doc = readRealMarketCatalog();
  const incumbentCount = doc.mcpServers.filter((s) => !REQUIRED_LOCAL_SNAPSHOT_NAMES.includes(s.name)).length;
  assert.equal(incumbentCount, 34, `既有条目应为 34 条，实测 ${incumbentCount}`);
  assert.equal(doc.mcpServers.length, 37);

  const { entries, sources } = projectLocalCatalog({ installedPacks: [], snapshot: doc });
  const [memory, knowledge] = requireBothSnapshotNames(entries);
  assert.equal(sources.snapshot.id, SOURCE_SNAPSHOT);
  assert.equal(sources.snapshot.state, "present");
  assert.equal(sources.snapshot.count, 37);
  assert.ok(sources.snapshot.count > incumbentCount, "SOURCE_SNAPSHOT 计数必须比既有 35 条增长");
  assert.equal(memory.origin, LOCAL_ORIGIN_SNAPSHOT);
  assert.equal(knowledge.origin, LOCAL_ORIGIN_SNAPSHOT);
});

test("1.2 既有投影键集不变：全部 37 条都是同一套 18 键物种形状", () => {
  const doc = readRealMarketCatalog();
  const entries = projectSnapshotDoc(doc);
  assert.equal(entries.length, doc.mcpServers.length);
  const contract = [...MCP_SPECIES_FIELDS].sort();
  for (const entry of entries) {
    assert.deepEqual(speciesFieldSet(entry), contract, `${entry.name} 投影键集漂移`);
  }
  assert.deepEqual(
    entries.map((e) => e.name),
    doc.mcpServers.map((s) => s.name),
    "投影顺序与快照一致",
  );
});

test("1.2 两种 configTemplate 原样带过：fd-memory 与 fd-knowledge 都保留托管 url 形态", () => {
  const entries = projectSnapshotDoc(readRealMarketCatalog());
  const [memory, knowledge] = requireBothSnapshotNames(entries);
  assert.equal(memory.configTemplate.url, "https://memory.finddatatech.cloud/mcp");
  assert.equal(memory.configTemplate.headers?.Authorization, "Bearer <your_token>");
  // fd-knowledge 以托管 streamable-http 端点注册（实测 401=活），本地形态在
  // localConfigTemplate 里（双形态机制，2026-12-16 用户裁决）。stdio 形态由
  // snapshotConfigTemplate 的合成 fixture 用例覆盖，快照条目原样带过。
  assert.equal(knowledge.configTemplate.url, "https://platform.finddatatech.cloud/api/knowledge/mcp");
  assert.equal(knowledge.configTemplate.headers?.Authorization, "Bearer <your_token>");
  assert.equal(knowledge.configTemplate.command, undefined, "url 条目不得混入 command 键");
});

test("1.2 createLocalMcpCatalogSource 读真实快照：无已装 pack 也含两条（远程跳过、不发起请求）", () => {
  let remoteCalls = 0;
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [],
    snapshotPaths: [path.resolve(import.meta.dirname, "..", "market-catalog.json")],
    registryUrl: "",
    remoteEntriesFn: () => {
      remoteCalls += 1;
      return { entries: [] };
    },
  });
  const got = source.snapshot();
  requireBothSnapshotNames(got.entries);
  assert.equal(got.sources.snapshot.count, 37);
  assert.equal(got.sources.registry.state, "skipped");
  assert.equal(remoteCalls, 0);
});

test("1.2 随包 pack 声明的服务器（local-installed 赢），快照计数仍为 37 且 shadowedByInstalled 点名", () => {
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [],
    bundledPacksDir: path.resolve(import.meta.dirname, "..", "packs"),
    snapshotPaths: [path.resolve(import.meta.dirname, "..", "market-catalog.json")],
  });
  const got = source.snapshot();
  const byName = new Map(got.entries.map((e) => [e.name, e]));
  for (const name of BUNDLED_PACK_MCP_NAMES) {
    assert.equal(byName.get(name)?.origin, LOCAL_ORIGIN_INSTALLED, `${name} 由随包 pack 声明（同 id 时 installed 赢）`);
  }
  assert.equal(got.sources.snapshot.count, 37, "SOURCE_SNAPSHOT 计数是完整快照数，不因 shadowed 缩水");
  assert.deepEqual(
    [...got.sources.snapshot.shadowedByInstalled].sort(),
    [...BUNDLED_PACK_MCP_NAMES].sort(),
  );
});

test("1.2 负例自证：从真实快照删任一条，投影必红并点名缺的那条", () => {
  const doc = readRealMarketCatalog();
  for (const name of REQUIRED_LOCAL_SNAPSHOT_NAMES) {
    const clone = structuredClone(doc);
    clone.mcpServers = clone.mcpServers.filter((s) => s?.name !== name);
    const entries = projectSnapshotDoc(clone);
    assert.equal(entries.length, 36, `删掉 ${name} 后投影计数应回落 1`);
    assert.throws(() => requireBothSnapshotNames(entries), new RegExp(name), `删掉 ${name} 必须红并点名`);
  }
});

// ── 2.1 数据源切换三态 ──────────────────────────────────────────────────────

test("2.1 无配置：registry 源标 skipped，目录完全由本地源供（不发起远程读取）", () => {
  let remoteCalls = 0;
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [packRow("p", ["wire-customer"])],
    snapshotPaths: [],
    registryUrl: "",
    remoteEntriesFn: () => {
      remoteCalls += 1;
      return { entries: [] };
    },
  });
  const got = source.snapshot();
  assert.equal(remoteCalls, 0, "未配置 REGISTRY_URL 时不得调用远程读取器");
  assert.equal(got.sources.registry.state, "skipped");
  assert.equal(got.sources.registry.reason, "REGISTRY_URL not configured");
  assert.deepEqual(got.entries.map((e) => e.name), ["wire-customer"]);
});

test("2.1 有配置可达：远程条目逐字段保留（同名远程赢），本地独有条目追加，冲突进 shadowed", () => {
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [packRow("p", ["wire-customer", "local-only"])],
    registryUrl: "https://registry.example.test",
    remoteEntriesFn: () => ({ entries: [{ ...REMOTE_FIXTURE }] }),
  });
  const got = source.snapshot();
  const wire = got.entries.find((e) => e.name === "wire-customer");
  assert.deepEqual(wire, REMOTE_FIXTURE, "同名时必须是远程那条原样（线上行为不变）");
  assert.ok(got.entries.some((e) => e.name === "local-only"), "远程没有的本地条目照常并入");
  assert.equal(got.sources.registry.state, "ok");
  assert.equal(got.sources.registry.count, 1);
  assert.deepEqual(got.sources.shadowed, ["wire-customer"]);
});

test("2.1 有配置不可达：远程标 unavailable + 原因，本地目录照常（不拖垮）", () => {
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [packRow("p", ["wire-customer"])],
    registryUrl: "https://registry.example.test",
    remoteEntriesFn: () => {
      throw new Error("getaddrinfo ENOTFOUND registry.example.test");
    },
  });
  const got = source.snapshot();
  assert.deepEqual(got.entries.map((e) => e.name), ["wire-customer"]);
  assert.equal(got.sources.registry.state, "unavailable");
  assert.match(got.sources.registry.reason, /ENOTFOUND/);
});

test("2.1 有配置但远程空快照：按 unavailable 记（空目录不是成功）", () => {
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => [],
    registryUrl: "https://registry.example.test",
    remoteEntriesFn: () => ({ entries: [], error: new Error("registry snapshot is empty") }),
  });
  const got = source.snapshot();
  assert.equal(got.sources.registry.state, "unavailable");
  assert.match(got.sources.registry.reason, /empty/);
});

test("2.1 已装 pack 读不动（DB 未起）不致命：随包 pack + 快照仍然构成目录面", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-local-bundled-"));
  fs.mkdirSync(path.join(dir, "crm"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "crm", "manifest.json"),
    JSON.stringify({ id: "crm", name: "crm", mcpServers: [{ registryName: "crm-desk" }] }),
  );
  const source = createLocalMcpCatalogSource({
    installedPacksFn: () => {
      throw new Error("better-sqlite3 not installed");
    },
    bundledPacksDir: dir,
    snapshotPaths: [],
  });
  const got = source.snapshot();
  assert.deepEqual(got.entries.map((e) => e.name), ["crm-desk"]);
  assert.deepEqual(got.sources.installed.packs, ["crm"]);
});

// ── 薄 I/O 层 ───────────────────────────────────────────────────────────────

test("readSnapshotFile：缺失文件 ⇒ null（诚实空态），存在则解析", () => {
  assert.equal(readSnapshotFile("/definitely/not/here/market-catalog.json"), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-local-snap-"));
  const file = path.join(dir, "market-catalog.json");
  fs.writeFileSync(file, JSON.stringify(snapshotDoc(["x"])));
  assert.equal(readSnapshotFile(file).mcpServers[0].name, "x");
});

test("readBundledPacks：仓库 packs/ 目录里声明了 mcpServers 的 pack 被读出", () => {
  const repoPacks = path.resolve(import.meta.dirname, "..", "packs");
  const packs = readBundledPacks(repoPacks);
  assert.ok(packs.length >= 10, `仓库自带 pack 至少 10 个，实测 ${packs.length}`);
  const byRegistryName = new Map();
  for (const p of packs) {
    for (const m of p.manifest.mcpServers ?? []) {
      if (!m?.registryName) continue;
      if (!byRegistryName.has(m.registryName)) byRegistryName.set(m.registryName, new Set());
      byRegistryName.get(m.registryName).add(p.packId);
    }
  }
  // register-memory-knowledge-mcp 1.1 起 memory/knowledge 两个随包 pack 也声明了 mcpServers；
  // model-training 等后续 pack 也可复用 fd-memory，因此断言「谁声明过」而不是最后一条覆盖者。
  assert.equal(byRegistryName.get("chatwoot"), undefined);
  assert.ok(byRegistryName.get("fd-memory")?.has("memory"));
  assert.ok(byRegistryName.get("fd-knowledge")?.has("knowledge"));
});

test("composeCatalogSources 可单独调用（纯函数）：本地在前、远程同名覆盖", () => {
  const local = projectLocalCatalog({ installedPacks: [packRow("p", ["a"])], snapshot: null });
  const merged = composeCatalogSources({ local, remote: { entries: [{ ...REMOTE_FIXTURE, name: "b" }], state: { id: "registry", state: "ok", count: 1 } } });
  assert.deepEqual(merged.entries.map((e) => e.name), ["b", "a"]);
  assert.equal(merged.sources.registry.state, "ok");
  assert.deepEqual(merged.sources.shadowed, []);
});

// ── 2.1 启动序列装配（无 express 也能判的结构面）────────────────────────────
// index.js 起不来（本机无 node_modules），所以默认路径的**装配**用源码判据钉住：
// 默认分支必须注入本地组合源、且必须有来源读面。逻辑本身由上面的单测覆盖。

test("2.1 index.js：默认路径注入本地组合源 + 注册 /api/mcp-catalog-sources", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "index.js"), "utf8");
  assert.match(src, /createLocalMcpCatalogSource\(/, "启动序列必须建本地组合源");
  assert.match(src, /entriesFn: mcpEntriesFn/, "默认（非 SUPPLY_STORE_CATALOG）路径必须注入组合 entriesFn");
  assert.match(src, /:\s*mcpCatalogSource\.entries\(\)/, "组合 entriesFn 默认落到本地组合源");
  assert.match(src, /app\.get\("\/api\/mcp-catalog-sources"/, "来源读面必须在核心注册（空态诚实/unavailable 的可判落点）");
  assert.match(src, /registryUrl: REGISTRY_BRIDGE_URL/, "远程只在配置了 REGISTRY_URL 时并入");
});

// ── 3.1 探针四态（真跑脚本；不依赖 express）────────────────────────────────

const PROBE = path.resolve(import.meta.dirname, "..", "scripts", "probe-local-zero-dependency.mjs");
const runProbe = (args, extraEnv = {}) =>
  spawnSync(process.execPath, [PROBE, ...args, "--json"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...extraEnv },
    encoding: "utf8",
    timeout: 30_000,
  });

test("3.1 探针 --dns-block：exit 0，目录条目数 > 0，泄漏为空，蓝图标注 ac-lzd-1", () => {
  const r = runProbe(["--dns-block"]);
  // Status first: a crashed child yields empty stdout, and parsing first
  // turned its stderr into an unhelpful "Unexpected end of JSON input"
  // (41210120 shard 6, 2026-12-11).
  assert.equal(r.status, 0, `probe exited ${r.status}: ${r.stderr}`);
  const report = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  assert.ok(report.entries > 0, `目录条目数应 > 0，实测 ${report.entries}`);
  assert.deepEqual(report.leaks, []);
  assert.equal(report.blueprint["ac-lzd-1"].pass, true);
  assert.equal(report.blueprint["ac-lzd-2"].exercised, false, "另一模式必须如实标未执行");
});

test("3.1 探针真实可红：REGISTRY_URL 指回我们域名 ⇒ exit 1 且列出泄漏请求", () => {
  const r = runProbe(["--dns-block"], { REGISTRY_URL: "https://registry.finddatatech.cloud" });
  assert.equal(r.status, 1, `有泄漏请求就必须 exit 1（实测 ${r.status}）: ${r.stderr}`);
  const report = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  assert.ok(report.leaks.length >= 1, "泄漏清单不能为空");
  assert.ok(report.leaks.every((l) => /finddatatech\.cloud$/.test(l.host)));
  assert.equal(report.blueprint["ac-lzd-1"].pass, false);
  // 远程不可达时本地目录照常（降级不拖垮）
  assert.ok(report.entries > 0);
});

test("3.1 探针 --offline：exit 0（全断网同一条链）", () => {
  const r = runProbe(["--offline"]);
  assert.equal(r.status, 0, `probe exited ${r.status}: ${r.stderr}`);
  const report = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  assert.deepEqual(report.leaks, []);
  assert.equal(report.blueprint["ac-lzd-2"].pass, true);
});

// ── 双形态 + 可覆盖（用户 12-16：本地和云端都要能用；云端 URL 可指定）─────────
test("双形态条目：真实快照两条同时声明 cloud 与 local，且声明 endpointOverridable", () => {
  const entries = projectSnapshotDoc(readRealMarketCatalog());
  const [memory, knowledge] = requireBothSnapshotNames(entries);
  for (const [label, e] of [["fd-memory", memory], ["fd-knowledge", knowledge]]) {
    assert.equal(e.configTemplate.form, "cloud", `${label} 缺省形态应为 cloud`);
    assert.equal(e.configTemplate.endpointOverridable, true, `${label} 必须声明可覆盖（私有化部署 URL 才可用）`);
    assert.ok(e.configTemplate.url, `${label} 云端形态必须有 url`);
    assert.ok(e.configTemplate.localConfigTemplate?.command, `${label} 本地形态必须有 command`);
  }
});

test("双形态投影：localConfigTemplate 递归归一，url 形态不混 command、形态元数据原样带过", () => {
  const t = snapshotConfigTemplate({
    form: "cloud",
    endpointOverridable: true,
    url: "https://cloud.example.test/mcp",
    localConfigTemplate: { command: "npx", args: ["-y", "x"], env: { A: "1" } },
  });
  assert.equal(t.form, "cloud");
  assert.equal(t.endpointOverridable, true);
  assert.equal(t.url, "https://cloud.example.test/mcp");
  assert.equal("command" in t, false);
  assert.deepEqual(t.localConfigTemplate, { command: "npx", args: ["-y", "x"], env: { A: "1" } });
  // 负例：不声明就不出现——旧条目形状零变化
  const plain = snapshotConfigTemplate({ url: "https://old.example.test/mcp" });
  assert.deepEqual(plain, { url: "https://old.example.test/mcp", headers: { Authorization: "Bearer <your_token>" } });
});
