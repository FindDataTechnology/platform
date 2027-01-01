#!/usr/bin/env node
/**
 * 生成器：contract/*  ->  generated/*（多 harness 入口 + token 产物 + 机器可读包）
 * 只依赖 node 内置模块。用法：node scripts/gen.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CONTRACT = join(ROOT, 'contract');
const OUT = join(ROOT, 'generated');
const CHEAT_BUDGET = 4096;

const readJson = (rel) => JSON.parse(readFileSync(join(CONTRACT, rel), 'utf8'));
const tokens = readJson('tokens.json');
const darkOverrides = existsSync(join(CONTRACT, 'theme-dark.json')) ? readJson('theme-dark.json') : {};
const conventions = readJson('conventions.json');
const surfaces = readJson('surfaces.json').surfaces;
const components = readdirSync(join(CONTRACT, 'components'))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => readJson(join('components', f)));

/* ---------- 1. 契约校验（CI 闸门） ---------- */
const VALID_DIMS = ['variant', 'size', 'tone', 'status', 'direction', 'gap', 'elevation', 'density', 'orientation'];
const problems = [];
for (const c of components) {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(c.name || '')) problems.push(`${c.name}: 组件名必须 PascalCase`);
  for (const k of ['name', 'status', 'summary', 'impl', 'variants', 'props', 'a11y']) {
    if (c[k] === undefined) problems.push(`${c.name}: 缺少必填字段 ${k}`);
  }
  if (c.a11y && c.a11y.length === 0) problems.push(`${c.name}: a11y 不能为空`);
  for (const dim of Object.keys(c.variants || {})) {
    if (!VALID_DIMS.includes(dim)) problems.push(`${c.name}: 不允许自创枚举维度 "${dim}"（只允许 ${VALID_DIMS.join('/')}）`);
  }
  for (const p of c.props || []) {
    if (!p.name || !p.type || p.required === undefined || !p.description)
      problems.push(`${c.name}: prop ${p.name || '?'} 缺 name/type/required/description，agent 无法判断用法`);
  }
  for (const ap of c.antiPatterns || []) {
    if (!/^[A-Z]{2}-\d{2}$/.test(ap.id)) problems.push(`${c.name}: 反模式 id 必须形如 BT-01，实际 "${ap.id}"`);
  }
}
const names = new Set();
for (const c of components) {
  if (names.has(c.name)) problems.push(`${c.name}: 组件重名`);
  names.add(c.name);
}
/* ---------- 1b. 传感面校验 ----------
 * 每个组件必须声明 telemetry 段：null 不允许（没想清楚就先空着 = 这个组件对 agent 不可见），
 * 只有全局 render/violation 时必须写 note 说明理由，否则「纯展示」会变成偷懒的默认值。
 * 事件里的字段必须在 contract/telemetry.json 的字典里，且不得是 denylist（那是内容，不是结构）。
 */
const telemetryPolicy = existsSync(join(CONTRACT, 'telemetry.json')) ? readJson('telemetry.json') : null;
if (!telemetryPolicy) problems.push('缺少 contract/telemetry.json：组件没有传感面定义');
const T_FIELDS = new Set(Object.keys(telemetryPolicy?.fields || {}));
const T_DENY = new Set((telemetryPolicy?.privacy?.denylist || []).map((x) => x.toLowerCase()));
const T_GLOBAL = new Set(Object.keys(telemetryPolicy?.globalEvents || {}));
for (const c of components) {
  const t = c.telemetry;
  if (!t || typeof t !== 'object') {
    problems.push(`${c.name}: 缺少 telemetry 段（组件必须能被观测）`);
    continue;
  }
  if (!t.events || typeof t.events !== 'object') {
    problems.push(`${c.name}: telemetry.events 必须是对象`);
    continue;
  }
  const declared = Object.keys(t.events);
  for (const ev of declared) {
    if (!/^[a-z][a-z0-9_]*$/.test(ev)) problems.push(`${c.name}: 事件名 "${ev}" 必须 snake_case`);
    if (T_GLOBAL.has(ev)) problems.push(`${c.name}: "${ev}" 是全局事件，不要在每个组件里重复声明`);
    const spec = t.events[ev];
    if (!spec.when) problems.push(`${c.name}.${ev}: 缺 when（什么时候发）`);
    if (!Array.isArray(spec.fields)) problems.push(`${c.name}.${ev}: fields 必须是数组`);
    for (const f of spec.fields || []) {
      if (T_DENY.has(String(f).toLowerCase())) problems.push(`${c.name}.${ev}: 字段 "${f}" 在 denylist 里（那是内容不是结构）`);
      else if (!T_FIELDS.has(f)) problems.push(`${c.name}.${ev}: 字段 "${f}" 不在 telemetry.json 字典里`);
    }
  }
  if (declared.length === 0 && !t.note) problems.push(`${c.name}: 只声明全局事件时必须写 note 说明为什么不需要交互事件`);
  for (const [ev, why] of Object.entries(t.planned || {})) {
    if (declared.includes(ev)) problems.push(`${c.name}.${ev}: 不能同时出现在 events 与 planned 里`);
    if (!why || String(why).length < 8) problems.push(`${c.name}.${ev}: planned 必须写清为什么还没落地`);
  }
}

if (problems.length) {
  console.error('✗ 契约校验失败：');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

/* ---------- 2. token 展开 ---------- */
function walk(node, path, inheritedType, out) {
  if (!node || typeof node !== 'object') return;
  const type = node.$type || inheritedType;
  if ('$value' in node) {
    out.push({ path, value: node.$value, type });
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    walk(v, [...path, k], type, out);
  }
}
const cssName = (path) => '--ds-' + path.join('-');
const camel = (path) =>
  path
    .flatMap((s) => s.split(/[^A-Za-z0-9]+/).filter(Boolean))
    .map((s, i) => (i === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1)))
    .join('');
const flatTokens = [];
walk(tokens, [], null, flatTokens);
const flatDark = [];
walk(darkOverrides, [], null, flatDark);

const cssBlock = (entries) =>
  entries.map((e) => `  ${cssName(e.path)}: ${e.value};`).join('\n');
const tokensCss = `/* AUTO-GENERATED by scripts/gen.mjs — 不要手改，改 contract/tokens.json */\n:root {\n${cssBlock(flatTokens)}\n}\n\n[data-theme="dark"] {\n${cssBlock(flatDark)}\n}\n`;

function nest(entries) {
  const o = {};
  for (const e of entries) {
    let cur = o;
    for (let i = 0; i < e.path.length - 1; i++) {
      cur[e.path[i]] = cur[e.path[i]] || {};
      cur = cur[e.path[i]];
    }
    cur[e.path[e.path.length - 1]] = e.value;
  }
  return o;
}
const tokensTs = `/* AUTO-GENERATED by scripts/gen.mjs — 不要手改 */\nexport const tokens = ${JSON.stringify(nest(flatTokens), null, 2)} as const;\n\nexport const cssVar = {\n${flatTokens
  .map((e) => `  ${camel(e.path)}: 'var(${cssName(e.path)})',`)
  .join('\n')}\n} as const;\n\nexport type TokenName = keyof typeof cssVar;\n`;

/* ---------- 3. 文档片段 ---------- */
const fmtProps = (c) =>
  c.props
    .map((p) => `\`${p.name}\`${p.required ? '*' : ''}: ${p.enum ? p.enum.join('|') : p.type}${p.default !== undefined ? `（默认 ${p.default}）` : ''}`)
    .join('、');

const fmtPropsShort = (c) =>
  c.props.map((p) => (p.enum ? `${p.name}:${p.enum.join('|')}` : `${p.name}${p.required ? '*' : ''}`)).join('、');

const behaveList = components.filter((c) => c.impl && c.impl.behavior).map((c) => c.name).join(' / ');

const compTable = components
  .map((c) => `| ${c.name} | ${c.variants && Object.keys(c.variants).length ? Object.entries(c.variants).map(([k, v]) => `${k}: ${v.join('/')}`).join('；') : '—'} | ${c.summary} |`)
  .join('\n');

const surfaceTable = Object.entries(surfaces)
  .map(([k, s]) => `| \`${k}\` | ${s.title} | ${s.allowed.join(', ')} | 第 ${s.maxRung} 档 |`)
  .join('\n');

const antiList = components
  .flatMap((c) => (c.antiPatterns || []).map((a) => `- **${a.id}**（${c.name}）\`${a.bad}\` → \`${a.good}\`：${a.why}${a.rule ? `（规则 ${a.rule}）` : ''}`))
  .join('\n');

const errTable = conventions.errorCodes
  .map((e) => `| ${e.code} | ${e.severity} | ${e.title} | ${e.fix} |`)
  .join('\n');

const surfaceRules = Object.entries(surfaces)
  .map(
    ([k, s]) =>
      `### ${s.title}（\`${k}\`）\n- 允许：${s.allowed.join(', ')}\n- 模式：${s.pattern}\n- 定制上限：第 ${s.maxRung} 档\n${(s.forbidden || []).map((f) => `- 禁止 ${f.component}：${f.because}`).join('\n')}`
  )
  .join('\n\n');

/* 契约版本：取 contract/releases/ 里最新的那份，让 agent 知道自己对着哪一版写代码 */
const releasesDir = join(CONTRACT, 'releases');
const latestRelease = (() => {
  if (!existsSync(releasesDir)) return null;
  const files = readdirSync(releasesDir).filter((f) => f.endsWith('.json')).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  if (!files.length) return null;
  const f = files[files.length - 1];
  return { version: f.replace('.json', ''), hash: JSON.parse(readFileSync(join(releasesDir, f), 'utf8')).hash };
})();
const contractVersion = latestRelease?.version ?? '0.0.0-unreleased';

const header = `<!-- AUTO-GENERATED by scripts/gen.mjs — 不要手改；改 contract/ 后重新生成 -->`;

const AGENTS = `${header}
# 设计系统使用规则（agent 必读）

你是本仓库的 agent。所有 UI 必须通过 \`${conventions.package}\` 构建。本文件由契约生成，若与代码冲突，以 \`generated/contract.json\` 为准。

契约版本：**${contractVersion}**${latestRelease ? `（hash ${latestRelease.hash}）` : '（尚未冻结版本）'}

## 1. 先查，再写
- 需要某个组件的用法：读 \`generated/contract.json\` 里对应条目（props / variants / a11y / antiPatterns）。
- 不要凭记忆猜 prop 名与枚举值。**猜错 = DS004 错误**。
- 不要在项目里新增"和已有组件长得一样"的组件；先看下面的清单。

## 2. import 纪律
\`\`\`ts
import { Button, Input, FormField, Card, Stack } from '${conventions.package}';
\`\`\`
禁止：${conventions.bannedImports.map((b) => `\`${b}\``).join('、')}。
${conventions.bannedImportNote}

### 2.1 模型的先验不是我们的词：照这张表翻译
你想到 antd 的写法时，正确的写法在右边（DS014 会拦住左边的写法）：
| 你会写 | 我们要 |
|---|---|
${(conventions.priorAliases?.items || []).filter((a) => a.antd !== a.ours).map((a) => {
  const left = a.value === 'true' ? a.antd : `${a.antd}${a.value && a.value !== '*' ? '="' + a.value + '"' : ''}`;
  const right = a.ourValue === 'true' ? a.ours : `${a.ours}="${a.ourValue}"`;
  return `| \`${left}\` | \`${right}\` |`;
}).join('\n')}

## 3. 定制档位（你的上限是第 ${conventions.agentMaxRung} 档）
${conventions.rungs.map((r) => `- 第 ${r.level} 档 ${r.name}：${r.desc}`).join('\n')}
${conventions.agentRungNote}

## 4. 组件清单
| 组件 | 枚举 | 用途 |
|---|---|---|
${compTable}

### props 速览
${components.map((c) => `- **${c.name}**：${fmtProps(c)}`).join('\n')}

## 4.1 行为层（键盘/焦点/ARIA 全部来自底座，禁止自己写）
两条实现路径共用这一份契约：**antd 版**（默认，\`adapters/react/\`，业务代码只 import 适配器）与
**零依赖版**（\`behavior/\` + \`styles/ds.css\`，用于非 React 栈）。下表是零依赖版登记的引擎；
antd 版各组件的底座与版本见 \`contract/components/*.json\` 的 \`impl.base\` / \`impl.baseVersion\`。
| 组件 | 引擎（版本已锁） | 适配器 mounter | 原语 |
|---|---|---|---|
${components.filter((c) => c.impl && c.impl.behavior).map((c) => `| ${c.name} | ${c.impl.behavior.engine}@${c.impl.behavior.engineVersion} | \`${c.impl.behavior.mounter}\` | ${c.impl.behavior.primitive} |`).join('\n')}

antd 版底座（业务代码不直接碰，只经适配器）：
| 组件 | 底座（版本由闸门核对） | 适配器 |
|---|---|---|
${components.filter((c) => c.impl && c.impl.base && c.impl.base !== 'self').map((c) => `| ${c.name} | ${c.impl.base}@${c.impl.baseVersion} | \`${c.impl.adapter}\` |`).join('\n')}

规则：
- **不要重新实现交互状态机**：键盘模型、焦点顺序、aria 组合、定位算法都归引擎。你只写视觉层（CSS）和渲染（把 api 给的 props 铺上去）。
- 弹层必须用 Modal；用 div 手写带 role="dialog" 的弹层会被 DS011 拦下。
- 选择器必须用 Select；自己拼 combobox 的 aria-expanded/aria-controls 会被 DS012 拦下。
- DOM 结构必须保持引擎的 anatomy（\`data-part="content|trigger|item|tableBody|…"\`）；结构改错，闸门（check.mjs）会报"mounter 未注册"或行为验收失败。
- 新增带行为的组件时：先在 \`behavior/src/behavior.js\` 注册 mounter，再到契约里写 engine + engineVersion，**版本要对得上 package.json**，否则闸门报错。

## 5. 页面类型约束（越界 = DS006）
| key | 页面 | 允许的组件 | 定制上限 |
|---|---|---|---|
${surfaceTable}

${surfaceRules}

## 6. 反模式（照抄会被 lint 拦下）
${antiList}

## 7. 错误码与自愈
| 码 | 级别 | 含义 | 怎么改 |
|---|---|---|---|
${errTable}

写完必须自查：
\`\`\`bash
node scripts/lint.mjs <你改的文件>
\`\`\`
lint 输出 JSON（\`--json\`）时，按 \`code\` 与 \`fix\` 自行修复后重跑，直到 0 error。不要通过加 \`!important\`、写死颜色、或把组件拆成 div 来"解决"报错。

## 8. 你必须停下来问人的情况
- 需要第 3、4 档定制（重写 CSS / swizzle 源码）
- 契约里没有的组件或 props
- 页面类型不属于 \`settings\` / \`list\` / \`detail\`
`;

const CHEAT = `${header}
# DS 速查（${Buffer.byteLength('x') > 0 ? '' : ''}预算 ${CHEAT_BUDGET}B）

import: \`${conventions.package}\`。禁止直连 ${conventions.bannedImports.join(' ')}。
禁止：写死颜色(DS001)/写死px(DS002)/!important(DS003)/猜variant(DS004)/图标按钮无label(DS005)/越界组件(DS006)/直连底座(DS007)/裸Input(DS008)/未登记组件(DS013)/用底座的词(DS014)。

你会想到 antd 的词，翻译过来再写（DS014 会拦）：
${(conventions.priorAliases?.items || []).filter((a) => a.antd !== a.ours).slice(0, 8).map((a) => {
  const left = a.value === 'true' ? a.antd : `${a.antd}=${a.value === '*' ? '?' : a.value}`;
  const right = a.ourValue === 'true' ? a.ours : `${a.ours}=${a.ourValue}`;
  return `${left}→${right}`;
}).join('  ')}

组件（*=必填）：
${components.map((c) => `- ${c.name}(${fmtPropsShort(c)})`).join('\n')}

行为层（键盘/焦点已实现，别自己写）：${behaveList}

页面类型：
${Object.entries(surfaces).map(([k, s]) => `- ${k}: ${s.allowed.join(',')}`).join('\n')}
越界用组件=DS006。

反模式要点：
- 一屏只有一个 primary；导航用 Link 不用 Button
- danger 只给删除/不可逆
- placeholder 不能当 label，Input 必须包 FormField
- 不自己写 <input>/<button>，不拼 div 复刻组件

定制：agent 最高第 ${conventions.agentMaxRung} 档（className，不改布局间距）。要改样式先改 token。

自查：\`node scripts/lint.mjs <file>\`，按 code+fix 修到 0 error。
`;

/* ---------- 4. 写出 ----------
 * 只清自己的产物：generated/ 里还有 gen-antd.mjs 写的 antd-theme*.json 与 react-props.ts。
 * 早先这里 rmSync 整个目录，导致单跑 `ds gen` 会把 react-props.ts 删掉、tsc 立刻找不到类型 ——
 * 「生成器互相踩」是最难查的一类红，宁可多写四行。
 */
const OWN = [
  'tokens.css',
  'tokens.ts',
  'contract.json',
  'version.json',
  'AGENTS.md',
  'CLAUDE.md',
  'cheat-sheet.md',
  'telemetry.ts',
  '.cursor',
  '.github',
];
for (const rel of OWN) rmSync(join(OUT, rel), { recursive: true, force: true });
const write = (rel, content) => {
  const p = join(OUT, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  return { rel, bytes: Buffer.byteLength(content) };
};

const bundle = {
  generatedAt: new Date().toISOString(),
  contractVersion,
  contractHash: latestRelease?.hash ?? null,
  package: conventions.package,
  agentMaxRung: conventions.agentMaxRung,
  tokens: Object.fromEntries(flatTokens.map((e) => [cssName(e.path), e.value])),
  components,
  surfaces,
  conventions,
};
const claude = `# 设计系统\n\n@AGENTS.md\n`;

/* 传感面的机器可读面：运行时用它做「野生 prop / 未声明枚举」检测，闸门用它做双向对账。
 * 生成而不是手写，是因为它必须与契约同版本；手写的那份迟早与契约漂开，而漂开的运行时不报错。 */
const tEvents = Object.fromEntries(
  components.map((c) => [c.name, [...T_GLOBAL, ...Object.keys(c.telemetry.events)]]),
);
const tProps = Object.fromEntries(components.map((c) => [c.name, (c.props || []).map((p) => p.name)]));
const tReq = Object.fromEntries(
  components.map((c) => [c.name, (c.props || []).filter((p) => p.required).map((p) => p.name)]),
);
const tVariants = Object.fromEntries(
  components.filter((c) => c.variants && Object.keys(c.variants).length).map((c) => [c.name, c.variants]),
);
const telemetryTs = `// 自动生成（scripts/gen.mjs）——勿手改。来源：contract/telemetry.json + contract/components/*.json
export const TELEMETRY_SCHEMA = ${telemetryPolicy.schemaVersion};
export const GLOBAL_EVENTS = ${JSON.stringify([...T_GLOBAL])} as const;
export const DENY_FIELDS = new Set(${JSON.stringify([...T_DENY])});
export const EVENTS: Record<string, readonly string[]> = ${JSON.stringify(tEvents, null, 2)};
export const PROPS: Record<string, readonly string[]> = ${JSON.stringify(tProps, null, 2)};
export const REQ: Record<string, readonly string[]> = ${JSON.stringify(tReq, null, 2)};
export const VARIANTS: Record<string, Record<string, readonly string[]>> = ${JSON.stringify(tVariants, null, 2)};
`;


const results = [
  write('tokens.css', tokensCss),
  write('tokens.ts', tokensTs),
  write('contract.json', JSON.stringify(bundle, null, 2)),
  write('version.json', JSON.stringify({ contractVersion, contractHash: latestRelease?.hash ?? null }, null, 2)),
  write('AGENTS.md', AGENTS),
  write('CLAUDE.md', claude),
  write('.cursor/rules/design-system.mdc', `---\ndescription: 设计系统使用规则（自动生成）\nglobs: ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.ts"]\nalwaysApply: true\n---\n\n${CHEAT}`),
  write('.github/copilot-instructions.md', CHEAT),
  write('cheat-sheet.md', CHEAT),
  write('telemetry.ts', telemetryTs),
];

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length));
console.log('✓ 契约校验通过（' + components.length + ' 个组件，' + Object.keys(surfaces).length + ' 种页面类型）');
console.log('\n产物：');
for (const r of results) console.log('  ' + pad(r.rel, 34) + r.bytes + ' B');

const cheat = results.find((r) => r.rel === 'cheat-sheet.md');
if (cheat.bytes > CHEAT_BUDGET) {
  console.error(`\n✗ cheat-sheet 超出预算：${cheat.bytes} B > ${CHEAT_BUDGET} B（纯对话场景只能贴这些，必须压缩）`);
  process.exit(1);
}
console.log(`\n  cheat-sheet 预算：${cheat.bytes} / ${CHEAT_BUDGET} B`);
