#!/usr/bin/env node
// probe-memory-knowledge-admin — 永忆/知库管理面三态探针（memory-knowledge-admin-surface 1.3）
//
// rc: 0 = 三面全通 / 1 = 有面断（点名） / 2 = 判不出（前置缺失，不记绿）
//
// 三面：
//   1. 永忆服务面：本地 /healthz 200 + /portal 200 + /feeds 可达（401/200 都算通，5xx/404/连接拒绝算断）
//   2. 知库 feeds 面：fd-knowledge 源码里存在 POST /api/knowledge/feeds 路由（静态断言，
//      不依赖服务在跑——知库没有常驻本地进程）
//   3. 岗位 scope 数据：fleet-packs/tide/tide-coding-roles/memory-scopes.json 结构完整
//      （七岗位键、project 前缀 d/tide-coding-roles/、knowledgePaths/sharedGrants 是数组、
//      白名单路径前缀在真实库 facts/ 或 docs/ 至少命中一个文件）
//
// 纯逻辑导出（checkMemoryFaces / evaluateKnowledgeRoute / validateScopesData /
// evaluateKnowledgePrefixes / computeRc / runProbe），供 test-memory-knowledge-admin-probe.mjs
// 注测三态；CLI 只在直接执行时跑（被 import 不退出）。
//
// 用法：node scripts/probe-memory-knowledge-admin.mjs [--json]
// 可注入路径（测试/换机用）：FD_MEMORY_BASE、FD_KNOWLEDGE_HTTP_SRC、
//   TIDE_MEMORY_SCOPES_PATH、TIDE_KNOWLEDGE_LIB_ROOT（含 facts/ 与 docs/ 的父目录）。
import { readFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MEMORY = process.env.FD_MEMORY_BASE || "http://127.0.0.1:49375";
const DEFAULT_KNOWLEDGE_HTTP = process.env.FD_KNOWLEDGE_HTTP_SRC || path.resolve(ROOT, "..", "fd-knowledge", "src", "http", "index.js");
const DEFAULT_LIB_BASE = process.env.TIDE_KNOWLEDGE_LIB_ROOT || path.resolve(ROOT, "..");
// scope 数据：显式覆盖优先，其次仓内 fleet-packs/（repo 自带拷贝），再退兄弟仓。
const SCOPES_CANDIDATES = [
  path.join(ROOT, "fleet-packs/tide/tide-coding-roles/memory-scopes.json"),
  path.resolve(process.env.FLEET_PACKS_ROOT || path.join(ROOT, "..", "fleet-packs"), "tide/tide-coding-roles/memory-scopes.json"),
];
const DEFAULT_SCOPES = process.env.TIDE_MEMORY_SCOPES_PATH || SCOPES_CANDIDATES.find((p) => existsSync(p)) || SCOPES_CANDIDATES[0];

export const ROLES = ["tide-dispatch", "tide-proposer", "tide-implementer", "tide-reviewer", "tide-verifier", "tide-steward", "tide-operator"];
const FEEDS_POST_ROUTE = /app\.post\(\s*["']\/api\/knowledge\/feeds["']/;

/** 三态口径：有断面=1（优先）；否则有判不出=2；都没有=0。 */
export function computeRc(broken, unknown) {
  return broken.length ? 1 : unknown.length ? 2 : 0;
}

async function head(url, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctl.signal, redirect: "manual" });
    const status = res.status;
    // 2xx/3xx 是面在；401/403 是鉴权面正常拒绝（/feeds 未带令牌即 401）；404/5xx 是路缺失/坏。
    const ok = (status >= 200 && status < 400) || status === 401 || status === 403;
    return { ok, status };
  } catch (e) {
    return { ok: false, status: 0, error: e?.name === "AbortError" ? "timeout" : String(e?.cause?.code ?? e?.message ?? e) };
  } finally {
    clearTimeout(t);
  }
}

// 面 1：永忆服务面。返回点名断面的字符串数组（空=通）。
export async function checkMemoryFaces(memoryBase, opts = {}) {
  const broken = [];
  for (const [label, url] of [["healthz", `${memoryBase}/healthz`], ["portal", `${memoryBase}/portal`], ["feeds", `${memoryBase}/feeds`]]) {
    const r = await head(url, opts);
    if (!r.ok) broken.push(`永忆/${label}: ${url} → ${r.status || r.error}`);
  }
  return broken;
}

// 面 2：知库 feeds 路由（静态读源码，不起服务）。缺源码=判不出（unknown），源码在但无路由=断（broken）。
export function evaluateKnowledgeRoute(sourcePath, { exists = existsSync, read = readFileSync } = {}) {
  if (!exists(sourcePath)) {
    return { broken: [], unknown: [`知库源码不在：${sourcePath}（fd-knowledge 未克隆到同级目录）`] };
  }
  const src = read(sourcePath, "utf8");
  if (!FEEDS_POST_ROUTE.test(src)) {
    return { broken: ["知库/feeds: src/http/index.js 里找不到 POST /api/knowledge/feeds 路由"], unknown: [] };
  }
  return { broken: [], unknown: [] };
}

// 面 3a：scope 数据纯结构校验（不碰盘）。
export function validateScopesData(data) {
  const roles = data && typeof data === "object" && !Array.isArray(data) ? data.roles : null;
  if (!roles || typeof roles !== "object" || Array.isArray(roles)) return ["scope 数据缺 roles 对象"];
  const broken = [];
  for (const r of ROLES) {
    const v = roles[r];
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      broken.push(`scope 缺岗位：${r}`);
      continue;
    }
    if (!String(v.project ?? "").startsWith("d/tide-coding-roles/")) broken.push(`scope ${r}.project 前缀不对：${v.project}`);
    if (!Array.isArray(v.knowledgePaths)) broken.push(`scope ${r}.knowledgePaths 不是数组`);
    if (!Array.isArray(v.sharedGrants)) {
      broken.push(`scope ${r}.sharedGrants 不是数组`);
    } else {
      for (const g of v.sharedGrants) {
        if (g?.kind !== "pack" || !["r", "rw"].includes(g?.mode)) broken.push(`scope ${r}.sharedGrants 条目非法：${JSON.stringify(g)}`);
      }
    }
  }
  return broken;
}

// 面 3b：读 scope 文件并校验。缺文件/坏 JSON=断（点名路径/原因），不是判不出。
export function checkScopesFile(scopesPath, { exists = existsSync, read = readFileSync } = {}) {
  if (!exists(scopesPath)) return { broken: [`scope 数据缺：${scopesPath}`], data: null };
  let data;
  try {
    data = JSON.parse(read(scopesPath, "utf8"));
  } catch (e) {
    return { broken: [`scope 数据解析失败：${e.message}`], data: null };
  }
  return { broken: validateScopesData(data), data };
}

function listMarkdownNames(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0 && out.length < 20000) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!ent.name.startsWith(".")) stack.push(full);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        out.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  return out;
}

// 面 3c：白名单路径前缀在真实库（facts/、docs/ 兄弟树）至少命中一个 .md。
// 某库根不在=该库路径判不出（unknown，不记绿也不误报断）；库在但前缀全不命中=断（点名）。
export function evaluateKnowledgePrefixes(data, { libBase = DEFAULT_LIB_BASE, exists = existsSync, listMd = listMarkdownNames } = {}) {
  const broken = [];
  const unknown = [];
  const roles = data && typeof data === "object" ? data.roles : null;
  if (!roles || typeof roles !== "object") return { broken, unknown };
  const sourcesByLib = new Map();
  for (const [role, entry] of Object.entries(roles)) {
    for (const prefix of Array.isArray(entry?.knowledgePaths) ? entry.knowledgePaths : []) {
      const lib = String(prefix).split("/")[0];
      if (!lib || (lib !== "facts" && lib !== "docs")) {
        broken.push(`scope 白名单前缀不在 facts/ 或 docs/ 下：${role}: ${prefix}`);
        continue;
      }
      const libRoot = path.join(libBase, lib);
      if (!exists(libRoot)) {
        unknown.push(`知识库目录不在：${libRoot}（${role}: ${prefix} 存在性未验到）`);
        continue;
      }
      if (!sourcesByLib.has(lib)) sourcesByLib.set(lib, listMd(libRoot).map((rel) => `${lib}/${rel}`));
      const sources = sourcesByLib.get(lib);
      if (!sources.some((source) => source.startsWith(prefix))) broken.push(`scope 白名单路径在真实库不存在：${role}: ${prefix}`);
    }
  }
  return { broken, unknown };
}

// 汇总三面 → { rc, broken, unknown, faces }。
export async function runProbe({
  memory = DEFAULT_MEMORY,
  knowledgeHttp = DEFAULT_KNOWLEDGE_HTTP,
  scopes = DEFAULT_SCOPES,
  libBase = DEFAULT_LIB_BASE,
  fetchImpl,
  exists,
  read,
  listMd,
} = {}) {
  const broken = [];
  const unknown = [];
  broken.push(...(await checkMemoryFaces(memory, { fetchImpl })));
  const k = evaluateKnowledgeRoute(knowledgeHttp, { exists, read });
  broken.push(...k.broken);
  unknown.push(...k.unknown);
  const s = checkScopesFile(scopes, { exists, read });
  broken.push(...s.broken);
  if (s.data) {
    const p = evaluateKnowledgePrefixes(s.data, { libBase, exists, listMd });
    broken.push(...p.broken);
    unknown.push(...p.unknown);
  }
  return { rc: computeRc(broken, unknown), broken, unknown, faces: { memory, knowledge: knowledgeHttp, scopes, libBase } };
}

function invokedDirectly() {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(path.resolve(arg)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (invokedDirectly()) {
  const asJson = process.argv.includes("--json");
  const out = await runProbe();
  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`memory-knowledge-admin probe: memory=${out.faces.memory} knowledge=${out.faces.knowledge} scopes=${out.faces.scopes} libBase=${out.faces.libBase}`);
    for (const b of out.broken) console.log(`  ✗ ${b}`);
    for (const u of out.unknown) console.log(`  ? ${u}`);
    console.log(out.rc === 0 ? "✓ 三面全通" : out.rc === 1 ? "✗ 有面断（见上）" : "? 判不出（见上）");
  }
  process.exit(out.rc);
}
