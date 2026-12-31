#!/usr/bin/env node
// 原子件漂移检测：11 个仓各持一份 `src/components/ui`，它们现在还是一回事吗？
//
// 为什么要有这个：收敛（把副本变成一个包）是否可行，唯一取决于"副本之间漂了多少"。
// 基本同构 → 收敛是机械活；已经各自长歪 → 得先合并差异，否则收谁的都是给别人改视觉。
//
// 口径：
//   ① 核心文件 = 出现在 ≥2 个仓的同名文件；仓独有文件不算漂移，那是业务扩展
//   ② 每个核心文件按 sha256 分簇：簇数 = 1 表示所有仓逐字节相同
//   ③ 漂移度 = (簇数 - 1) / 仓数，0 完全一致
//   ④ 仓间相似度 = 相同 sha 的核心文件数 / 共有核心文件数
//
//   node scripts/atom-drift.mjs --root /Users/chengsishi/finddata
//   node scripts/atom-drift.mjs --root <根> --json
import { readdir, readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const flag = (n) => args.includes(`--${n}`);

const ROOT = resolve(arg('root', '.'));
const MAXDEPTH = Number(arg('depth', 4));
const ATTR = arg('dir', 'src/components/ui');
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out']);
// recipes.ts 是皮肤（色值/内距/状态叠加）的事实源，按仓各一份是**设计**，不是漂移。
// 不排掉它，剩下唯一的"共有文件"就永远是它，一致率会一直低，读起来像"还没收敛"。
const SKIN = new Set(['recipes.ts', 'recipes.jsx']);

// 默认只认"做过迁移的仓"（有 .dsm/ledger.json）。全盘扫会把 110 个共享同名脚手架的仓
// 都算成一个"车队"，那些不是迁移副本，混进来只会让漂移度失真。--all 才扫全部。
const ONLY_MIGRATED = !flag('all');

async function findAtomDirs(dir, depth, acc) {
  if (depth > MAXDEPTH) return acc;
  let ents = [];
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  const migrated = ents.some((e) => e.isDirectory() && e.name === '.dsm');
  const here = await stat(join(dir, ATTR)).catch(() => null);
  if (here?.isDirectory() && (!ONLY_MIGRATED || migrated)) acc.push(join(dir, ATTR));
  for (const e of ents) {
    if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
    await findAtomDirs(join(dir, e.name), depth + 1, acc);
  }
  return acc;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12);

const dirs = await findAtomDirs(ROOT, 0, []);
const repos = [];
for (const d of dirs) {
  const labels = await readdir(d);
  const files = {};
  for (const name of labels) {
    if (!/\.(tsx?|jsx?)$/.test(name) || SKIN.has(name)) continue;
    const buf = await readFile(join(d, name)).catch(() => null);
    // 转发文件（export * from "@ds/atoms/xxx"）不是实现，拿它跟别人比实现一致率会得出
    // 「已分叉」的假结论——接了组件库的仓恰恰是最一致的。
    if (buf) files[name] = { hash: sha(buf), bytes: buf.length, isShim: buf.toString('utf8').includes('@ds/atoms') };
  }
  repos.push({ repo: d.replace(ROOT + '/', '').replace('/' + ATTR, ''), dir: d, files });
}

// 核心文件：出现在 ≥2 个仓
const byFile = {};
for (const r of repos)
  for (const [name, info] of Object.entries(r.files))
    if (!info.isShim) {
      if (!byFile[name]) byFile[name] = [];
      byFile[name].push({ repo: r.repo, ...info });
    }

const converged = repos
  .map((r) => ({ repo: r.repo, shim: Object.values(r.files).filter((f) => f.isShim).length, total: Object.keys(r.files).length }))
  .filter((x) => x.shim > 0);

const core = {};
const repoOnly = {};
for (const [name, list] of Object.entries(byFile)) {
  if (list.length < 2) {
    repoOnly[list[0].repo] ??= [];
    repoOnly[list[0].repo].push(name);
    continue;
  }
  const clusters = {};
  for (const it of list) {
    if (!clusters[it.hash]) clusters[it.hash] = [];
    clusters[it.hash].push(it.repo);
  }
  const order = Object.entries(clusters).sort((a, b) => b[1].length - a[1].length);
  core[name] = {
    repos: list.length,
    clusters: order.map(([h, rs], i) => ({ hash: h, repos: rs, majority: i === 0 })),
    drift: Number(((order.length - 1) / list.length).toFixed(3)),
    bytes: [...new Set(list.map((x) => x.bytes))].sort((a, b) => a - b),
  };
}

// 仓间相似度（只看核心文件）
const _names = repos.map((r) => r.repo);
const sim = [];
for (let i = 0; i < repos.length; i += 1) {
  for (let j = i + 1; j < repos.length; j += 1) {
    const a = repos[i];
    const b = repos[j];
    const shared = Object.keys(core).filter((n) => a.files[n] && b.files[n]);
    if (!shared.length) continue;
    const same = shared.filter((n) => a.files[n].hash === b.files[n].hash).length;
    sim.push({ a: a.repo, b: b.repo, shared: shared.length, same, ratio: Number((same / shared.length).toFixed(3)) });
  }
}
sim.sort((x, y) => x.ratio - y.ratio);

const drifting = Object.entries(core)
  .filter(([, v]) => v.clusters.length > 1)
  .sort((a, b) => b[1].drift - a[1].drift);

const out = {
  root: ROOT,
  scope: ONLY_MIGRATED ? 'migrated-only' : 'all',
  repos: repos.map((r) => ({ repo: r.repo, files: Object.keys(r.files).length })),
  coreFiles: Object.keys(core).length,
  repoOnly,
  core,
  drifting: drifting.map(([name, v]) => ({ name, drift: v.drift, clusters: v.clusters.length, repos: v.repos })),
  similarity: sim,
};

if (flag('json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`\n原子件漂移（${repos.length} 个仓 · 核心文件 ${out.coreFiles} 个）\n`);
  console.log(`  ${'文件'.padEnd(18)}${'仓'.padEnd(5)}${'版本'.padEnd(6)}${'漂移度'.padEnd(8)}分布`);
  for (const [name, v] of Object.entries(core).sort((a, b) => b[1].drift - a[1].drift)) {
    const dist = v.clusters.map((c) => `${c.repos.length}仓:${c.hash}`).join('  ');
    console.log(`  ${name.padEnd(18)}${String(v.repos).padEnd(5)}${String(v.clusters.length).padEnd(6)}${String(v.drift).padEnd(8)}${dist}`);
  }

  if (drifting.length) {
    console.log('\n  真漂了的文件（>1 个版本）：');
    for (const [name, v] of drifting) {
      const maj = v.clusters[0];
      console.log(`    ${name.padEnd(16)} ${v.clusters.length} 个版本，主流 ${maj.repos.length}/${v.repos} 仓：${maj.repos.join(', ')}`);
      for (const c of v.clusters.slice(1)) console.log(`    ${''.padEnd(16)} 少数 ${c.repos.length} 仓：${c.repos.join(', ')}`);
    }
  } else {
    console.log('\n  核心文件零漂移：所有仓逐字节相同');
  }

  const only = Object.entries(repoOnly).filter(([, v]) => v.length);
  if (only.length) {
    console.log('\n  仓独有文件（业务扩展，不属于漂移）：');
    for (const [repo, list] of only.sort((a, b) => b[1].length - a[1].length)) {
      console.log(`    ${repo.padEnd(24)} ${list.length} 个：${list.slice(0, 8).join(', ')}${list.length > 8 ? ' …' : ''}`);
    }
  }

  if (converged.length) {
    console.log('\n  已收敛（ui 目录只是到 @ds/atoms 的转发层，不参与漂移比较）：');
    for (const c of converged) console.log(`    ${c.repo.padEnd(28)} ${c.shim}/${c.total} 件`);
  }
  console.log('\n  最不像的两对（共有核心文件的逐字节一致率）：');
  for (const s of sim.slice(0, 5)) {
    console.log(`    ${s.ratio.toFixed(3)}  ${s.a} ↔ ${s.b}  (${s.same}/${s.shared})`);
  }
  const avg = sim.length ? sim.reduce((t, s) => t + s.ratio, 0) / sim.length : 1;
  console.log(`\n  平均一致率 ${avg.toFixed(3)} → ${avg > 0.9 ? '收敛可行，基本是机械活' : avg > 0.7 ? '收敛需先合并少量差异' : '已分叉，收敛前必须逐文件合并'}`);
}
