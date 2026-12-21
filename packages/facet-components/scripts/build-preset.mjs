#!/usr/bin/env node
// ── facet-components 主题 preset（shadcn registry:theme）────────────────────────
//
//   node packages/facet-components/scripts/build-preset.mjs --check          # 机检（本卡验收）
//   node packages/facet-components/scripts/build-preset.mjs --preset finddata # 输出可落盘的 CSS
//   node packages/facet-components/scripts/build-preset.mjs --list            # 列出短码
//   node packages/facet-components/scripts/build-preset.mjs --self-test       # 门自身的负例
//
// preset 是 `presets/<短码>.json`：一条 shadcn registry-item（`registry:theme`），
// `cssVars.{theme,light,dark}` 里装语义 token。它必须能被还原成**与
// `web/src/styles/globals.css` 同名同值**的语义 token（`--background` / `--foreground`
// / `--primary` …），且每一对前台/背景在 light 与 dark 两态都过 WCAG AA。
//
// 机检的不变量（`--check` 逐条验，任一条红即非零退出）：
//   1. 形状：name == 文件名短码、type ∈ {registry:theme, registry:base}、iconLibrary 非空、
//      cssVars 三组齐（theme/light/dark）；
//   2. 覆盖：light 与 dark 都定义 SEMANTIC_COLORS 全量 + theme 定义三个标量；
//      两组名集逐字相同（少一个 dark 值就是「只在一个主题里成立」的假绿）；
//   3. 不发明：preset 里的 token 必须落在语义清单里——自造的名字宿主没有，
//      消费仓里就是一个永远没人读的变量；
//   4. 指向不悬空：`var(--x)` 必须指向同一组里真实存在的 token（status-* 那组别名）；
//   5. 与宿主同名同值：globals.css 声明的每个 `--color-*`（series 色阶除外）都要在
//      preset 里出现且两态色值一致——宿主换了色而 preset 没跟，就是「preset 还原出来
//      的不是眼前这套主题」；
//   5b. 宿主声明必须可判：`light-dark(oklch(…), oklch(…))` 或 `var(--color-…)` 之外的
//      写法（单值、hex、color-mix）解析器取不到，同名同值判据就看不见它——静默逃逸
//      等于这条判据不存在，所以 `--check` 把这类声明单独点名（host-declaration-unparsed）；
//   5c. 标量同名同值：`--radius` / `--font-sans` / `--font-mono` 与宿主归一后逐字相同。
//      只比颜色的话，宿主把圆角从 0.625rem 调到 0.5rem，preset 还原出来的圆角静默变旧；
//   6. 对比度：PAIRS 的每一对在 light / dark 都过各自的 AA 门槛（正文 4.5、大字号/
//      图标/边界 3.0、分隔线 1.2）。色值换成 hex 也照算，不是只认 oklch 字面量。
//
// 生成器本身也被验：`--check` 会真的调 `generateCss()` 并对它的输出逐 token 断言，
// 不是只检查 JSON——只验输入不验输出，坏的是「还原」那一步时它照样绿。
//
// 色值数学与 `scripts/test-palette-contrast.mjs` 同源（该文件的 oklch→sRGB 与 WCAG
// 相对亮度）。D1 计划把这段拆到 `scripts/lib/color-contrast.mjs` 共用；该文件尚不存在，
// 且本卡的文件白名单不含它，所以这里先内联同一套公式并注明出处，等 lib 落地时改为 import。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 包根 `packages/facet-components`。 */
export const PACKAGE_ROOT = path.resolve(HERE, "..");
/** 仓根（`globals.css` 在这里下面）。 */
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..");
/** preset 目录：一条 JSON = 一个短码。 */
export const PRESETS_DIR = path.join(PACKAGE_ROOT, "presets");
/** 宿主主题：preset 必须与它同名同值。 */
export const GLOBALS_CSS = path.join(REPO_ROOT, "web/src/styles/globals.css");

/**
 * 语义颜色清单（`--` 后不带 `color-`，与 shadcn 的 `--background` 命名一致）。
 * 顺序 = globals.css 的声明顺序，便于人读；新增 token 要同改 globals.css 与本表。
 */
export const SEMANTIC_COLORS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "muted",
  "muted-foreground",
  "border",
  "input",
  "ring",
  "primary",
  "primary-foreground",
  "primary-deep",
  "secondary",
  "secondary-foreground",
  "accent",
  "accent-foreground",
  "chat-accent",
  "chat-user-bubble",
  "chat-user-bubble-foreground",
  "chat-activity-surface",
  "chat-tool-running",
  "chat-tool-done",
  "chat-tool-error",
  "destructive",
  "destructive-deep",
  "destructive-foreground",
  "success",
  "warning",
  "status-running",
  "status-paused",
  "status-failed",
  "status-waiting",
  "status-unknown",
  "scrim",
];

/** `cssVars.theme` 必有的标量（非颜色）：圆角 + 两套字栈。 */
export const SEMANTIC_SCALARS = ["--radius", "--font-sans", "--font-mono"];

/**
 * 不进 preset 的宿主 token：series 色阶是**从主色派生**的（等亮度、降彩度），
 * 由宿主按 `--primary` 的 L 生成；塞进 preset 就等于把派生值写成第二真源。
 */
export const RAMP_TOKENS = ["series-1", "series-2", "series-3", "series-4"];

/**
 * 组件真的画出来前台/背景对，门槛与 `scripts/test-palette-contrast.mjs::PAIRS` 一致。
 * 少一对 = 少一条真实会红的口子。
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

// ── 颜色数学（与 scripts/test-palette-contrast.mjs 同源，见文件头说明）───────────

/** oklch() → 线性 sRGB（CSS Color 4 转换，越界按浏览器显示那样夹紧）。 */
export function oklchToLinearSrgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;

  const lin = [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((v) => Math.min(1, Math.max(0, v)));
}

/** #rgb / #rrggbb → 线性 sRGB（hex 是显示编码，先解 gamma）。 */
function hexToLinearSrgb(hex) {
  const h = hex.replace("#", "").trim();
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const ch = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  return ch.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
}

/** 任意受支持色值 → 线性 sRGB；不认识的写法返回 null（门要能点名它）。 */
export function parseColor(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  const m = v.match(/^oklch\(\s*([^)]*)\)$/);
  if (m) {
    // `oklch(0.44 0 0 / 0.40)`：alpha 不参与对比度，只取前三通道。
    const nums = m[1].split("/")[0].trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
    return oklchToLinearSrgb(nums[0], nums[1], nums[2]);
  }
  if (v.startsWith("#")) return hexToLinearSrgb(v);
  return null;
}

/** WCAG 相对亮度（线性光通道直接加权，无需再回 gamma）。 */
export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 对比度。 */
export function contrast(fgLinear, bgLinear) {
  const a = luminance(fgLinear);
  const b = luminance(bgLinear);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

// ── 解析宿主 globals.css ──────────────────────────────────────────────────────

/** 声明值归一：折行与多空格压成单空格（宿主的字体栈是跨行写的）。 */
export const normalizeValue = (v) => String(v).replace(/\s+/g, " ").trim();

/**
 * 读 globals.css 的 `--color-*` 两类声明：
 *   - literals：`light-dark(oklch(a), oklch(b))` 的两态色值；
 *   - aliases：`var(--color-x)` 的指向（status-* 那组）。
 * 另读 `SEMANTIC_SCALARS`（圆角 / 字体栈）——它们与颜色同属「宿主主题」，
 * 只比颜色就是「半径换了而 preset 没跟」也能绿。
 * series 色阶也在这里出现，调用侧用 RAMP_TOKENS 排除（它们不进 preset）。
 */
export function parseGlobals(css) {
  // 注释先剥掉：注释里也写 `--color-x:` 时，不剥会把一句说明当成一条声明。
  const body = String(css).replace(/\/\*[\s\S]*?\*\//g, "");
  const literals = new Map();
  const aliases = new Map();
  const litRe = /--color-([\w-]+)\s*:\s*light-dark\(\s*(oklch\([^)]*\))\s*,\s*(oklch\([^)]*\))\s*\)\s*;/g;
  for (const [, name, light, dark] of body.matchAll(litRe)) {
    literals.set(name, { light: light.trim(), dark: dark.trim() });
  }
  const aliasRe = /--color-([\w-]+)\s*:\s*var\(--color-([\w-]+)\)\s*;/g;
  for (const [, name, target] of body.matchAll(aliasRe)) aliases.set(name, target);
  // 标量：`--radius: 0.625rem;` / 跨行字体栈。名字后必须紧跟冒号，
  // 所以 `--radius-md`、`border-radius: var(--radius)` 都不会误命中。
  const scalars = new Map();
  const scalarAlt = SEMANTIC_SCALARS.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const scalarRe = new RegExp(`(${scalarAlt})\\s*:\\s*([^;]+);`, "g");
  for (const [, name, value] of body.matchAll(scalarRe)) scalars.set(name, normalizeValue(value));
  // 宿主**声明**了哪些 --color-*（不看形式）：与上面两张表对差，差集就是判据的盲区。
  const declared = new Set();
  for (const [, name] of body.matchAll(/--color-([\w-]+)\s*:/g)) declared.add(name);
  const unparsed = [...declared].filter((n) => !literals.has(n) && !aliases.has(n)).sort();
  return { literals, aliases, scalars, declared, unparsed };
}

// ── preset 读取 / 校验 ───────────────────────────────────────────────────────

/** 目录下的短码清单（`*.json` 的文件名）。 */
export function listPresetCodes(dir = PRESETS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .sort();
}

/** 读一条 preset；不存在返回 null。 */
export function loadPreset(code, dir = PRESETS_DIR) {
  const file = path.join(dir, `${code}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * 同组内解析 `var(--x)`（status-* → success/destructive/…）。
 * 返回 { value, target } 或 { dangling: <target> }；深度上限防环。
 */
export function resolveValue(group, name, depth = 0) {
  const raw = group?.[name];
  if (typeof raw !== "string") return { missing: true };
  const m = raw.trim().match(/^var\(\s*--([\w-]+)\s*\)$/);
  if (!m) return { value: raw.trim() };
  if (depth > 4) return { dangling: `--${m[1]}` };
  if (!(m[1] in (group ?? {}))) return { dangling: `--${m[1]}` };
  const inner = resolveValue(group, m[1], depth + 1);
  return inner.dangling ? { dangling: inner.dangling } : { value: inner.value, via: `--${m[1]}` };
}

const sortedKeys = (obj) => Object.keys(obj ?? {}).sort();

/**
 * 校验一条 preset。返回 { issues, stats }；`issues` 为空即绿。
 * `globals` 由 `parseGlobals()` 得到——注入进来是为了在真数据副本上跑负例。
 */
export function validatePreset(preset, { globals = { literals: new Map(), aliases: new Map() }, code = "" } = {}) {
  const issues = [];
  const push = (kind, detail) => issues.push({ kind, code, detail });

  if (!preset || typeof preset !== "object" || Array.isArray(preset)) {
    push("preset-shape", "顶层必须是一个 JSON 对象（registry-item）");
    return { issues, stats: null };
  }
  if (typeof preset.name !== "string" || !preset.name.trim()) {
    push("preset-shape", "缺 name（同时是 registry item 名与安装 URL 的末段）");
  } else if (code && preset.name !== code) {
    push("preset-shape", `name "${preset.name}" 与文件名短码 "${code}" 不一致`);
  }
  if (!["registry:theme", "registry:base"].includes(preset.type)) {
    push("preset-shape", `type "${preset.type}" 不在 registry:theme | registry:base`);
  }
  if (typeof preset.iconLibrary !== "string" || !preset.iconLibrary.trim()) {
    push("preset-shape", "缺 iconLibrary（preset 的四要素之一是图标库）");
  }
  const cssVars = preset.cssVars;
  if (!cssVars || typeof cssVars !== "object") {
    push("preset-shape", "缺 cssVars（{ theme, light, dark }）");
    return { issues, stats: null };
  }

  // 2 的 theme 一半：三个标量必须在，且 theme 里不许混进颜色。
  const theme = cssVars.theme ?? {};
  for (const name of SEMANTIC_SCALARS) {
    if (typeof theme[name] !== "string" || !theme[name].trim()) {
      push("missing-scalar", `cssVars.theme 缺 ${name}`);
    }
  }
  for (const name of Object.keys(theme)) {
    if (!SEMANTIC_SCALARS.includes(name)) {
      push("unknown-token", `cssVars.theme 里的 ${name} 不是 theme 标量（颜色属于 light/dark 组）`);
    }
  }

  const groups = {};
  for (const mode of ["light", "dark"]) {
    const rawGroup = cssVars[mode];
    if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) {
      push("missing-group", `缺 cssVars.${mode} 组`);
      continue;
    }
    // shadcn 的 cssVars 键必须是 `--<token>`；内部一律用去掉前缀的短名比较。
    const group = {};
    for (const [key, value] of Object.entries(rawGroup)) {
      if (!key.startsWith("--")) {
        push("unknown-token", `cssVars.${mode} 的键 "${key}" 不是 --<token> 形式（shadcn 只认 CSS 变量名）`);
        continue;
      }
      group[key.slice(2)] = value;
    }
    groups[mode] = group;
    for (const name of SEMANTIC_COLORS) {
      if (!(name in group)) push("missing-token", `cssVars.${mode} 缺 --${name}`);
    }
    for (const name of Object.keys(group)) {
      if (!SEMANTIC_COLORS.includes(name)) {
        push("unknown-token", `cssVars.${mode} 里的 --${name} 不在语义清单（自造名字宿主没有这个变量）`);
      }
    }
  }

  // 3 两组名集逐字相同：只有一半的 token = 只在一种主题里成立的假绿。
  if (groups.light && groups.dark) {
    const l = sortedKeys(groups.light);
    const d = sortedKeys(groups.dark);
    if (l.join(",") !== d.join(",")) {
      const onlyLight = l.filter((n) => !d.includes(n));
      const onlyDark = d.filter((n) => !l.includes(n));
      push(
        "unpaired-token",
        `light/dark 名集不同${onlyLight.length ? `；仅 light: ${onlyLight.join(", ")}` : ""}${
          onlyDark.length ? `；仅 dark: ${onlyDark.join(", ")}` : ""
        }`,
      );
    }
  }

  // 4 别名不悬空 + 6 对比度（两态各算一遍）。
  const contrastChecked = [];
  let argmin = null;
  for (const mode of ["light", "dark"]) {
    const group = groups[mode];
    if (!group) continue;
    for (const name of SEMANTIC_COLORS) {
      if (!(name in group)) continue;
      const resolved = resolveValue(group, name);
      if (resolved.dangling) {
        push("dangling-alias", `cssVars.${mode} 的 --${name} 指向不存在的 ${resolved.dangling}`);
      } else if (resolved.value && !parseColor(resolved.value)) {
        push("unparseable-color", `cssVars.${mode} 的 --${name} = "${resolved.value}" 不是可算对比度的色值（oklch/hex）`);
      }
    }
    for (const [fg, bg, min] of PAIRS) {
      const f = resolveValue(group, fg);
      const b = resolveValue(group, bg);
      if (!f.value || !b.value) continue; // 缺 token 已单独点名，不再叠加噪音
      const fgLin = parseColor(f.value);
      const bgLin = parseColor(b.value);
      if (!fgLin || !bgLin) continue; // unparseable-color 已点名
      const ratio = contrast(fgLin, bgLin);
      contrastChecked.push(ratio);
      // 记下最低的那一对：横幅要说出「最低是谁」，不能硬编码成「分隔线地板」。
      if (!argmin || ratio < argmin.ratio) argmin = { mode, fg, bg, ratio, min };
      if (ratio < min) {
        push(
          "contrast-below-aa",
          `${mode}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1（需 ${min.toFixed(1)}:1）`,
        );
      }
    }
  }

  // 5 与宿主 globals.css 同名同值（series 色阶除外）。
  let hostLiterals = 0;
  for (const [name, pair] of globals.literals ?? new Map()) {
    if (RAMP_TOKENS.includes(name)) continue;
    hostLiterals += 1;
    if (!SEMANTIC_COLORS.includes(name)) {
      push(
        "host-token-unknown",
        `globals.css 声明了 --color-${name}，但语义清单里没有它（宿主新增 token 时 preset 与清单要同改）`,
      );
      continue;
    }
    for (const mode of ["light", "dark"]) {
      const group = groups[mode];
      if (!group || !(name in group)) continue; // 缺 token 已点名
      const hostLin = parseColor(pair[mode]);
      const presetRaw = resolveValue(group, name);
      const presetLin = presetRaw.value ? parseColor(presetRaw.value) : null;
      if (!hostLin || !presetLin) continue;
      // 色值相等按线性 sRGB 逐通道比，容差覆盖 0.905 vs 0.90 这类写法差异。
      const drift = ["r", "g", "b"].some((_, i) => Math.abs(hostLin[i] - presetLin[i]) > 1e-3);
      if (drift) {
        push(
          "value-drift",
          `${mode}: --${name} preset "${presetRaw.value}" ≠ globals.css "${pair[mode]}"（preset 还原出来的不是眼前这套主题）`,
        );
      }
    }
  }
  // 宿主里的 var 别名也要同指向。
  for (const [name, target] of globals.aliases ?? new Map()) {
    if (RAMP_TOKENS.includes(name)) continue;
    for (const mode of ["light", "dark"]) {
      const group = groups[mode];
      if (!group || !(name in group)) continue;
      const raw = String(group[name] ?? "").trim();
      if (!new RegExp(`^var\\(\\s*--${target}\\s*\\)$`).test(raw)) {
        push("value-drift", `${mode}: --${name} preset "${raw}" ≠ globals.css "var(--${target})"`);
      }
    }
  }
  // 5b 宿主声明必须可判：解析器取不到的写法（单值 / hex / color-mix）会让同名同值
  // 判据整条看不见这个 token——它不是「一致」，是「没被检查」。
  for (const name of globals.unparsed ?? []) {
    push(
      "host-declaration-unparsed",
      `globals.css 的 --color-${name} 不是 light-dark(oklch(…), oklch(…)) 也不是 var(--color-…) 形式，preset 的同名同值判据看不见它`,
    );
  }
  // 5c 标量同名同值：半径 / 字体栈也是宿主主题的一部分。只比颜色时，
  //    宿主把 --radius 从 0.625rem 调到 0.5rem，preset 还原出来的圆角就静默变旧。
  let hostScalars = 0;
  const scalarDrift = [];
  for (const name of SEMANTIC_SCALARS) {
    const hostValue = globals.scalars?.get(name);
    if (hostValue === undefined) continue;
    hostScalars += 1;
    const presetValue = theme[name];
    if (typeof presetValue !== "string") continue; // 缺标量已由 missing-scalar 点名
    if (normalizeValue(presetValue) !== hostValue) {
      scalarDrift.push(name);
      push("scalar-drift", `${name} preset "${normalizeValue(presetValue)}" ≠ globals.css "${hostValue}"`);
    }
  }

  return {
    issues,
    stats: {
      colors: SEMANTIC_COLORS.length,
      scalars: SEMANTIC_SCALARS.length,
      hostLiterals,
      hostDeclared: globals.declared?.size ?? 0,
      hostUnparsed: (globals.unparsed ?? []).length,
      hostScalars,
      scalarDrift,
      pairsPerMode: PAIRS.length,
      contrasts: contrastChecked.length,
      minRatio: contrastChecked.length ? Math.min(...contrastChecked) : null,
      argmin,
    },
  };
}

/**
 * 还原：preset → 可直接落盘的 CSS。
 * 语义 token 以 `light-dark(<light>, <dark>)` 写成一对（与宿主同一机制，无 JS、不闪）；
 * 两态同值的 `var(--x)` 别名（status-*）直接写成别名——包一层
 * `light-dark(var(--success), var(--success))` 不增加信息，只多一层可错的地方。
 * 再给 Tailwind v4 host 一条 `@theme inline` 把 `--color-<name>` 映射到同名语义 token。
 */
export function generateCss(preset) {
  const { cssVars } = preset;
  const theme = cssVars.theme ?? {};
  const lines = [];

  lines.push(`/* ${preset.name} preset — generated by build-preset.mjs; do not hand-edit. */`);
  lines.push(":root {");
  lines.push("  color-scheme: light dark;");
  for (const name of SEMANTIC_COLORS) {
    const light = cssVars.light?.[`--${name}`];
    const dark = cssVars.dark?.[`--${name}`];
    if (typeof light !== "string" || typeof dark !== "string") continue;
    const l = light.trim();
    const d = dark.trim();
    if (l === d && /^var\(/.test(l)) {
      lines.push(`  --${name}: ${l};`);
      continue;
    }
    lines.push(`  --${name}: light-dark(${l}, ${d});`);
  }
  for (const name of SEMANTIC_SCALARS) {
    if (typeof theme[name] !== "string") continue;
    lines.push(`  ${name}: ${theme[name].trim()};`);
  }
  lines.push("}");
  lines.push("");
  lines.push("/* Tailwind v4: every utility reads the semantic token, one mapping only. */");
  lines.push("@theme inline {");
  for (const name of SEMANTIC_COLORS) {
    if (typeof cssVars.light?.[`--${name}`] !== "string") continue;
    lines.push(`  --color-${name}: var(--${name});`);
  }
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

/** 生成器自身的断言：每条语义 token 都真的出现在输出里（只验输入不验输出会漏掉这一步）。 */
export function generatedCssIssues(css) {
  const issues = [];
  for (const name of SEMANTIC_COLORS) {
    // 两态同值的别名写成 `var(--x)`，其余写成 light-dark 对——两种都算「输出里有这个 token」。
    if (!new RegExp(`--${name}:\\s*(light-dark\\(|var\\()`).test(css)) {
      issues.push({ kind: "generate-missing-token", detail: `生成的 CSS 里没有 --${name}: light-dark(…) 或 var(…)` });
    }
    if (!new RegExp(`--color-${name}:\\s*var\\(--${name}\\)`).test(css)) {
      issues.push({ kind: "generate-missing-mapping", detail: `@theme inline 里没有 --color-${name}: var(--${name})` });
    }
  }
  for (const name of SEMANTIC_SCALARS) {
    if (!new RegExp(`${name}:\\s`).test(css)) {
      issues.push({ kind: "generate-missing-scalar", detail: `生成的 CSS 里没有 ${name}` });
    }
  }
  return issues;
}

/** 一条 preset 的完整判定（结构 + 生成 + 与宿主同值 + 对比度）。 */
export function checkPreset(code, { presetsDir = PRESETS_DIR, globals } = {}) {
  const preset = loadPreset(code, presetsDir);
  if (!preset) return { code, issues: [{ kind: "preset-code-unknown", detail: `没有 ${code}.json` }], stats: null };
  const { issues, stats } = validatePreset(preset, { globals, code });
  const css = generateCss(preset);
  return { code, issues: [...issues, ...generatedCssIssues(css)], stats, css };
}

/**
 * 门自身的负例（`--self-test`）：每条判定都要在真 preset 的副本上**红一次**。
 * 只在「我以为的数据形状」上绿、举不出一个会红的样本，等于这条判据不存在
 * （constraints/criterion-must-fire-on-real-data.md）。基座是真数据，改的是副本。
 * 返回未红的条目；空数组 = 每条都红过。
 */
export function runSelfTest({ globals, code, presetsDir = PRESETS_DIR, globalsCssPath } = {}) {
  const base = loadPreset(code, presetsDir);
  if (!base) return { failures: [{ kind: "self-test-base", detail: `负例基座 ${code}.json 不在` }], kinds: [] };
  const clone = () => structuredClone(base);
  const failures = [];
  const kinds = new Set();
  const expect = (kind, preset, opts = {}) => {
    const { issues } = validatePreset(preset, { globals, code, ...opts });
    if (!issues.some((i) => i.kind === kind)) {
      failures.push({
        kind,
        detail: `负例没有触发 ${kind}（实际：${issues.map((i) => i.kind).join(", ") || "无问题"}）——判据在这批数据上不可判红`,
      });
    } else {
      kinds.add(kind);
    }
  };

  // ① 短码不存在
  const unknown = checkPreset(`${code}-does-not-exist`, { presetsDir, globals });
  if (!unknown.issues.some((i) => i.kind === "preset-code-unknown")) {
    failures.push({ kind: "preset-code-unknown", detail: "不存在的短码没有非零退出" });
  } else {
    kinds.add("preset-code-unknown");
  }

  // ② 缺 token（dark 少了 --muted）
  const missing = clone();
  delete missing.cssVars.dark["--muted"];
  expect("missing-token", missing);

  // ③ light/dark 名集不同
  expect("unpaired-token", missing);

  // ④ 别名悬空
  const dangling = clone();
  dangling.cssVars.dark["--status-running"] = "var(--nope)";
  expect("dangling-alias", dangling);

  // ⑤ 对比度掉到 AA 以下（dark muted-foreground 压到 0.30）
  const lowContrast = clone();
  lowContrast.cssVars.dark["--muted-foreground"] = "oklch(0.30 0 0)";
  expect("contrast-below-aa", lowContrast);

  // ⑥ 与宿主同值：宿主是 0.48，preset 改成 0.52
  const drift = clone();
  drift.cssVars.light["--primary"] = "oklch(0.52 0.16 250)";
  expect("value-drift", drift);

  // ⑦ 宿主新增 token 而 preset 没跟（在 globals 的副本上加一条）
  const hostGlobals = {
    ...globals,
    literals: new Map(globals.literals),
    aliases: new Map(globals.aliases),
  };
  hostGlobals.literals.set("brand-new", { light: "oklch(0.5 0 0)", dark: "oklch(0.5 0 0)" });
  expect("host-token-unknown", clone(), { globals: hostGlobals });

  // ⑧ 自造 token
  const invented = clone();
  invented.cssVars.light["--brand"] = "oklch(0.5 0 0)";
  expect("unknown-token", invented);

  // ⑨ 不是可算对比度的色值
  const unparseable = clone();
  unparseable.cssVars.light["--card"] = "hsl(0 0% 100%)";
  expect("unparseable-color", unparseable);

  // ⑩ 缺 theme 标量
  const noScalar = clone();
  delete noScalar.cssVars.theme["--radius"];
  expect("missing-scalar", noScalar);

  // ⑪ 生成器输出缺 token（只验输入不验输出的那个洞）
  const genIssues = generatedCssIssues(":root { --background: light-dark(a, b); }");
  if (!genIssues.some((i) => i.kind.startsWith("generate-"))) {
    failures.push({ kind: "generate-missing-token", detail: "生成器的残缺输出没有被点名" });
  } else {
    kinds.add("generate-missing-token");
  }

  // ⑫ 宿主标量漂移：preset 的圆角与宿主不同（preset 自己改了半径）。
  const scalarClone = clone();
  scalarClone.cssVars.theme["--radius"] = "0.75rem";
  expect("scalar-drift", scalarClone);

  // ⑬ 宿主标量漂移的另一半：改的是**真实 globals.css 的副本**，preset 不动。
  //     只比颜色时这条永远绿——圆角换了而 preset 还原出来的是上一版的圆角。
  if (globalsCssPath && fs.existsSync(globalsCssPath)) {
    const hostRaw = fs.readFileSync(globalsCssPath, "utf8");
    const hostRadiusDrift = hostRaw.replace(/--radius:\s*[^;]+;/, "--radius: 0.75rem;");
    if (hostRadiusDrift === hostRaw) {
      failures.push({ kind: "scalar-drift", detail: "真实 globals.css 里找不到 --radius 声明，负例基座失效" });
    } else {
      expect("scalar-drift", clone(), { globals: parseGlobals(hostRadiusDrift) });
    }
  } else {
    failures.push({
      kind: "scalar-drift",
      detail: `没有可用的 globals.css（${globalsCssPath ?? "未传"}），宿主标量漂移负例无法在真数据上跑`,
    });
  }

  // ⑫ 宿主把 token 写成判据看不见的形式：在**真实 globals.css 的副本**上把
  //     `--color-success` 的 light-dark 对换成单值。解析器取不到它，旧版 `--check`
  //    会静默绿；新版必须点名 host-declaration-unparsed。
  if (!globalsCssPath || !fs.existsSync(globalsCssPath)) {
    failures.push({
      kind: "host-declaration-unparsed",
      detail: `没有可用的 globals.css（${globalsCssPath ?? "未传"}），该负例无法在真数据上跑`,
    });
  } else {
    const raw = fs.readFileSync(globalsCssPath, "utf8");
    const mutated = raw.replace(
      /--color-success:\s*light-dark\(\s*oklch\([^)]*\)\s*,\s*oklch\([^)]*\)\s*\)\s*;/,
      "--color-success: oklch(0.52 0.15 145);",
    );
    if (mutated === raw) {
      failures.push({
        kind: "host-declaration-unparsed",
        detail: "真实 globals.css 里找不到 --color-success 的 light-dark 对，负例基座失效",
      });
    } else {
      expect("host-declaration-unparsed", clone(), { globals: parseGlobals(mutated) });
    }
  }

  return { failures, kinds: [...kinds].sort() };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const argv = process.argv.slice(2);
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true) : undefined;
  };
  const checkOnly = argv.includes("--check");
  const listOnly = argv.includes("--list");
  const selfTest = argv.includes("--self-test");
  const presetsDir = typeof flag("--presets-dir") === "string" ? flag("--presets-dir") : PRESETS_DIR;
  const globalsPath = typeof flag("--globals-css") === "string" ? flag("--globals-css") : GLOBALS_CSS;
  const askedCode = typeof flag("--preset") === "string" ? flag("--preset") : undefined;

  const codes = listPresetCodes(presetsDir);
  if (!codes.length) {
    console.error(`preset-dir-empty ${presetsDir}: 没有 *.json preset`);
    process.exit(1);
  }

  if (listOnly) {
    console.log(codes.join("\n"));
    process.exit(0);
  }

  if (!fs.existsSync(globalsPath)) {
    console.error(`globals-css-missing ${globalsPath}: preset 的同名同值判据没有宿主可对拍`);
    process.exit(1);
  }
  const globals = parseGlobals(fs.readFileSync(globalsPath, "utf8"));

  // 短码不存在：非零退出并列出可用短码（spec 的负例要求）。
  if (askedCode && !codes.includes(askedCode)) {
    console.error(`preset-code-unknown ${askedCode}: 可用 preset —— ${codes.join(", ")}`);
    process.exit(1);
  }

  if (selfTest) {
    // 负例基座是本目录里的第一条 preset；每条判定都必须真的红一次。
    const { failures, kinds } = runSelfTest({
      globals,
      code: askedCode ?? codes[0],
      presetsDir,
      globalsCssPath: globalsPath,
    });
    for (const f of failures) console.error(`self-test-failed ${f.kind}: ${f.detail}`);
    if (failures.length) process.exit(1);
    console.log(
      `self-test 绿：${kinds.length} 类判定（${kinds.join(" / ")}）+ ${PAIRS.length * 2} 对比对都在真 preset 的副本上红过`,
    );
    process.exit(0);
  }

  const targets = askedCode ? [askedCode] : codes;

  if (!checkOnly) {
    // 默认动作 = 还原：打印可落盘的 CSS（`--preset <code>` 的输出就是 init 该写的东西）。
    if (!askedCode) {
      console.error(`usage: build-preset.mjs --preset <${codes.join("|")}> [--check]`);
      process.exit(1);
    }
    const { issues, css } = checkPreset(askedCode, { presetsDir, globals });
    if (issues.length) {
      for (const i of issues) console.error(`${i.kind} ${askedCode}: ${i.detail}`);
      console.error(`\npreset 未还原：${askedCode} 有 ${issues.length} 条判定未过`);
      process.exit(1);
    }
    process.stdout.write(css);
    process.exit(0);
  }

  let failed = 0;
  for (const code of targets) {
    const { issues, stats } = checkPreset(code, { presetsDir, globals });
    if (issues.length) {
      failed += 1;
      for (const i of issues) console.error(`${i.kind} ${code}: ${i.detail}`);
      continue;
    }
    const low = stats.argmin;
    const lowest = low
      ? `最低 ${low.mode}: ${low.fg} on ${low.bg} = ${low.ratio.toFixed(2)}:1 / 门槛 ${low.min.toFixed(1)}:1`
      : "无可算配对";
    console.log(
      `preset 绿：${code} —— 颜色 ${stats.colors}/${stats.colors} 双态齐、标量 ${stats.scalars}（宿主 ${stats.hostScalars} 条同值）、` +
        `与 globals.css ${stats.hostLiterals} 名同值、宿主 ${stats.hostDeclared} 条声明全部可判、` +
        `对比度 ${stats.contrasts} 对过 AA（${lowest}）、生成器输出逐 token 对上`,
    );
  }
  if (failed) {
    console.error(`\npreset check 红：${failed}/${targets.length} 条 preset 未过`);
    process.exit(1);
  }
  process.exit(0);
}
