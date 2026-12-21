#!/usr/bin/env node
// ── facet 家族 design-token 机检 ───────────────────────────────────────────────
//
//   node scripts/check-design-tokens.mjs [--root <repoRoot>]
//
// 判据真源：openspec/changes/component-library-base-ui/specs/design-tokens/spec.md。
// 退出码 0 = 通过，1 = 违规（逐条点名文件:行或 token 名）。
//
// 不变量（任一条红即非零退出）：
//   1. 单一源自洽：packages/facet-tokens/tokens.css 与 tokens.json 声明的 token 名集相等，
//      同名值逐字相等（manifest 漂移 = 两份真源，机检与 preset 生成器各读一份就会互相打架）；
//   2. 颜色成对：每个颜色 token 必须 light 与 dark 两个值都在（少一个就是「只在一个主题里成立」）；
//   3. color-scheme：tokens.css 必须声明 `color-scheme: light dark`——light-dark() 靠它选态；
//   4. 悬空别名：任何 var(--x) 必须指向真实声明的 token（含 tokens.css 的别名层与 tokens.json）；
//   5. 对比度：PAIRS 每一对在 light / dark 都过 WCAG AA（正文 4.5、控件/大字/边界 3.0、
//      分隔线 1.2），点名不达标的对；
//   6. 消费包纪律：facet-components / chat-kit 的 styles.css 不许写死字面色值（hex / rgb() /
//      hsl() / oklch() …），var(--x) 必须命中共享表；并报出 coverage（命中数/引用总数）。
//      var() 的 fallback 字面量按 design.md D1 合法（宿主未引 tokens.css 时不至于裸色）。
//      既存字面色值按 consumer-baseline.json 棘轮（只减不增）：超出 baseline 判红并点名
//      「file:line 超出 baseline n→m」；1.2 卡清完删掉 baseline 文件，之后任何一处都直接红。
//
// 颜色数学（oklch→sRGB、WCAG 相对亮度）与 scripts/test-palette-contrast.mjs、
// packages/facet-components/scripts/build-preset.mjs 同源；D1 计划拆到
// scripts/lib/color-contrast.mjs，本卡白名单不含该路径，先内联第三份并等 lib 落地时收敛。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");

/** 共享源包内相对路径。 */
export const TOKENS_CSS = "packages/facet-tokens/tokens.css";
export const TOKENS_JSON = "packages/facet-tokens/tokens.json";
/** 字面色值棘轮：只减不增（与 scripts/design-lint-baseline.json 同一语义）。 */
export const BASELINE = "packages/facet-tokens/consumer-baseline.json";
/** 消费包样式（1.2 卡负责让它们只剩 var() 引用；1.1 只建门）。 */
export const CONSUMERS = [
  "packages/facet-components/src/styles.css",
  "packages/chat-kit/src/styles.css",
];

/**
 * 组件真实画出来的前景/背景对，与 scripts/test-palette-contrast.mjs::PAIRS 一致。
 * 少一对 = 少一条真会红的口子。
 */
export const PAIRS = [
  ["foreground", "background", 4.5],
  ["foreground", "card", 4.5],
  ["card-foreground", "card", 4.5],
  ["popover-foreground", "popover", 4.5],
  ["muted-foreground", "background", 4.5],
  ["muted-foreground", "card", 4.5],
  ["muted-foreground", "muted", 4.5],
  ["foreground", "muted", 4.5],
  ["secondary-foreground", "secondary", 4.5],
  ["accent-foreground", "accent", 4.5],
  ["primary", "background", 4.5],
  ["primary", "card", 4.5],
  ["primary-foreground", "primary-deep", 4.5],
  ["destructive", "background", 4.5],
  ["destructive", "card", 4.5],
  ["destructive-foreground", "destructive-deep", 4.5],
  ["success", "card", 3.0],
  ["warning", "card", 3.0],
  ["chat-accent", "background", 4.5],
  ["chat-accent", "card", 4.5],
  ["chat-user-bubble-foreground", "chat-user-bubble", 4.5],
  ["chat-tool-running", "chat-activity-surface", 3.0],
  ["chat-tool-done", "chat-activity-surface", 3.0],
  ["chat-tool-error", "chat-activity-surface", 3.0],
  ["status-running", "card", 3.0],
  ["status-waiting", "card", 3.0],
  ["status-failed", "card", 4.5],
  ["status-paused", "card", 4.5],
  ["border", "background", 1.2],
  ["border", "card", 1.2],
  ["ring", "background", 3.0],
];

// ── 颜色数学 ────────────────────────────────────────────────────────────────

/** oklch() → 线性 sRGB（CSS Color 4；越界按浏览器显示那样夹紧）。 */
export function oklchToLinearSrgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)));
}

/** 任意受支持色值 → 线性 sRGB；不认识的写法返回 null（门要能点名它）。 */
export function parseColor(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  const m = v.match(/^oklch\(\s*([^)]*)\)$/);
  if (m) {
    const nums = m[1].split("/")[0].trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
    return oklchToLinearSrgb(nums[0], nums[1], nums[2]);
  }
  if (v.startsWith("#")) {
    const h = v.slice(1);
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return [0, 2, 4]
      .map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  }
  return null;
}

/** WCAG 相对亮度 / 对比度。 */
export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
export function contrast(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

// ── 解析 ────────────────────────────────────────────────────────────────────

/** 注释剥成空格、保留换行（行号不变）。 */
export const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (s) => s.replace(/[^\n]/g, " "));

/** 声明值归一：折行与多空格压成单空格。 */
export const normalizeValue = (v) => String(v).replace(/\s+/g, " ").trim();

const DECL_RE = /--([\w-]+)\s*:\s*([^;{}]+);/g;
const LIGHT_DARK_RE = /^light-dark\(\s*(.+?)\s*,\s*(.+?)\s*\)$/s;

/**
 * 读 tokens.css：每个 `--name: value;`
 *   colors: light-dark() 对（或单值颜色 → unpaired 由上层判）
 *   others: 别名 / 标量（var()、color-mix()、长度、字体栈…）
 */
export function parseTokensCss(css) {
  const body = stripComments(css);
  const colors = new Map();
  const others = new Map();
  for (const [, name, raw] of body.matchAll(DECL_RE)) {
    const value = normalizeValue(raw);
    const pair = value.match(LIGHT_DARK_RE);
    if (pair) {
      colors.set(name, { light: normalizeValue(pair[1]), dark: normalizeValue(pair[2]) });
    } else if (/^(?:oklch|oklab|rgba?|hsla?|hwb|lab|lch|color|light-dark)\(|^#/.test(value)) {
      colors.set(name, { light: value }); // 单值颜色 / 单参 light-dark()：未成对
    } else {
      others.set(name, value);
    }
  }
  return { colors, others, colorScheme: /color-scheme\s*:\s*light dark/.test(body) };
}

/** 读 tokens.json：colors（light/dark 或缺一）+ tokens（别名/标量）。 */
export function parseTokensJson(json) {
  const colors = new Map();
  for (const [name, v] of Object.entries(json.colors ?? {})) {
    const entry = {};
    if (typeof v === "string") entry.light = v;
    else {
      if (typeof v?.light === "string") entry.light = normalizeValue(v.light);
      if (typeof v?.dark === "string") entry.dark = normalizeValue(v.dark);
    }
    colors.set(name, entry);
  }
  const others = new Map();
  for (const [name, v] of Object.entries(json.tokens ?? {})) {
    if (typeof v === "string") others.set(name, normalizeValue(v));
  }
  return { colors, others, colorScheme: json.colorScheme === "light dark" };
}

const ALIAS_RE = /^var\(\s*--([\w-]+)\s*\)$/;

/**
 * 把一个 token 名解析成该主题下的色值。colors 优先，其次 tokens 别名链。
 * 返回 { value } / { dangling } / { missing }。
 */
export function resolveToken({ colors, others }, name, theme, depth = 0) {
  const c = colors.get(name);
  if (c) return c[theme] ? { value: c[theme] } : { missing: `--${name} 缺 ${theme} 值` };
  const raw = others.get(name);
  if (raw === undefined) return { missing: `--${name}` };
  const m = raw.match(ALIAS_RE);
  if (!m) return { value: raw };
  if (depth > 4) return { dangling: `--${m[1]}`, cycle: true };
  return resolveToken({ colors, others }, m[1], theme, depth + 1);
}

/** 文本里所有 var(--x) 引用 → [{name, index}]。 */
export function collectVarRefs(text) {
  return [...text.matchAll(/var\(\s*--([\w-]+)/g)].map((m) => ({ name: m[1], index: m.index }));
}

/** index → 1-based 行号。 */
export const lineAt = (text, index) => text.slice(0, index).split("\n").length;

/** 剥掉（可能跨行的）var(...) 括号内容，保留换行与其它字符位置。 */
export function stripVarContents(text) {
  let out = text;
  for (;;) {
    const start = out.indexOf("var(");
    if (start < 0) return out;
    let depth = 0;
    let end = start + 3;
    for (; end < out.length; end++) {
      if (out[end] === "(") depth++;
      else if (out[end] === ")" && --depth === 0) break;
    }
    const cut = out.slice(start, end + 1).replace(/[^\n]/g, " ");
    out = out.slice(0, start) + cut + out.slice(end + 1);
  }
}

const LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\(/g;

// ── 主检查 ──────────────────────────────────────────────────────────────────

/**
 * 跑全部判据。返回 { issues, stats }；issues 为空即绿。
 * 每个 issue: { kind, where, detail }，where 形如 "packages/…/styles.css:20"。
 */
export function check({ root = DEFAULT_ROOT } = {}) {
  const issues = [];
  const push = (kind, where, detail) => issues.push({ kind, where, detail });
  const read = (rel) => {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) {
      push("missing-file", rel, "文件不存在（机检的判据面缺一块，不能算绿）");
      return null;
    }
    return fs.readFileSync(p, "utf8");
  };

  const cssText = read(TOKENS_CSS);
  const jsonText = read(TOKENS_JSON);
  if (cssText === null || jsonText === null) return { issues, stats: null };

  const css = parseTokensCss(cssText);
  const json = parseTokensJson(JSON.parse(jsonText));

  // 1. 名集相等（颜色与标量/别名各自比）。
  const diff = (a, b) => [...a].filter((x) => !b.has(x)).sort();
  const missingInJson = diff(css.colors.keys(), json.colors);
  const missingInCss = diff(json.colors.keys(), css.colors);
  for (const n of missingInJson) push("token-set-mismatch", TOKENS_JSON, `--${n} 在 tokens.css 有、tokens.json 缺`);
  for (const n of missingInCss) push("token-set-mismatch", TOKENS_CSS, `--${n} 在 tokens.json 有、tokens.css 缺`);
  const otherMissingInJson = diff(css.others.keys(), json.others);
  const otherMissingInCss = diff(json.others.keys(), css.others);
  for (const n of otherMissingInJson) push("token-set-mismatch", TOKENS_JSON, `--${n} 在 tokens.css 有、tokens.json 缺`);
  for (const n of otherMissingInCss) push("token-set-mismatch", TOKENS_CSS, `--${n} 在 tokens.json 有、tokens.css 缺`);

  // 2. 颜色成对 + 两份真源同名同值。
  for (const [name, pair] of css.colors) {
    if (!pair.light || !pair.dark) push("unpaired-color", TOKENS_CSS, `--${name} 不是 light-dark() 成对声明`);
  }
  for (const [name, pair] of json.colors) {
    if (!pair.light || !pair.dark) push("unpaired-color", TOKENS_JSON, `--${name} 缺 ${pair.light ? "dark" : "light"} 值`);
  }
  for (const [name, pair] of css.colors) {
    const j = json.colors.get(name);
    if (!j || !pair.light || !pair.dark || !j.light || !j.dark) continue;
    for (const theme of ["light", "dark"]) {
      if (normalizeValue(pair[theme]) !== normalizeValue(j[theme])) {
        push("manifest-drift", TOKENS_JSON, `--${name} ${theme}: "${j[theme]}" ≠ tokens.css "${pair[theme]}"`);
      }
    }
  }
  for (const [name, value] of css.others) {
    const j = json.others.get(name);
    if (j !== undefined && normalizeValue(value) !== j) {
      push("manifest-drift", TOKENS_JSON, `--${name}: "${j}" ≠ tokens.css "${value}"`);
    }
  }

  // 3. color-scheme（light-dark() 的选态开关）。
  if (!css.colorScheme) push("missing-color-scheme", TOKENS_CSS, "缺 `color-scheme: light dark`（light-dark() 不会切态）");
  if (!json.colorScheme) push("missing-color-scheme", TOKENS_JSON, `colorScheme 必须是 "light dark"`);

  // 4. 悬空别名：两份真源里任何 var(--x) 都要指向真实声明过的名字。
  const declared = new Set([...css.colors.keys(), ...css.others.keys()]);
  for (const [where, text] of [
    [TOKENS_CSS, stripComments(cssText)],
    [TOKENS_JSON, jsonText],
  ]) {
    for (const ref of collectVarRefs(text)) {
      if (!declared.has(ref.name)) {
        push("dangling-alias", where, `var(--${ref.name}) 指向不存在的 token`);
      }
    }
  }

  // 5. 对比度：每对在 light / dark 各判一次。
  let contrasts = 0;
  let argmin = null;
  for (const [fg, bg, min] of PAIRS) {
    for (const theme of ["light", "dark"]) {
      const a = resolveToken(css, fg, theme);
      const b = resolveToken(css, bg, theme);
      if (a.missing || b.missing || a.dangling || b.dangling) {
        const why = [a, b]
          .map((r) => r.missing ?? (r.dangling ? `var(${r.dangling})` : null))
          .filter(Boolean)
          .join(" / ");
        push("contrast-missing-token", TOKENS_CSS, `${theme}: ${why} 取不到值`);
        continue;
      }
      const fa = parseColor(a.value);
      const fb = parseColor(b.value);
      if (!fa || !fb) {
        push("contrast-unparsed", TOKENS_CSS, `${theme}: --${fg} / --${bg} 的写法解析不出色值（${a.value} / ${b.value}）`);
        continue;
      }
      contrasts++;
      const ratio = contrast(fa, fb);
      if (!argmin || ratio / min < argmin.ratio / argmin.min) argmin = { theme, fg, bg, ratio, min };
      if (ratio < min) {
        push("contrast-below-aa", TOKENS_CSS, `${theme}: --${fg} on --${bg} = ${ratio.toFixed(2)}:1（需 ${min}:1）`);
      }
    }
  }

  // 6. 消费包：字面色值 / 未登记 var / coverage。
  let baseline = { files: {} };
  const baselineText = fs.existsSync(path.join(root, BASELINE))
    ? fs.readFileSync(path.join(root, BASELINE), "utf8")
    : null;
  if (baselineText !== null) {
    try {
      baseline = JSON.parse(baselineText);
    } catch (e) {
      push("bad-baseline", BASELINE, `解析失败：${e.message}`);
    }
  }
  const coverage = [];
  for (const rel of CONSUMERS) {
    const text = read(rel);
    if (text === null) continue;
    const body = stripComments(text);
    // 「已登记」= 共享表 ∪ 本文件自己声明的名字（别名层就该就地声明再映射到语义 token）。
    const local = new Set([...body.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
    const known = new Set([...declared, ...local]);
    const bare = stripVarContents(body);
    const literals = [...bare.matchAll(LITERAL_RE)];
    const allowed = baseline.files?.[rel] ?? 0;
    if (literals.length > allowed) {
      for (const m of literals) {
        push(
          "literal-color",
          `${rel}:${lineAt(bare, m.index)}`,
          `${m[0]}（本文件共 ${literals.length} 处，baseline 允许 ${allowed}）`,
        );
      }
    }
    let total = 0;
    let registered = 0;
    for (const ref of collectVarRefs(body)) {
      total++;
      if (known.has(ref.name)) registered++;
      else push("unregistered-token", `${rel}:${lineAt(body, ref.index)}`, `var(--${ref.name}) 既不在共享 token 表也未在本文件声明`);
    }
    coverage.push({ rel, registered, total, literals: literals.length, baseline: allowed });
  }

  const scalars = [...css.others.values()].filter((v) => !/var\(/.test(v)).length;
  const aliases = [...css.others.values()].filter((v) => /var\(/.test(v)).length;
  const stats = {
    colors: [...css.colors.values()].filter((p) => p.light && p.dark).length,
    scalars,
    aliases,
    contrasts,
    argmin,
    coverage,
  };
  return { issues, stats };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function main(argv) {
  const rootIdx = argv.indexOf("--root");
  const root = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : DEFAULT_ROOT;
  const { issues, stats } = check({ root });

  if (stats) {
    const cov = stats.coverage
      .map((c) => `${c.total ? Math.round((c.registered / c.total) * 100) : 100}%（${c.registered}/${c.total}）`)
      .join("、");
    const literals = stats.coverage.filter((c) => c.literals > 0);
    const literalNote = literals.length
      ? `；另有 ${literals.reduce((n, c) => n + c.literals, 0)} 处既存字面色值在 baseline 棘轮内（1.2 卡零清）`
      : "";
    const low = stats.argmin
      ? `最低 ${stats.argmin.theme}: ${stats.argmin.fg} on ${stats.argmin.bg} = ${stats.argmin.ratio.toFixed(2)}:1 / 门槛 ${stats.argmin.min.toFixed(1)}:1`
      : "无可算配对";
    console.log(
      `共享源 ${stats.colors} 色对/${stats.scalars} 标量/${stats.aliases} 别名自洽；` +
        `两包 coverage ${cov}${literalNote}；对比度 ${stats.contrasts}/${PAIRS.length * 2} 对过 AA（${low}）`,
    );
  }
  if (issues.length) {
    for (const i of issues) console.error(`${i.kind} ${i.where}: ${i.detail}`);
    console.error(`\ndesign-tokens 红：${issues.length} 条违规`);
    return 1;
  }
  console.log("design-tokens 绿：共享源自洽、两包 var 引用全部可解析、对比度全过 AA");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
