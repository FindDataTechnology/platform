// context-priming —— 卡 prompt 的先验检索：从工作区事实树（facts/）与文档库（docs/）
// 检回相关条目，拼进 runner 构造的卡 prompt，让 lane 从「发现→踩坑」变「检索→知道」。
//
// openspec: tide-card-context-priming（A1/A2/A3）。检索面只读；纯函数，便于 node --test
// 用 fixture 事实树目录做红绿对照，不 mock。
//
// Run: node --test lib/context-priming.test.mjs

import fs from "node:fs";
import path from "node:path";
import { scopeForRole } from "./memory-scope.js";

// ≤N 条：语料数 MB 级（facts/README 明文全文检索够用），N 封顶防 prompt 膨胀。
export const PRIME_LIMIT = 10;
export const PRIME_ENV_FLAG = "TIDE_CONTEXT_PRIMING";

// 命中时 prompt 里的块标题（负例无命中时绝不产空块）。
export const PRIMED_BLOCK_TITLE = "先验知识（来自事实树/文档）";

// 扫描/读体上限：不建索引、不 embedding，但也不能把整棵事实树读进内存。
const MAX_FILES_SCANNED = 5000;
const BODY_SNIPPET_BYTES = 4096;

// 先验块每行的摘要长度上限：一行一个条目，「snippet + 命中词」让人不点开就能判要不要读全文。
export const SNIPPET_MAX_CHARS = 80;
const MAX_REASON_TOKENS = 6;

// 文件路径里的无信息词，过滤后才不会让同目录文件全部命中（lib/xxx.js → lib/js）。
const NOISE_TOKENS = new Set(["lib", "js", "mjs", "jsx", "ts", "tsx", "test", "node", "md"]);

function tokenize(inputs) {
  const words = new Set();
  for (const entry of inputs) {
    if (entry == null) continue;
    const input = typeof entry === "object" ? entry.id : entry;
    if (typeof input !== "string" || !input.trim()) continue;
    for (const raw of input.split(/[^A-Za-z0-9_]+/)) {
      const w = raw.trim().toLowerCase();
      if (w.length >= 3 && !NOISE_TOKENS.has(w)) words.add(w);
    }
  }
  return [...words];
}

// 默认库根：调用方不传 libraries 时，按平台知识目录 → 事实树 → 文档库的顺序找。
// PLATFORM_DATA_DIR/knowledge 是 facet 数据面里的知识目录；../facts、../docs 是与
// 仓相邻的工作区权威事实树（collab-dev-workspace 协议）。
export function resolveLibraries({ cwd = process.cwd() } = {}) {
  const roots = [];
  const pd = process.env.PLATFORM_DATA_DIR;
  if (pd) roots.push({ name: "knowledge", root: path.join(pd, "knowledge") });
  roots.push({ name: "facts", root: path.resolve(cwd, "..", "facts") });
  roots.push({ name: "docs", root: path.resolve(cwd, "..", "docs") });
  return roots;
}

function libraryRoots(libraries, { cwd = process.cwd() } = {}) {
  if (Array.isArray(libraries) && libraries.length > 0) {
    return libraries.map((lib) => {
      const root = path.resolve(lib?.root ?? lib);
      const name = lib?.name ?? path.basename(root);
      return { name, root };
    });
  }
  return resolveLibraries({ cwd });
}

// slug 命中 > 正文命中（第一判据，不是加权偏好）：有 slug 命中的条目一律排在仅正文命中的
// 条目前；同档内按命中数（slug*2 + 正文）降序。slug 不区分大小写、不要求整词边界：
// 文件名即 slug（facts/README），前缀/子串命中都算。
function scoreFile(slug, body, tokens) {
  const slugHits = tokens.filter((t) => slug.includes(t)).length;
  const bodyHits = tokens.filter((t) => body.includes(t)).length;
  return { tier: slugHits > 0 ? 1 : 0, hits: slugHits * 2 + bodyHits };
}

// ── 摘要（snippet）：让「先验知识」块一行里既有来源又有内容线索，不用先读全文才知是否相关 ──

function cleanSnippetLine(line) {
  let s = String(line ?? "").trim();
  if (!s) return "";
  if (/^```/.test(s)) return ""; // 代码围栏
  if (/^\|?\s*:?-{3,}/.test(s)) return ""; // 表格分隔行
  if (/^[-*+]\s*$/.test(s) || /^>?\s*$/.test(s)) return "";
  s = s.replace(/^#{1,6}\s*/, ""); // 标题记号
  s = s.replace(/^>\s?/, ""); // 引用
  s = s.replace(/^[-*+]\s+/, ""); // 无序列表
  s = s.replace(/^\d+[.)]\s+/, ""); // 有序列表
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"); // 链接 → 文本
  s = s.replace(/\*\*|`/g, ""); // 粗体/行内代码记号（保留下划线：代码标识符里有）
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

function truncateSnippet(text, maxChars) {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

/**
 * 一条先验的摘要：YAML frontmatter 的 description 优先；否则取正文第一条有内容的行
 * （标题这类短行再拼上下一条），剥掉 markdown 记号后截到 maxChars 字。
 */
export function snippetOf(text, maxChars = SNIPPET_MAX_CHARS) {
  const raw = String(text ?? "").replace(/^\uFEFF/, "").replace(/\uFFFD+$/, "");
  let body = raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    const desc = fm[1].match(/^description:\s*(.+)$/m);
    if (desc) {
      const cleaned = cleanSnippetLine(desc[1].replace(/^["']|["']$/g, ""));
      if (cleaned) return truncateSnippet(cleaned, maxChars);
    }
    body = raw.slice(fm[0].length);
  }
  const lines = body.split(/\r?\n/).map(cleanSnippetLine).filter(Boolean);
  if (lines.length === 0) return "";
  let out = lines[0];
  if (lines[1] && Array.from(out).length < Math.floor(maxChars * 0.6)) out = `${out} — ${lines[1]}`;
  return truncateSnippet(out, maxChars);
}

function walkMdFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0 && out.length < MAX_FILES_SCANNED) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // 单个子目录不可读（权限/断链）不炸整树
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.startsWith(".")) continue;
        stack.push(full);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        out.push({ rel: path.relative(root, full), full });
      }
    }
  }
  return out;
}

/**
 * 从事实树/文档库检索与这张卡相关的先验。
 *
 * @param {object} opts
 * @param {string} opts.changeId  change 名（如 `tide-card-context-priming`）
 * @param {string[]} [opts.files]  白名单文件路径
 * @param {Array<string|{id:string}>} [opts.acceptance]  验收判据（id 或对象）
 * @param {Array<string|{name:string, root:string}>} [opts.libraries]  库根；缺省走 resolveLibraries
 * @param {string[]|null} [opts.knowledgePaths]  岗位知识域前缀（memory-scopes.json，与 item.source
 *   同形）。非空时只收命中任一前缀的条目；空/缺省=不过滤（全库）——未知岗位回落全库，
 *   不是「不给资料」（tide-role-memory-scope 1.2）。
 * @returns {{items: Array<{source:string, slug:string, tier:number, hits:number, matched:string[], snippet:string}>, missing: boolean}}
 *   items 按 tier 降序（slug 命中优先）再按 hits 降序，≤ PRIME_LIMIT；每条 source 是库内
 *   相对路径（如 facts/memory/x.md），snippet 是开头节选（≤ SNIPPET_MAX_CHARS 字）。
 *   无命中 → items=[]；所有库根都不存在 → missing=true（不炸，调用侧日志具名跳过）。
 */
export function primeContext({ changeId, files = [], acceptance = [], libraries, knowledgePaths = null } = {}) {
  const tokSource = [changeId, ...(Array.isArray(files) ? files : []), ...(Array.isArray(acceptance) ? acceptance : [])];
  const tokens = tokenize(tokSource);
  if (tokens.length === 0) return { items: [], missing: false };
  // 域过滤先于 PRIME_LIMIT：上限数的是本域条目，不是「全库前 10 再筛」。
  const scope = Array.isArray(knowledgePaths) && knowledgePaths.length > 0 ? knowledgePaths : null;

  const roots = libraryRoots(libraries);
  const existing = roots.filter((r) => {
    try {
      return fs.statSync(r.root).isDirectory();
    } catch {
      return false;
    }
  });
  const missing = existing.length === 0;

  const scored = [];
  for (const { name, root } of existing) {
    for (const { rel, full } of walkMdFiles(root)) {
      const source = path.posix.join(name, rel);
      if (scope && !scope.some((prefix) => source.startsWith(prefix))) continue;
      const slug = rel.replace(/\.md$/i, "").toLowerCase();
      let raw = "";
      try {
        const fd = fs.openSync(full, "r");
        try {
          const buf = Buffer.alloc(Math.min(BODY_SNIPPET_BYTES, fs.fstatSync(fd).size));
          if (buf.length > 0) fs.readSync(fd, buf, 0, buf.length, 0);
          raw = buf.toString("utf8").replace(/\uFFFD+$/, ""); // 截断可能切在多字节中间
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        raw = "";
      }
      const body = raw.toLowerCase();
      const { tier, hits } = scoreFile(slug, body, tokens);
      if (tier > 0 || hits > 0) {
        scored.push({
          source: path.posix.join(name, rel),
          slug: rel.replace(/\.md$/i, ""),
          tier,
          hits,
          matched: tokens.filter((t) => slug.includes(t) || body.includes(t)),
          snippet: snippetOf(raw),
        });
      }
    }
  }
  scored.sort((a, b) => b.tier - a.tier || b.hits - a.hits || a.slug.localeCompare(b.slug));
  return { items: scored.slice(0, PRIME_LIMIT), missing };
}

/**
 * 岗位 → priming 的知识域前缀（tide-role-memory-scope 1.2）。返回 null 有三种情形，
 * 全部=不过滤（全库），与现役 prompt 字节等价：未知岗位（判不出方向≠不给资料）、
 * TIDE_MEMORY_SCOPE=0 回滚、数据表缺位。
 */
export function knowledgePathsForRole(role, opts) {
  const scope = scopeForRole(role, opts);
  return scope && scope.knowledgePaths.length > 0 ? scope.knowledgePaths : null;
}

/**
 * 把先验块拼进 basePrompt。负例（无命中 / 库缺位 / 开关关闭）返回与 basePrompt 字节相同。
 *
 * 每行形如：`- [facts/memory/x.md] memory/x — 摘要（命中 slug: x；正文: y、z）`——
 * 摘要取开头节选，命中词说明这一条为什么被检回；两者都只是线索，全文仍以来源路径为准。
 *
 * @param {{items?: Array<{source:string, slug:string, snippet?:string, matched?:string[]}>}} primed
 *   primeContext 的返回值
 * @param {string} basePrompt   runner 原本要下发的 prompt
 */
export function buildPrimedPrompt(primed, basePrompt) {
  const base = String(basePrompt ?? "");
  if (process.env[PRIME_ENV_FLAG] === "0") return base;
  const items = primed?.items ?? [];
  if (items.length === 0) return base;
  const block = [
    PRIMED_BLOCK_TITLE + ` — 共 ${items.length} 条（[来源] 是库内相对路径，可自取全文；摘要是开头节选，未必完整）：`,
    ...items.map(formatPrimedItem),
  ].join("\n");
  return `${base}\n\n${block}\n`;
}

function formatPrimedItem(it) {
  let line = `- [${it.source}] ${it.slug}`;
  const snippet = typeof it.snippet === "string" ? it.snippet.trim() : "";
  if (snippet) line += ` — ${snippet}`;
  const reason = matchReason(it);
  if (reason) line += `（命中 ${reason}）`;
  return line;
}

/** 命中理由：区分 slug 命中与正文命中，词元多时截断——让 worker 一眼判相关性。 */
function matchReason(it) {
  const matched = Array.isArray(it.matched) ? it.matched.filter((t) => typeof t === "string" && t) : [];
  if (matched.length === 0) return "";
  const slug = String(it.slug ?? "").toLowerCase();
  const slugHits = matched.filter((t) => slug.includes(t));
  const bodyHits = matched.filter((t) => !slug.includes(t));
  const shown = (list) => (list.length > MAX_REASON_TOKENS ? `${list.slice(0, MAX_REASON_TOKENS).join("、")}…等 ${list.length} 个` : list.join("、"));
  const parts = [];
  if (slugHits.length) parts.push(`slug: ${shown(slugHits)}`);
  if (bodyHits.length) parts.push(`正文: ${shown(bodyHits)}`);
  return parts.join("；");
}
