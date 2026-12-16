#!/usr/bin/env node
// 三态探针：knowledge-coverage-for-fleets（知库腿接线）
//
// 契约（acceptance probe-contract）：
//   0 = 知库腿连通：真 store 检索有命中，条数/摘录在限内，命中 id 可在库里定位
//   1 = 断：查询词 0 命中、检索抛错、腿渲染不合契约、或命中 id 定位不到（伪条目）
//   2 = 判不出：store 不可用（bundle 建不出来 / 索引未就绪）
//
// 真数据求值：打的是进程内 fd-knowledge store（与 fleetDocDigest 同一份代码），
// bundle 解析顺序 KNOWLEDGE_DIR → PLATFORM_DATA_DIR/knowledge → repo knowledge。
// 平台线 bundle（live 139 页）不在本机时，用仓库自己的 curated 文档集经
// scripts/knowledge-import.mjs 导入临时目录——同一条 store/索引链，不是手写
// fixture。索引写进临时 DB（DB_PATH），不碰共享 app.db。
// 查询词取平台域（舰队名/成员标题在这批词下应命中 ADR/规范页）；业务域舰队
// 命不中是正确行为，不作为判据（acceptance 按平台域舰队必须命中 + 业务域允许
// 0 命中分档）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "probe-knowledge-fleet-"));
const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });

const die = (code, message) => {
  console.error(`[probe-knowledge-fleet-coverage] ${message}`);
  cleanup();
  process.exit(code);
};

const countPages = (dir) => {
  try {
    return fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".md")).length;
  } catch {
    return 0;
  }
};

// 1. 真 bundle：平台数据目录优先；不在就按平台同源 curated 文档集导入临时目录。
let bundleDir = process.env.KNOWLEDGE_DIR
  || (process.env.PLATFORM_DATA_DIR ? path.join(process.env.PLATFORM_DATA_DIR, "knowledge") : null)
  || path.join(repoRoot, "knowledge");
let source = "platform bundle";
if (countPages(bundleDir) === 0) {
  bundleDir = path.join(tmp, "knowledge");
  source = "repo docs via scripts/knowledge-import.mjs";
  try {
    execFileSync(process.execPath, [path.join(repoRoot, "scripts", "knowledge-import.mjs")], {
      cwd: repoRoot, // 无位置参数时 importer 以 cwd 为 repoRoot，bundleDir 取 KNOWLEDGE_DIR
      stdio: "pipe",
      timeout: 180_000,
      env: { ...process.env, KNOWLEDGE_DIR: bundleDir },
    });
  } catch (err) {
    die(2, `store 不可用：bundle 建不出来 — ${err?.message ?? err}`);
  }
  if (countPages(bundleDir) === 0) die(2, `store 不可用：导入后 bundle 仍为空 (${bundleDir})`);
}

// 2. 临时 DB：索引重建只写这里，不碰用户/平台的 app.db（探针里 dbReady 未开时
//    replaceKnowledgeIndex 是静默 no-op，必须显式 initDb，否则 0 命中是假断）。
process.env.KNOWLEDGE_DIR = bundleDir;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.PLATFORM_DATA_DIR = process.env.PLATFORM_DATA_DIR || path.join(tmp, "state");

let store;
let knowledgeLeg;
try {
  const db = await import("../db.js");
  await db.initDb();
  store = await import("../knowledge-store.js");
  ({ knowledgeLeg } = await import("../server/routes/knowledge.js"));
} catch (err) {
  die(2, `store 不可用：${err?.message ?? err}`);
}
const status = store.indexStatus();
if (!status.indexReady || status.bundledConcepts === 0) {
  die(2, `store 不可用：索引未就绪 ${JSON.stringify(status)} (bundle=${bundleDir})`);
}

// 3. 真腿求值：平台域查询词必须命中；随机串必须 0 命中（不伪造）。
const PLATFORM_QUERIES = ["知识库", "舰队"];
const MAX_HITS = 3;
const SNIPPET_CHARS = 120;
const ID_SHAPE = /^[a-z0-9][a-z0-9/_-]*$/i;
const TYPED_SHAPE = /^[^/\s]+\/[^/\s]+$/;

const problems = [];
const rendered = [];
for (const q of PLATFORM_QUERIES) {
  let block;
  try {
    block = knowledgeLeg(store, q);
  } catch (err) {
    die(1, `检索抛错（query=${q}）：${err?.message ?? err}`);
  }
  if (typeof block !== "string" || !block.trim()) {
    problems.push(`平台域查询「${q}」0 命中 —— 知库腿断`);
    continue;
  }
  const lines = block.split("\n");
  rendered.push(...lines.map((line) => ({ q, line })));
  if (lines.length > MAX_HITS) problems.push(`「${q}」渲染 ${lines.length} 行，超上限 ${MAX_HITS}`);
  for (const line of lines) {
    if (!line.startsWith("- 【知库】")) problems.push(`行格式不合契约：${line.slice(0, 60)}`);
    const m = line.match(/（([^（）]+)）：/);
    if (!m) {
      problems.push(`行内无 id：${line.slice(0, 80)}`);
      continue;
    }
    const id = m[1];
    if (!ID_SHAPE.test(id)) problems.push(`id 形态异常（${id}）`);
    // 命中必须能在库里定位（真条目，不是拼出来的 id）
    if (!store.getConcept(id)) problems.push(`命中 id 定位不到（${id}）—— 疑似伪条目`);
    const excerpt = line.slice(line.indexOf("：") + 1);
    if (excerpt.length > SNIPPET_CHARS) problems.push(`摘录超限（${excerpt.length}>${SNIPPET_CHARS}）：${id}`);
  }
}
const junkQuery = `zzqx-nonexistent-${Math.random().toString(36).slice(2)}`;
const junk = knowledgeLeg(store, junkQuery);
if (junk !== null) problems.push(`随机串「${junkQuery}」仍渲染 —— 零命中必须缺席`);
// id 形态的证据面：bundle 里有 <type>/<slug> 页时，检索必须能出这类 id（路径→id 解析没坏）
const bundleHasTyped = store.listConcepts({ includeBody: false }).some((c) => TYPED_SHAPE.test(c.id));
const typedHits = PLATFORM_QUERIES.flatMap((q) => store.searchConcepts(q, { limit: 10 }).map((h) => h.id)).filter((id) => TYPED_SHAPE.test(id));
if (bundleHasTyped && typedHits.length === 0) problems.push("bundle 含 <type>/<slug> 页，但平台域检索不产出该类 id —— 路径解析/索引疑坏");

console.log(`[probe-knowledge-fleet-coverage] source=${source} bundle=${bundleDir} concepts=${status.bundledConcepts}`);
console.log(`[probe-knowledge-fleet-coverage] 命中 ${rendered.length} 条；随机串渲染=${junk === null ? "缺席" : "有"}；typed-id 证据 ${typedHits.length} 条`);
for (const { q, line } of rendered) console.log(`  [${q}] ${line}`);

if (problems.length) {
  for (const p of problems) console.error(`[probe-knowledge-fleet-coverage] ${p}`);
  die(1, "知库腿断");
}
console.log("[probe-knowledge-fleet-coverage] 知库腿连通（真 store 检索命中、条数/摘录在限内、命中可定位、随机串缺席）");
cleanup();
process.exit(0);
