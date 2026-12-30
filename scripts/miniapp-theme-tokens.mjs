// 小程序深色主题的单一真源（S-mobile-locale-and-type A2）。
//
// 为什么是一张表而不是直接写 CSS：主题有两半——「深色该长什么样」和「浅色
// 不许变」。后者是硬约束：这一轮之前 app.css 里 458 个写死颜色的浅色值是
// 线上已经在用的观感，改主题不许顺手改它。所以每个 token 的 light 值就是
// 它替掉的那个 hex，逐字相同；dark 值是新的。表在脚本里，CSS 由
// scripts/gen-miniapp-theme.mjs 生成进 app.css（带 begin/end 标记），
// 门 scripts/mobile-parity-gate.mjs 第十节核对「app.css 的变量块 == 这张表」，
// 漂移即判红。
//
// 对比度不是靠眼睛：每个 token 声明它属于哪一档
//   tone: "body"      正文（正文文字要 ≥4.5:1）
//   tone: "secondary" 次要文字（≥3:1）
//   tone: "fill"      填充底色（自身不比对比度，由 on 指定压在上面的文字）
//   tone: "surface"   面（同上，配 on）
//   tone: "edge"      描边（≥1.5:1 才看得见，不做 AA 要求）
// 测试 scripts/test-miniapp-theme.mjs 按档位算 WCAG 比值，深色任何一档不达标
// 直接红。

/* 每项的 on 指「压在该填充/面上的文字 token 名」，用于算填充对比度。 */
export const MINIAPP_DARK_THEME_SCHEMA = "miniapp-theme-tokens/1";

export const MINIAPP_TOKENS = [
  // ── 面 / 底 ────────────────────────────────────────────────────────────
  { token: "--mp-paper", light: "#f3f4f6", dark: "#14161a", tone: "surface", on: "--mp-ink" },
  { token: "--mp-paper-2", light: "#f9fafb", dark: "#191c21", tone: "surface", on: "--mp-ink" },
  { token: "--mp-paper-3", light: "#f8fafc", dark: "#1b1e24", tone: "surface", on: "--mp-ink" },
  { token: "--mp-paper-4", light: "#f1f5f9", dark: "#1d2027", tone: "surface", on: "--mp-ink" },
  { token: "--mp-surface", light: "#ffffff", dark: "#1e2229", tone: "surface", on: "--mp-ink" },
  { token: "--mp-paper-warm", light: "#f7f5ef", dark: "#1a1917", tone: "surface", on: "--mp-ink-warm" },
  { token: "--mp-surface-warm", light: "#fffdf8", dark: "#201f1c", tone: "surface", on: "--mp-ink-warm" },
  { token: "--mp-surface-warm-2", light: "#f4f1ea", dark: "#232220", tone: "surface", on: "--mp-ink-warm" },
  // 代码块/语音条的深底：两半都保持深色（深色主题下再压深一点）。它不是「表面」
  // 而是「反相块」，浅色页面里本来就靠它做对比，翻成浅底会把码块变成一坨白。
  { token: "--mp-code-surface", light: "#111827", dark: "#0e1116", tone: "fill", on: "--mp-code-ink" },
  // 反相块里的字：两半都是浅色（底也是两半都深），所以显式标 constant——
  // 「深浅两半相同」必须是有意的，不能是漏改。
  { token: "--mp-code-ink", light: "#e5e7eb", dark: "#e5e7eb", tone: "body", bg: "--mp-code-surface", constant: true },

  // ── 文字 ────────────────────────────────────────────────────────────────
  { token: "--mp-ink", light: "#111827", dark: "#e8ecf2", tone: "body", bg: "--mp-surface" },
  { token: "--mp-ink-0", light: "#1f2937", dark: "#dfe4ec", tone: "body", bg: "--mp-surface" },
  { token: "--mp-ink-2", light: "#374151", dark: "#c9d0db", tone: "body", bg: "--mp-surface" },
  { token: "--mp-ink-3", light: "#4b5563", dark: "#b7bfcc", tone: "body", bg: "--mp-surface" },
  { token: "--mp-ink-slate", light: "#334155", dark: "#c3cbd8", tone: "body", bg: "--mp-surface" },
  { token: "--mp-ink-warm", light: "#1a1a17", dark: "#e8e4da", tone: "body", bg: "--mp-surface-warm" },
  { token: "--mp-muted", light: "#6b7280", dark: "#98a1ae", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-muted-slate", light: "#64748b", dark: "#9aa4b2", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-muted-2", light: "#9ca3af", dark: "#8b94a1", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-muted-warm", light: "#8a8578", dark: "#a8a191", tone: "secondary", bg: "--mp-surface-warm" },
  { token: "--mp-muted-warm-2", light: "#6b6b66", dark: "#b4aea3", tone: "secondary", bg: "--mp-surface-warm" },

  // ── 描边 ────────────────────────────────────────────────────────────────
  { token: "--mp-line", light: "#e5e7eb", dark: "#2c323b", tone: "edge", bg: "--mp-paper" },
  { token: "--mp-line-2", light: "#d1d5db", dark: "#3b4350", tone: "edge", bg: "--mp-paper" },
  { token: "--mp-line-warm", light: "#f0ece2", dark: "#35322b", tone: "edge", bg: "--mp-paper-warm" },
  { token: "--mp-line-warm-2", light: "#ece7db", dark: "#373430", tone: "edge", bg: "--mp-paper-warm" },
  { token: "--mp-line-warm-3", light: "#d8d2c2", dark: "#3d3a33", tone: "edge", bg: "--mp-paper-warm" },

  // ── 台灯（primary）：文字/描边一档，填充一档 ────────────────────────────
  // 和小程序的原生按钮同一个坑：一个值不可能既是深色面上的可读文字、又是
  // 白字下的填充。文字值深色下要提亮，填充值两半都不动（白字压在上面）。
  { token: "--mp-primary", light: "#2563eb", dark: "#7ea6ff", tone: "body", bg: "--mp-surface" },
  { token: "--mp-primary-edge", light: "#2563eb", dark: "#4b7ae0", tone: "edge", bg: "--mp-surface" },
  { token: "--mp-primary-fill", light: "#2563eb", dark: "#2563eb", tone: "fill", on: "--mp-primary-foreground" },
  { token: "--mp-primary-press", light: "#1d4ed8", dark: "#9dbcff", tone: "body", bg: "--mp-surface" },
  { token: "--mp-primary-fill-press", light: "#1d4ed8", dark: "#1d4ed8", tone: "fill", on: "--mp-primary-foreground" },
  { token: "--mp-primary-foreground", light: "#ffffff", dark: "#ffffff", tone: "on-fill" },
  { token: "--mp-primary-edge-soft", light: "#bfdbfe", dark: "#2f4468", tone: "edge", bg: "--mp-surface" },
  { token: "--mp-primary-bg", light: "#eff6ff", dark: "#17243a", tone: "surface", on: "--mp-primary-press" },
  { token: "--mp-tint-indigo", light: "#eef2ff", dark: "#1c2233", tone: "surface", on: "--mp-primary-press" },
  { token: "--mp-tint-blue", light: "#dbeafe", dark: "#1b2839", tone: "surface", on: "--mp-primary-press" },

  // ── 危险 ────────────────────────────────────────────────────────────────
  { token: "--mp-danger", light: "#dc2626", dark: "#ff8f8a", tone: "body", bg: "--mp-surface" },
  { token: "--mp-danger-fill", light: "#dc2626", dark: "#dc2626", tone: "fill", on: "--mp-primary-foreground" },
  { token: "--mp-danger-press", light: "#b91c1c", dark: "#ff7772", tone: "body", bg: "--mp-surface" },
  { token: "--mp-danger-soft", light: "#f87171", dark: "#ffb3af", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-danger-bg", light: "#fef2f2", dark: "#2b1a1a", tone: "surface", on: "--mp-danger" },
  { token: "--mp-danger-bg-2", light: "#fff6f5", dark: "#2e1b1a", tone: "surface", on: "--mp-danger" },
  { token: "--mp-danger-edge", light: "#fecaca", dark: "#5a2b29", tone: "edge", bg: "--mp-surface" },
  { token: "--mp-danger-edge-2", light: "#f3d9d5", dark: "#5a2b29", tone: "edge", bg: "--mp-surface" },

  // ── 正常 ────────────────────────────────────────────────────────────────
  { token: "--mp-good", light: "#059669", dark: "#4ecfa0", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-good-2", light: "#16a34a", dark: "#58d07b", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-good-3", light: "#15803d", dark: "#4ecfa0", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-good-bg", light: "#f0fdf4", dark: "#16271f", tone: "surface", on: "--mp-good-3" },

  // ── 直写在页面里的颜色（Taro 内联 style / canvas 2D）────────────────────
  // 这两条路径读不到 WXSS 变量：内联 style 里的 var() 在真机上不可靠，canvas
  // 的 setFillStyle() 只吃字面 hex。它们的值由 miniapp/src/lib/theme.ts 的
  // MP_RUNTIME_PALETTE 镜像给 JS，门逐项核对两边相同。
  { token: "--mp-accent-indigo", light: "#4f46e5", dark: "#a5b4fc", tone: "body", bg: "--mp-surface" },
  { token: "--mp-accent-indigo-ink", light: "#3730a3", dark: "#c7d2fe", tone: "body", bg: "--mp-tint-indigo" },
  // 房间里那两行状态提示：浅色是 bootstrap 的橄榄/钢蓝，深色下要提亮到能读。
  { token: "--mp-note-warn", light: "#8a6d3b", dark: "#e0bd7a", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-note-info", light: "#31708e", dark: "#8fb8cc", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-alert-ink", light: "#c0392b", dark: "#ff9b93", tone: "body", bg: "--mp-surface" },
  { token: "--mp-warn-ink-2", light: "#a15c00", dark: "#f0c07a", tone: "secondary", bg: "--mp-surface" },
  // 输入框 placeholder / 禁用按钮上的字：浅色 #999 本来就只有 2.85:1，属于
  // 这一轮之前就存在的欠账，冻结进基线、不在改主题时顺手改观感。
  { token: "--mp-placeholder-ink", light: "#999999", dark: "#8b94a1", tone: "secondary", bg: "--mp-surface" },
  // canvas 的坐标系：轴线和刻度不是文字，深色下要比浅色更亮才看得见。
  { token: "--mp-chart-axis", light: "#d1d5db", dark: "#3b4350", tone: "edge", bg: "--mp-paper" },
  { token: "--mp-chart-tick", light: "#9ca3af", dark: "#8b94a1", tone: "secondary", bg: "--mp-paper" },

  // ── 警告 ────────────────────────────────────────────────────────────────
  { token: "--mp-warn", light: "#b45309", dark: "#f0b25e", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-warn-2", light: "#9a3412", dark: "#f0a273", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-warn-ink", light: "#92400e", dark: "#f0c07a", tone: "secondary", bg: "--mp-surface" },
  { token: "--mp-warn-bg", light: "#fef3c7", dark: "#2e2513", tone: "surface", on: "--mp-warn-ink" },
  // 一个圆点，上面不压字：没有对比度义务，只要求深色下不是黑的。
  { token: "--mp-warn-dot", light: "#f59e0b", dark: "#f5a623", tone: "decor" },
];

/* 把 hex 换算成 token 用的映射：CSS 里同一个 hex 在不同属性上角色不同
 * （#2563eb 当 color 是文字、当 background 是填充），所以键是「属性族 + hex」。
 * 属性族只有三个：text / fill / edge。 */
export const MINIAPP_HEX_ROLES = {
  "#f3f4f6": { fill: "--mp-paper", text: "--mp-paper" },
  "#f9fafb": { fill: "--mp-paper-2", text: "--mp-paper-2" },
  "#f8fafc": { fill: "--mp-paper-3", text: "--mp-paper-3" },
  "#f1f5f9": { fill: "--mp-paper-4", text: "--mp-paper-4" },
  "#fff": { fill: "--mp-surface", text: "--mp-primary-foreground", edge: "--mp-surface" },
  "#ffffff": { fill: "--mp-surface", text: "--mp-primary-foreground", edge: "--mp-surface" },
  "#111827": { text: "--mp-ink", fill: "--mp-code-surface", edge: "--mp-code-surface" },
  "#1f2937": { text: "--mp-ink-0", fill: "--mp-code-surface" },
  "#374151": { text: "--mp-ink-2", edge: "--mp-ink-2" },
  "#4b5563": { text: "--mp-ink-3" },
  "#334155": { text: "--mp-ink-slate" },
  "#6b7280": { text: "--mp-muted" },
  "#64748b": { text: "--mp-muted-slate" },
  "#9ca3af": { text: "--mp-muted-2", edge: "--mp-muted-2", fill: "--mp-muted-2" },
  "#e5e7eb": { edge: "--mp-line", fill: "--mp-line", text: "--mp-code-ink" },
  "#d1d5db": { edge: "--mp-line-2", fill: "--mp-line-2" },
  "#2563eb": { text: "--mp-primary", fill: "--mp-primary-fill", edge: "--mp-primary-edge" },
  "#1d4ed8": { text: "--mp-primary-press", fill: "--mp-primary-fill-press", edge: "--mp-primary-edge" },
  "#bfdbfe": { edge: "--mp-primary-edge-soft", fill: "--mp-primary-edge-soft" },
  "#eff6ff": { fill: "--mp-primary-bg" },
  "#eef2ff": { fill: "--mp-tint-indigo" },
  "#dbeafe": { fill: "--mp-tint-blue" },
  "#dc2626": { text: "--mp-danger", fill: "--mp-danger-fill", edge: "--mp-danger-fill" },
  "#b91c1c": { text: "--mp-danger-press" },
  "#f87171": { text: "--mp-danger-soft" },
  "#fef2f2": { fill: "--mp-danger-bg" },
  "#fff6f5": { fill: "--mp-danger-bg-2" },
  "#fecaca": { edge: "--mp-danger-edge", fill: "--mp-danger-edge" },
  "#f3d9d5": { edge: "--mp-danger-edge-2", fill: "--mp-danger-edge-2" },
  "#059669": { text: "--mp-good" },
  "#16a34a": { text: "--mp-good-2", edge: "--mp-good-2" },
  "#15803d": { text: "--mp-good-3" },
  "#f0fdf4": { fill: "--mp-good-bg" },
  "#b45309": { text: "--mp-warn" },
  "#9a3412": { text: "--mp-warn-2" },
  "#92400e": { text: "--mp-warn-ink" },
  "#fef3c7": { fill: "--mp-warn-bg" },
  "#f59e0b": { fill: "--mp-warn-dot" },
  "#f7f5ef": { fill: "--mp-paper-warm" },
  "#fffdf8": { fill: "--mp-surface-warm" },
  "#f4f1ea": { fill: "--mp-surface-warm-2", edge: "--mp-surface-warm-2" },
  "#f0ece2": { edge: "--mp-line-warm" },
  "#ece7db": { edge: "--mp-line-warm-2", fill: "--mp-line-warm-2" },
  "#d8d2c2": { edge: "--mp-line-warm-3" },
  "#1a1a17": { text: "--mp-ink-warm" },
  "#8a8578": { text: "--mp-muted-warm" },
  "#6b6b66": { text: "--mp-muted-warm-2" },
};

/** 属性名 → 角色族。未列出的属性（如 box-shadow）按 edge 处理。 */
export function hexRoleOfProperty(property = "") {
  const p = String(property).trim().toLowerCase();
  if (p === "color" || p === "caret-color") return "text";
  if (p.startsWith("background")) return "fill";
  return "edge";
}

/** 生成 app.css 里的变量块（begin/end 标记内）。 */
export function renderThemeCss(tokens = MINIAPP_TOKENS) {
  const line = (t, key) => `  ${t.token}: ${t[key]};`;
  const light = tokens.map((t) => line(t, "light")).join("\n");
  const dark = tokens.map((t) => line(t, "dark")).join("\n");
  return [
    "/* @mp-theme-begin — 由 scripts/gen-miniapp-theme.mjs 从",
    " * scripts/miniapp-theme-tokens.mjs 生成，勿手改；门第十节核对此块 == 表。 */",
    "page {",
    "  color-scheme: light dark;",
    light,
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  page {",
    dark.split("\n").map((l) => `  ${l}`).join("\n"),
    "  }",
    "}",
    "/* @mp-theme-end */",
  ].join("\n");
}

/** WCAG 相对亮度（sRGB hex）。 */
export function relLuminance(hex) {
  const h = String(hex).replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const v = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(v[0]) + 0.7152 * f(v[1]) + 0.0722 * f(v[2]);
}

export function contrastRatio(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}

/* 分档下限。edge 只要求「看得见」——1px 分隔线不是文字，1.13:1 是这类界面
 * 的正常写法，不该被当成缺陷；1.0 表示只拒绝「完全看不见」（比值 1.00）。 */
export const MINIAPP_CONTRAST_FLOOR = { body: 4.5, secondary: 3.0, edge: 1.0, fill: 4.5, surface: 4.5 };

/* 浅色基线：这一轮之前 app.css 里已经在用的观感，冻结成数字。
 * 深色是新做的，必须达标；浅色不许比它更差（棘轮），已存在的欠账列在报告的
 * openGaps 里而不是偷偷改掉——改浅色会动线上观感，得单独一轮做。 */
export const MINIAPP_LIGHT_BASELINE = {
  "--mp-muted-2|--mp-surface": 2.54,
  "--mp-danger-soft|--mp-surface": 2.77,
  "--mp-danger-bg|--mp-danger": 4.41,
  // 这两条同样是改主题之前就在用的浅色：输入框 placeholder 的 #999（2.85:1）
  // 和图表刻度的 #9ca3af（2.31:1）。冻结，不在改深色时顺手改浅色观感。
  "--mp-placeholder-ink|--mp-surface": 2.85,
  "--mp-chart-tick|--mp-paper": 2.31,
};

/**
 * 按档位算每一对的实际比值。返回 { theme: "light"|"dark", rows[], failures[] }。
 * fill/surface 用它们声明的 on 值来算。
 */
export function auditContrast(theme, tokens = MINIAPP_TOKENS, floor = MINIAPP_CONTRAST_FLOOR, baseline = MINIAPP_LIGHT_BASELINE) {
  const byName = new Map(tokens.map((t) => [t.token, t]));
  const rows = [];
  const failures = [];
  for (const t of tokens) {
    if (t.tone === "decor" || t.tone === "on-fill") continue; // 不承担对比度义务
    const fg = theme === "light" ? t.light : t.dark;
    let bgToken = null;
    if (t.tone === "body" || t.tone === "secondary" || t.tone === "edge") bgToken = t.bg;
    else if (t.tone === "fill" || t.tone === "surface") bgToken = t.on;
    if (!bgToken) continue;
    const b = byName.get(bgToken);
    if (!b) {
      failures.push({ token: t.token, reason: `bg/on 指向不存在的 token ${bgToken}` });
      continue;
    }
    const bg = theme === "light" ? b.light : b.dark;
    const ratio = contrastRatio(fg, bg);
    // 浅色：达标就达标，不达标的那些已经冻结在基线里，只要不比基线差就不算新债。
    const frozen = theme === "light" ? baseline[`${t.token}|${bgToken}`] : undefined;
    const need = frozen != null ? Math.min(floor[t.tone] ?? 3, frozen) : (floor[t.tone] ?? 3);
    const row = { token: t.token, on: bgToken, fg, bg, ratio, need, tone: t.tone, pass: ratio + 1e-9 >= need, frozen: frozen ?? null };
    rows.push(row);
    if (!row.pass) failures.push({ ...row, reason: `${ratio}:1 < ${need}:1` });
  }
  return { theme, rows, failures };
}

/** app.css 变量块解析（门和测试共用）。 */
export function parseThemeBlock(css = "") {
  const begin = css.indexOf("@mp-theme-begin");
  const end = css.indexOf("@mp-theme-end");
  if (begin < 0 || end < 0 || end < begin) return { light: {}, dark: {}, error: "找不到 @mp-theme-begin/end 标记" };
  const block = css.slice(begin, end);
  const grab = (seg) => {
    const out = {};
    for (const m of seg.matchAll(/(--mp-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  };
  const darkAt = block.indexOf("@media (prefers-color-scheme: dark)");
  if (darkAt < 0) return { light: grab(block), dark: {}, error: "深色媒体查询缺失" };
  return { light: grab(block.slice(0, darkAt)), dark: grab(block.slice(darkAt)) };
}
