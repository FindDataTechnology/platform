/**
 * 传感面闸门：契约说会发的事件，代码里必须真的发；代码里发的事件，契约里必须真的声明。
 *
 * 为什么要这道闸：telemetry 是唯一一种「声明了但没人发也毫无症状」的契约 —— 报表空着，人以为是
 * 「用户没操作」，其实是从没埋。反向更危险：代码偷偷发了个契约外的事件（还带着契约外的字段），
 * 等于在没人审的情况下扩了采集面。两个方向都必须机器对账。
 *
 * 判据（四条，任一红即失败）：
 *   1. 正向：每个组件 events 里声明的每个事件，在该组件的实现块里必须出现 emit('事件名'
 *   2. 反向：实现块里出现的 emit('事件名' 必须在 events 里；planned 里的不许已经发（发了就把 planned 转正）
 *   3. 字段：emit 第二个参数对象的键必须在该事件的 fields 里（不许临时加字段）
 *   4. 隐私：emit 参数里不许出现 denylist 字段（children/label/value/...），全局 render 除外
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FAIL = [];
const info = (m) => console.log(`  ${m}`);

const contracts = readdirSync(join(ROOT, 'contract/components'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(ROOT, 'contract/components', f), 'utf8')));
const tel = JSON.parse(readFileSync(join(ROOT, 'contract/telemetry.json'), 'utf8'));
const deny = new Set(tel.privacy.denylist);

// 每个组件名 → PascalCase，用于在源码里找 export function <Name>(
const pascal = (s) => s.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join('');

// 扫 adapters/react 下所有实现文件，而不是把两个文件名写死。
// 为什么：`ds add` 会把新组件生成到 adapters/react/<kebab>.tsx，写死文件名的话
// 用脚手架新增的组件在这道闸门里会"找不到实现块"——闸门自己成了新增组件的障碍。
const SKIP = /^(index|provider|telemetry)\.tsx$/;
const sources = readdirSync(join(ROOT, 'adapters/react'))
  .filter((f) => f.endsWith('.tsx') && !SKIP.test(f))
  .sort()
  .map((f) => ({ rel: `adapters/react/${f}`, text: readFileSync(join(ROOT, 'adapters/react', f), 'utf8') }));

/** 每个 `export function <Name>(` 到下一个之间的实现块；同名跨文件重复登记为冲突 */
const BLOCKS = new Map();
const DUPLICATED = [];
for (const { rel, text } of sources) {
  const hits = [...text.matchAll(/^export function\s+([A-Za-z0-9_$]+)\s*\(/gm)];
  hits.forEach((m, i) => {
    const name = m[1];
    const body = text.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : text.length);
    if (BLOCKS.has(name)) DUPLICATED.push(`${name}（${BLOCKS.get(name).rel} 与 ${rel}）`);
    else BLOCKS.set(name, { rel, body });
  });
}
if (DUPLICATED.length) FAIL.push(`同一组件在两处实现：${DUPLICATED.join('、')}`);

function blockOf(name) {
  return BLOCKS.get(name) ?? null;
}

/** 抓 emit('x', { a, b: 1 }) —— 只认字面量事件名与字面量键 */
const EMIT_RE = /emit\(\s*'([a-z][a-z0-9_]*)'\s*(?:,\s*\{([^}]*)\})?/g;
const FIELD_RE = /(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?=[,:}]|$)/g;

let declaredCount = 0;
let emittedCount = 0;
let fieldCount = 0;

for (const c of contracts) {
  const name = pascal(c.name);
  const t = c.telemetry || { events: {}, planned: {} };
  if (!t.events) FAIL.push(`${c.name}: 契约缺 telemetry.events（先跑 gen.mjs 看它为什么不认）`);
  const declared = Object.keys(t.events || {});
  const planned = Object.keys(t.planned || {});
  const blk = blockOf(name);
  declaredCount += declared.length;

  if (!blk) {
    // 组件没实现（ds 里 17 个都有实现，属于回归）
    if (declared.length) FAIL.push(`${c.name}: 声明了 ${declared.join('/')} 但找不到实现块 export function ${name}(`);
    continue;
  }

  // 组件自己发的事件（不含 withTelemetry 统一发的 render/violation）
  const seen = new Map(); // event -> Set(fields)
  for (const m of blk.body.matchAll(EMIT_RE)) {
    const ev = m[1];
    const fields = new Set();
    if (m[2]) for (const f of m[2].matchAll(FIELD_RE)) fields.add(f[1]);
    if (!seen.has(ev)) seen.set(ev, new Set());
    for (const f of fields) seen.get(ev).add(f);
  }

  for (const ev of declared) {
    if (!seen.has(ev)) FAIL.push(`${c.name}.${ev}: 契约声明了，但 ${blk.rel} 的实现块里没有 emit('${ev}' —— 这个事件永远不会出现在报表里`);
  }
  for (const [ev, fields] of seen) {
    emittedCount++;
    if (!declared.includes(ev)) {
      FAIL.push(`${c.name}.${ev}: 代码发了，但契约没声明（${blk.rel}）—— 要么补声明，要么删埋点`);
      continue;
    }
    if (planned.includes(ev)) FAIL.push(`${c.name}.${ev}: 同时在 planned 里，说明状态没更新`);
    const allowed = new Set(t.events[ev].fields || []);
    for (const f of fields) {
      fieldCount++;
      if (deny.has(f)) FAIL.push(`${c.name}.${ev}.${f}: 命中隐私 denylist —— 组件不许把内容字段发出去`);
      if (!allowed.has(f)) FAIL.push(`${c.name}.${ev}.${f}: 字段不在契约的 fields 里（契约：${[...allowed].join(',') || '无'}）`);
      if (!tel.fields[f]) FAIL.push(`${c.name}.${ev}.${f}: 字段不在 telemetry.json 的 fields 字典里`);
    }
  }
}

// 全局事件（render/violation）由 withTelemetry 统一发，检查它真的在
const telSrc = readFileSync(join(ROOT, 'adapters/react/telemetry.tsx'), 'utf8');
for (const ev of ['render', 'violation']) {
  if (!new RegExp(`t\\.emit\\(\\s*name,\\s*'${ev}'`).test(telSrc)) FAIL.push(`全局事件 ${ev} 没有在 withTelemetry 里发`);
}
if (!/createTelemetry/.test(telSrc)) FAIL.push('telemetry.tsx 里没有 createTelemetry');
if (!/TelemetryProvider/.test(readFileSync(join(ROOT, 'adapters/react/provider.tsx'), 'utf8'))) {
  FAIL.push('DSProvider 没有挂 TelemetryProvider —— 组件库里所有 emit 都会变成空操作');
}

console.log(`\n传感面对账：${contracts.length} 个组件 / 声明 ${declaredCount} 个交互事件 / 实发 ${emittedCount} 处 / 校验 ${fieldCount} 个字段`);
if (FAIL.length) {
  console.error(`\n✗ 传感面闸门未通过（${FAIL.length} 项）：`);
  for (const f of FAIL) console.error(`  - ${f}`);
  process.exit(1);
}
info('✓ 声明与实发双向一致，字段全部在字典内，无隐私字段越界');
