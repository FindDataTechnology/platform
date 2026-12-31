#!/usr/bin/env node
/**
 * 漂移闸门：契约 ↔ CSS ↔ 页面类型 ↔ demo 四方一致。
 * 用法：node scripts/check.mjs [--json]
 * 退出码 1 = 有漂移（CI 必须挂）
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CONTRACT = join(ROOT, 'contract');
const readJson = (rel) => JSON.parse(readFileSync(join(CONTRACT, rel), 'utf8'));

const components = readdirSync(join(CONTRACT, 'components'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => readJson(join('components', f)));
const surfaces = readJson('surfaces.json').surfaces;
const css = readFileSync(join(ROOT, 'styles/ds.css'), 'utf8');

const problems = [];
const ok = [];

/* 1. 每个组件必须有唯一 cssClass */
const classToComp = new Map();
for (const c of components) {
  const cls = c.impl?.cssClass;
  if (!cls) {
    problems.push(`[契约] ${c.name} 缺 impl.cssClass，无法做视觉层校验`);
    continue;
  }
  if (classToComp.has(cls)) problems.push(`[契约] ${cls} 被 ${classToComp.get(cls)} 和 ${c.name} 重复使用`);
  classToComp.set(cls, c.name);
}

/* 2. 契约变体 → CSS 选择器（缺一个就报） */
// 运行时状态属性，不属于对外 API 维度；新增一个等于放宽一类校验，须是有意识的决定
const STATE_ATTRS = new Set(['open', 'active', 'selected', 'outside', 'ready']);
const cssSelectors = new Set();
for (const m of css.matchAll(/\.(ds-[a-zA-Z0-9_-]+)\[data-([a-zA-Z]+)="([^"]+)"\]/g)) {
  // 只校验组件根类的变体；__xxx 内部状态（active/outside）与 STATE_ATTRS 不属于契约维度
  if (!classToComp.has(m[1])) continue;
  if (STATE_ATTRS.has(m[2])) continue;
  cssSelectors.add(`${m[1]}|${m[2]}|${m[3]}`);
}
const expected = new Set();
for (const c of components) {
  const cls = c.impl?.cssClass;
  if (!cls) continue;
  for (const [dim, vals] of Object.entries(c.variants || {})) {
    for (const v of vals) expected.add(`${cls}|${dim}|${v}`);
  }
}
for (const key of expected) {
  if (!cssSelectors.has(key)) {
    const [cls, dim, v] = key.split('|');
    problems.push(`[视觉层] 契约声明了 ${classToComp.get(cls)}.${dim}="${v}"，但 CSS 没有对应选择器 .${cls}[data-${dim}="${v}"]`);
  }
}
for (const key of cssSelectors) {
  if (!expected.has(key)) {
    const [cls, dim, v] = key.split('|');
    problems.push(`[视觉层] CSS 有 .${cls}[data-${dim}="${v}"]，但契约里没有这个变体（实现漂移于契约）`);
  }
}
if (!problems.length) ok.push(`契约↔CSS：${expected.size} 个变体选择器全部对齐`);

/* 3. 页面类型只能引用已存在的组件 */
const names = new Set(components.map((c) => c.name));
for (const [key, s] of Object.entries(surfaces)) {
  for (const a of s.allowed) if (!names.has(a)) problems.push(`[页面类型] ${key} 允许了不存在的组件 ${a}`);
  for (const f of s.forbidden || []) if (!names.has(f.component)) problems.push(`[页面类型] ${key} 禁止了不存在的组件 ${f.component}`);
}
ok.push(`页面类型：${Object.keys(surfaces).length} 种，引用组件全部存在`);

/* 3.5 声明了行为的组件：机器必须在适配器里注册，且引擎版本要与 package.json 一致 */
const mounterSrc = readFileSync(join(ROOT, 'behavior/src/behavior.js'), 'utf8');
const registry = (mounterSrc.match(/const MOUNTERS = \{([^}]*)\}/) || [, ''])[1];
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
let behaveCount = 0;
for (const c of components) {
  const b = c.impl && c.impl.behavior;
  if (!b) continue;
  behaveCount++;
  if (!registry.includes(`${b.mounter}:`)) {
    problems.push(`[行为层] ${c.name} 声明 mounter=${b.mounter}，但适配器里没有注册（agent 会以为有行为）`);
  }
  const installed = deps[b.engine];
  if (!installed) {
    problems.push(`[行为层] ${c.name} 声明引擎 ${b.engine}，但 package.json 里没有这个依赖`);
  } else if (installed !== b.engineVersion) {
    problems.push(`[行为层] ${c.name} 契约写 ${b.engine}@${b.engineVersion}，实际安装 ${installed}`);
  }
}
if (behaveCount) ok.push(`行为层：${behaveCount} 个组件挂到 Zag 机器上（版本已核对）`);

/* 4. demo 只使用已定义的类名 */
const demoPath = join(ROOT, 'demo/index.html');
if (existsSync(demoPath)) {
  const html = readFileSync(demoPath, 'utf8');
  const used = new Set();
  for (const m of html.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c.startsWith('ds-')) used.add(c);
  for (const cls of used) {
    const root = cls.split('__')[0];
    if (!classToComp.has(root) && !css.includes('.' + cls)) {
      problems.push(`[demo] 使用了未定义的类 ${cls}（既不是组件根类，也不在 CSS 里）`);
    }
  }
  ok.push(`demo：引用 ${used.size} 个类名，全部有定义`);
} else {
  ok.push('demo：无示例页，跳过');
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, checks: ok }, null, 2));
} else {
  for (const o of ok) if (!problems.length) console.log('  ✓ ' + o);
  if (problems.length) {
    console.log(`\n✗ 发现 ${problems.length} 处漂移：`);
    for (const p of problems) console.log('  - ' + p);
  } else {
    console.log('\n✓ 契约 / 视觉层 / 页面类型 / demo 四方一致');
  }
}
process.exit(problems.length ? 1 : 0);
