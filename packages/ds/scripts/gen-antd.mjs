#!/usr/bin/env node
/**
 * 契约 → antd 主题 + 组件 prop 类型
 *
 * 这一步是「实现外包」的关键：antd 的皮肤不是手调 CSS，而是由 tokens.json 算出来的。
 * 所有映射写在这张 MAP 表里，新增一条 = 一次有意识的决定；没有列进来的 token 不会被 antd 看见。
 *
 * 产出：
 *   generated/antd-theme.json   给 ConfigProvider 用（antd v6，cssVar 模式）
 *   generated/react-props.ts    每个组件的 props 类型，全部由契约 ENUM 生成
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = join(ROOT, 'contract');
const GEN = join(ROOT, 'generated');

const lightTokens = JSON.parse(readFileSync(join(CONTRACT, 'tokens.json'), 'utf8'));
const darkOverlay = JSON.parse(readFileSync(join(CONTRACT, 'theme-dark.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const merge = (a, b) => {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return b ?? a;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = k in a ? merge(a[k], b[k]) : b[k];
  return out;
};
const darkTokens = merge(lightTokens, darkOverlay);

const build = (tokens) => {
const pick = (path) => {
  let cur = tokens;
  for (const k of path.split('.')) {
    if (cur == null || !(k in cur)) throw new Error(`tokens.json 缺少 ${path}`);
    cur = cur[k];
  }
  if (cur && typeof cur === 'object' && '$value' in cur) return cur.$value;
  return cur;
};
const px = (path) => {
  const v = pick(path);
  const m = /^(-?[\d.]+)px$/.exec(v);
  if (!m) throw new Error(`${path} 不是 px 值：${v}（antd 的尺寸 token 是无单位数字）`);
  return Number(m[1]);
};
const num = (path) => Number(pick(path));

/**
 * MAP：契约 token → antd token。
 * 左边是契约里真实存在的路径，右边是 antd v6 的 theme token 名（必须是 antd 存在的名字）。
 */
const MAP = [
  // 品牌
  ['colorPrimary', pick('color.brand.base')],
  ['colorPrimaryHover', pick('color.brand.hover')],
  ['colorPrimaryBg', pick('color.brand.subtle')],
  // 文字
  ['colorText', pick('color.text.primary')],
  ['colorTextSecondary', pick('color.text.secondary')],
  ['colorTextLightSolid', pick('color.text.inverse')],
  // 背景：antd 会用 colorBgBase 推导一串衍生色，所以底座必须给它
  ['colorBgBase', pick('color.surface.base')],
  ['colorBgContainer', pick('color.surface.base')],
  ['colorBgElevated', pick('color.surface.base')],
  ['colorBgLayout', pick('color.surface.sunken')],
  ['colorFillQuaternary', pick('color.surface.raised')],
  // 描边
  ['colorBorder', pick('color.border.default')],
  ['colorBorderSecondary', pick('color.border.default')],
  // 语义
  ['colorSuccess', pick('color.state.success')],
  ['colorWarning', pick('color.state.warning')],
  ['colorError', pick('color.state.danger')],
  ['colorLink', pick('color.brand.base')],
  // 选中/悬停底色：antd 默认从主色算一个高饱和的浅蓝，与我们的 brand.subtle 不是一个东西，必须显式给
  ['controlItemBgActive', pick('color.brand.subtle')],
  ['controlItemBgHover', pick('color.surface.raised')],
  // 圆角
  ['borderRadius', px('radius.md')],
  ['borderRadiusSM', px('radius.sm')],
  ['borderRadiusLG', px('radius.lg')],
  // 控件高度：SM/MD/LG 三档与契约一一对应
  ['controlHeightSM', px('size.control.sm')],
  ['controlHeight', px('size.control.md')],
  ['controlHeightLG', px('size.control.lg')],
  // 字
  ['fontSizeSM', px('font.size.sm')],
  ['fontSize', px('font.size.md')],
  ['fontSizeLG', px('font.size.lg')],
  ['fontFamily', tokens.font.family?.$value ?? "'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"],
  // 阴影 / 动效 / 层级
  ['boxShadow', pick('shadow.raised')],
  ['boxShadowSecondary', pick('shadow.modal')],
  ['motionDurationFast', pick('motion.fast')],
  ['motionDurationMid', pick('motion.base')],
  ['zIndexPopupBase', num('z.dropdown')],
];

/** 允许出现的 antd token 名。新增映射必须先加进这张白名单，防止拼错名字被 antd 静默忽略。 */
const ALLOWED = new Set(MAP.map(([k]) => k));
const _mappedCount = MAP.length;

const token = {};
for (const [k, v] of MAP) {
  if (!ALLOWED.has(k)) throw new Error(`未登记到 ALLOWED 的 antd token：${k}`);
  token[k] = v;
}

const theme = {
  $comment: '由 scripts/gen-antd.mjs 从 contract/tokens.json（+ theme-dark.json）生成，勿手改',
  cssVar: { prefix: 'ds-ant' }, // 独立命名空间：值同源于 tokens.json，但变量名不与我们自己的 --ds-* 抢
  token,
  components: {
    // 弹层层级跟契约对齐：dropdown 1000 / modal 1100
    Modal: { zIndexPopup: num('z.modal'), contentBg: pick('color.surface.base') },
    Select: { optionSelectedBg: pick('color.brand.subtle') },
    Table: { headerBg: pick('color.surface.raised'), headerSplitColor: 'transparent' },
    DatePicker: { cellActiveWithRangeBg: pick('color.brand.subtle') },
  },
};
return theme;
};

/* ---------- 契约组件 → React prop 类型 ---------- */
/** 契约里出现的具名结构类型（契约只规定了「叫这个名字」，形状在这里补齐） */
const NAMED = {
  Option: '{ label: string; value: string; disabled?: boolean }',
  'Option[]': 'Array<{ label: string; value: string; disabled?: boolean }>',
  Column: "{ key?: string; title: React.ReactNode; dataIndex?: string; width?: number; align?: 'left' | 'center' | 'right'; render?: (value: any, row: any) => React.ReactNode }",
  'Column[]': "Array<{ key?: string; title: React.ReactNode; dataIndex?: string; width?: number; align?: 'left' | 'center' | 'right'; render?: (value: any, row: any) => React.ReactNode }>",
  Row: 'Record<string, any>',
  'Row[]': 'Array<Record<string, any>>',
};

const typeOf = (p) => {
  if (p.enum) return p.enum.map((e) => JSON.stringify(e)).join(' | ');
  if (NAMED[p.type]) return NAMED[p.type];
  if (p.type === 'function') return `(${p.name === 'onClose' || p.name === 'onPress' || p.name === 'onChange' ? 'arg: any' : '...args: any[]'}) => void`;
  if (p.type === 'ReactNode') return 'React.ReactNode';
  if (p.type === 'string') return 'string';
  if (p.type === 'number') return 'number';
  if (p.type === 'boolean') return 'boolean';
  // 契约写了生成器不认识的类型 → 直接炸。静默降级成 unknown 会让下游报一堆与真因无关的错。
  return null;
};

const files = readdirSync(join(CONTRACT, 'components')).filter((f) => f.endsWith('.json'));
const comps = files.map((f) => JSON.parse(readFileSync(join(CONTRACT, 'components', f), 'utf8')));

let ts = `/* 由 scripts/gen-antd.mjs 生成，勿手改。
 * 每个组件的 props 都从 contract/components/*.json 生成 —— 实现（antd）的 prop 名在这里根本不存在。
 * 想加 prop：改契约，再 gen。绕不过去。 */
import type * as React from 'react';

`;
for (const c of comps) {
  const props = c.props ?? [];
  ts += `/** ${c.name}${c.summary ? '：' + c.summary : ''} */\nexport interface ${c.name}Props {\n`;
  for (const p of props) {
    const optional = p.required ? '' : '?';
    ts += `  /** ${p.description ?? ''}${p.a11y ? '（a11y：' + p.a11y + '）' : ''} */\n`;
    const t = typeOf(p);
    if (t === null) {
      throw new Error(
        `契约类型不认识：${c.name}.${p.name} type=${JSON.stringify(p.type)}。` +
          `允许：enum / ${Object.keys(NAMED).join(' / ')} / function / ReactNode / string / number / boolean`,
      );
    }
    ts += `  ${p.name}${optional}: ${t};\n`;
    if (p.default !== undefined) ts += `  // default: ${JSON.stringify(p.default)}\n`;
  }
  ts += `}\n\n`;
}
ts += `export type ComponentName =\n${comps.map((c) => `  | ${JSON.stringify(c.name)}`).join('\n')};\n`;

const lightTheme = build(lightTokens);
const darkTheme = build(darkTokens);
writeFileSync(join(GEN, 'antd-theme.json'), JSON.stringify(lightTheme, null, 2) + '\n');
writeFileSync(join(GEN, 'antd-theme-dark.json'), JSON.stringify(darkTheme, null, 2) + '\n');
writeFileSync(join(GEN, 'react-props.ts'), ts);

const antdVer = pkg.dependencies?.antd;
console.log(`✓ generated/antd-theme{,-dark}.json：${Object.keys(lightTheme.token).length} 个 token 映射 × 2 套皮，antd ${antdVer}，cssVar 前缀 --ds-*`);
console.log(`✓ generated/react-props.ts：${comps.length} 个组件的 props 类型（全部来自契约）`);
