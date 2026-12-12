#!/usr/bin/env node
// ── Bench cross-repo contract parity (openspec: bench-contract-parity §1) ────
//
// 知验台的跨仓契约今天靠**人工对拍**：消费方（`lib/bench-proposal-client.js`、
// `lib/bench-ops-client.js`）与生产方（`law-bench/src/web/routes/distribution.py`）
// 之间没有任何机检。字段改名、类型变化、路由换前缀，任何一侧动都不会让另一侧红。
//
// 这道闸把「两侧源码里的契约」静态提取出来逐项比对。两侧都不启动：CI 里起
// law-bench（Python + DB）成本高且脆，而字段/路径漂移靠静态提取已足够覆盖
// （design D1）。
//
// ── 为什么这道闸要先证明自己「能跑绿」──────────────────────────────────────
// 本仓一周内两个反例，分属两种失效形态（design「反例与失效模式」）：
//   A. 闸自己坏了：`check_domain_render_parity.mjs` 的 import 坐标停在旧 checkout，
//      恒 exit 1 一整天没人发现；`test-public-snapshot-test-parity.mjs` 的解析锚点
//      被一段正则字符串污染，解析出 0 条、自检自身红三天。
//   B. 取样面没跟上：`check-i18n-split.mjs` 只读 `index.html` 的 `<script src>`，
//      而 en fallback 已被 rollup 拆进 `i18n-*.js` —— split 是好的，闸判红。
// 所以本闸带四条自检纪律（下方 SANITY 常量与 assertSanity）：
//   1. 解析健全性：条数有下界，且已知路径必须在集合里 —— 解析出 0 条 = 红，不许静默绿。
//   2. 坐标自证：两侧 parsed counts 都打印，评审一眼看出两侧都被真读到。
//   3. 取样面复检：`--self-evidence` 打印「读的是哪几个文件、各自的绝对路径」。
//   4. 复活演练：`scripts/bench-contract-parity.test.mjs` 的双书夹具（配套→绿、
//      改一字段名→红、删一路径→红）。
//
// ── 坐标纪律（design D2 / spec「闸必须可跑」）───────────────────────────────
// 以本仓（paas-tide 树）为根；MUST NOT 读旧 checkout（如 `paas/` 落后副本）。
// 生产方是本仓维护根内的卫星仓 `law-bench/`：先在仓内找 `law-bench/…`，再找
// `../law-bench/…`（本仓通常位于 `<维护根>/paas-tide-bench-wt`）。都找不到时
// 输出显式 `SKIP: producer source not found at <path>`，默认 exit 0 —— SKIP 是
// 「本机没这个仓」，不是「契约一致」，评审能从输出里区分两者。
//
// ── 用法 ────────────────────────────────────────────────────────────────────
//   node scripts/bench-contract-parity.mjs                 # 判红/绿
//   node scripts/bench-contract-parity.mjs --self-evidence # 连坐标一起打印
//   node scripts/bench-contract-parity.mjs --root <dir>    # 对拍一棵给定的树（夹具用）
//   node scripts/bench-contract-parity.test.mjs            # 闸自己的双书测试
//
// 退出码：0 = 一致（或显式 SKIP）；1 = 漂移或自检失败。

import { readFileSync, existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(HERE, "..");

// ── 被比对的来源（取样面）───────────────────────────────────────────────────
//
// 改这里 = 改闸的取样面，评审必须问一句「新面真的覆盖被判对象吗」。每条带
// `face`：`proposal` 是会话面（Logto 用户），`machine` 是机器面（X-Consumer-Token）。
export const CLIENT_SOURCES = Object.freeze([
  { path: "lib/bench-proposal-client.js", face: "proposal" },
  { path: "lib/bench-ops-client.js", face: "machine" },
]);

//: 生产方路由表。`distribution.py` 挂两套机器面路由（read_only/write router），
//: 会话面的 `/api/d/…` 提案口在 console.py 里 —— 两个文件都要读，否则「客户端
//: 调的会话面路径在生产方存在」这条断言无处可对。
export const PRODUCER_SOURCES = Object.freeze([
  { path: "law-bench/src/web/routes/distribution.py", face: "machine", authHelper: "_authenticate_token" },
  { path: "law-bench/src/web/routes/console.py", face: "session", authHelper: "get_current_user" },
]);

//: 会话面的凭据通道声明在 auth 依赖里（Bearer JWT + 自管 X-API-Key）。
export const PRODUCER_AUTH_DEPS = "law-bench/src/web/auth/deps.py";

//: 生产方可能落在两处：仓内（子模块/拷贝）或维护根的兄弟目录。
export const PRODUCER_ROOTS = Object.freeze(["", ".."]);

// ── 已知差异基线（design D2：「基线之外才红」）──────────────────────────────
//
// 每条**必须**带 reason。基线是「已知的债」，不是橡皮图章：新增一条 = 一次评审
// 事件，评审要问「这是债还是新漂移」。日后的方向是收敛基线，不是扩充。
export const KNOWN_DIVERGENCES = Object.freeze([
  {
    kind: "field",
    path: "/api/v1/distribution/{}/proposals",
    field: "submitted_by",
    reason:
      "机器面从令牌派生身份（distribution.py submit_proposal: submitted_by=source），" +
      "请求体里那个字段对端从不读；客户端有意保留它供面板显示。drift 已登记，" +
      "待生产方显式接受该字段或客户端停止发送后删除本条。",
  },
  {
    kind: "field",
    path: "/api/v1/distribution/{}/runs",
    field: "verdict",
    reason:
      "客户端把 verdict 身份挂在 /runs 的 body 上（同一份 body 复用于 /verdicts），" +
      "而 /runs 是跑批台账、从不读 verdict —— 判定经 /verdicts 单独落库" +
      "（bench-ops-client.js recordRun 的注释即此约定）。对端忽略该字段，不影响判定：" +
      "待客户端从 /runs 的 body 里摘掉 verdict 后删除本条。",
  },
]);

// ── 解析健全性下界（自检纪律 1）────────────────────────────────────────────
export const SANITY = Object.freeze({
  minClientPaths: 6,
  minClientBodies: 3,
  minProducerRoutes: 15,
  //: 这些路径必须被解析到。少一条 = 解析器瘸了，不是「对端没有」。
  requiredClientPaths: [
    "/api/d/{}/proposals",
    "/api/v1/distribution/{}/proposals",
    "/api/v1/distribution/{}/work-orders",
    "/api/v1/distribution/{}/work-orders/{}/claim",
    "/api/v1/distribution/{}/work-orders/{}/complete",
    "/api/v1/distribution/{}/runs",
  ],
  //: 注意：**生产方**没有「必需路径」下界。生产方删掉一条路由是真实漂移
  //: （下方 compare 会指名它），不是解析器瘸了 —— 把两者混成一个
  //: 「SELF-CHECK FAILED」会把真实缺陷伪装成工具故障，正是本闸要避免的误判。
  requiredProducerPaths: [],
});

// ── 文本工具（带状态的扫描器，不用一条大正则去猜代码结构）─────────────────

/**
 * Replace comments with spaces, preserving every byte offset and newline.
 *
 * 没有这一步，注释里的 `POST {BENCH_URL}/api/d/{domain}/proposals` 会被当成
 * 真实路径解析 —— 本仓客户端的头注释恰好写满了这些路径，指标会凭空翻倍，
 * 「改一个字段名必红」的判据也就失去了落点。
 */
export function stripComments(src) {
  const out = src.split("");
  let i = 0;
  let state = "code"; // code | line | block | single | double | tpl
  const tplStack = []; // 模板表达式内的嵌套深度
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (state === "code") {
      if (c === "/" && n === "/") { state = "line"; out[i] = " "; out[i + 1] = " "; i += 2; continue; }
      if (c === "/" && n === "*") { state = "block"; out[i] = " "; out[i + 1] = " "; i += 2; continue; }
      if (c === "'") state = "single";
      else if (c === '"') state = "double";
      else if (c === "`") { state = "tpl"; tplStack.push(0); }
      i += 1;
      continue;
    }
    if (state === "line") {
      if (c === "\n") { state = "code"; i += 1; continue; }
      out[i] = " "; i += 1; continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") { out[i] = " "; out[i + 1] = " "; i += 2; state = "code"; continue; }
      if (c !== "\n") out[i] = " ";
      i += 1;
      continue;
    }
    // string literals: only need to find the closing quote (escapes respected)
    if (state === "single" || state === "double") {
      const quote = state === "single" ? "'" : '"';
      if (c === "\\") { i += 2; continue; }
      if (c === quote) state = "code";
      i += 1;
      continue;
    }
    // template literal, with nested `${ … }` expressions that may hold strings
    if (state === "tpl") {
      if (c === "\\") { i += 2; continue; }
      if (c === "$" && n === "{") { tplStack[tplStack.length - 1] += 1; i += 2; continue; }
      if (c === "}" && tplStack[tplStack.length - 1] > 0) { tplStack[tplStack.length - 1] -= 1; i += 1; continue; }
      if (c === "`" && tplStack[tplStack.length - 1] === 0) { tplStack.pop(); state = "code"; i += 1; continue; }
      i += 1;
      continue;
    }
  }
  return out.join("");
}

/**
 * Python comment/docstring stripper — NOT `stripComments` above.
 *
 * The JS stripper treats every `'`/`"` as a string delimiter, so a Python comment
 * containing an apostrophe ("the payload's shape") opens a phantom string and
 * swallows the rest of the file: the parser then reports zero routes and the gate
 * goes **green on nothing**. That is exactly the failure mode (A) this gate's
 * self-checks exist to forbid, so the producer gets its own scanner.
 *
 * Blanks `#` comments and triple-quoted blocks (a docstring may quote a route or a
 * header example — `public_overview.py`'s docstring literally names
 * `GET /api/public/overview`); single-line strings stay, because decorator paths
 * and `.get("field")` arguments live in them.
 */
export function stripPythonComments(src) {
  const out = src.split("");
  let i = 0;
  let state = "code";
  let quote = "";
  const blank = (k) => { if (src[k] !== "\n") out[k] = " "; };
  while (i < src.length) {
    const c = src[i];
    if (state === "code") {
      if (c === "#") { state = "line"; i += 1; continue; }
      if (c === '"' || c === "'") {
        const triple = src.slice(i, i + 3);
        if (triple === '"""' || triple === "'''") {
          state = "triple"; quote = triple; i += 3; continue;
        }
        state = "string"; quote = c; i += 1; continue;
      }
      i += 1;
      continue;
    }
    if (state === "line") {
      if (c === "\n") { state = "code"; i += 1; continue; }
      blank(i); i += 1; continue;
    }
    if (state === "triple") {
      if (c === "\\") { blank(i); blank(i + 1); i += 2; continue; }
      if (src.slice(i, i + 3) === quote) { blank(i); blank(i + 1); blank(i + 2); i += 3; state = "code"; continue; }
      blank(i); i += 1; continue;
    }
    // single-line string
    if (c === "\\") { i += 2; continue; }
    if (c === quote) { state = "code"; i += 1; continue; }
    i += 1;
    continue;
  }
  return out.join("");
}

/** Line number (1-based) for a byte offset in text. */
export function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/** Read a balanced `{ … }` literal starting at `open`; returns `{ src, end }`. */
export function readBrace(text, open) {
  let depth = 0;
  let quote = null;
  let tplDepth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (quote === "`" && c === "$" && text[i + 1] === "{") { tplDepth += 1; i += 1; continue; }
      if (quote === "`" && c === "}" && tplDepth > 0) { tplDepth -= 1; continue; }
      if (c === quote && tplDepth === 0) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return { src: text.slice(open + 1, i), end: i + 1 };
    }
  }
  return { src: text.slice(open + 1), end: text.length };
}

/** Split an object literal's body on top-level commas. */
export function topLevelParts(literal) {
  const parts = [];
  let buf = "";
  let depth = 0;
  let quote = null;
  for (let i = 0; i < literal.length; i += 1) {
    const c = literal[i];
    if (quote) {
      buf += c;
      if (c === "\\") { buf += literal[i + 1] ?? ""; i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; buf += c; continue; }
    if (c === "{" || c === "[" || c === "(") depth += 1;
    if (c === "}" || c === "]" || c === ")") depth -= 1;
    if (c === "," && depth === 0) { parts.push(buf.trim()); buf = ""; continue; }
    buf += c;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts.filter(Boolean);
}

/** One parsed object-literal entry: either a key, or a spread expression. */
export function parseObjectLiteral(literal) {
  const keys = [];
  const spreads = [];
  for (const part of topLevelParts(literal)) {
    if (part.startsWith("...")) { spreads.push(part.slice(3).trim()); continue; }
    const m = part.match(/^(?:async\s+)?(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*(?::|$)/);
    if (m) {
      const key = m[1] ?? m[2] ?? m[3];
      // `foo(a) { … }` is a method, not a field: it has `(` before any `:`.
      if (key && !/^[A-Za-z_$][\w$]*\s*\(/.test(part)) keys.push(key);
      continue;
    }
    // A conditional spread `...(cond ? { k: v } : {})` lands here only when the
    // outer parens were stripped; keys of its branches are collected as spreads.
    if (part.startsWith("(")) spreads.push(part);
  }
  return { keys, spreads };
}

/** Keys written into any object literal found inside an expression (both branches of a ternary). */
export function keysInExpression(expr) {
  const keys = new Set();
  let i = 0;
  while (i < expr.length) {
    if (expr[i] === "{") {
      const { src, end } = readBrace(expr, i);
      for (const k of parseObjectLiteral(src).keys) keys.add(k);
      i = end;
      continue;
    }
    i += 1;
  }
  return [...keys];
}

// ── 路径模板 ────────────────────────────────────────────────────────────────

/**
 * Turn a template literal into a path skeleton: known constants are expanded,
 * every other substitution becomes the `{}` placeholder.
 *
 * `truncated` is true when a substitution was too complex to keep (a conditional
 * query suffix like `${qs ? \`?${qs}\` : ""}`): the skeleton then stops there,
 * because a query string is not part of the path's contract.
 */
export function templateSkeleton(rawTemplate, constants = {}) {
  let out = "";
  let i = 1; // skip the opening backtick
  while (i < rawTemplate.length) {
    const c = rawTemplate[i];
    if (c === "\\") { out += c + (rawTemplate[i + 1] ?? ""); i += 2; continue; }
    if (c === "`") break;
    if (c === "$" && rawTemplate[i + 1] === "{") {
      let j = i + 2;
      let depth = 1;
      let quote = null;
      while (j < rawTemplate.length && depth > 0) {
        const d = rawTemplate[j];
        if (quote) {
          if (d === "\\") { j += 2; continue; }
          if (d === quote) quote = null;
          j += 1;
          continue;
        }
        if (d === '"' || d === "'" || d === "`") { quote = d; j += 1; continue; }
        if (d === "{") depth += 1;
        else if (d === "}") depth -= 1;
        j += 1;
      }
      const expr = rawTemplate.slice(i + 2, j - 1).trim();
      if (Object.hasOwn(constants, expr)) {
        out += constants[expr];
        i = j;
        continue;
      }
      const simple =
        /^[A-Za-z_$][\w$]*$/.test(expr) ||
        /^encodeURIComponent\(\s*[A-Za-z_$][\w$]*\s*\)$/.test(expr) ||
        /^Number\(\s*[A-Za-z_$][\w$]*\s*\)$/.test(expr);
      if (!simple) return { skeleton: out, truncated: true };
      out += "{}";
      i = j;
      continue;
    }
    out += c;
    i += 1;
  }
  return { skeleton: out, truncated: false };
}

/**
 * Canonical path: `{}` for every literal route/param segment, no query string,
 * no base-URL placeholder, no trailing slash.
 *
 * 两侧的参数名不同（生产方 `{domain_key}`/`{task_id}`，客户端 `${domain}`/`${id}`），
 * 比的是**形状**不是参数名 —— 参数名漂移不会改 URL，不该判红。
 */
export function canonicalPath(path) {
  let p = String(path || "");
  const q = p.indexOf("?");
  if (q >= 0) p = p.slice(0, q);
  p = p.replace(/\$?\{[^}]*\}/g, "{}");
  p = p.replace(/^\{\}/, ""); // the base URL placeholder
  p = p.replace(/\/+$/, "");
  if (p && !p.startsWith("/")) p = `/${p}`;
  return p;
}

/** Collect `const NAME = "literal";` module constants (path prefixes live here). */
export function moduleStringConstants(text) {
  const out = {};
  const re = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*"([^"]*)"\s*;/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out[m[1]] = m[2];
  return out;
}

/** Every template/string literal in the file that carries an /api/ path. */
export function collectPathLiterals(text, constants = {}) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "`") {
      let j = i + 1;
      let depth = 0;
      while (j < text.length) {
        const d = text[j];
        if (d === "\\") { j += 2; continue; }
        if (d === "$" && text[j + 1] === "{") { depth += 1; j += 2; continue; }
        if (d === "}" && depth > 0) { depth -= 1; j += 1; continue; }
        if (d === "`" && depth === 0) break;
        j += 1;
      }
      const raw = text.slice(i, Math.min(j + 1, text.length));
      const { skeleton } = templateSkeleton(raw, constants);
      if (skeleton.includes("/api/")) found.push({ raw, skeleton, offset: i, kind: "template" });
      i = j + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === c) break;
        j += 1;
      }
      const raw = text.slice(i, j + 1);
      const skeleton = raw.slice(1, -1).replace(/\$?\{[^}]*\}/g, "{}");
      // A literal that is only a suffix (`/claim`) is not a path; require /api/.
      if (skeleton.includes("/api/")) found.push({ raw, skeleton, offset: i, kind: "string" });
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return found;
}

// ── 消费方（JS 客户端）解析 ─────────────────────────────────────────────────

/** Top-level declaration blocks: `function f(` / `export function f(` / `export const f =`. */
export function topLevelBlocks(text) {
  const blocks = [];
  const re = /^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)\s*=)/gm;
  const hits = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const name = m[1] ?? m[2];
    if (name) hits.push({ name, start: m.index });
  }
  for (let k = 0; k < hits.length; k += 1) {
    blocks.push({
      name: hits[k].name,
      start: hits[k].start,
      src: text.slice(hits[k].start, k + 1 < hits.length ? hits[k + 1].start : text.length),
    });
  }
  return blocks;
}

/** Read a balanced `( … )` starting at `open`; returns `{ src, end }`. */
export function readParen(text, open) {
  let depth = 0;
  let quote = null;
  let tplDepth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (quote === "`" && c === "$" && text[i + 1] === "{") { tplDepth += 1; i += 1; continue; }
      if (quote === "`" && c === "}" && tplDepth > 0) { tplDepth -= 1; continue; }
      if (c === quote && tplDepth === 0) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return { src: text.slice(open + 1, i), end: i + 1 };
    }
  }
  return { src: text.slice(open + 1), end: text.length };
}

/** Split on top-level commas (a generalisation of `topLevelParts`). */
export function splitTopLevel(src) {
  return topLevelParts(src);
}

/** Every `callee( … )` call site in a source string, with its arguments split. */
export function callSites(src, callees) {
  const out = [];
  const re = new RegExp(`\\b(${callees.join("|")})\\s*\\(`, "g");
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const open = src.indexOf("(", m.index);
    const { src: argsSrc, end } = readParen(src, open);
    out.push({ callee: m[1], args: splitTopLevel(argsSrc), argsSrc, at: m.index });
    re.lastIndex = end;
  }
  return out;
}

/** A literal argument (`\`…\`` / `"…"` / `'…'`) → its path skeleton, else null. */
function literalArgPaths(arg, constants) {
  if (!arg) return [];
  const trimmed = arg.trim();
  if (trimmed.startsWith("`")) {
    return [canonicalPath(templateSkeleton(trimmed, constants).skeleton)];
  }
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return [canonicalPath(trimmed.slice(1, -1).replace(/\$?\{[^}]*\}/g, "{}"))];
  }
  return [];
}

/**
 * Resolve the path a request goes to, when it is not an inline literal.
 *
 * `submitProposal` builds `const target = proposalsTarget(url, domain, mode)`
 * and passes `url: target` — the literal lives in the *builder*, one block up.
 * A one-hop resolution (identifier → its `const` initialiser → builder's paths)
 * covers this without pretending to be an interpreter.
 */
export function resolvePathExpr(blockSrc, expr, builders, constants) {
  const direct = literalArgPaths(expr, constants);
  if (direct.length && direct[0].includes("/api/")) return direct;
  const id = String(expr || "").trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(id)) return [];
  const decl = new RegExp(`\\b(?:const|let)\\s+${id}\\s*=\\s*([^;\\n]+)`).exec(blockSrc);
  if (!decl) return [];
  const rhs = decl[1].trim();
  const call = rhs.match(/^([A-Za-z_$][\w$]*)\s*\(/);
  if (call && builders.has(call[1])) return builders.get(call[1]);
  const fromLiteral = literalArgPaths(rhs, constants);
  return fromLiteral.filter((p) => p.includes("/api/"));
}

/** Blocks that RETURN a URL (no transport of their own) → the paths they build. */
export function buildPathBuilders(blocks, constants) {
  const builders = new Map();
  for (const b of blocks) {
    if (/\b(callMachine|transport|fetchWithTimeout)\s*\(/.test(b.src)) continue;
    const paths = collectPathLiterals(b.src, constants)
      .map((l) => canonicalPath(l.skeleton))
      .filter((p) => p.includes("/api/"));
    if (paths.length) builders.set(b.name, [...new Set(paths)]);
  }
  return builders;
}

/**
 * Object variables written inside one block → their key sets.
 *
 * Three idioms cover every request body in these clients:
 *   const body = { … }        the literal
 *   body.note = …             conditional field
 *   body.verdict = { … }      nested object (addressed as `body.verdict`)
 * Spreads are resolved after the first pass, including a conditional spread
 * (`...(x != null ? { k: v } : {})`) whose keys live in its branches.
 */
export function objectVariables(blockSrc) {
  const objects = new Map();
  const ensure = (name) => {
    if (!objects.has(name)) objects.set(name, { keys: new Set(), spreads: [] });
    return objects.get(name);
  };
  // const VAR = { … }
  const declRe = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g;
  for (let m = declRe.exec(blockSrc); m; m = declRe.exec(blockSrc)) {
    const open = blockSrc.indexOf("{", m.index + m[0].length - 1);
    const { src } = readBrace(blockSrc, open);
    const parsed = parseObjectLiteral(src);
    const entry = ensure(m[1]);
    for (const k of parsed.keys) entry.keys.add(k);
    for (const s of parsed.spreads) entry.spreads.push(s);
  }
  // VAR.key = …   /   VAR.key = { … }
  const assignRe = /\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*=(?!=)\s*/g;
  for (let m = assignRe.exec(blockSrc); m; m = assignRe.exec(blockSrc)) {
    const [, base, key] = m;
    const entry = ensure(base);
    entry.keys.add(key);
    const after = blockSrc.slice(m.index + m[0].length);
    if (after.startsWith("{")) {
      const { src } = readBrace(after, 0);
      const parsed = parseObjectLiteral(src);
      const nested = ensure(`${base}.${key}`);
      for (const k of parsed.keys) nested.keys.add(k);
      for (const s of parsed.spreads) nested.spreads.push(s);
    }
  }
  // Resolve spreads (one fixed-point pass is enough for these files, but a loop
  // keeps a two-level chain honest).
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const [, entry] of objects) {
      for (const spread of entry.spreads) {
        const target = objects.get(spread);
        if (target) {
          for (const k of target.keys) if (!entry.keys.has(k)) { entry.keys.add(k); changed = true; }
          continue;
        }
        for (const k of keysInExpression(spread)) {
          if (!entry.keys.has(k)) { entry.keys.add(k); changed = true; }
        }
      }
    }
    if (!changed) break;
  }
  return objects;
}

/** A quoted string literal argument → its bare value, else "". */
function literalString(expr) {
  const t = String(expr || "").trim();
  if (/^"[^"]*"$/.test(t) || /^'[^']*'$/.test(t)) return t.slice(1, -1);
  return "";
}

/**
 * Parse one client module into the three things the contract is made of:
 * paths (with method + enclosing function), request bodies (path → fields), and
 * the header face the module declares.
 */
export function parseClient(text, { face } = {}) {
  const code = stripComments(text);
  const constants = moduleStringConstants(code);
  const values = new Set(Object.values(constants));
  const blocks = topLevelBlocks(code);
  const builders = buildPathBuilders(blocks, constants);

  // ── paths ──
  const paths = [];
  for (const block of blocks) {
    for (const lit of collectPathLiterals(block.src, constants)) {
      // A module constant that is only a prefix (`const PREFIX = "/api/v1/distribution"`)
      // is not a route: it is half of one.
      if (values.has(lit.raw.slice(1, -1))) continue;
      const canonical = canonicalPath(lit.skeleton);
      if (!canonical.includes("/api/")) continue;
      const calls = callSites(block.src.slice(0, Math.max(0, lit.offset)), ["callMachine"]);
      const verb = calls.length ? literalString(calls[calls.length - 1].args[0]) : "";
      paths.push({
        raw: lit.raw,
        canonical,
        method: /^(GET|POST|PUT|DELETE|PATCH)$/i.test(verb) ? verb.toUpperCase() : "",
        fn: block.name,
        face: canonical.startsWith("/api/v1/distribution/") ? "machine" : "session",
        line: lineOf(code, block.start + lit.offset),
      });
    }
  }
  // De-duplicate by method+canonical (a URL built twice is one contract clause).
  const seen = new Set();
  const uniquePaths = paths.filter((p) => {
    const k = `${p.method} ${p.canonical}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // ── request bodies ──
  const bodies = [];
  for (const block of blocks) {
    const objects = objectVariables(block.src);
    if (!objects.size) continue;
    for (const call of callSites(block.src, ["callMachine", "transport"])) {
      // The object literal carrying `url` / `body` is the last argument in both
      // clients, and it is the only one that starts with `{`.
      const optsSrc = call.args.filter((a) => a.trim().startsWith("{")).pop() ?? "";
      if (!optsSrc) continue;
      // path: callMachine(method, path, …) — 2nd arg; transport({ url: … }) — the url field.
      let pathExprs = [];
      if (call.callee === "callMachine") pathExprs = [call.args[1] ?? ""];
      else {
        const urlPart = topLevelParts(optsSrc.slice(1, -1)).find((p) => /^url\s*:/.test(p));
        pathExprs = [urlPart ? urlPart.replace(/^url\s*:\s*/, "") : ""];
      }
      const targets = pathExprs.flatMap((e) => resolvePathExpr(block.src, e, builders, constants));
      if (!targets.length) continue;
      // body: `body: X` label, or the bare shorthand identifier in the literal.
      let bodyVar = null;
      for (const part of topLevelParts(optsSrc.slice(1, -1))) {
        const m = part.match(/^body\s*:\s*([A-Za-z_$][\w$]*)$/);
        if (m) { bodyVar = m[1]; break; }
      }
      if (!bodyVar) {
        for (const part of topLevelParts(optsSrc.slice(1, -1))) {
          const bare = part.trim();
          if (/^[A-Za-z_$][\w$]*$/.test(bare) && objects.has(bare)) { bodyVar = bare; break; }
        }
      }
      if (!bodyVar) continue;
      const entry = objects.get(bodyVar);
      if (!entry || !entry.keys.size) continue;
      const fields = [...entry.keys].sort();
      for (const canonical of targets) {
        // A GET with a body is not a contract clause; skip rather than invent one.
        const verb = call.callee === "callMachine" ? literalString(call.args[0]) : "POST";
        if (verb.toUpperCase() === "GET") continue;
        bodies.push({ canonical, fn: block.name, varName: bodyVar, fields });
      }
    }
  }
  // Deduplicate by path (one path = one clause) keeping the union of fields,
  // which is what the peer must accept either way.
  const bodyByPath = new Map();
  for (const b of bodies) {
    const prev = bodyByPath.get(b.canonical);
    if (!prev) { bodyByPath.set(b.canonical, { ...b, fields: [...b.fields] }); continue; }
    const union = new Set([...prev.fields, ...b.fields]);
    bodyByPath.set(b.canonical, { ...prev, fields: [...union].sort() });
  }

  // ── auth face ──
  // Read the header literals the module can return. `x-consumer-token` IS the
  // machine face (one channel, no branch); the other two are the Logto session
  // face (api key vs Bearer — exactly one is sent, never both).
  const headerKeys = [...code.matchAll(/(?:"([\w-]+)"|([A-Za-z_$][\w$]*))\s*:/g)]
    .map((m) => (m[1] ?? m[2]).toLowerCase())
    .filter((k) => k === "x-consumer-token" || k === "x-api-key" || k === "authorization");
  const auth = {
    machine: [...new Set(headerKeys.filter((k) => k === "x-consumer-token"))].sort(),
    session: [...new Set(headerKeys.filter((k) => k !== "x-consumer-token"))].sort(),
  };

  return {
    face,
    paths: uniquePaths,
    bodies: [...bodyByPath.values()].sort((a, b) => a.canonical.localeCompare(b.canonical)),
    auth,
  };
}

// ── 生产方（Python 路由）解析 ───────────────────────────────────────────────

/**
 * Every FastAPI route: decorator method + path, the handler name, the request
 * body field names it accepts, and the request headers it reads.
 *
 * 生产方**没有 Pydantic 模型**（distribution.py 直接 `await request.json()` 再
 * `payload.get("…")`），所以「模型字段集」= 该 handler 从请求体变量上取过的键。
 * 这是实际形状，而且比模型更严：模型里有但 handler 不读的字段，客户端发了也没用。
 */
export function parseProducer(text) {
  const code = stripPythonComments(text);
  const routes = [];
  const decoRe = /@([A-Za-z_][\w]*)\.(get|post|put|delete|patch)\(\s*"([^"]+)"/g;
  const marks = [];
  for (let m = decoRe.exec(code); m; m = decoRe.exec(code)) {
    marks.push({ router: m[1], method: m[2].toUpperCase(), path: m[3], start: m.index });
  }
  for (let k = 0; k < marks.length; k += 1) {
    const mark = marks[k];
    const end = k + 1 < marks.length ? marks[k + 1].start : code.length;
    const blockSrc = code.slice(mark.start, end);
    const fnMatch = blockSrc.match(/\n(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/);
    const fn = fnMatch ? fnMatch[1] : null;

    // Request-body variables: `payload = await request.json()`,
    // `payload = json.loads(raw)`, and aliases (`body = payload`).
    const bodyVars = new Set();
    for (const m of blockSrc.matchAll(/([A-Za-z_][\w]*)\s*=\s*await\s+request\.json\(\)/g)) bodyVars.add(m[1]);
    for (const m of blockSrc.matchAll(/([A-Za-z_][\w]*)\s*=\s*json\.loads\(/g)) bodyVars.add(m[1]);
    for (let pass = 0; pass < 3; pass += 1) {
      for (const m of blockSrc.matchAll(/^\s*([A-Za-z_][\w]*)\s*=\s*([A-Za-z_][\w]*)\s*$/gm)) {
        if (bodyVars.has(m[2])) bodyVars.add(m[1]);
      }
    }

    const fields = new Set();
    for (const v of bodyVars) {
      const re = new RegExp(`\\b${v}\\.get\\(\\s*["']([A-Za-z_][\\w]*)["']`, "g");
      for (const m of blockSrc.matchAll(re)) fields.add(m[1]);
    }
    // `.get("x") or .get("y")` on one line is caught by the loop above.
    const headers = new Set();
    for (const m of blockSrc.matchAll(/request\.headers\.get\(\s*["']([\w-]+)["']/g)) {
      headers.add(m[1].toLowerCase());
    }
    routes.push({
      router: mark.router,
      method: mark.method,
      rawPath: mark.path,
      canonical: canonicalPath(mark.path),
      fn,
      fields: [...fields].sort(),
      headers: [...headers].sort(),
      line: lineOf(code, mark.start),
    });
  }
  return routes;
}

/** The headers a module's request auth reads (used for the machine face). */
export function parseHeaderReads(text) {
  const code = stripPythonComments(text);
  const headers = new Set();
  for (const m of code.matchAll(/request\.headers\.get\(\s*["']([\w-]+)["']/g)) {
    headers.add(m[1].toLowerCase());
  }
  return [...headers].sort();
}

// ── 比对 ────────────────────────────────────────────────────────────────────

function isKnown(divergence) {
  return KNOWN_DIVERGENCES.some(
    (k) => k.kind === divergence.kind && k.path === divergence.path && k.field === divergence.field,
  );
}

/**
 * Three classes of drift, each named by what a human has to change:
 *   path    — the client calls a route the producer does not mount
 *   field   — the client sends a field the producer's handler never reads
 *   auth    — the header the client sends is not the header the producer reads
 */
export function compare({ clients, producerRoutes, machineHeaders, sessionHeaders }) {
  const diffs = [];
  const stats = { pathsChecked: 0, bodiesChecked: 0, fieldsChecked: 0, known: [] };

  const routeIndex = new Map();
  for (const r of producerRoutes) {
    if (!routeIndex.has(r.canonical)) routeIndex.set(r.canonical, []);
    routeIndex.get(r.canonical).push(r);
  }

  for (const client of clients) {
    for (const p of client.paths) {
      stats.pathsChecked += 1;
      const hit = routeIndex.get(p.canonical);
      if (!hit || !hit.length) {
        diffs.push({
          kind: "path",
          path: p.canonical,
          detail: `客户端 ${client.face} 面调用 ${p.method || "?"} ${p.canonical}（${p.raw}），生产方路由表无此路径`,
        });
        continue;
      }
      // Header face: the machine family authenticates on one header only; the
      // session family on the Logto pair. A client that sends the other face's
      // header gets a 401 that reads like a bad credential.
      if (p.face === "machine") {
        const sent = client.auth.machine ?? [];
        const read = machineHeaders ?? [];
        if (sent.length && read.length && sent.join(",") !== read.join(",")) {
          diffs.push({
            kind: "auth",
            path: p.canonical,
            detail: `客户端机器面发 [${sent.join(", ")}]，生产方读 [${read.join(", ")}]`,
          });
        }
      }
    }

    for (const b of client.bodies) {
      stats.bodiesChecked += 1;
      const hits = routeIndex.get(b.canonical);
      if (!hits || !hits.length) continue; // already reported as a path diff
      const accepted = new Set(hits.flatMap((r) => r.fields));
      const producerFields = [...accepted].sort();
      for (const field of b.fields) {
        stats.fieldsChecked += 1;
        if (accepted.has(field)) continue;
        const divergence = { kind: "field", path: b.canonical, field };
        const detail =
          `客户端发送 \`${field}\`，生产方 handler 不读该字段 ` +
          `（生产方读: ${producerFields.join(", ") || "无"}）`;
        if (isKnown(divergence)) stats.known.push({ ...divergence, detail });
        else diffs.push({ ...divergence, detail });
      }
    }
  }

  // Session face: the proposal client sends X-API-Key or Authorization; the
  // producer's Logto dependency must read both, or one of the two client
  // branches 401s while the other works.
  const sessionClient = clients.find((c) => (c.auth.session ?? []).length);
  if (sessionClient && sessionHeaders && sessionHeaders.length) {
    const sent = new Set(sessionClient.auth.session);
    const read = new Set(sessionHeaders);
    const unread = [...sent].filter((h) => !read.has(h));
    if (unread.length) {
      diffs.push({
        kind: "auth",
        path: "/api/d/{}/proposals",
        detail: `客户端会话面发 [${[...sent].join(", ")}]，生产方 auth 依赖只读 [${[...read].join(", ")}]`,
      });
    }
  }
  return { diffs, stats };
}

/** Self-check: a parser that found nothing must never report green. */
export function assertClientSanity(clients) {
  const problems = [];
  const clientPaths = clients.flatMap((c) => c.paths);
  const clientBodies = clients.flatMap((c) => c.bodies);
  if (clientPaths.length < SANITY.minClientPaths) {
    problems.push(`客户端只解析出 ${clientPaths.length} 条路径（下界 ${SANITY.minClientPaths}）——解析器瘸了，不是对端没有`);
  }
  if (clientBodies.length < SANITY.minClientBodies) {
    problems.push(`客户端只解析出 ${clientBodies.length} 个请求体（下界 ${SANITY.minClientBodies}）`);
  }
  const haveClient = new Set(clientPaths.map((p) => p.canonical));
  for (const p of SANITY.requiredClientPaths) {
    if (!haveClient.has(p)) problems.push(`必需路径未解析到: ${p}`);
  }
  return problems;
}

export function assertProducerSanity(producerRoutes) {
  const problems = [];
  if (producerRoutes.length < SANITY.minProducerRoutes) {
    problems.push(`生产方只解析出 ${producerRoutes.length} 条路由（下界 ${SANITY.minProducerRoutes}）`);
  }
  const haveProducer = new Set(producerRoutes.map((r) => r.canonical));
  for (const p of SANITY.requiredProducerPaths) {
    if (!haveProducer.has(p)) problems.push(`生产方必需路径未解析到: ${p}`);
  }
  return problems;
}

/**
 * 两侧一起判 —— 给测试和「两侧都在」的调用点用。`run()` 故意分开调：
 * 生产方不在本机时仍然要判**客户端那半**，否则 CI（没有卫星仓）上这个 step
 * 就等于一句 SKIP 也不读的东西，客户端解析器哪天瘸了没人知道。
 */
export function assertSanity({ clients, producerRoutes }) {
  return [...assertClientSanity(clients), ...assertProducerSanity(producerRoutes)];
}

// ── 坐标解析 ────────────────────────────────────────────────────────────────

/**
 * Resolve a producer-relative path against the maintenance root, never a stale
 * checkout. Returns `{ path, root }` or null.
 *
 * `PRODUCER_ROOTS` is deliberately short and explicit: in-repo, then the
 * maintenance root's sibling. A `paas/` copy is never a candidate — that is the
 * exact coordinate bug `check_domain_render_parity.mjs` died of (design D1/坐标).
 */
export function resolveProducerPath(root, rel, roots = PRODUCER_ROOTS) {
  for (const prefix of roots) {
    const base = prefix ? resolve(root, prefix) : root;
    const candidate = isAbsolute(rel) ? rel : resolve(base, rel);
    if (existsSync(candidate)) return { path: candidate, root: base };
  }
  return null;
}

function read(root, rel) {
  const abs = resolve(root, rel);
  if (!existsSync(abs)) return null;
  return { abs, text: readFileSync(abs, "utf8") };
}

// ── main ────────────────────────────────────────────────────────────────────

export function run({ root = DEFAULT_ROOT, selfEvidence = false, log = console.log } = {}) {
  const clients = [];
  const clientInfo = [];
  for (const src of CLIENT_SOURCES) {
    const file = read(root, src.path);
    if (!file) {
      log(`FAIL: client source not found at ${resolve(root, src.path)}`);
      log(`      闸的坐标坏了（不是对端漂移）—— 先修坐标，别把红当绿`);
      return 1;
    }
    const parsed = parseClient(file.text, { face: src.face });
    clients.push(parsed);
    clientInfo.push({ ...src, abs: file.abs, paths: parsed.paths.length, bodies: parsed.bodies.length });
  }

  const producerRoutes = [];
  const producerInfo = [];
  const producerMissing = [];
  for (const src of PRODUCER_SOURCES) {
    const found = resolveProducerPath(root, src.path);
    if (!found) { producerMissing.push(resolve(root, src.path)); continue; }
    const text = readFileSync(found.path, "utf8");
    const routes = parseProducer(text).filter((r) => r.canonical.includes("/api/") || r.canonical.startsWith("/admin/"));
    for (const r of routes) producerRoutes.push({ ...r, source: src.path, sourceFace: src.face });
    producerInfo.push({ ...src, abs: found.path, routes: routes.length });
  }

  const clientPathCount = clients.reduce((n, c) => n + c.paths.length, 0);
  const clientBodyCount = clients.reduce((n, c) => n + c.bodies.length, 0);

  log(`bench-contract-parity · root=${root}`);
  if (selfEvidence) {
    for (const c of clientInfo) log(`  client   ${c.path}  face=${c.face}  paths=${c.paths}  bodies=${c.bodies}`);
    for (const p of producerInfo) log(`  producer ${p.path}  face=${p.face}  routes=${p.routes}`);
  }
  log(`  parsed: client paths ${clientPathCount} (${clients.map((c) => `${c.face} ${c.paths.length}`).join(" / ")}) · client bodies ${clientBodyCount} · producer routes ${producerRoutes.length}`);

  // 客户端那半的自检在生产方缺失时也要跑：CI 主机没有卫星仓，只剩这一半能判。
  const clientProblems = assertClientSanity(clients);
  if (clientProblems.length) {
    log(`SELF-CHECK FAILED: 客户端解析健全性断言不过 —— 这不是对端漂移，是闸自己瘸了`);
    for (const p of clientProblems) log(`  ✗ ${p}`);
    return 1;
  }

  // SKIP: the producer repo is simply not on this machine. Explicit, never green.
  if (producerMissing.length === PRODUCER_SOURCES.length) {
    const where = PRODUCER_ROOTS.map((p) => (p ? resolve(root, p, PRODUCER_SOURCES[0].path) : resolve(root, PRODUCER_SOURCES[0].path)));
    log(`SKIP: producer source not found at ${producerMissing[0]}`);
    for (const also of producerMissing.slice(1)) log(`      also missing: ${also}`);
    log(`      tried: ${where.join(" · ")}`);
    log(`      （本机没有卫星仓 ≠ 契约一致；客户端那半已判过，跨仓对拍要在有维护根的机器上跑）`);
    return 0;
  }

  const producerProblems = assertProducerSanity(producerRoutes);
  if (producerProblems.length) {
    log(`SELF-CHECK FAILED: 生产方解析健全性断言不过 —— 这不是对端漂移，是闸自己瘸了`);
    for (const p of producerProblems) log(`  ✗ ${p}`);
    return 1;
  }

  const machineHeaders = parseHeaderReads(readFileSync(resolveProducerPath(root, PRODUCER_SOURCES[0].path).path, "utf8"));
  const depsFile = resolveProducerPath(root, PRODUCER_AUTH_DEPS);
  const sessionHeaders = depsFile ? parseHeaderReads(readFileSync(depsFile.path, "utf8")) : [];
  log(`  auth: machine=[${machineHeaders.join(", ")}] · session=[${sessionHeaders.join(", ")}]`);
  if (!sessionHeaders.length) log(`  note: ${PRODUCER_AUTH_DEPS} 不在本机 —— 会话面认证未对拍`);

  const { diffs, stats } = compare({ clients, producerRoutes, machineHeaders, sessionHeaders });
  log(
    `  checked: ${stats.pathsChecked} paths · ${stats.bodiesChecked} bodies · ${stats.fieldsChecked} fields` +
      `  · known baseline ${stats.known.length}` +
      (KNOWN_DIVERGENCES.length ? ` (registered ${KNOWN_DIVERGENCES.length})` : ""),
  );

  if (diffs.length) {
    log(`DRIFT: ${diffs.length} 项契约漂移`);
    for (const d of diffs) log(`  ✗ ${d.kind}: ${d.path} — ${d.detail}`);
    return 1;
  }
  log(`OK: 路径全部存在 · 请求体字段 ⊆ 生产方可接受集 · 认证面一致`);
  return 0;
}

function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, selfEvidence: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--self-evidence") out.selfEvidence = true;
    else if (a === "--root") { out.root = resolve(argv[i + 1] ?? "."); i += 1; }
    else if (a.startsWith("--root=")) out.root = resolve(a.slice("--root=".length));
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return import.meta.url === pathToFileURL(resolve(entry)).href; } catch { return false; }
})();

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("usage: node scripts/bench-contract-parity.mjs [--root <dir>] [--self-evidence]");
    process.exit(0);
  }
  process.exit(run(args));
}
