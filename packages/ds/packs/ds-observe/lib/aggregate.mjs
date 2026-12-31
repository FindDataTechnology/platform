/**
 * 聚合纯函数：把事件流算成「可比较的数」。
 *
 * 为什么单独一层：report 与 compare 必须用**同一口径**算，否则 agent 的「改动前后」对比是假的。
 * 口径写死在这里，不在 CLI 里，也不在 MCP 里 —— 否则很快就会出现三套口径。
 *
 * 口径定义（每一项都写清，避免口径漂移）：
 *   renderCount       某组件挂载次数（= 页面上它出现了几处）
 *   pressCount        某组件某交互事件触发次数
 *   blockedRate       Button.press 里 outcome=blocked 的占比 —— 「想点但点不了」的摩擦
 *   violationRate     violation 数 / renderCount —— 「agent 写的代码越界」的密度
 *   emptyRate         Table.empty_shown 次数 / Table render 次数 —— 空态出现频率
 *   errorRate         FormField.error_shown / FormField render
 *   scrubbed          被隐私擦掉的字段总数（>0 说明有人在试图发内容，值得查）
 *   coverage          实际有事件的组件数 / 契约声明事件总数（哪些埋点从没响过）
 */

/** @typedef {{component:string,event:string,run?:string,[k:string]:unknown}} Ev */

export function aggregate(events) {
  /** @type {Map<string, Map<string, number>>} */
  const byComponent = new Map();
  const violations = [];
  const runs = new Set();
  let scrubbed = 0;

  for (const e of events) {
    if (!e || typeof e.component !== 'string' || typeof e.event !== 'string') continue;
    if (!byComponent.has(e.component)) byComponent.set(e.component, new Map());
    const m = byComponent.get(e.component);
    m.set(e.event, (m.get(e.event) || 0) + 1);
    if (e.event === 'violation') violations.push({ component: e.component, prop: e.prop, reason: e.reason });
    if (typeof e.scrubbed === 'number') scrubbed += e.scrubbed;
    if (typeof e.run === 'string') runs.add(e.run);
  }

  const count = (c, ev) => byComponent.get(c)?.get(ev) || 0;
  const rate = (num, den) => (den ? Math.round((num / den) * 1000) / 1000 : 0);

  const components = [...byComponent.keys()]
    .sort()
    .map((c) => {
      const m = byComponent.get(c);
      const render = m.get('render') || 0;
      return {
        component: c,
        render,
        events: Object.fromEntries([...m.entries()].sort()),
        total: [...m.values()].reduce((a, b) => a + b, 0),
      };
    });

  // 交互事件排行（不算 render/violation）：agent 最常看的就是这张表
  const interactions = [];
  for (const [c, m] of byComponent) {
    for (const [ev, n] of m) {
      if (ev === 'render' || ev === 'violation') continue;
      interactions.push({ component: c, event: ev, count: n });
    }
  }
  interactions.sort((a, b) => b.count - a.count || a.component.localeCompare(b.component));

  const pressOk = events.filter((e) => e.event === 'press' && e.outcome === 'ok').length;
  const pressBlocked = events.filter((e) => e.event === 'press' && e.outcome === 'blocked').length;

  return {
    total: events.length,
    runs: [...runs].sort(),
    components,
    interactions,
    violations: {
      count: violations.length,
      // 每 1000 次挂载里有多少条越界：跨页面规模不同，用密度不用绝对数
      rate: rate(violations.length, components.reduce((a, c) => a + c.render, 0)),
      top: topN(violations.map((v) => `${v.component}.${v.prop}:${v.reason}`), 8),
    },
    friction: {
      pressOk,
      pressBlocked,
      blockedRate: rate(pressBlocked, pressOk + pressBlocked),
    },
    empty: {
      tables: count('Table', 'render'),
      emptyShown: count('Table', 'empty_shown'),
      rate: rate(count('Table', 'empty_shown'), count('Table', 'render')),
    },
    errors: {
      fields: count('FormField', 'render'),
      shown: count('FormField', 'error_shown'),
      rate: rate(count('FormField', 'error_shown'), count('FormField', 'render')),
    },
    scrubbed,
  };
}

function topN(list, n) {
  const m = new Map();
  for (const x of list) m.set(x, (m.get(x) || 0) + 1);
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([key, count]) => ({ key, count }));
}

/**
 * 两次事件流的差异：入参是**原始事件**，不是聚合结果 ——
 * 因为没有原始事件就没法按 outcome 拆行，而 outcome 变化正是最重要的信号
 * （总数不变、blocked 变 ok，才是真的「摩擦被修掉了」）。
 */
export function compare(beforeEvents, afterEvents) {
  const before = aggregate(beforeEvents);
  const after = aggregate(afterEvents);
  const flat = (events) => {
    const m = new Map();
    const add = (k, n = 1) => m.set(k, (m.get(k) || 0) + n);
    for (const e of events) {
      if (!e || typeof e.component !== 'string') continue;
      add(`${e.component}.${e.event}.total`);
      if (typeof e.outcome === 'string') add(`${e.component}.${e.event}[${e.outcome}]`);
      if (typeof e.rowsBucket === 'string') add(`${e.component}.${e.event}[rows=${e.rowsBucket}]`);
    }
    return m;
  };
  const a = flat(beforeEvents);
  const b = flat(afterEvents);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
  const rows = [];
  for (const k of keys) {
    const bv = a.get(k) || 0;
    const av = b.get(k) || 0;
    if (av === bv) continue;
    const pct = bv === 0 ? null : Math.round(((av - bv) / bv) * 1000) / 10;
    rows.push({ key: k, before: bv, after: av, delta: av - bv, pct });
  }
  return {
    changed: rows,
    blockedRate: { before: before.friction.blockedRate, after: after.friction.blockedRate },
    emptyRate: { before: before.empty.rate, after: after.empty.rate },
    errorRate: { before: before.errors.rate, after: after.errors.rate },
    violations: { before: before.violations.count, after: after.violations.count, delta: after.violations.count - before.violations.count },
    totalEvents: { before: before.total, after: after.total },
    identical: rows.length === 0,
  };
}

/** 人读的报表（agent 也要能读，所以数在前、话在后、每行自解释） */
export function formatReport(agg, label = '') {
  const L = [];
  L.push(`传感面报表${label ? ` · ${label}` : ''}`);
  L.push(`事件 ${agg.total} 条 · ${agg.components.length} 个组件${agg.runs.length ? ` · run: ${agg.runs.join(', ')}` : ''}`);
  L.push('');
  L.push('组件          挂载   事件');
  for (const c of agg.components) {
    const inter = c.total - c.render;
    L.push(`${c.component.padEnd(12)} ${String(c.render).padStart(4)} ${String(inter).padStart(6)}`);
  }
  const block = [
    ['交互事件', agg.interactions.length ? agg.interactions.map((i) => `${i.component}.${i.event}×${i.count}`).join(' · ') : '（无）'],
    ['摩擦', `press ok=${agg.friction.pressOk} blocked=${agg.friction.pressBlocked}（blockedRate ${(agg.friction.blockedRate * 100).toFixed(1)}%）`],
    ['空态', `Table 渲染 ${agg.empty.tables} 次，空态出现 ${agg.empty.emptyShown} 次（${(agg.empty.rate * 100).toFixed(1)}%）`],
    ['错误提示', `FormField ${agg.errors.fields} 次，错误展示 ${agg.errors.shown} 次（${(agg.errors.rate * 100).toFixed(1)}%）`],
    ['契约越界', `${agg.violations.count} 条${agg.violations.top.length ? '：' + agg.violations.top.map((v) => `${v.key}(${v.count})`).join(' · ') : ''}`],
    ['隐私擦除', `${agg.scrubbed} 个字段被擦掉${agg.scrubbed > 0 ? '（有人在发内容字段，要查）' : ''}`],
  ];
  L.push('');
  for (const [k, v] of block) L.push(`${k}：${v}`);
  return L.join('\n');
}

export function formatCompare(cmp) {
  const L = [];
  L.push('改动前后对比（同口径）');
  L.push('');
  if (!cmp.changed.length) L.push('  事件面没有变化');
  for (const r of cmp.changed) {
    const pct = r.pct === null ? '新增' : `${r.pct > 0 ? '+' : ''}${r.pct}%`;
    L.push(`  ${r.key.padEnd(28)} ${String(r.before).padStart(5)} → ${String(r.after).padStart(5)}  (${r.delta > 0 ? '+' : ''}${r.delta}, ${pct})`);
  }
  L.push('');
  L.push(`  blockedRate  ${(cmp.blockedRate.before * 100).toFixed(1)}% → ${(cmp.blockedRate.after * 100).toFixed(1)}%`);
  L.push(`  空态率       ${(cmp.emptyRate.before * 100).toFixed(1)}% → ${(cmp.emptyRate.after * 100).toFixed(1)}%`);
  L.push(`  错误提示率   ${(cmp.errorRate.before * 100).toFixed(1)}% → ${(cmp.errorRate.after * 100).toFixed(1)}%`);
  L.push(`  契约越界     ${cmp.violations.before} → ${cmp.violations.after}`);
  return L.join('\n');
}
