#!/usr/bin/env node
/**
 * 把 @ds 的 token 桥到 facet-components 的 `--fc-*` 变量上。
 *
 * 为什么要有这层：现在盘上有两套主题源 —— ds 的 `--ds-*`（自带明暗两档）和
 * facet-components 的 `--fc-*`（Layer 1 语义 + Layer 2 组件作用域，不带暗色）。
 * 一个页面同时用 ds 的原子件和 fc 的范式件，就会出现「同一个主色两种蓝」。
 *
 * 这里不重写 fc，也不 fork 它，只做一件事：**把 fc 的 Layer 1 变量指向 ds 的 token**。
 * fc 自己保证 Layer 2 全部派生自 Layer 1（THEMING.md「Two layers」+ theming.test.ts 的
 * 「未声明的变量必须红」），所以只要 Layer 1 对齐，整包跟过来。
 *
 * 用法：
 *   node scripts/gen-fc-bridge.mjs           # 写 generated/fc-bridge.css + .json
 *   node scripts/gen-fc-bridge.mjs --check   # 与磁盘比对，不一致非零退出（接在 verify 里）
 *
 * 判据：**每一个 fc Layer 1 变量，要么有 ds 来源，要么在 UNSOURCED 里写明为什么不由 ds 供给。**
 * 新增 fc 变量却没在这里登记 → 直接报错。这跟 fc 自己的 theming.test.ts 是一个思路：
 * 变量表不许悄悄变长。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = JSON.parse(readFileSync(join(ROOT, 'contract/tokens.json'), 'utf8'));
const val = (path) => path.split('.').reduce((o, k) => (o && o[k] != null ? o[k] : o), tokens)?.$value;

/** fc Layer 1 → ds token 路径。右边写成 token 路径，不写死颜色值。 */
const MAP = {
  '--fc-color-primary': 'color.brand.base',
  '--fc-color-primary-hover': 'color.brand.hover',
  '--fc-color-primary-fg': 'color.text.inverse',
  '--fc-color-primary-soft': 'color.brand.subtle',
  '--fc-color-destructive': 'color.state.danger',
  '--fc-color-destructive-fg': 'color.text.inverse',
  '--fc-color-destructive-soft': 'color.brand.subtle', // 暂用品牌淡底：ds 还没有 danger 淡底 token
  '--fc-color-text': 'color.text.primary',
  '--fc-color-text-muted': 'color.text.secondary',
  '--fc-color-text-subtle': 'color.text.secondary',
  '--fc-color-surface': 'color.surface.base',
  '--fc-color-surface-muted': 'color.surface.sunken',
  '--fc-color-surface-raised': 'color.surface.raised',
  '--fc-color-surface-hover': 'color.surface.sunken',
  '--fc-color-border': 'color.border.default',
  '--fc-color-border-strong': 'color.border.strong',
  '--fc-color-success': 'color.state.success',
  '--fc-color-warning': 'color.state.warning',
  '--fc-radius': 'radius.md',
  '--fc-radius-sm': 'radius.sm',
  '--fc-radius-lg': 'radius.lg',
  '--fc-radius-pill': 'radius.full',
  '--fc-spacing': 'space.2',
  '--fc-font-size-sm': 'font.size.sm',
  '--fc-font-size-md': 'font.size.md',
  '--fc-font-size-lg': 'font.size.lg',
  '--fc-font-size-xl': 'font.size.xl',
  '--fc-line-height': 'font.lineHeight.normal',
  '--fc-shadow-sm': 'shadow.raised',
  '--fc-shadow-md': 'shadow.raised',
  '--fc-shadow-lg': 'shadow.modal',
  '--fc-transition': 'motion.base',
  '--fc-motion-duration': 'motion.base',
  '--fc-control-height': 'size.control.md',
  '--fc-control-height-sm': 'size.control.sm',
  '--fc-z-menu': 'z.dropdown',
  '--fc-z-dialog': 'z.modal',
};

/**
 * 不由 ds 供给的 fc Layer 1 变量 —— 每个都要写清理由。
 * 空理由等于「忘了」，脚本会红。
 */
const UNSOURCED = {
  '--fc-primary': 'fc 内部的短别名，跟随 --fc-color-primary，不需要单独指向 token',
  '--fc-color-destructive-hover': 'ds 没有 danger-hover token；补 token 前由 fc 自己算，登记为已知缺口',
  '--fc-color-info': 'ds 没有 info 语义色（现在只有 success/warning/danger）；要用就先在契约里加',
  '--fc-color-overlay': 'ds 的遮罩是组件里写死的 rgba，还没提成 token（Modal 的 backdrop）',
  '--fc-font-sans': 'ds 的字体族在 styles/ds.css 里写死为系统栈，没有 token 化',
  '--fc-font-mono': '同上，ds 没有等宽字体 token',
  '--fc-font-size-xs': 'ds 最小字号是 12px（sm），没有 xs；fc 的 11px 档不在 ds 刻度上',
  '--fc-font-size-2xl': 'ds 最大字号是 20px（xl），没有 2xl',
  '--fc-motion-ease': 'ds 只 token 化了时长，缓动曲线写死在 CSS 里',
  '--fc-focus-ring': 'ds 的焦点环是 2px solid brand，未 token 化',
  '--fc-control-padding-x': 'ds 未 token 化控件内边距（在 ds.css 里按尺寸写）',
  '--fc-z-drawer': 'ds 没有 Drawer 组件，也没有 drawer 层号',
  '--fc-z-bulk': 'ds 没有批量操作条',
  '--fc-skeleton-bg': 'ds 没有 Skeleton 组件',
  '--fc-skeleton-highlight': '骨架屏的扫光色，ds 没有 Skeleton 组件，无对应语义',
  '--fc-skeleton-radius': '骨架屏圆角，跟随组件而不是跟随主题',
  '--fc-spinner-color': 'ds 的 Spinner 直接读 brand，未单独 token 化',
  '--fc-spinner-track': '转圈的底环色，ds 的 Spinner 直接读 border.default，未单独 token 化',
  '--fc-spinner-size': 'ds 的 Spinner 尺寸走组件 size 枚举，不是 CSS 变量',
};

const problems = [];
const lines = [];
for (const [fcVar, tokenPath] of Object.entries(MAP)) {
  const v = val(tokenPath);
  if (v === undefined) problems.push(`${fcVar} 指向不存在的 token：${tokenPath}`);
  else lines.push(`  ${fcVar}: var(--ds-${tokenPath.replace(/\./g, '-').replace(/\$value/, '')});`);

  // 交叉核对：ds 的 CSS 变量名必须真的存在，否则 var() 会静默失效（不报错、只是没颜色）
  const cssName = `--ds-${tokenPath.replace(/\./g, '-')}`;
  const css = readFileSync(join(ROOT, 'generated/tokens.css'), 'utf8');
  if (!css.includes(cssName + ':')) problems.push(`${fcVar} 的桥接目标 ${cssName} 不在 generated/tokens.css 里（var() 会静默失效）`);
}
for (const [k, why] of Object.entries(UNSOURCED)) {
  if (!why || why.trim().length < 4) problems.push(`${k} 登记为「不由 ds 供给」，但没写理由`);
}

/* 反向核对：fc 的 Layer 1 清单如果变长，这里必须跟着长 —— 否则新变量会静默不存在 */
const FC_LAYER1 = readFileSync(join(ROOT, 'docs/fc-layer1.txt'), 'utf8')
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);
const known = new Set([...Object.keys(MAP), ...Object.keys(UNSOURCED)]);
const missing = FC_LAYER1.filter((v) => !known.has(v));
const extra = [...known].filter((v) => !FC_LAYER1.includes(v));
if (missing.length) problems.push(`fc 有 ${missing.length} 个 Layer 1 变量没登记：${missing.join(', ')}`);
if (extra.length) problems.push(`${extra.length} 个登记项在 fc 的 Layer 1 清单里已经不存在：${extra.join(', ')}`);

if (problems.length) {
  console.error(`✗ fc 桥接有 ${problems.length} 处问题：`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

const css = `/* 由 scripts/gen-fc-bridge.mjs 生成，勿手改。
 * 把 facet-components 的 Layer 1 变量指向 @ds token；Layer 2 由 fc 自己派生。
 * 有来源的 ${Object.keys(MAP).length} 个；明确不由 ds 供给的 ${Object.keys(UNSOURCED).length} 个，理由见 generated/fc-bridge.json。
 */
:root, .fc-theme, [data-fc-theme] {
${lines.join('\n')}
}
`;
const out = join(ROOT, 'generated/fc-bridge.css');
const meta = join(ROOT, 'generated/fc-bridge.json');
const check = process.argv.includes('--check');
const payload = JSON.stringify(
  { mapped: Object.keys(MAP).length, unsourced: UNSOURCED, contract: JSON.parse(readFileSync(join(ROOT, 'generated/version.json'), 'utf8')) },
  null,
  2,
);
if (check) {
  const same = existsSync(out) && readFileSync(out, 'utf8') === css && existsSync(meta) && readFileSync(meta, 'utf8') === payload + '\n';
  if (!same) {
    console.error('✗ fc 桥接产物过期：跑 node scripts/gen-fc-bridge.mjs 重新生成');
    process.exit(1);
  }
  console.log(`✓ fc 桥接：${Object.keys(MAP).length} 个 Layer 1 变量指向 ds token，${Object.keys(UNSOURCED).length} 个已登记不由 ds 供给`);
} else {
  writeFileSync(out, css);
  writeFileSync(meta, payload + '\n');
  console.log(`✓ generated/fc-bridge.css：${Object.keys(MAP).length} 个映射 / ${Object.keys(UNSOURCED).length} 个登记缺口（fc Layer 1 共 ${FC_LAYER1.length} 个）`);
}
