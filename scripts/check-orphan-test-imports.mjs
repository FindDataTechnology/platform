#!/usr/bin/env node
// check-orphan-test-imports: 静态扫描全仓测试文件的相对 import，判定「孤儿 import」。
//
// 事故来源（2026-12-17，fix-incomplete-rescue-orphan-tests）：rescue 按文件列表把
// lane 的测试文件单独捞进 main，而同一批的实现文件没落地——
// `server/tide-gate-probes.ancestry.test.js` 引用的三个导出在 main 上不存在，
// 模块链接期直接 SyntaxError，CI 每次必红；`scripts/test-tide-verdict-page-prompt.mjs`
// 引用的 `reviewerPromptFor` 同样不在 main 的实现里。孤儿测试不是 flake，是永久污染。
//
// 本闸是最后一道：扫全仓测试文件（node --test 形态的 `test-*.mjs` / `*.test.mjs` /
// `*.test.js`），解析静态 import 的具名绑定，与被引模块的实际 export 比对；缺失即红
// 并点名 `<file>: <name>`。不执行任何模块，纯静态，适合放 CI gates job。
//
// 关键防误报：合法 re-export 必须跟随。
//   · `export * from "./x.js"`        → 递归取目标模块的具名导出
//   · `export { a } from "./x.js"`    → 递归确认目标导出 a 后计入
//   · `export * from "some-pkg"`      → 外部包不可静态解析，视为通配（不误报）
// 2026-12-17 夜首次朴素扫描报 97 个「孤儿」，其中 95 个是 re-export 假阳性——这条钉住。
//
// 用法：
//   node scripts/check-orphan-test-imports.mjs [--root <dir>] [--json]
// 退出码：0 = 无孤儿；1 = 存在孤儿 import；2 = 判不出（root 不存在等）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");

// 测试文件命名（node --test 形态）：
//   scripts/test-*.mjs, 任意目录 *.test.mjs / *.test.js
const TEST_FILE_RE = /^(?:test-.*\.mjs|.*\.test\.(?:mjs|js))$/;

// 遍历时跳过的目录：依赖/版本库/会话状态/产物，不是仓库源码。
const SKIP_DIRS = new Set([
  "node_modules",
  // openspec/ 是变更文档与归档证据，不是本仓测试车道（UNIT_DIRS 不含它）：
  // 归档 change 的 tests/ 是按当时 lane worktree 的相对路径写的，移进 archive/
  // 后路径必然失效——扫它只会制造假孤儿（2026-12-17 实测 17 条全在此）。
  "openspec",
  ".git",
  ".hg",
  ".svn",
  ".claude",
  ".facet",
  ".facet-home",
  ".sessions",
  ".zcode",
  "tmp",
  "logs",
  "dist",
  "coverage",
  ".next",
  "build",
]);

const RESOLVE_EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json"];

// ── 词法：足够把注释/字符串/正则/模板从代码里分出去 ──────────────────────────
// 不能直接对源码跑正则：测试文件里常内嵌 JS 源码字符串（本文件的测试就是），
// 注释里也常写 import 示例——不过词法器，它们都会被当成 import 误报。

const REGEX_PREV_KEYWORDS = new Set([
  "return", "typeof", "case", "in", "of", "new", "delete", "void", "instanceof",
  "do", "else", "yield", "await", "throw",
]);

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}
function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

/**
 * 极简 JS 词法器：返回 `{ type: "ident"|"string"|"punct"|"number"|"template"|"regex", value }[]`。
 * 只服务于 import/export 语句解析，不追求覆盖全部语法。
 */
export function tokenize(source) {
  const toks = [];
  let i = 0;
  const n = source.length;

  const regexAllowed = () => {
    const p = toks[toks.length - 1];
    if (!p) return true;
    if (p.type === "ident") return REGEX_PREV_KEYWORDS.has(p.value);
    if (p.type === "punct") return !(p.value === ")" || p.value === "]" || p.value === "}");
    return false;
  };
  const push = (type, value) => toks.push({ type, value });

  function skipTrivia() {
    for (;;) {
      const ch = source[i];
      if (ch === undefined) return;
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\ufeff") { i++; continue; }
      if (ch === "/" && source[i + 1] === "/") {
        while (i < n && source[i] !== "\n") i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        i += 2;
        while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
        i = Math.min(n, i + 2);
        continue;
      }
      return;
    }
  }

  // 词法主循环。stopOnBrace=true 用于模板 ${...} 插值：遇到配平的 `}` 即返回
  // （消费掉它），插值内部按正常代码词法处理——里面常有正则（如 /"/g）或
  // 嵌套模板，整段吞掉会错位并吞掉后面的 export（实测大部分假阳性源于此）。
  function lex(stopOnBrace) {
    let braceDepth = 0;
    for (;;) {
      skipTrivia();
      if (i >= n) return;
      const ch = source[i];

      if (ch === "}") {
        i++;
        if (stopOnBrace && braceDepth === 0) return;
        if (braceDepth > 0) braceDepth--;
        push("punct", "}");
        continue;
      }
      if (ch === "{") { braceDepth++; push("punct", "{"); i++; continue; }

      // string literal
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        let val = "";
        while (j < n && source[j] !== quote) {
          if (source[j] === "\\") {
            const nx = source[j + 1];
            if (nx === "n") val += "\n";
            else if (nx === "t") val += "\t";
            else if (nx === "r") val += "\r";
            else if (nx !== undefined) val += nx;
            j += 2;
            continue;
          }
          if (source[j] === "\n") break; // 未闭合的单行字符串：截断，不吞后续代码
          val += source[j];
          j++;
        }
        push("string", val);
        i = source[j] === quote ? j + 1 : j;
        continue;
      }

      // template literal：静态段产 template token，${...} 插值递归按代码词法
      if (ch === "`") {
        i++;
        let chunkStart = i;
        while (i < n) {
          const c = source[i];
          if (c === "\\") { i += 2; continue; }
          if (c === "`") {
            push("template", source.slice(chunkStart, i + 1));
            i++;
            break;
          }
          if (c === "$" && source[i + 1] === "{") {
            push("template", source.slice(chunkStart, i + 2));
            i += 2;
            lex(true);
            chunkStart = i;
            continue;
          }
          i++;
        }
        continue;
      }

      // regex literal (heuristic)
      if (ch === "/" && regexAllowed()) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          const c = source[j];
          if (c === "\\") { j += 2; continue; }
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) { j++; break; }
          else if (c === "\n") break;
          j++;
        }
        while (j < n && /[a-z]/i.test(source[j])) j++;
        push("regex", source.slice(i, j));
        i = j;
        continue;
      }

      // identifier
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < n && isIdentPart(source[j])) j++;
        push("ident", source.slice(i, j));
        i = j;
        continue;
      }

      // number
      if (ch >= "0" && ch <= "9") {
        let j = i + 1;
        while (j < n && /[0-9a-fA-FxXoObBn._]/.test(source[j])) j++;
        push("number", source.slice(i, j));
        i = j;
        continue;
      }

      // punctuation (single char; 多字符运算符不需要区分)
      push("punct", ch);
      i++;
    }
  }

  lex(false);
  return toks;
}

// ── import 解析 ─────────────────────────────────────────────────────────────

function parseImportSpecifiers(tokens) {
  // tokens 是 `{}` 内的 token 列表（不含花括号），按顶层逗号切分。
  const names = [];
  const groups = [];
  let cur = [];
  for (const t of tokens) {
    if (t.type === "punct" && t.value === ",") {
      if (cur.length) groups.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) groups.push(cur);
  for (const g of groups) {
    // `type Foo` 是 TS 类型导入，无运行期绑定，跳过
    if (g[0].type === "ident" && g[0].value === "type" && g.length > 1) continue;
    const first = g[0];
    if (!first) continue;
    const imported = first.type === "string" ? first.value : first.type === "ident" ? first.value : null;
    if (!imported) continue;
    let local = imported;
    if (g[1] && g[1].type === "ident" && g[1].value === "as" && g[2]) local = g[2].value;
    names.push({ imported, local });
  }
  return names;
}

/**
 * 从源码提取静态 `import ... from "spec"` 声明。
 * 返回 `[{ spec, names: [{ imported, local }], sideEffect }]`。
 * 动态 `import()`、`import.meta`、`obj.import` 不算——它们不走模块链接期的具名绑定检查。
 */
export function parseImports(source) {
  const toks = tokenize(source);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type !== "ident" || t.value !== "import") continue;
    const prev = toks[i - 1];
    if (prev && prev.type === "punct" && (prev.value === "." || prev.value === "?.")) continue;
    const next = toks[i + 1];
    if (!next) continue;
    if (next.type === "punct" && next.value === "(") continue; // 动态 import()
    if (next.type === "punct" && next.value === ".") continue; // import.meta
    // side-effect import: import "./x.js"
    if (next.type === "string") {
      out.push({ spec: next.value, names: [], sideEffect: true });
      i += 1;
      continue;
    }
    let j = i + 1;
    const names = [];
    // default binding
    if (toks[j] && toks[j].type === "ident" && toks[j].value !== "from") {
      names.push({ imported: "default", local: toks[j].value });
      j++;
      if (toks[j] && toks[j].type === "punct" && toks[j].value === ",") j++;
    }
    // namespace or named clause
    if (toks[j] && toks[j].type === "punct" && toks[j].value === "*") {
      // * as ns
      if (toks[j + 1] && toks[j + 1].type === "ident" && toks[j + 1].value === "as") j += 3;
      else j += 1;
    } else if (toks[j] && toks[j].type === "punct" && toks[j].value === "{") {
      j++;
      const inner = [];
      let depth = 1;
      while (j < toks.length && depth > 0) {
        const c = toks[j];
        if (c.type === "punct" && c.value === "{") depth++;
        else if (c.type === "punct" && c.value === "}") {
          depth--;
          if (depth === 0) break;
        }
        inner.push(c);
        j++;
      }
      j++; // skip closing }
      names.push(...parseImportSpecifiers(inner));
    }
    if (toks[j] && toks[j].type === "ident" && toks[j].value === "from" && toks[j + 1] && toks[j + 1].type === "string") {
      out.push({ spec: toks[j + 1].value, names, sideEffect: false });
      i = j + 1;
    }
  }
  return out;
}

// ── export 解析 ─────────────────────────────────────────────────────────────

function parseExportSpecifiers(tokens) {
  const specs = [];
  let cur = [];
  let depth = 0;
  const flush = () => {
    if (!cur.length) return;
    if (cur[0].type === "ident" && cur[0].value === "type" && cur.length > 1) { cur = []; return; }
    const first = cur[0];
    if (!first) { cur = []; return; }
    const imported = first.value;
    let exported = imported;
    if (cur[1] && cur[1].type === "ident" && cur[1].value === "as" && cur[2]) exported = cur[2].value;
    specs.push({ imported, exported });
    cur = [];
  };
  for (const t of tokens) {
    if (t.type === "punct" && (t.value === "{" || t.value === "[")) depth++;
    if (t.type === "punct" && (t.value === "}" || t.value === "]")) depth--;
    if (depth === 0 && t.type === "punct" && t.value === ",") { flush(); continue; }
    cur.push(t);
  }
  flush();
  return specs;
}

/** 从 `const { a, b: c, ...rest } = ...` 或 `[a, , b]` 这类模式里取绑定名。 */
function collectPatternNames(toks, start, out) {
  let k = start;
  const t = toks[k];
  if (!t) return k;
  if (t.type === "ident") { out.add(t.value); return k + 1; }
  if (t.type !== "punct" || (t.value !== "{" && t.value !== "[")) return k;
  const isObj = t.value === "{";
  const close = isObj ? "}" : "]";
  k++;
  let nested = 0;
  while (k < toks.length) {
    const c = toks[k];
    if (c.type === "punct" && (c.value === "{" || c.value === "[")) {
      k = collectPatternNames(toks, k, out);
      continue;
    }
    if (c.type === "punct" && c.value === close && nested === 0) return k + 1;
    if (c.type === "punct" && c.value === ")") return k;
    if (isObj && c.type === "ident") {
      // key: value ?  or  shorthand
      const nx = toks[k + 1];
      if (nx && nx.type === "punct" && nx.value === ":") {
        k = collectPatternNames(toks, k + 2, out);
        continue;
      }
      // skip default value expression `a = ...`
      if (nx && nx.type === "punct" && nx.value === "=") {
        out.add(c.value);
        k += 2;
        // skip expression until , or }
        let depth = 0;
        while (k < toks.length) {
          const q = toks[k];
          if (q.type === "punct" && (q.value === "(" || q.value === "[" || q.value === "{")) depth++;
          if (q.type === "punct" && (q.value === ")" || q.value === "]" || q.value === "}")) {
            if (depth === 0) break;
            depth--;
          }
          if (depth === 0 && q.type === "punct" && q.value === ",") break;
          k++;
        }
        continue;
      }
      if (nx && nx.type === "punct" && (nx.value === "," || nx.value === "}")) {
        out.add(c.value);
        k++;
        continue;
      }
      k++;
      continue;
    }
    if (!isObj && c.type === "ident") {
      const nx = toks[k + 1];
      if (nx && nx.type === "punct" && nx.value === "=") {
        out.add(c.value);
        k += 2;
        let depth = 0;
        while (k < toks.length) {
          const q = toks[k];
          if (q.type === "punct" && (q.value === "(" || q.value === "[" || q.value === "{")) depth++;
          if (q.type === "punct" && (q.value === ")" || q.value === "]" || q.value === "}")) {
            if (depth === 0) break;
            depth--;
          }
          if (depth === 0 && q.type === "punct" && q.value === ",") break;
          k++;
        }
        continue;
      }
      out.add(c.value);
      k++;
      continue;
    }
    if (c.type === "punct" && c.value === "...") k++;
    k++;
  }
  return k;
}

/**
 * 提取一个模块的 export 面：
 *   { direct:Set<string>, namedReexports:[{spec, imported, exported}], starReexports:[spec] }
 */
export function parseExports(source) {
  const toks = tokenize(source);
  const direct = new Set();
  const namedReexports = [];
  const starReexports = [];

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type !== "ident" || t.value !== "export") continue;
    const prev = toks[i - 1];
    if (prev && prev.type === "punct" && prev.value === ".") continue;
    const n = toks[i + 1];
    if (!n) continue;

    if (n.type === "ident" && n.value === "default") { direct.add("default"); continue; }
    if (n.type === "ident" && n.value === "type") continue; // TS 类型导出，无运行期绑定

    if (n.type === "ident" && (n.value === "async" || n.value === "function" || n.value === "class")) {
      let k = i + 2;
      if (n.value === "async") k++; // async function
      if (toks[k] && toks[k].type === "punct" && toks[k].value === "*") k++;
      if (toks[k] && toks[k].type === "ident") direct.add(toks[k].value);
      continue;
    }

    if (n.type === "ident" && (n.value === "const" || n.value === "let" || n.value === "var")) {
      // 可能多个声明符：export const a = ..., b = ...
      let k = i + 2;
      const patternNames = new Set();
      k = collectPatternNames(toks, k, patternNames);
      for (const nm of patternNames) direct.add(nm);
      // 跳过初始化表达式至语句边界后找同一 export 语句的后续声明符（保守：只在顶层 , 后跟 ident/pattern）
      // 绝大多数导出是单声明符，这里只处理 `a = ..., b = ...` 的常见形态。
      let depth = 0;
      let expectDeclarator = false;
      while (k < toks.length) {
        const c = toks[k];
        if (c.type === "punct" && (c.value === "(" || c.value === "[" || c.value === "{")) { depth++; k++; continue; }
        if (c.type === "punct" && (c.value === ")" || c.value === "]" || c.value === "}")) {
          if (depth === 0) break;
          depth--; k++; continue;
        }
        if (depth === 0 && c.type === "punct" && c.value === ";") break;
        if (depth === 0 && c.type === "punct" && c.value === ",") { expectDeclarator = true; k++; continue; }
        if (expectDeclarator) {
          expectDeclarator = false;
          const more = new Set();
          k = collectPatternNames(toks, k, more);
          for (const nm of more) direct.add(nm);
          continue;
        }
        k++;
      }
      continue;
    }

    if (n.type === "punct" && n.value === "{") {
      let k = i + 2;
      const inner = [];
      let depth = 1;
      while (k < toks.length && depth > 0) {
        const c = toks[k];
        if (c.type === "punct" && c.value === "{") depth++;
        else if (c.type === "punct" && c.value === "}") {
          depth--;
          if (depth === 0) break;
        }
        if (depth >= 1) inner.push(c);
        k++;
      }
      k++; // skip }
      const specs = parseExportSpecifiers(inner);
      if (toks[k] && toks[k].type === "ident" && toks[k].value === "from" && toks[k + 1] && toks[k + 1].type === "string") {
        const spec = toks[k + 1].value;
        for (const s of specs) namedReexports.push({ spec, imported: s.imported, exported: s.exported });
        i = k + 1;
      } else {
        for (const s of specs) direct.add(s.exported);
        i = k;
      }
      continue;
    }

    if (n.type === "punct" && n.value === "*") {
      // export * as ns from "spec"
      if (toks[i + 2] && toks[i + 2].type === "ident" && toks[i + 2].value === "as" && toks[i + 3] && toks[i + 3].type === "ident") {
        direct.add(toks[i + 3].value);
        continue;
      }
      if (toks[i + 2] && toks[i + 2].type === "ident" && toks[i + 2].value === "from" && toks[i + 3] && toks[i + 3].type === "string") {
        starReexports.push(toks[i + 3].value);
        i += 3;
      }
      continue;
    }
  }

  // CommonJS：exports.foo = / module.exports.foo = / module.exports = { a, b }
  const cjs = { names: new Set(), wildcard: false, detected: false };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.type !== "ident") continue;
    if (t.value === "exports" || (t.value === "module" && toks[i + 1]?.value === "." && toks[i + 2]?.value === "exports")) {
      let k = i;
      if (t.value === "module") k = i + 2; // at `exports`
      const nx = toks[k + 1];
      if (!nx || nx.type !== "punct" || nx.value !== ".") {
        if (t.value === "module" && toks[i + 3]?.value === "=") {
          // module.exports = ...
          cjs.detected = true;
          const rhs = toks[i + 4];
          if (rhs && rhs.type === "punct" && rhs.value === "{") {
            // 收集对象字面量的 key
            let depth = 0;
            let j = i + 5;
            let expectKey = true;
            while (j < toks.length) {
              const c = toks[j];
              if (c.type === "punct" && (c.value === "{" || c.value === "(" || c.value === "[")) depth++;
              else if (c.type === "punct" && (c.value === "}" || c.value === ")" || c.value === "]")) {
                if (depth === 0) break;
                depth--;
              } else if (depth === 0 && c.type === "punct" && c.value === ",") {
                expectKey = true;
              } else if (depth === 0 && expectKey) {
                if (c.type === "ident") { cjs.names.add(c.value); expectKey = false; }
                else if (c.type === "punct" && c.value === ".") { cjs.wildcard = true; expectKey = false; }
                else if (c.type === "string") { cjs.names.add(c.value); expectKey = false; }
                else expectKey = false;
              }
              j++;
            }
          } else {
            cjs.wildcard = true; // module.exports = require(...) / function 等不可枚举
          }
          continue;
        }
        continue;
      }
      // exports.foo = ... / module.exports.foo = ...
      const prop = toks[k + 2];
      if (prop && prop.type === "ident") { cjs.names.add(prop.value); cjs.detected = true; }
      else if (prop && prop.type === "string") { cjs.names.add(prop.value); cjs.detected = true; }
      else if (prop && prop.type === "punct" && prop.value === "[") cjs.wildcard = true; // 动态 key
    }
  }
  // 若存在 ESM export，CJS 兼容层通常也在；但如果 `module.exports` 是主导则并入。
  for (const nm of cjs.names) direct.add(nm);
  return { direct, namedReexports, starReexports, cjsWildcard: cjs.wildcard };
}

// ── 模块解析与导出面 ─────────────────────────────────────────────────────────

export function isRelativeSpec(spec) {
  return typeof spec === "string" && (spec.startsWith("./") || spec.startsWith("../"));
}

export function resolveModule(fromFile, spec) {
  if (!isRelativeSpec(spec)) return null;
  let base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base];
  for (const ext of RESOLVE_EXTS) cands.push(base + ext);
  // TS 风格 `./x.js` 实际对应 `./x.ts`（打包器/TS 路径）
  const m = /\.(?:js|mjs|cjs)$/.exec(base);
  if (m) {
    const stem = base.slice(0, -m[0].length);
    for (const ext of [".ts", ".tsx", ".jsx"]) cands.push(stem + ext);
  }
  for (const ext of RESOLVE_EXTS) {
    cands.push(path.join(base, "index" + ext));
  }
  for (const c of cands) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * 计算一个模块对外可见的 export 面：
 *   { names:Set<string>, wildcard:boolean }  // wildcard = 来自不可解析的外部 export *，无法判定
 * 递归跟随 re-export（`export * from "./x"` / `export { a } from "./x"`），带 visited 防环。
 */
export function exportsOfModule(file, cache = new Map(), visiting = new Set(), depth = 0) {
  if (cache.has(file)) return cache.get(file);
  if (visiting.has(file) || depth > 8) return { names: new Set(), wildcard: false };
  visiting.add(file);
  let result;
  try {
    const src = fs.readFileSync(file, "utf8");
    if (file.endsWith(".json")) {
      result = { names: new Set(["default"]), wildcard: false };
    } else {
      const parsed = parseExports(src);
      const names = new Set(parsed.direct);
      let wildcard = parsed.cjsWildcard === true;
      for (const r of parsed.namedReexports) {
        if (isRelativeSpec(r.spec)) {
          const target = resolveModule(file, r.spec);
          if (!target) continue; // 断链由 check-import-integrity 判；这里无法提供该名字
          const t = exportsOfModule(target, cache, visiting, depth + 1);
          if (t.wildcard || t.names.has(r.imported)) names.add(r.exported);
        } else {
          // 外部包的具名 re-export：不可静态确认，按提供处理（不误报）
          names.add(r.exported);
        }
      }
      for (const spec of parsed.starReexports) {
        if (isRelativeSpec(spec)) {
          const target = resolveModule(file, spec);
          if (!target) continue;
          const t = exportsOfModule(target, cache, visiting, depth + 1);
          if (t.wildcard) wildcard = true;
          for (const nm of t.names) if (nm !== "default") names.add(nm);
        } else {
          wildcard = true; // `export * from "pkg"` —— 外部包导出面不可静态解析
        }
      }
      result = { names, wildcard };
    }
  } catch {
    result = { names: new Set(), wildcard: false };
  }
  visiting.delete(file);
  cache.set(file, result);
  return result;
}

// ── 扫描与判定 ──────────────────────────────────────────────────────────────

export function isTestFile(name) {
  return TEST_FILE_RE.test(name);
}

export function listTestFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        // Prefix form for build outputs: dist-opensource/ is a local snapshot
        // artifact (untracked, never in CI), same convention as the coverage
        // gate's startsWith("dist") skip.
        if (SKIP_DIRS.has(e.name) || e.name.startsWith("dist")) continue;
        walk(path.join(dir, e.name));
      } else if (e.isFile() && isTestFile(e.name)) {
        out.push(path.join(dir, e.name));
      }
    }
  };
  walk(root);
  return out.sort();
}

/**
 * 扫描 root 下所有测试文件，返回 `{ files, imports, findings }`。
 * finding 形状：`{ file, name, spec }` —— 测试文件 file 从 spec import 的 name
 * 在被引模块的实际导出面里不存在（孤儿 import）。
 */
export function scanRepo({ root = DEFAULT_ROOT, testFiles = null, cache = new Map() } = {}) {
  const files = testFiles ?? listTestFiles(root);
  const findings = [];
  let importCount = 0;
  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    // workspace-only suites resolve sibling repos that a single-repo checkout
    // does not carry (same marker unit-shard.mjs reads); their imports are not
    // orphans, the workspace is just absent.
    if (/^\s*\/\/\s*workspace-only:/m.test(src.slice(0, 4000))) continue;
    const imports = parseImports(src);
    for (const imp of imports) {
      if (!isRelativeSpec(imp.spec)) continue;
      importCount++;
      const target = resolveModule(file, imp.spec);
      const rel = path.relative(root, file).split(path.sep).join("/");
      if (!target) {
        findings.push({ file: rel, name: "(module)", spec: imp.spec, reason: "module-not-found" });
        continue;
      }
      if (imp.sideEffect) continue;
      const exp = exportsOfModule(target, cache);
      if (exp.wildcard) continue;
      for (const nm of imp.names) {
        if (!exp.names.has(nm.imported)) {
          findings.push({ file: rel, name: nm.imported, local: nm.local, spec: imp.spec });
        }
      }
    }
  }
  findings.sort((a, b) => (a.file + a.name).localeCompare(b.file + b.name));
  return { files: files.length, imports: importCount, findings };
}

export function formatFinding(f) {
  return `${f.file}: ${f.name}` + (f.reason === "module-not-found" ? ` (from ${f.spec}: 模块不存在)` : ` (from "${f.spec}")`);
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") args.root = path.resolve(argv[++i]);
    else if (argv[i] === "--json") args.json = true;
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!fs.existsSync(args.root) || !fs.statSync(args.root).isDirectory()) {
    console.error(`判不出：--root 不存在或不是目录：${args.root}`);
    return 2;
  }
  const res = scanRepo({ root: args.root });
  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.findings.length === 0) {
    console.log(`[check-orphan-test-imports] OK — ${res.files} 个测试文件 / ${res.imports} 条相对 import，无孤儿`);
  } else {
    console.error(`[check-orphan-test-imports] 发现 ${res.findings.length} 处孤儿 import（测试 import 的名字不在被引模块的导出里）：`);
    for (const f of res.findings) console.error(`  ${formatFinding(f)}`);
    console.error("修法：把被引实现（缺失导出）一起落地，或移除测试里对它的 import——rescue 必须原子，不许只捞测试。");
  }
  return res.findings.length === 0 ? 0 : 1;
}

if (isEntrypoint(import.meta.url)) {
  process.exit(main());
}
