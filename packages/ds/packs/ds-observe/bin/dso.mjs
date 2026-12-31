#!/usr/bin/env node
/**
 * dso —— 组件库传感面的取数工具（agent 用）。
 *
 * 六个命令都只做一件事：把「事件流」变成「可比较的数」。
 *   ingest  <files...> --run <label>   收事件（jsonl / json 数组 / 浏览器夹具输出）并打上 run 标签
 *   report  [--run <label>]            当前口径的报表（人读 + --json 机器读）
 *   compare <before> <after>           同口径前后对比 —— 这是「改动有依据」的唯一证据形式
 *   query   [--component X] [--event Y] [--run Z] [--limit N]   原始事件检索
 *   status                             库里有几个 run、各多少条、时间跨度
 *   drop    --run <label>              删掉某个 run（比如失败的基线）
 *
 * 为什么 run 标签是核心：agent 改 UI 前必须先取一次（before），改后再取一次（after），
 * 两个数进交付证据。没有 before 的改动一律视为「没做观测」，不许声称优化。
 *
 * 存储：telemetry/store.ndjson（追加写，一行一条）。不引数据库 —— 一个文件能被 git diff、
 * 能被 --run 直接切片、能在任何 harness 里传阅，比装一个时序库更符合这个场景。
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregate, compare, formatReport, formatCompare } from '../lib/aggregate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = resolve(HERE, '..');
const DS_ROOT = resolve(PACK, '..', '..');
const args = process.argv.slice(2);
const cmd = args[0];
const rest = args.slice(1);
const flag = (name, def = null) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : def;
};
const has = (name) => rest.includes(`--${name}`);
const json = has('json');
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));

const STORE_DIR = process.env.DS_TELEMETRY_DIR ? resolve(process.env.DS_TELEMETRY_DIR) : join(DS_ROOT, 'telemetry');
const STORE = join(STORE_DIR, 'store.ndjson');

function readStore() {
  if (!existsSync(STORE)) return [];
  return readFileSync(STORE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** 事件来源三种形态都收：ndjson、{events:[...]}、[...] */
function readEvents(file) {
  const raw = readFileSync(file, 'utf8').trim();
  if (!raw) return [];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      if (Array.isArray(j)) return j;
      if (Array.isArray(j.events)) return j.events;
      if (Array.isArray(j.__dsEvents)) return j.__dsEvents;
      return [j];
    } catch {
      /* 落到 ndjson 分支 */
    }
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const die = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

if (cmd === 'ingest') {
  const run = flag('run') || `run-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`;
  const force = has('force');
  const files = positional;
  if (!files.length) die('ingest 需要至少一个事件文件（ndjson / json）');
  mkdirSync(STORE_DIR, { recursive: true });

  // 指纹账本：同一份文件重复 ingest 会把基线翻倍，进而让「改动前后对比」失真。
  // 这坑本仓库真的踩过（两个 jsonl 一起被 glob 进来，所有计数翻倍却没人发现）。
  const LEDGER = join(STORE_DIR, 'ingested.json');
  const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : {};
  const lines = [];
  const perFile = [];
  for (const f of files) {
    const abs = resolve(f);
    const st = existsSync(abs) ? readFileSync(abs) : null;
    if (!st) {
      perFile.push({ file: basename(f), count: 0, note: '文件不存在' });
      continue;
    }
    const fp = `${basename(abs)}:${st.length}:${st.subarray(0, 64).toString('base64').slice(0, 24)}`;

    // 红跑的产物不许当证据：meta 里 fail>0 直接拒（--force 可越过，但要显式）
    const metaPath = abs.replace(/\.jsonl$/, '.meta.json');
    if (existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
      if (meta.fail > 0 && !force) {
        die(`${basename(f)} 来自一次失败的验收（FAIL ${meta.fail}），不能作为基线证据。修好再跑，或加 --force 明确表示「我知道它在红」`);
      }
    }
    if (ledger[fp] && !force) {
      perFile.push({ file: basename(f), count: 0, note: `已收过（run=${ledger[fp]}），跳过；要重收加 --force` });
      continue;
    }
    ledger[fp] = run;

    const evs = readEvents(abs);
    if (!evs.length) {
      perFile.push({ file: basename(f), count: 0, note: '空文件' });
      continue;
    }
    for (const e of evs) lines.push(JSON.stringify({ ...e, run }));
    perFile.push({ file: basename(f), count: evs.length });
  }
  writeFileSync(LEDGER, JSON.stringify(ledger, null, 2));
  const skipped = perFile.filter((f) => /已收过/.test(f.note || '')).length;
  if (!lines.length && skipped === perFile.length) {
    // 全部是重复文件：这是正常情况（同一批次跑了两遍），不是错误。
    // 报错会逼人加 --force，而 --force 会把计数翻倍 —— 那才是真正的坑。
    const out = { run, stored: 0, note: '全部文件已收过，未入账', files: perFile, store: STORE };
    if (json) console.log(JSON.stringify(out, null, 2));
    else console.log(`✓ 全部 ${skipped} 个文件已收过，本次未入账（总数不变）`);
    process.exit(0);
  }
  if (!lines.length) die('没有解析出任何事件（检查文件是不是新格式）');
  const before = existsSync(STORE) ? readFileSync(STORE, 'utf8') : '';
  appendFileSync(STORE, (before && !before.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n');
  const out = { run, stored: lines.length, at: new Date().toISOString(), files: perFile, store: STORE };
  if (json) console.log(JSON.stringify(out, null, 2));
  else console.log(`✓ 已收 ${lines.length} 条事件（run=${run}）\n  ${perFile.map((f) => `${f.file}: ${f.count}`).join('\n  ')}\n  存储：${STORE}`);
  process.exit(0);
}

if (cmd === 'report') {
  const run = flag('run');
  let evs = readStore();
  if (run) evs = evs.filter((e) => e.run === run);
  if (!evs.length) die(`库里没有事件${run ? `（run=${run}）` : ''}，先跑 dso ingest`);
  const agg = aggregate(evs);
  if (json) console.log(JSON.stringify(agg, null, 2));
  else console.log(formatReport(agg, run || 'all runs'));
  process.exit(0);
}

if (cmd === 'compare') {
  const [a, b] = positional;
  if (!a || !b) die('compare 需要两个 run 标签：compare <before> <after>');
  const all = readStore();
  const pick = (r) => all.filter((e) => e.run === r);
  // before 可以是 run 标签，也可以是一个文件路径（临时基线更常见）
  const load = (x) => (existsSync(x) ? readEvents(x) : pick(x));
  const before = load(a);
  const after = load(b);
  if (!before.length) die(`before 侧没有事件：${a}`);
  if (!after.length) die(`after 侧没有事件：${b}`);
  const cmp = compare(before, after);
  if (json) console.log(JSON.stringify(cmp, null, 2));
  else console.log(formatCompare(cmp));
  process.exit(0);
}

if (cmd === 'query') {
  let evs = readStore();
  const c = flag('component');
  const e = flag('event');
  const r = flag('run');
  const limit = Number(flag('limit', '20'));
  if (c) evs = evs.filter((x) => x.component === c);
  if (e) evs = evs.filter((x) => x.event === e);
  if (r) evs = evs.filter((x) => x.run === r);
  const out = evs.slice(-limit);
  if (json) console.log(JSON.stringify({ matched: evs.length, returned: out.length, events: out }, null, 2));
  else {
    console.log(`匹配 ${evs.length} 条，显示最近 ${out.length} 条`);
    for (const x of out) console.log(`  [${x.run || '-'}] ${x.component}.${x.event} ${JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => !['v', 'sid', 'ts', 'component', 'event', 'run'].includes(k))))}`);
  }
  process.exit(0);
}

if (cmd === 'status') {
  const evs = readStore();
  const runs = new Map();
  for (const e of evs) {
    const k = e.run || '(untagged)';
    const r = runs.get(k) || { run: k, count: 0, from: e.ts, to: e.ts };
    r.count++;
    r.from = Math.min(r.from, e.ts);
    r.to = Math.max(r.to, e.ts);
    runs.set(k, r);
  }
  const out = {
    store: STORE,
    exists: existsSync(STORE),
    total: evs.length,
    runs: [...runs.values()].map((r) => ({ ...r, from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString() })),
  };
  if (json) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`存储：${STORE}${out.exists ? '' : '（还没有，先 ingest）'}`);
    console.log(`事件 ${out.total} 条，${out.runs.length} 个 run`);
    for (const r of out.runs) console.log(`  ${r.run.padEnd(22)} ${String(r.count).padStart(5)} 条  ${r.from} → ${r.to}`);
  }
  process.exit(0);
}

if (cmd === 'drop') {
  const run = flag('run');
  if (!run) die('drop 需要 --run <label>');
  if (!existsSync(STORE)) die('库里还没有事件');
  const keep = readStore().filter((e) => e.run !== run);
  writeFileSync(STORE, keep.map((e) => JSON.stringify(e)).join('\n') + (keep.length ? '\n' : ''));
  console.log(`✓ 已删 run=${run}，剩余 ${keep.length} 条`);
  process.exit(0);
}

console.error(`dso —— 组件库传感面取数

  dso ingest <file...> --run <label>     收事件并打 run 标签
  dso report [--run <label>] [--json]    报表（组件/交互/摩擦/空态/错误/越界）
  dso compare <before> <after> [--json]  同口径前后对比
  dso query [--component X] [--event Y] [--run Z] [--limit N]
  dso status [--json]                    当前库里有几个 run
  dso drop --run <label>                 删除某个 run
`);
process.exit(cmd ? 1 : 0);
