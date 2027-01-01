#!/usr/bin/env node
// 组件库的"使用画像"：把传感面（运行时事件）与源码（静态 JSX）两维证据合起来，
// 回答三个只有真数据能回答的问题：
//   ① 契约里哪些字段从来没被业务用过 —— 过度设计的直接证据；
//   ② 哪些组件代码里没写（真·白设计）／写了但运行时一次没跑到（测试盲区）；
//   ③ 渲染耗时落在哪些桶 —— 不猜"快不快"。
//
// 它属于组件库这一层，不属于任何业务仓：默认把"当前工作目录"当业务仓，
// 契约取自组件库自身，所以任何一个仓迁完之后都能原地跑一遍自查。
//
//   cd <业务仓> && node <ds>/scripts/usage-report.mjs
//   node scripts/usage-report.mjs --src admin/src --dir data/telemetry --json
//   node scripts/usage-report.mjs --since 2026-12-01 --check      # 巡检：退出码说话
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DS = resolve(HERE, '..'); // 组件库自身：契约永远取自这里
const CWD = process.cwd(); // 业务仓：源码与遥测默认从这取

const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const flag = (n) => args.includes(`--${n}`);

const DIR = resolve(arg('dir', join(CWD, 'data', 'telemetry')));
const OUT = resolve(arg('out', join(DIR, 'summary.json')));
const SINCE = arg('since', '');
// 静态面：代码里到底有没有用。运行时事件只证明"跑到的那些"，跑不到的分支
// 会被误判成"组件没人用"——必须拿源码里的 JSX 使用做第二维证据。
const SRC_DIRS = String(arg('src', join(CWD, 'src')))
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => resolve(s));
const AS_JSON = flag('json');
const CHECK = flag('check');

// children / key / ref 这类是 React 的结构位，不是"契约设计出来的属性"：
// 把它们算进覆盖率会让每个容器组件都挂着一条假的"未使用字段"。
const STRUCTURAL = new Set(['children', 'key', 'ref', 'className', 'style']);

const bump = (obj, key, by = 1) => {
  if (!key) return;
  obj[key] = (obj[key] ?? 0) + by;
};

async function readContract() {
  const dir = join(DS, 'contract', 'components');
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  } catch {
    return { components: {}, source: null };
  }
  const components = {};
  for (const f of files) {
    try {
      const c = JSON.parse(await readFile(join(dir, f), 'utf8'));
      if (!c?.name) continue;
      components[c.name] = (c.props ?? []).map((p) => p?.name).filter(Boolean);
    } catch {
      /* 单个契约坏了不该让整份画像失败 */
    }
  }
  return { components, source: dir };
}

async function readEvents() {
  let files = [];
  try {
    files = (await readdir(DIR)).filter((f) => f.endsWith('.ndjson')).sort();
  } catch {
    return { files: [], events: [], badLines: 0 };
  }
  if (SINCE) files = files.filter((f) => f.slice(0, 10) >= SINCE);
  const events = [];
  let badLines = 0;
  for (const f of files) {
    const text = await readFile(join(DIR, f), 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === 'object' && e.component) events.push(e);
      } catch {
        badLines += 1;
      }
    }
  }
  return { files, events, badLines };
}

async function scanSources() {
  const counts = {};
  let files = 0;
  const walk = async (dir) => {
    let ents = [];
    try {
      ents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (['node_modules', 'dist', 'build', '.git'].includes(ent.name)) continue;
        await walk(full);
      } else if (/\.(tsx|jsx|ts)$/.test(ent.name)) {
        files += 1;
        const src = await readFile(full, 'utf8');
        for (const name of Object.keys(contract)) {
          const hits = src.match(new RegExp(`<${name}[\\s/>]`, 'g'));
          if (hits) bump(counts, name, hits.length);
        }
      }
    }
  };
  for (const d of SRC_DIRS) await walk(d);
  return { counts, files };
}

const { components: contract, source: contractSource } = await readContract();
const code = await scanSources();
const { files, events, badLines } = await readEvents();

if (!events.length) {
  console.error(`没有可分析的事件：${DIR}${SINCE ? `（since ${SINCE}）` : ''}`);
  process.exit(CHECK ? 1 : 0);
}

const byComponent = {};
const sessions = new Set();
const apps = new Set();
const days = new Set();
const durations = {};
const events$ = {};

for (const e of events) {
  const comp = e.component;
  // biome-ignore lint/suspicious/noAssignInExpressions: lazy map init
  const c = (byComponent[comp] ??= {
    events: 0,
    sessions: new Set(),
    eventsBy: {},
    propKeys: {},
    durationBuckets: {},
    sources: {},
  });
  c.events += 1;
  if (e.sid) {
    c.sessions.add(e.sid);
    sessions.add(e.sid);
  }
  if (e.app) apps.add(e.app);
  if (e.ts) days.add(new Date(e.ts).toISOString().slice(0, 10));
  bump(c.eventsBy, e.event);
  bump(c.sources, e.source);
  bump(durations, e.durationMsBucket);
  bump(events$, e.event);
  for (const k of String(e.propsKeys ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    bump(c.propKeys, k);
  }
  if (e.durationMsBucket) bump(c.durationBuckets, e.durationMsBucket);
}

const rows = Object.entries(byComponent)
  .map(([name, c]) => {
    const declared = (contract[name] ?? []).filter((p) => !STRUCTURAL.has(p));
    const used = Object.keys(c.propKeys);
    const unused = declared.filter((p) => !c.propKeys[p]);
    return {
      name,
      events: c.events,
      sessions: c.sessions.size,
      eventsBy: c.eventsBy,
      durationBuckets: c.durationBuckets,
      propsUsed: used.sort((a, b) => c.propKeys[b] - c.propKeys[a]),
      propsCount: c.propKeys,
      declaredProps: declared.length,
      declaredCoverage: declared.length ? Number(((declared.length - unused.length) / declared.length).toFixed(2)) : null,
      unusedProps: unused,
      codeUses: code.counts[name] ?? 0,
    };
  })
  .sort((a, b) => b.events - a.events);

const unusedComponents = Object.keys(contract).filter((n) => !byComponent[n]);
const neverAdopted = Object.keys(contract).filter((n) => !(code.counts[n] > 0));
const adoptedIdle = Object.keys(contract).filter((n) => code.counts[n] > 0 && !byComponent[n]);
const heavyIdle = rows.filter((r) => r.codeUses > 0).length;

const summary = {
  v: 1,
  generatedAt: new Date().toISOString(),
  window: {
    from: [...days].sort()[0] ?? null,
    to: [...days].sort().at(-1) ?? null,
    days: days.size,
    since: SINCE || null,
  },
  source: { dir: DIR, files: files.length, contract: contractSource },
  totals: {
    events: events.length,
    sessions: sessions.size,
    apps: [...apps].sort(),
    badLines,
    eventsBy: events$,
    durationBuckets: durations,
  },
  components: rows,
  codeScan: { dirs: SRC_DIRS, files: code.files, uses: code.counts },
  unusedComponents,
  neverAdopted,
  adoptedIdle,
  heavyIdle,
  saturation: {
    contractComponents: Object.keys(contract).length,
    usedComponents: rows.length,
    ratio: Object.keys(contract).length
      ? Number((rows.length / Object.keys(contract).length).toFixed(2))
      : null,
  },
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(summary, null, 2) + '\n');

if (AS_JSON) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  const top = rows.slice(0, 8);
  console.log('\n组件使用画像（来自传感面，不是猜的）');
  console.log(
    `  窗口 ${summary.window.from ?? '-'} → ${summary.window.to ?? '-'} · ${summary.totals.events} 事件 · ` +
      `${summary.totals.sessions} 会话 · ${files.length} 个文件${badLines ? ` · ${badLines} 行坏数据` : ''}`,
  );
  console.log(`  应用 ${summary.totals.apps.join(', ') || '-'}`);
  console.log('\n  用得最多的组件：');
  for (const r of top) {
    const cov = r.declaredCoverage === null ? '—' : `${Math.round(r.declaredCoverage * 100)}%`;
    console.log(`    ${r.name.padEnd(12)} ${String(r.events).padStart(5)} 事件 / ${String(r.sessions).padStart(3)} 会话 · 契约字段覆盖 ${cov}`);
  }
  const leaky = rows.filter((r) => r.unusedProps.length && r.declaredProps).slice(0, 6);
  if (leaky.length) {
    console.log('\n  契约里有、业务从没用过的字段（过度设计信号）：');
    for (const r of leaky) console.log(`    ${r.name.padEnd(12)} ${r.unusedProps.join(', ')}`);
  }
  if (neverAdopted.length) {
    console.log(`\n  契约里有、代码里也一次没写的组件（${neverAdopted.length} 个，真·白设计）：`);
    console.log(`    ${neverAdopted.join(', ')}`);
  }
  if (adoptedIdle.length) {
    console.log(`\n  代码里写了、运行时一次没跑到的组件（${adoptedIdle.length} 个，测试盲区或死分支）：`);
    console.log(`    ${adoptedIdle.map((n) => `${n}(${code.counts[n]} 处)`).join(', ')}`);
  }
  console.log(`\n  代码里写了但渲染 0 次的组件：${adoptedIdle.length} · 代码扫描 ${code.files} 个文件（${SRC_DIRS.join(', ')}）`);
  const slow = Object.entries(durations).sort((a, b) => b[1] - a[1]).slice(0, 4);
  if (slow.length) {
    console.log('\n  渲染耗时分布（bucket → 次数）：');
    console.log(`    ${slow.map(([k, v]) => `${k}:${v}`).join('  ')}`);
  }
  console.log(`\n  summary → ${OUT}`);
}

if (CHECK) {
  const problems = [];
  if (!rows.length) problems.push('没有任何组件事件');
  if (summary.saturation.usedComponents < 3) problems.push(`只用到 ${summary.saturation.usedComponents} 个组件，样本不足`);
  if (badLines > 0) problems.push(`${badLines} 行坏数据（写入端可能并发写串行）`);
  if (problems.length) {
    console.error(`\n✗ 巡检未通过：${problems.join('；')}`);
    process.exit(1);
  }
  console.error('\n✓ 巡检通过');
}
