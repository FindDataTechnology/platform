#!/usr/bin/env node
/**
 * 第五个闸门：适配器闸门。
 *
 * 它守的不是「代码风格」，而是三件会静默腐坏的事：
 *   1. 生成物过期 —— antd 主题 / props 类型是 tokens 与契约的产物，过期就等于皮肤与契约脱钩。
 *   2. import 越界 —— 业务代码直接 import "antd"，契约立刻作废（antd 有 200 个 prop，agent 一定会用）。
 *   3. 版本说谎 —— 契约写 6.7.4、装的却是别的，视觉回归基线就失去意义。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const ok = [];
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
/** 判据只看代码，不看注释 —— 否则文件头里解释规则的那行字会把规则自己判成违规 */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const pkg = JSON.parse(read('package.json'));
const deps = { ...pkg.dependencies, ...pkg.devDependencies };

/* ---------- 1. 生成物必须是「重新生成就一模一样」 ---------- */
const before = ['generated/antd-theme.json', 'generated/antd-theme-dark.json', 'generated/react-props.ts'].map(read);
execFileSync(process.execPath, [join(ROOT, 'scripts/gen-antd.mjs')], { stdio: 'pipe' });
const after = ['generated/antd-theme.json', 'generated/antd-theme-dark.json', 'generated/react-props.ts'].map(read);
const stale = before.map((b, i) => (b === after[i] ? null : i)).filter((i) => i !== null);
if (stale.length) {
  problems.push(`[gen] 生成物过期：${stale.map((i) => ['antd-theme.json', 'antd-theme-dark.json', 'react-props.ts'][i]).join(', ')}（契约改了但没 gen）`);
} else {
  ok.push('生成物：antd 主题 × 2 + react props 类型，重生成后逐字节一致');
}

/* ---------- 2. antd 只允许出现在 adapters/ ---------- */
const walk = (dir, out = []) => {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'out' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?|mjs)$/.test(f)) out.push(p);
  }
  return out;
};
const files = walk(ROOT);
const IMPORT_ANTD = /(?:from\s+|require\()\s*['"]antd(?:\/[^'"]*)?['"]/g;
const leaks = [];
for (const f of files) {
  const rel = relative(ROOT, f).split('\\').join('/');
  if (rel.startsWith('adapters/')) continue;
  // 只扫业务代码。scripts/ 是工具链（它自己的脚手架模板里就含 import "antd" 这行字），
  // 这条规则的意图是「业务不得直连底座」，不是「全文不许出现 antd 这个词」。
  if (rel.startsWith('scripts/') || rel.startsWith('packs/') || rel.startsWith('generated/') || rel.startsWith('behavior/src/')) continue;
  // examples/ 是 lint 的红样本，故意写错（其中就包括直接 import antd 这一条），不算越界
  if (rel.startsWith('examples/')) continue;
  if (IMPORT_ANTD.test(readFileSync(f, 'utf8'))) leaks.push(rel);
}
if (leaks.length) problems.push(`[DS007] 底座越界：${leaks.join(', ')} 直接 import 了 antd（业务代码只能用 adapters/）`);
else ok.push(`底座越界：${files.length} 个源文件里，antd 只出现在 adapters/`);

/* ---------- 3. 契约声明的底座必须真的装着、适配器必须真的在 ---------- */
const comps = readdirSync(join(ROOT, 'contract/components'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(read(`contract/components/${f}`)));
let based = 0;
/** 自有组件的实现文件（base:"self"）。早先这里直接 continue，导致 FormField「契约有、代码无」跑了很久没红。 */
const SELF_FILES = ['adapters/react/patterns.tsx', 'adapters/react/commodity.tsx', 'adapters/react/provider.tsx'];
for (const c of comps) {
  const impl = c.impl ?? {};
  if (!impl.base || impl.base === 'self') {
    const found = SELF_FILES.some((f) => existsSync(join(ROOT, f)) && new RegExp(`export function ${c.name}(?![\\w$])`).test(read(f)));
    if (!found) problems.push(`[${c.name}] 契约声明为自有组件，但 adapters/ 里找不到 export function ${c.name}（契约与实现脱钩）`);
    continue;
  }
  based++;
  const ver = deps[impl.base];
  if (!ver) problems.push(`[${c.name}] 契约声明底座 ${impl.base}，但 package.json 里没有它`);
  else if (ver !== impl.baseVersion) problems.push(`[${c.name}] 契约写 ${impl.base}@${impl.baseVersion}，实际装的是 ${ver}`);
  if (!impl.adapter || !existsSync(join(ROOT, impl.adapter))) {
    problems.push(`[${c.name}] 契约声明的适配器不存在：${impl.adapter ?? '(未填)'}`);
    continue;
  }
  const src = strip(read(impl.adapter));
  if (!/from '\.\.\/\.\.\/generated\/react-props'/.test(src) && !/from "\.\.\/\.\.\/generated\/react-props"/.test(src)) {
    problems.push(`[${c.name}] 适配器 ${impl.adapter} 没有引用生成出来的 props 类型（等于自己另造了一套 API）`);
  }
  if (/\.\.\.(rest|props)\b/.test(src)) problems.push(`[${c.name}] 适配器出现了 {...rest} 透传 —— 透传一次，契约就废了`);
  if (!new RegExp(`export function ${c.name}\\b`).test(src) && !new RegExp(`export const ${c.name}\\b`).test(src))
    problems.push(`[${c.name}] 适配器里没有导出同名组件`);
}
ok.push(`底座登记：${based} 个组件声明了 antd 底座，版本与 package.json 一致，适配器均存在且只吃生成的 props`);

/* ---------- 4. 我们自己拥有的组件必须真的是自己写的 ---------- */
const OURS = comps.filter((c) => (c.impl ?? {}).base === 'self').map((c) => c.name);
for (const name of OURS) {
  const c = comps.find((x) => x.name === name);
  if (!c) continue;
  if (c.impl?.base && c.impl.base !== 'self') problems.push(`[${name}] 标记为自有组件，却声明了外部底座 ${c.impl.base}`);
  const src = read('adapters/react/patterns.tsx');
  if (!new RegExp(`export function ${name}\\b`).test(src)) problems.push(`[${name}] patterns.tsx 里找不到它`);
}
ok.push(`自有组件：${OURS.length} 个（${OURS.join(' / ')}）都真的在 adapters/ 里有实现（antd 没有这些语义，或契约要求更窄）`);

for (const o of ok) console.log('  ✓ ' + o);
if (problems.length) {
  console.log(`\n✗ 适配器闸门发现 ${problems.length} 处问题：`);
  for (const p of problems) console.log('  - ' + p);
  process.exit(1);
}
console.log('\n✓ 适配器层自洽：皮肤由契约生成、底座只在 adapters/ 出现、版本与契约一致');
