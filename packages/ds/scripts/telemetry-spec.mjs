#!/usr/bin/env node
/**
 * 传感面行为验收：真浏览器、真点击，断言的是一条条事件是否在正确的语义点上发出来。
 *
 * 为什么必须有这一层：check-telemetry 只能证明「源码里有 emit」，证明不了「点下去会不会发」。
 * 组件里 emit 挂错位置（比如挂在 onChange 却写了 onInput、或 blocked 分支提前 return），
 * 源码闸门是绿的，报表却永远是空的。
 *
 * 结构：绿（on）→ 逐个交互断言事件；红（off）→ 同一批交互，必须一条事件都没有。
 * 红的意义：证明「有流量」不是夹具自己造的，而是 sink 注入后才有的。
 *
 * 用法：node scripts/telemetry-spec.mjs [--json]
 */
import { requireChrome } from './lib/chrome.mjs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = pathToFileURL(join(ROOT, 'demo-react/telemetry-spec.html')).href;
const BIN = requireChrome();
const jsonOut = process.argv.includes('--json');

const results = [];
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const check = (name, fn) => {
  try {
    const detail = fn();
    results.push({ name, status: 'PASS', detail: detail || '' });
  } catch (e) {
    results.push({ name, status: 'FAIL', detail: String(e.message || e).split('\n')[0].slice(0, 200) });
  }
};

const browser = await chromium.launch({ executablePath: BIN, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(PAGE);
await page.waitForFunction(() => Array.isArray(window.__dsEvents) && window.__dsEvents.length > 0, null, { timeout: 10000 });

const events = () => page.evaluate(() => window.__dsEvents);
const find = (evs, component, event) => evs.filter((e) => e.component === component && e.event === event);
const settle = () => page.waitForTimeout(120);

// ── 1. 挂载：每个组件都发一次 render ────────────────────────────────
const mounted = await events();
const rendered = new Set(mounted.filter((e) => e.event === 'render').map((e) => e.component));
check('挂载即感应：全部 17 个组件各发一次 render', () => {
  // 挂载阶段允许 effect 级事件（Table.empty_shown 就是挂载即发），但不许出现任何交互事件
  const interaction = mounted.filter((e) => !['render', 'empty_shown', 'violation'].includes(e.event));
  assert(interaction.length === 0, `挂载阶段出现了交互事件：${interaction.map((e) => `${e.component}.${e.event}`).join(',')}`);
  const missing = ['Button', 'Input', 'Select', 'DatePicker', 'Modal', 'Table', 'Switch', 'Tag', 'Empty', 'Card', 'Text', 'Stack', 'Divider', 'FormField', 'Checkbox', 'Pagination', 'Spinner'].filter((c) => !rendered.has(c));
  assert(missing.length === 0, `没有发 render 的组件：${missing.join(',')}`);
  return `${rendered.size} 个组件`;
});

check('render 事件带 propsKeys 与耗时桶，不带具体值', () => {
  const r = mounted.find((e) => e.event === 'render');
  assert(typeof r.propsKeys === 'string' && r.propsKeys.length > 0, `propsKeys 缺失：${JSON.stringify(r)}`);
  assert(['<16', '16-50', '50-150', '150-500', '500+'].includes(String(r.durationMsBucket)), `durationMsBucket 非法：${r.durationMsBucket}`);
});

check('空表格真渲染时发 Table.empty_shown（行数只发分桶）', () => {
  const e = find(mounted, 'Table', 'empty_shown');
  assert(e.length === 1, `期望 1 条，实际 ${e.length}`);
  assert(e[0].rowsBucket === '0', `rowsBucket=${e[0].rowsBucket}`);
});

// ── 2. 交互：blocked 点击必须也发 ──────────────────────────────────
await page.getByRole('button', { name: /^保\s*存$/ }).click();
await settle();
const baseSid = mounted[0].sid;
let evs = await events();
check('Button.press：正常点击 outcome=ok', () => {
  const e = find(evs, 'Button', 'press');
  assert(e.length >= 1 && e.some((x) => x.outcome === 'ok'), `press 事件：${JSON.stringify(e)}`);
});

await page.getByRole('button', { name: /^提\s*交$/ }).click({ force: true });
await settle();
evs = await events();
check('Button.press：disabled 点击仍发 outcome=blocked（摩擦信号不能丢）', () => {
  const blocked = find(evs, 'Button', 'press').filter((e) => e.outcome === 'blocked');
  assert(blocked.length === 1, `blocked 次数=${blocked.length}`);
});

// ── 3. Input change / blur ────────────────────────────────────────
const box = page.getByRole('textbox').first();
await box.click();
await box.fill('user@example.com');
await settle();
const typedValue = 'user@example.com';
await page.keyboard.press('Tab');
await settle();
evs = await events();
check('Input.change 与 Input.blur 都在', () => {
  assert(find(evs, 'Input', 'change').length >= 1, '没有 change');
  assert(find(evs, 'Input', 'blur').length >= 1, '没有 blur');
});
check('内容不泄漏：输入的字面值绝不出现在任何事件里', () => {
  const leaked = evs.filter((e) => JSON.stringify(e).includes(typedValue));
  assert(leaked.length === 0, `泄漏：${JSON.stringify(leaked[0])}`);
});

// ── 4. FormField.error_shown ─────────────────────────────────────
await page.getByRole('button', { name: '制造错误' }).click();
await settle();
evs = await events();
check('FormField.error_shown：错误真的渲染出来才发', () => {
  const e = find(evs, 'FormField', 'error_shown');
  assert(e.length === 1, `次数=${e.length}`);
});

// ── 5. Tag/Card 这类纯展示件不发交互 ──────────────────────────────
check('纯展示件不越界：Tag/Card/Text/Stack/Divider/Spinner 只有 render', () => {
  const bad = evs.filter((e) => ['Tag', 'Card', 'Text', 'Stack', 'Divider', 'Spinner'].includes(e.component) && e.event !== 'render' && e.event !== 'violation');
  assert(bad.length === 0, `${bad.map((e) => `${e.component}.${e.event}`).join(',')}`);
});

// ── 6. Select pick ───────────────────────────────────────────────
await page.getByRole('combobox').click();
await page.waitForTimeout(200);
await page.locator('.ant-select-item-option').first().click();
await settle();
evs = await events();
check('Select.pick', () => {
  assert(find(evs, 'Select', 'pick').length === 1, `次数=${find(evs, 'Select', 'pick').length}`);
});

// ── 7. Switch / Checkbox ─────────────────────────────────────────
await page.getByRole('switch').click();
await page.getByRole('checkbox').click();
await settle();
evs = await events();
check('Switch.toggle 与 Checkbox.toggle', () => {
  assert(find(evs, 'Switch', 'toggle').length === 1, `switch=${find(evs, 'Switch', 'toggle').length}`);
  assert(find(evs, 'Checkbox', 'toggle').length === 1, `checkbox=${find(evs, 'Checkbox', 'toggle').length}`);
});

// ── 8. Pagination ────────────────────────────────────────────────
await page.getByRole('button', { name: '第 2 页' }).click();
await settle();
evs = await events();
check('Pagination.page_change 带 page', () => {
  const e = find(evs, 'Pagination', 'page_change');
  assert(e.length === 1 && e[0].page === 2, JSON.stringify(e));
});

// ── 9. Empty 里的业务按钮 ────────────────────────────────────────
await page.getByRole('button', { name: /^新\s*建$/ }).click();
await settle();
evs = await events();
check('Empty.action_press（业务传进来的节点被点，靠捕获阶段）', () => {
  assert(find(evs, 'Empty', 'action_press').length === 1, `次数=${find(evs, 'Empty', 'action_press').length}`);
});

// ── 10. Modal open / cancel ──────────────────────────────────────
await page.getByRole('button', { name: '打开弹窗' }).click();
await page.waitForTimeout(500);
await page.getByRole('button', { name: 'Close' }).click().catch(async () => {
  await page.locator('.ant-modal-close').click();
});
await page.waitForTimeout(600);
evs = await events();
check('Modal.open 与 Modal.close(outcome=cancel)', () => {
  assert(find(evs, 'Modal', 'open').length === 1, `open=${find(evs, 'Modal', 'open').length}`);
  const close = find(evs, 'Modal', 'close');
  assert(close.length >= 1 && close[0].outcome === 'cancel', JSON.stringify(close));
});

// ── 11. 契约越界自检（这就是 agent 悄悄写错时的传感器）──────────────
check('violation：夹具里那个越界 variant 被运行时抓住，且只抓这一条（不误报自己的接线）', () => {
  const v = mounted.filter((e) => e.event === 'violation');
  assert(v.length === 1, `violation 条数=${v.length}：${JSON.stringify(v)}`);
  assert(v[0].component === 'Button' && v[0].prop === 'variant' && v[0].reason === 'undeclared_variant', JSON.stringify(v[0]));
});

// ── 12. 全量结构自检：字段形状、时序、会话 ─────────────────────────
evs = await events();
check('所有字段都过形状白名单，且无 denylist 字段', () => {
  const deny = new Set(['children', 'label', 'placeholder', 'value', 'text', 'title', 'message', 'description', 'url', 'path', 'email', 'name', 'content', 'html', 'query', 'input']);
  const SHAPE = /^[\w:./*<>@#+-]{1,64}$/;
  const bad = [];
  for (const e of evs) {
    for (const [k, val] of Object.entries(e)) {
      if (['component', 'event', 'sid', 'app', 'build', 'screen', 'propsKeys'].includes(k)) continue;
      if (deny.has(k)) bad.push(`${e.component}.${e.event}.${k}`);
      if (typeof val === 'string' && !SHAPE.test(val) && k !== 'sid') bad.push(`${e.component}.${e.event}.${k}=${val}`);
    }
  }
  assert(bad.length === 0, bad.slice(0, 3).join(' / '));
});
check('同一会话同一个 sid；ts 单调不减', () => {
  const sids = new Set(evs.map((e) => e.sid));
  assert(sids.size === 1, `sid 种类=${sids.size}（配置对象每次渲染都新建，会把会话切碎）`);
  assert(evs.every((e) => e.sid === baseSid), 'sid 与挂载时不一致');
  let prev = 0;
  for (const e of evs) {
    assert(Number(e.ts) >= prev, 'ts 回退');
    prev = Number(e.ts);
  }
});
check('页面无 JS 异常', () => {
  assert(pageErrors.length === 0, pageErrors[0]);
});

const onCount = evs.length;

// ── 红对照：同一批交互，不给 sink，必须 0 条 ──────────────────────
await page.evaluate(() => window.__dsMount('off'));
await page.waitForTimeout(300);
await page.getByRole('button', { name: /^保\s*存$/ }).click();
await page.getByRole('button', { name: '打开弹窗' }).click();
await page.waitForTimeout(400);
await page.locator('.ant-modal-close').click().catch(() => {});
const offCount = await page.evaluate(() => window.__dsEvents.length);

check('红：不注入 sink 时 0 事件（默认关闭，不是默认采集）', () => {
  assert(offCount === 0, `未注入 sink 却收到 ${offCount} 条事件`);
  return '0 条';
});

await browser.close();

const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
const _pad = (s) => String(s).padEnd(58 - [...String(s)].length + [...String(s)].length);

console.log(`\n传感面行为验收（真 Chromium · 真点击）\n事件总量 ${onCount} 条，交互事件 ${onCount - rendered.size} 条\n`);
for (const r of results) {
  console.log(`${r.status === 'PASS' ? '✓' : '✗'} ${r.name}`);
  if (r.status === 'FAIL') console.log(`    ${r.detail}`);
  else if (r.detail) console.log(`    ${r.detail}`);
}
console.log(`\nTOTAL ${results.length} PASS ${pass} FAIL ${fail}\n`);

// 落证据：agent 后续读这个文件做「改动前基线」
const outDir = join(ROOT, 'telemetry');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const jsonl = join(outDir, `browser-spec-${stamp}.jsonl`);
writeFileSync(jsonl, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
// 同目录写一份 meta：dso ingest 靠它拒绝「拿红跑的基线证明改动有效」
writeFileSync(jsonl.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, page: 'demo-react/telemetry-spec', results }, null, 2));
writeFileSync(join(outDir, 'browser-spec-latest.json'), JSON.stringify({ at: new Date().toISOString(), onCount, offCount, results }, null, 2));
if (jsonOut) console.log(JSON.stringify({ onCount, offCount, results }, null, 2));

process.exit(fail === 0 ? 0 : 1);
