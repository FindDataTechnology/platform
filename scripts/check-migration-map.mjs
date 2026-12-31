#!/usr/bin/env node
// ── 旧原语迁移映射闸（component-library-base-ui 6.1）────────────────────────
//
//   node scripts/check-migration-map.mjs              # 判据：web/src/components/ui 下全部原语都有映射
//   node scripts/check-migration-map.mjs --self-test  # 闸本身的负例（node --test）
//   node scripts/check-migration-map.mjs --doc <path> # 换一份文档（负例/预览用）
//
// 真源三处，闸把它们对到一起：
//   ① 文档 `docs/component-library-migration.md` 的映射表（每行一个旧原语）；
//   ② 磁盘 `web/src/components/ui/*.tsx`（真实存在哪些原语）；
//   ③ 包源码 `packages/facet-components/src` 与 `package.json#exports`
//      （目的地子路径与导出符号是否真的存在）。
//
// 判据分组，任何一组红都非零退出并逐条点名 + 给文档行号：
//   A 覆盖：磁盘文件没映射行 / 同一文件两行 / 映射行指向不存在的文件。
//   B 符号：行里写的旧导出符号在真实旧文件里不存在。
//   C 处置：处置不在 replace|partial|keep；keep 却写目的地；replace/partial 目的地为空。
//   D 目的地：符号不在公共导出面；符号存在但不属于所写子路径。
//   E 自相矛盾：keep 的符号名与新库导出撞车（库里其实有）；备注空；partial 备注太短。
//   F 汇总：`<!-- migration-map: total=… -->` 标记与实际行数/处置计数漂移；标记缺某个
//     处置计数（如只写 total/replace/keep，漏了 partial）同样算红——漏掉的键，该处置
//     的漂移就再没人看得见。
//
// 退出码：0 全绿 / 1 有违规 / 2 判不出（文档、旧原语目录、包源码读不到）。
//
// 负例为什么在这里：本卡改动白名单只有 `scripts/check-migration-map.mjs` 与
// `docs/component-library-migration.md`（`scripts/test-*.mjs` 不在白名单，新建也
// 进不了车道）。因此负例内嵌为本文件的 `--self-test`，由 node:test 驱动，且全部
// 基于**真实文档 + 真实源码**做变异，不写出任何测试文件。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const DEFAULT_DOC = path.join(REPO_ROOT, "docs", "component-library-migration.md");
export const DEFAULT_UI_DIR = path.join(REPO_ROOT, "web", "src", "components", "ui");
export const DEFAULT_PKG = path.join(REPO_ROOT, "packages", "facet-components");

const MODES = new Set(["replace", "partial", "keep"]);
/** 备注太短 = 说不清保留/替换的是什么；partial 要求写清「保留哪一块」，门槛更高。 */
const MIN_NOTE = { replace: 12, partial: 20, keep: 12 };
const EMPTY_DEST = new Set(["—", "-", "", "keep", "keep-local"]);
const MARKER_RE = /<!--\s*migration-map:([^>]*?)-->/;

/** 一条违规：{ code, subject, message, line }。`subject` 是出问题的文件或符号。 */
function violation(code, subject, message, line) {
  return { code, subject, message, line };
}

const strip = (s) => (s ?? "").trim().replace(/^`|`$/g, "").trim();

/** 从一份 TS/TSX 源码里取导出名集合（声明式 + `export {…}` 列表，含 `as` 与 type 导出）。 */
export function extractExports(code) {
  const names = new Set();
  const decl =
    /export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+([A-Za-z0-9_$]+)/g;
  for (const m of code.matchAll(decl)) names.add(m[1]);
  const lists = /export\s+(?:type\s+)?\{([\s\S]*?)\}/g;
  for (const m of code.matchAll(lists)) {
    for (const raw of m[1].split(",")) {
      const item = raw.trim().replace(/^type\s+/, "");
      if (!item) continue;
      const name = item.split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z0-9_$]+$/.test(name)) names.add(name);
    }
  }
  return names;
}

/**
 * 旧原语文件可能只是 `export * from "@ds/atoms/x"` 的转发层（DS atoms 落地后
 * 实现迁到 web/src/ds）：解到真实现文件再取导出名，否则每个符号都会误报
 * export-not-found。支持 `@ds/*` 别名与相对路径，循环引用用 seen 截断。
 */
export function collectExports(file, webRoot, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs) || !fs.existsSync(abs)) return new Set();
  seen.add(abs);
  const code = fs.readFileSync(abs, "utf8");
  const names = extractExports(code);
  for (const m of code.matchAll(/export\s+(?:\*|\{[\s\S]*?\})\s+from\s+["']([^"']+)["']/g)) {
    const spec = m[1];
    let base = null;
    if (spec.startsWith(".")) base = path.resolve(path.dirname(abs), spec);
    else if (spec.startsWith("@ds/")) base = path.join(webRoot, "src", "ds", spec.slice(4));
    if (!base) continue;
    const target = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (!target) continue;
    const forwarded = collectExports(target, webRoot, seen);
    if (/export\s+\*/.test(m[0])) {
      for (const name of forwarded) names.add(name);
    } else {
      for (const raw of m[1].matchAll(/\{([\s\S]*?)\}/g)) {
        for (const item of raw[1].split(",")) {
          const local = item.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
          const exported = item.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop().trim();
          if (forwarded.has(local) && /^[A-Za-z0-9_$]+$/.test(exported)) names.add(exported);
        }
      }
    }
  }
  return names;
}

/**
 * 解析映射表：只认第一列是 `<kebab>.tsx` 的行（表头与分隔行天然不匹配）。
 * 一个单元格里出现多余 `|` 会让列数 >7 —— 那行算 `row-malformed`，不静默丢。
 */
export function parseDocRows(docText) {
  const rows = [];
  const issues = [];
  docText.split("\n").forEach((line, i) => {
    if (!line.trimStart().startsWith("|")) return;
    const cells = line.split("|");
    const file = strip(cells[1]);
    if (!/^[a-z0-9][a-z0-9-]*\.tsx$/.test(file)) return;
    if (cells.length !== 7) {
      issues.push(
        violation(
          "row-malformed",
          file,
          `映射行有 ${cells.length - 1} 个单元格（要求 5 列，备注里不能出现未转义的 |）`,
          i + 1
        )
      );
      return;
    }
    rows.push({
      file,
      symbols: strip(cells[2])
        .split(/[,，]/)
        .map((s) => strip(s))
        .filter(Boolean),
      mode: strip(cells[3]),
      dest: strip(cells[4]),
      note: strip(cells[5]),
      line: i + 1,
    });
  });
  return { rows, issues };
}

/** `ui-states:EmptyState, ErrorState` → [{ subpath, symbol }, …]；`—` → 空目的地。 */
export function parseDestination(cell) {
  if (EMPTY_DEST.has(cell.trim())) return { items: [], empty: true };
  const items = [];
  let subpath = null;
  for (const token of cell.split(/[,，]/).map((t) => t.trim())) {
    if (!token) continue;
    if (token.includes(":")) {
      const cut = token.indexOf(":");
      subpath = token.slice(0, cut).trim();
      const symbol = token.slice(cut + 1).trim();
      if (!subpath || !symbol) return { error: `bad-token:${token}` };
      items.push({ subpath, symbol });
      continue;
    }
    if (!subpath) return { error: `missing-subpath:${token}` };
    items.push({ subpath, symbol: token });
  }
  return { items, empty: items.length === 0 };
}

/** 读表格上方的计数标记：`<!-- migration-map: total=19 replace=3 partial=1 keep=15 -->`。 */
export function parseMarker(docText) {
  const m = docText.match(MARKER_RE);
  if (!m) return null;
  const marker = {};
  for (const pair of m[1].split(/\s+/).filter(Boolean)) {
    const [key, value] = pair.split("=");
    if (!key) continue;
    marker[key] = Number(value);
  }
  return marker;
}

/**
 * 建公共导出面：`package.json#exports` 里每个具名子路径 → 源码模块 → 导出集合。
 * 返回 { symbols: Map<symbol, Set<subpath>>, subpaths: string[] }；源码读不到返回 null。
 */
export function buildPublicExports(pkgRoot) {
  const pkgPath = path.join(pkgRoot, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch {
    return null;
  }
  const keys = Object.keys(pkg.exports ?? {}).filter(
    (key) => key.startsWith("./") && !key.includes("*") && key !== "./package.json"
  );
  const rootModule = resolveModule(pkgRoot, ".");
  if (!rootModule) return null;
  const symbols = new Map();
  const subpaths = [];
  const add = (names, subpath) => {
    for (const name of names) {
      if (!symbols.has(name)) symbols.set(name, new Set());
      symbols.get(name).add(subpath);
    }
  };
  add(extractExports(fs.readFileSync(rootModule, "utf8")), ".");
  for (const key of keys) {
    const subpath = key.slice(2);
    if (subpath === "styles.css") continue;
    const module = resolveModule(pkgRoot, subpath);
    if (!module) continue;
    subpaths.push(subpath);
    add(extractExports(fs.readFileSync(module, "utf8")), subpath);
  }
  return { symbols, subpaths };
}

/** `.` → src/index.ts、`ui-states` → src/ui-states/index.tsx、`adapters/x` → src/adapters/x.ts。 */
function resolveModule(pkgRoot, subpath) {
  const srcRoot = path.join(pkgRoot, "src");
  const base = subpath === "." ? srcRoot : path.join(srcRoot, ...subpath.split("/"));
  const candidates =
    subpath === "."
      ? [path.join(base, "index.ts"), path.join(base, "index.tsx")]
      : [
          path.join(base, "index.ts"),
          path.join(base, "index.tsx"),
          `${base}.ts`,
          `${base}.tsx`,
        ];
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

/**
 * 纯校验：不读全局状态，一切经 model 注入，便于负例构造。
 *
 * model = {
 *   docText,                        // 映射表原文
 *   uiFiles,                        // 磁盘上的旧原语文件名（已过滤为 *.tsx）
 *   primitiveExports: Map<string, Set<string>>,   // 每个旧文件名 → 它的真实导出
 *   publicExports: { symbols: Map<symbol, Set<subpath>>, subpaths: string[] },
 * }
 */
export function checkMap(model) {
  const violations = [];
  const { rows, issues } = parseDocRows(model.docText);
  violations.push(...issues);

  const onDisk = new Set(model.uiFiles);
  const byFile = new Map();
  for (const row of rows) {
    if (!byFile.has(row.file)) byFile.set(row.file, []);
    byFile.get(row.file).push(row);
  }

  for (const file of model.uiFiles) {
    if (!byFile.has(file)) {
      violations.push(
        violation(
          "missing-entry",
          file,
          "磁盘上有这个旧原语，映射表没有它的行（新增原语必须同一次改动补映射）"
        )
      );
    }
  }

  const publicSymbols = model.publicExports.symbols;

  for (const row of rows) {

    if (!onDisk.has(row.file)) {
      violations.push(
        violation("orphan-entry", row.file, `映射行指向的旧原语不在磁盘上`, row.line)
      );
      continue;
    }
    if (byFile.get(row.file).length > 1) {
      violations.push(
        violation(
          "duplicate-entry",
          row.file,
          `同一旧原语有 ${byFile.get(row.file).length} 行映射`,
          row.line
        )
      );
    }
    if (!MODES.has(row.mode)) {
      violations.push(
        violation(
          "mode-invalid",
          row.file,
          `处置「${row.mode}」不在 replace|partial|keep`,
          row.line
        )
      );
      continue;
    }
    if (row.symbols.length === 0) {
      violations.push(
        violation("symbols-empty", row.file, `导出符号列是空的`, row.line)
      );
    }
    const realExports = model.primitiveExports.get(row.file) ?? new Set();
    for (const symbol of row.symbols) {
      if (!realExports.has(symbol)) {
        violations.push(
          violation(
            "export-not-found",
            symbol,
            `${row.file} 没有导出 ${symbol}（真实导出：${[...realExports].slice(0, 6).join(", ") || "—"}）`,
            row.line
          )
        );
      }
    }

    if (!row.note || row.note.length < MIN_NOTE[row.mode]) {
      violations.push(
        violation(
          row.mode === "partial" ? "partial-note-thin" : "note-empty",
          row.file,
          `备注${row.mode === "partial" ? "太短，说不清新库接哪块、保留哪块" : "为空或过短"}`,
          row.line
        )
      );
    }

    const dest = parseDestination(row.dest);
    if (row.mode === "keep") {
      if (!dest.empty) {
        violations.push(
          violation(
            "keep-has-destination",
            row.file,
            `处置是 keep 却写了目的地「${row.dest}」（keep 行写 —）`,
            row.line
          )
        );
      }
      for (const symbol of row.symbols) {
        if (publicSymbols.has(symbol)) {
          const where2 = [...publicSymbols.get(symbol)].filter((s) => s !== ".").join(", ");
          violations.push(
            violation(
              "keep-but-exported",
              symbol,
              `标成 keep（新库没有），但 facet-components 已经导出 ${symbol}（子路径 ${where2 || "."}），映射该改 replace/partial`,
              row.line
            )
          );
        }
      }
      continue;
    }

    if (dest.error) {
      violations.push(
        violation("destination-malformed", row.file, `${dest.error}`, row.line)
      );
      continue;
    }
    if (dest.empty) {
      violations.push(
        violation(
          "destination-empty",
          row.file,
          `处置是 ${row.mode}，目的地却是空的（要写 <子路径>:<导出符号>）`,
          row.line
        )
      );
      continue;
    }
    for (const item of dest.items) {
      if (!publicSymbols.has(item.symbol)) {
        violations.push(
          violation(
            "unknown-destination",
            item.symbol,
            `facet-components 没有导出 ${item.symbol}`,
            row.line
          )
        );
        continue;
      }
      if (!publicSymbols.get(item.symbol).has(item.subpath)) {
        const real = [...publicSymbols.get(item.symbol)].join(", ");
        violations.push(
          violation(
            "destination-subpath-mismatch",
            `${item.subpath}:${item.symbol}`,
            `符号 ${item.symbol} 真实属于 ${real}，不是 ${item.subpath}`,
            row.line
          )
        );
      }
    }
  }

  const marker = parseMarker(model.docText);
  if (marker) {
    const counts = { total: rows.length };
    for (const mode of MODES) counts[mode] = rows.filter((r) => r.mode === mode).length;
    for (const key of Object.keys(marker)) {
      if (counts[key] === undefined) {
        violations.push(
          violation("marker-drift", key, `标记里有未知键 ${key}=${marker[key]}（只认 total/处置计数）`)
        );
        continue;
      }
      if (marker[key] !== counts[key]) {
        violations.push(
          violation(
            "marker-drift",
            key,
            `标记写 ${key}=${marker[key]}，实际是 ${counts[key]}（改表就同步改 <!-- migration-map: … -->）`
          )
        );
      }
    }
    // 缺键不报会静默：漏掉某个处置计数，那条处置怎么漂都没人看得见。
    for (const key of Object.keys(counts)) {
      if (marker[key] === undefined) {
        violations.push(
          violation(
            "marker-missing-key",
            key,
            `计数标记没有 ${key}=…（total 与三种处置计数都要写，实际是 ${counts[key]}）`
          )
        );
      }
    }
  } else {
    violations.push(
      violation(
        "marker-missing",
        "docs/component-library-migration.md",
        "缺 <!-- migration-map: total=… --> 计数标记（表一改就没人发现汇总漂移）"
      )
    );
  }

  return violations;
}

/** 把 model 一次性读齐：真实文档 + 真实旧原语目录 + 真实包源码。读不到返回 { error }。 */
export function loadModel({
  doc = DEFAULT_DOC,
  uiDir = DEFAULT_UI_DIR,
  pkg = DEFAULT_PKG,
} = {}) {
  if (!fs.existsSync(doc)) return { error: `文档不存在：${doc}` };
  if (!fs.existsSync(uiDir)) return { error: `旧原语目录不存在：${uiDir}` };
  const publicExports = buildPublicExports(pkg);
  if (!publicExports) return { error: `包源码读不到（${path.join(pkg, "src")} 或 package.json）` };

  const uiFiles = fs
    .readdirSync(uiDir)
    .filter((name) => name.endsWith(".tsx") && !name.endsWith(".d.ts"))
    .sort();
  if (uiFiles.length === 0) return { error: `旧原语目录里没有 *.tsx：${uiDir}` };

  const webRoot = path.resolve(uiDir, "../../..");
  const primitiveExports = new Map();
  for (const file of uiFiles) {
    primitiveExports.set(file, collectExports(path.join(uiDir, file), webRoot));
  }

  return {
    model: { docText: fs.readFileSync(doc, "utf8"), uiFiles, primitiveExports, publicExports },
    paths: { doc, uiDir, pkg },
  };
}

const render = (v) =>
  `  ✗ [${v.code}] ${v.subject} — ${v.message}${v.line ? `（文档第 ${v.line} 行）` : ""}`;

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const [key, inline] = arg.slice(2).split("=");
      const value = inline ?? argv[i + 1];
      if (inline === undefined) i += 1;
      flags[key] = value;
    }
  }
  return flags;
}

async function run() {
  const flags = parseFlags(process.argv.slice(2));
  const loaded = loadModel({ doc: flags.doc, uiDir: flags["ui-dir"], pkg: flags.pkg });
  if (loaded.error) {
    console.error(`judge-unavailable: ${loaded.error}`);
    process.exit(2);
  }

  const violations = checkMap(loaded.model);
  if (flags.json) {
    console.log(JSON.stringify({ violations, paths: loaded.paths }, null, 2));
    process.exit(violations.length ? 1 : 0);
  }
  if (violations.length) {
    for (const v of violations) console.error(render(v));
    console.error(
      `\nmigration-map 红：${violations.length} 条违规（旧原语 ${loaded.model.uiFiles.length} 个，映射行 ${parseDocRows(loaded.model.docText).rows.length} 行）`
    );
    process.exit(1);
  }

  const { rows } = parseDocRows(loaded.model.docText);
  const counts = [...MODES].map((mode) => `${mode} ${rows.filter((r) => r.mode === mode).length}`);
  const dests = [
    ...new Set(
      rows
        .filter((r) => r.mode !== "keep")
        .flatMap((r) => parseDestination(r.dest).items ?? [])
        .map((item) => `${item.subpath}:${item.symbol}`)
    ),
  ];
  console.log(
    `migration-map 绿：${rows.length}/${loaded.model.uiFiles.length} 个旧原语有映射（${counts.join(" / ")}）；` +
      `目的地 ${dests.length} 个符号全部在 facet-components 公共面上（${dests.join(", ")}）`
  );
}

/**
 * 负例自测：全部基于真实文档 + 真实源码做变异（不是手搓形状），每条断言「闸会红且点名」。
 * 先跑一次真实模型绿，证明闸不是恒红、也不是空转。
 */
function selfTest() {
  const loaded = loadModel();
  assert.equal(loaded.error, undefined, `真实模型加载失败：${loaded.error}`);
  const real = loaded.model;

  const clone = (overrides = {}) => ({ ...real, ...overrides });
  const withDoc = (docText) => clone({ docText });
  const lineOf = (file) => real.docText.split("\n").find((l) => l.startsWith(`| ${file} |`));

  /** 改某一行：fn 收到 7 段 split(`|`) 结果，返回同形状数组。 */
  const rewriteRow = (file, fn) =>
    real.docText
      .split("\n")
      .map((line) => {
        if (!line.startsWith(`| ${file} |`)) return line;
        return fn(line.split("|")).join("|");
      })
      .join("\n");

  const codes = (model) => checkMap(model).map((v) => `${v.code}:${v.subject}`);

  test("正向：真实文档 + 真实源码 → 0 违规，全部有映射", () => {
    assert.equal(lineOf("button.tsx") === undefined, false, "真实文档里应有 button.tsx 行");
    const violations = checkMap(real);
    assert.deepEqual(violations, []);
    const { rows } = parseDocRows(real.docText);
    assert.equal(rows.length, real.uiFiles.length);
    assert.ok(rows.length >= 19);
  });

  test("负例：删掉 confirm-dialog 的映射行 → missing-entry 点名该文件", () => {
    const doc = real.docText
      .split("\n")
      .filter((line) => !line.startsWith("| confirm-dialog.tsx |"))
      .join("\n");
    assert.match(codes(withDoc(doc)).join("\n"), /missing-entry:confirm-dialog\.tsx/);
  });

  test("负例：把 ConfirmDialog 标成 keep（库里其实有）→ keep-but-exported", () => {
    const doc = rewriteRow("confirm-dialog.tsx", (cells) => {
      cells[3] = " keep ";
      cells[4] = " — ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /keep-but-exported:ConfirmDialog/);
  });

  test("负例：目的地写成不存在的符号 → unknown-destination", () => {
    const doc = rewriteRow("confirm-dialog.tsx", (cells) => {
      cells[4] = " ui-states:NotAThing ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /unknown-destination:NotAThing/);
  });

  test("负例：符号存在但子路径写错 → destination-subpath-mismatch", () => {
    const doc = rewriteRow("confirm-dialog.tsx", (cells) => {
      cells[4] = " form-dialog:ConfirmDialog ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /destination-subpath-mismatch:form-dialog:ConfirmDialog/);
  });

  test("负例：旧文件导出符号改名后没同步 → export-not-found", () => {
    const doc = rewriteRow("button.tsx", (cells) => {
      cells[2] = " Buttonz ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /export-not-found:Buttonz/);
  });

  test("负例：同一旧原语两行映射 → duplicate-entry", () => {
    const dup = `${real.docText}\n${lineOf("button.tsx")}`;
    assert.match(codes(withDoc(dup)).join("\n"), /duplicate-entry:button\.tsx/);
  });

  test("负例：磁盘多一个没映射的原语（真实目录形状 + 注入 ghost.tsx）→ missing-entry", () => {
    const model = clone({ uiFiles: [...real.uiFiles, "ghost.tsx"] });
    assert.match(codes(model).join("\n"), /missing-entry:ghost\.tsx/);
  });

  test("负例：replace 行目的地被清空 → destination-empty", () => {
    const doc = rewriteRow("confirm-dialog.tsx", (cells) => {
      cells[4] = " — ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /destination-empty:confirm-dialog\.tsx/);
  });

  test("负例：备注被清空 → note-empty", () => {
    const doc = rewriteRow("route-skeleton.tsx", (cells) => {
      cells[5] = " ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /note-empty:route-skeleton\.tsx/);
  });

  test("负例：partial 备注太短 → partial-note-thin", () => {
    const doc = rewriteRow("states-kit.tsx", (cells) => {
      cells[5] = " 部分 ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /partial-note-thin:states-kit\.tsx/);
  });

  test("负例：计数标记漂移（total 写 20）→ marker-drift", () => {
    const doc = real.docText.replace(/(migration-map: total=)\d+/, "$120");
    assert.match(codes(withDoc(doc)).join("\n"), /marker-drift:total/);
  });

  test("负例：计数标记漏掉某个处置计数（partial）→ marker-missing-key，不静默放过", () => {
    const doc = real.docText.replace(/(<!--\s*migration-map:[^>]*?)partial=1\s*/, "$1");
    assert.match(codes(withDoc(doc)).join("\n"), /marker-missing-key:partial/);
  });

  test("负例：备注里出现未转义的 | → row-malformed，不静默丢行", () => {
    const doc = rewriteRow("toast.tsx", (cells) => {
      cells[5] = " showToast | ToastV2Host 都在本地 ";
      return cells;
    });
    assert.match(codes(withDoc(doc)).join("\n"), /row-malformed:toast\.tsx/);
  });
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  // `--self-test`（或 node --test 直接跑本文件）走负例，直接跑才是判据本体。
  if (process.argv.includes("--self-test") || process.env.NODE_TEST_CONTEXT !== undefined) {
    selfTest();
  } else {
    await run();
  }
}
