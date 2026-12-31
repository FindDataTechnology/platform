#!/usr/bin/env node
/**
 * 契约版本（semver）：把「契约变了」从口头约定变成可判定的 diff。
 *
 * 组件库用久了，最贵的错误不是写错样式，是**悄悄改契约**：
 * 删掉一个 prop、把 size 的枚举收窄、把必填改成可选。用的人不会知道，直到线上崩。
 *
 * 判据（按 semver 的语义，不是按心情）：
 *   major  删组件 / 删 prop / prop 类型变了 / 必填变可选或反之 / 枚举取值被删 / 新增枚举维度
 *   minor  新增组件 / 新增 prop（可选）/ 枚举取值新增 / 新增变体维度取值
 *   patch  只改描述、a11y 说明、antiPatterns 文案
 *
 * 用法：
 *   node scripts/contract-version.mjs diff           人和 agent 看的报告
 *   node scripts/contract-version.mjs diff --check    给闸门用：与最新发布快照不一致就退 1
 *   node scripts/contract-version.mjs snapshot 0.5.0  冻结当前契约为一个版本
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = join(ROOT, 'contract');
const RELEASES = join(CONTRACT, 'releases');
const args = process.argv.slice(2);
const mode = args[0];
const check = args.includes('--check');
const jsonOut = args.includes('--json');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const components = readdirSync(join(CONTRACT, 'components'))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => readJson(join(CONTRACT, 'components', f)));

const snapshotOf = () => ({
  components: Object.fromEntries(components.map((c) => [c.name, c])),
  conventions: readJson(join(CONTRACT, 'conventions.json')),
  tokens: readJson(join(CONTRACT, 'tokens.json')),
});
const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);

const current = snapshotOf();
const currentHash = hashOf(current);

const latest = () => {
  if (!existsSync(RELEASES)) return null;
  const files = readdirSync(RELEASES).filter((f) => f.endsWith('.json'));
  if (!files.length) return null;
  const sorted = files
    .map((f) => ({ f, v: f.replace('.json', '') }))
    .sort((a, b) => a.v.localeCompare(b.v, undefined, { numeric: true }));
  const top = sorted[sorted.length - 1];
  return { version: top.v, ...readJson(join(RELEASES, top.f)) };
};

/* ---------- 逐组件比较 ---------- */
const changes = [];
const push = (level, what, detail) => changes.push({ level, what, detail });

const cmpProps = (name, before = [], after = []) => {
  const b = new Map(before.map((p) => [p.name, p]));
  const a = new Map(after.map((p) => [p.name, p]));
  for (const [k, p] of a) {
    if (!b.has(k)) push('minor', `${name}.${k}`, `新增 prop（${p.type}）`);
    else {
      const old = b.get(k);
      if (old.type !== p.type) {
        // 契约里显式标了 compat:"widening" 的，是「类型放宽」：老代码照样编译，
        // 只是新代码能写更多。它不该把版本推到 major —— 但必须由人显式声明，不许工具自己猜。
        if (p.compat === 'widening') push('minor', `${name}.${k}`, `类型放宽 ${old.type} → ${p.type}（compat: widening）`);
        else push('major', `${name}.${k}`, `类型 ${old.type} → ${p.type}`);
      }
      if (old.required !== p.required) push('major', `${name}.${k}`, `required ${old.required} → ${p.required}`);
      if (old.description !== p.description) push('patch', `${name}.${k}`, '描述变更');
    }
  }
  for (const k of b.keys()) if (!a.has(k)) push('major', `${name}.${k}`, '删除 prop');
};

const cmpVariants = (name, before = {}, after = {}) => {
  for (const dim of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const bv = new Set(Array.isArray(before[dim]) ? before[dim] : []);
    const av = new Set(Array.isArray(after[dim]) ? after[dim] : []);
    if (!before[dim]) {
      push('major', `${name}.variants.${dim}`, '新增枚举维度');
      continue;
    }
    if (!after[dim]) {
      push('major', `${name}.variants.${dim}`, '删除枚举维度');
      continue;
    }
    for (const v of av) if (!bv.has(v)) push('minor', `${name}.variants.${dim}`, `新增取值 ${v}`);
    for (const v of bv) if (!av.has(v)) push('major', `${name}.variants.${dim}`, `删除取值 ${v}`);
  }
};

function diffAgainst(release) {
  const before = release.components || {};
  const after = current.components;
  for (const name of Object.keys(after)) {
    if (!before[name]) {
      push('minor', name, '新增组件');
      continue;
    }
    cmpProps(name, before[name].props, after[name].props);
    cmpVariants(name, before[name].variants, after[name].variants);
    if (before[name].status !== after[name].status) push('minor', name, `status ${before[name].status} → ${after[name].status}`);
    if (before[name].summary !== after[name].summary) push('patch', name, 'summary 变更');
    if (JSON.stringify(before[name].a11y) !== JSON.stringify(after[name].a11y)) push('patch', name, 'a11y 说明变更');
  }
  for (const name of Object.keys(before)) if (!after[name]) push('major', name, '删除组件');

  if (release.conventions?.errorCodes && current.conventions?.errorCodes) {
    const b = release.conventions.errorCodes;
    const a = current.conventions.errorCodes;
    for (const k of Object.keys(a)) if (!b[k]) push('minor', `errorCodes.${k}`, '新增错误码');
    for (const k of Object.keys(b)) if (!a[k]) push('major', `errorCodes.${k}`, '删除错误码');
  }
}

const bump = (_level) => {
  if (!changes.length) return 'patch';
  if (changes.some((c) => c.level === 'major')) return 'major';
  if (changes.some((c) => c.level === 'minor')) return 'minor';
  return 'patch';
};

const nextVersion = (v) => {
  const [maj, min, pat] = v.split('.').map(Number);
  switch (bump()) {
    case 'major':
      return `${maj + 1}.0.0`;
    case 'minor':
      return `${maj}.${min + 1}.0`;
    default:
      return `${maj}.${min}.${pat + 1}`;
  }
};

/* ---------- 子命令 ---------- */
if (mode === 'snapshot') {
  const version = args[1];
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    console.error('用法：node scripts/contract-version.mjs snapshot <major.minor.patch>');
    process.exit(2);
  }
  mkdirSync(RELEASES, { recursive: true });
  writeFileSync(
    join(RELEASES, `${version}.json`),
    JSON.stringify({ version, ts: new Date().toISOString(), hash: currentHash, ...current }, null, 2) + '\n',
  );
  console.log(`✓ 已冻结契约 ${version}（hash ${currentHash}，${Object.keys(current.components).length} 个组件）`);
  process.exit(0);
}

const rel = latest();
const same = rel && rel.hash === currentHash;
if (rel && !same) diffAgainst(rel);

const effective = bump();
const next = rel ? nextVersion(rel.version) : '0.1.0';
const counts = { major: 0, minor: 0, patch: 0 };
for (const c of changes) counts[c.level]++;

if (jsonOut) {
  console.log(JSON.stringify({ currentHash, release: rel ? { version: rel.version, hash: rel.hash } : null, same, changes, effective, next }, null, 2));
} else if (same) {
  console.log(`✓ 契约与 ${rel.version} 一致（hash ${currentHash}，${Object.keys(current.components).length} 个组件）`);
} else {
  console.log(`契约相对 ${rel ? rel.version : '（无发布快照）'} 有变化：major ${counts.major} / minor ${counts.minor} / patch ${counts.patch}`);
  for (const c of changes.filter((x) => x.level !== 'patch')) console.log(`  ${c.level === 'major' ? '✗' : '+'} [${c.level}] ${c.what}  —— ${c.detail}`);
  if (counts.patch) console.log(`  ~ ${counts.patch} 处文案/说明变更（不打印）`);
  console.log(`\n建议版本：${rel ? rel.version : '→'} → ${next}（${effective}）`);
  console.log(`冻结：node scripts/contract-version.mjs snapshot ${next}`);
}

if (check && (changes.length || !rel)) process.exit(1);
