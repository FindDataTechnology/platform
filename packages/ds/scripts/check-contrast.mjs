#!/usr/bin/env node
/**
 * 对比度闸门（WCAG 2.1 · 1.4.3 正文 4.5:1）。
 *
 * 为什么要有它：Tag 的 success/warning 在 12px 上只有 4.20 / 3.56，
 * 页面看着「挺专业」，读屏用户和色弱用户在真实环境下读不出来。
 * 这类问题肉眼审稿审不出来，只能算。所以把它变成一道会红的闸门。
 *
 * 判据来自契约声明的配对清单（下面的 PAIRS），不是扫全站。
 * 每条配对写清「谁压在谁上面」，值从 contract/tokens.json（+ theme-dark.json 覆盖）解析，
 * 半透明底按 CSS 的 color-mix 语义在主题 surface.base 上合成。
 *
 * 用法：node scripts/check-contrast.mjs [--json] [--verbose]
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const verbose = args.includes('--verbose');

/* ---------- token 解析 ---------- */
const read = (p) => JSON.parse(readFileSync(join(ROOT, 'contract', p), 'utf8'));
const flatten = (node, path = [], out = {}) => {
  if (!node || typeof node !== 'object') return out;
  if ('$value' in node) {
    out[path.join('.')] = node.$value;
    return out;
  }
  for (const [k, v] of Object.entries(node)) if (!k.startsWith('$')) flatten(v, [...path, k], out);
  return out;
};
const light = flatten(read('tokens.json'));
const darkOver = flatten(read('theme-dark.json'));
const effective = (theme) => (theme === 'dark' ? { ...light, ...darkOver } : light);

/* ---------- 颜色运算 ---------- */
const hex = (c) => {
  const s = c.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
};
const hexOut = (v) => '#' + v.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('').toUpperCase();
const over = (fg, pct, bg) => {
  const f = hex(fg);
  const b = hex(bg);
  return hexOut(f.map((x, i) => x * pct + b[i] * (1 - pct)));
};
const lum = (c) => {
  const [r, g, b] = hex(c).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

/* ---------- 声明的配对 ----------
 * bg 可以是 ["surface.base"] 这样的 token 路径，也可以是 ["mix", "state.success", 0.12]，
 * mix 表示 12% 的 state.success 压在主题 surface.base 上（与 ds.css 的 color-mix 一致）。
 */
const P = (k) => `color.${k}`; // tokens.json 的根是 color.*
const PAIRS = [
  ['正文', P('text.primary'), [P('surface.base')], 4.5],
  ['正文/浮层', P('text.primary'), [P('surface.raised')], 4.5],
  ['次要文字', P('text.secondary'), [P('surface.base')], 4.5],
  ['次要文字/凹陷底', P('text.secondary'), [P('surface.sunken')], 4.5],
  ['主按钮文字', P('text.inverse'), [P('brand.base')], 4.5],
  ['危险按钮文字', P('text.inverse'), [P('state.danger')], 4.5],
  ['Tag neutral', P('text.secondary'), [P('surface.sunken')], 4.5],
  ['Tag brand', P('brand.fg'), [P('brand.subtle')], 4.5],
  ['Tag success', P('state.success-ink'), ['mix', P('state.success'), 0.12], 4.5],
  ['Tag warning', P('state.warning-ink'), ['mix', P('state.warning'), 0.14], 4.5],
  ['Tag danger', P('state.danger-ink'), ['mix', P('state.danger'), 0.12], 4.5],
  ['表单报错文字', P('state.danger-ink'), [P('surface.base')], 4.5],
  ['主按钮悬停', P('text.inverse'), [P('brand.hover')], 4.5],
];

const rows = [];
for (const theme of ['light', 'dark']) {
  const t = effective(theme);
  const surface = t['color.surface.base'];
  for (const [label, fgPath, bgSpec, min] of PAIRS) {
    const fg = t[fgPath];
    const bg = bgSpec[0] === 'mix' ? over(t[bgSpec[1]], bgSpec[2], surface) : t[bgSpec[0]];
    if (!fg || !bg) {
      rows.push({ theme, label, fg: fg ?? '∅', bg: bg ?? '∅', ratio: 0, min, ok: false, note: 'token 缺失' });
      continue;
    }
    const r = ratio(fg, bg);
    rows.push({ theme, label, fg, bg, ratio: Number(r.toFixed(2)), min, ok: r >= min, note: '' });
  }
}

const bad = rows.filter((r) => !r.ok);
if (jsonOut) {
  console.log(JSON.stringify({ total: rows.length, violations: bad }, null, 2));
} else {
  for (const theme of ['light', 'dark']) {
    console.log(`\n【${theme === 'light' ? '浅色' : '暗色'}】`);
    for (const r of rows.filter((x) => x.theme === theme)) {
      if (!r.ok) console.log(`  ✗ ${r.label.padEnd(16)} ${r.fg} on ${r.bg}  ${r.ratio} < ${r.min}  ${r.note}`);
      else if (verbose) console.log(`  ✓ ${r.label.padEnd(16)} ${r.fg} on ${r.bg}  ${r.ratio}`);
    }
  }
  console.log(`\n对比度：${rows.length - bad.length}/${rows.length} 通过（WCAG 2.1 1.4.3，正文 4.5:1）`);
  if (bad.length) console.log(`✗ ${bad.length} 处不达标：${bad.map((b) => `${b.theme}/${b.label}`).join('，')}`);
}
process.exit(bad.length ? 1 : 0);
