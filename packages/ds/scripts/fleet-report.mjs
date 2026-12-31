#!/usr/bin/env node
// 车队视图：一次看清「我们所有前端仓，谁真的在用自有组件」。
//
// 为什么需要它：迁移是逐仓做的，做完之后没有任何单一视图能回答
// 「11 个仓现在到哪一步、有没有仓偷偷退回 antd、裸控件还剩多少」。
// 靠记忆回答这类问题，第一次答错就会让后面所有判断跟着错。
//
// 判定口径（不用猜，每条都能复核）：
//   ① `@ds/ui` 引用文件数   —— 真·用上了组件库的适配层（只有 fs 级 import 才算）
//   ② `antd` 引用文件数     —— >0 说明还没换实现，或换回去了
//   ③ 裸控件实例数          —— <button>/<input>/<select>/<textarea>/<table> 在 JSX 里的出现次数，
//                              这是迁移完成度最硬的指标（keep 表归零是目标）
//   ④ 本仓原子件目录        —— lane native 的仓资产在哪
//   ⑤ 台账 rounds/files     —— 迁移做了几轮、动了多少文件
//
//   node scripts/fleet-report.mjs --root /Users/chengsishi/finddata
//   node scripts/fleet-report.mjs --root <根> --json > fleet.json
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const flag = (n) => args.includes(`--${n}`);

const ROOT = resolve(arg('root', '.'));
const MAXDEPTH = Number(arg('depth', 4));
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage']);

// 找仓：以 `.dsm/ledger.json` 为准 —— 它只会在真做过迁移的仓里出现
async function findRepos(dir, depth, acc) {
  if (depth > MAXDEPTH) return acc;
  let ents = [];
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  if (ents.some((e) => e.isDirectory() && e.name === '.dsm')) {
    acc.push(dir);
  }
  for (const e of ents) {
    if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
    await findRepos(join(dir, e.name), depth + 1, acc);
  }
  return acc;
}

async function walkSources(dir, acc) {
  let ents = [];
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of ents) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
      await walkSources(full, acc);
    } else if (/\.(tsx|jsx|ts|js)$/.test(e.name)) {
      acc.push(full);
    }
  }
  return acc;
}

const RAW = /<(button|input|select|textarea|table)[\s/>]/g;

async function profileRepo(repo) {
  let atomDir = null;
  for (const cand of ['src/components/ui', 'src/kit/primitives', 'src/ui', 'src/components', 'frontend/src/components/ui']) {
    const st = await stat(join(repo, cand)).catch(() => null);
    if (st?.isDirectory()) {
      atomDir = cand;
      break;
    }
  }
  const atomAbs = atomDir ? join(repo, atomDir) : null;
  // 原子件自己实现里必然有 <button>/<input>；把它们算成"页面残留"会让每个仓都虚报几十处。
  const files = (await walkSources(repo, [])).filter(
    (f) => !atomAbs || !(f === atomAbs || f.startsWith(atomAbs + '/')),
  );
  let dsUi = 0;
  let antd = 0;
  let raw = 0;
  const rawByKind = {};
  for (const f of files) {
    let src = '';
    try {
      src = await readFile(f, 'utf8');
    } catch {
      continue;
    }
    if (src.includes('@ds/ui')) dsUi += 1;
    if (/from\s+['"]antd['"]/.test(src)) antd += 1;
    const hits = src.match(RAW);
    if (hits) {
      raw += hits.length;
      for (const h of hits) {
        const kind = h.replace(/^<|[\s/>]$/g, '');
        rawByKind[kind] = (rawByKind[kind] ?? 0) + 1;
      }
    }
  }

  let rounds = 0;
  let ledgerFiles = 0;
  try {
    const ledger = JSON.parse(await readFile(join(repo, '.dsm', 'ledger.json'), 'utf8'));
    rounds = Array.isArray(ledger.rounds) ? ledger.rounds.length : 0;
    ledgerFiles = ledger.files ? Object.keys(ledger.files).length : Array.isArray(ledger.files) ? ledger.files.length : 0;
  } catch {
    /* 台账读不了不影响其它列 */
  }

  // 「原子件来自哪里」才是这一列要回答的问题：接了 @ds/atoms 的仓，ui 目录只是转发层，
  // 再叫它 native（本仓原子件）会让人以为实现还在仓里。
  let shimCount = 0;
  let uiFileCount = 0;
  if (atomAbs) {
    const uiFiles = (await walkSources(atomAbs, [])).filter((f) => /\.(tsx|ts)$/.test(f));
    uiFileCount = uiFiles.length;
    for (const f of uiFiles) {
      if ((await readFile(f, 'utf8')).includes('@ds/atoms')) shimCount++;
    }
  }

  return {
    repo: repo.replace(ROOT + '/', ''),
    shimCount,
    uiFileCount,
    sourceFiles: files.length,
    atomFiles: atomAbs ? (await walkSources(atomAbs, [])).length : 0,
    dsUiFiles: dsUi,
    antdFiles: antd,
    rawControls: raw,
    rawByKind,
    atomDir,
    rounds,
    ledgerFiles,
    verdict:
      shimCount > 0
        ? `→ @ds/atoms（${shimCount}/${uiFileCount} 件已收敛）`
        : dsUi === 0 && antd > 0
          ? 'antd 未换实现'
          : dsUi === 0
            ? 'native（本仓原子件）'
            : antd > 0
              ? '@ds/ui + antd 混存'
              : '@ds/ui',
  };
}

// 父目录也会带 .dsm（团队在一层做过 init 的痕迹）。若它自身没有原子件目录、又正好是
// 另一个仓的上级，那它只是容器：扫它等于把子仓源码数第二遍。
const found = await findRepos(ROOT, 0, []);
const atomOf = async (r) => {
  for (const cand of ['src/components/ui', 'src/kit/primitives', 'src/ui', 'src/components', 'frontend/src/components/ui']) {
    const st = await stat(join(r, cand)).catch(() => null);
    if (st?.isDirectory()) return cand;
  }
  return null;
};
const repos = [];
for (const r of found) {
  const isParentOfOther = found.some((o) => o !== r && o.startsWith(r + '/'));
  if (isParentOfOther && !(await atomOf(r))) continue;
  repos.push(r);
}
const rows = [];
for (const r of repos) rows.push(await profileRepo(r));
rows.sort((a, b) => b.rawControls - a.rawControls);

const totals = rows.reduce(
  (t, r) => ({
    repos: t.repos + 1,
    sources: t.sources + r.sourceFiles,
    dsUiFiles: t.dsUiFiles + r.dsUiFiles,
    antdFiles: t.antdFiles + r.antdFiles,
    rawControls: t.rawControls + r.rawControls,
    converged: t.converged + (r.shimCount > 0 ? 1 : 0),
  }),
  { repos: 0, sources: 0, dsUiFiles: 0, antdFiles: 0, rawControls: 0, converged: 0 },
);

if (flag('json')) {
  console.log(JSON.stringify({ root: ROOT, totals, repos: rows }, null, 2));
} else {
  console.log(`\n车队视图（${totals.repos} 个做过迁移的仓，根 ${ROOT}）`);
  console.log(
    `  源码 ${totals.sources} 文件 · 引 @ds/ui ${totals.dsUiFiles} · 引 antd ${totals.antdFiles} · 裸控件 ${totals.rawControls} 处 · 已收敛到 @ds/atoms ${totals.converged}/${totals.repos} 仓\n`,
  );
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`  ${pad('仓', 30)}${pad('@ds/ui', 8)}${pad('antd', 6)}${pad('裸控件', 8)}${pad('原子件目录', 22)}${pad('轮次', 5)}结论`);
  for (const r of rows) {
    console.log(
      `  ${pad(r.repo, 30)}${pad(r.dsUiFiles || '-', 8)}${pad(r.antdFiles || '-', 6)}${pad(r.rawControls || '-', 8)}${pad(r.atomDir ?? '-', 22)}${pad(r.rounds || '-', 5)}${r.verdict}`,
    );
  }
  const rawTop = rows.filter((r) => r.rawControls > 0).slice(0, 5);
  if (rawTop.length) {
    console.log('\n  裸控件还多的仓（迁移完成度最直接的缺口）：');
    for (const r of rawTop) {
      const kinds = Object.entries(r.rawByKind)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}:${v}`)
        .join(' ');
      console.log(`    ${pad(r.repo, 28)} ${r.rawControls} 处  ${kinds}`);
    }
  }
  if (totals.antdFiles > 0) {
    console.log('\n  ⚠ 仍有 antd 引用的仓（契约在，实现没换）：');
    for (const r of rows.filter((x) => x.antdFiles > 0)) console.log(`    ${r.repo}  ${r.antdFiles} 文件`);
  }
}
