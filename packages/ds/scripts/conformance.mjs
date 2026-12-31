#!/usr/bin/env node
/**
 * 一致性验收（conformance）：同一份契约，两套实现，同一批断言。
 *
 * 这是「契约是缝」这句话唯一的证据形式。只靠截图和肉眼，换底座时没人知道行为有没有变。
 *
 * 判据只用**契约里写过的东西**：角色、可访问名、键盘操作、行数。
 * 不碰类名、不碰内部结构 —— 否则测的是 antd 或 Zag 的实现细节，不是契约。
 *
 * 用法：node scripts/conformance.mjs [--json] [--target vanilla|react] [--a11y-only] [--no-a11y]
 */
import { requireChrome } from './lib/chrome.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const only = args.includes('--target') ? args[args.indexOf('--target') + 1] : null;
const noA11y = args.includes('--no-a11y');
const _a11yOnly = args.includes('--a11y-only');

const TARGETS = [
  { id: 'vanilla', label: '零依赖版（原生 + Zag）', page: 'demo/conformance.html' },
  { id: 'react', label: 'antd 版（React 19 + antd 6）', page: 'demo-react/conformance.html' },
].filter((t) => !only || t.id === only);

const results = [];
const record = (target, name, status, detail = '') => results.push({ target, name, status, detail });
const soft = async (target, name, fn) => {
  try {
    const detail = await fn();
    record(target, name, 'PASS', detail || '');
  } catch (e) {
    record(target, name, 'FAIL', String(e.message || e).split('\n')[0].slice(0, 160));
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const deviations = [];
/** 观测项：记录事实，不进 PASS/FAIL 汇总。用于已知缺口与第三方底座的偏差取证。 */
const observe = async (target, name, fn) => {
  try {
    record(target, name, 'WARN', (await fn()) || '');
  } catch (e) {
    record(target, name, 'WARN', String(e.message || e).split('\n')[0].slice(0, 160));
  }
};

const url = (t, q = '') => pathToFileURL(join(ROOT, t.page)).href + q;

const AXE = join(ROOT, 'node_modules/axe-core/axe.min.js');
const runAxe = async (page) => {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    // biome-ignore lint/correctness/noUndeclaredVariables: axe is injected into the page by addScriptTag
    const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help }));
  });
};

const browser = await chromium.launch({ executablePath: requireChrome(), args: ['--no-sandbox'] });

for (const t of TARGETS) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  /* ---------- A1 加载 ---------- */
  await soft(t.id, 'A1 页面加载无报错', async () => {
    await page.goto(url(t));
    await page.waitForTimeout(900);
    assert(consoleErrors.length === 0, `控制台报错：${consoleErrors[0]}`);
    assert(await page.getByRole('heading', { level: 1 }).isVisible(), '没有 h1');
    return 'h1 可见，0 报错';
  });

  /* ---------- A2 弹层：能开、焦点在里面、Esc 能关 ---------- */
  await soft(t.id, 'A2 Modal：打开 → 焦点入内 → Esc 关闭', async () => {
    await page.goto(url(t, '?open=dialog'));
    await page.waitForTimeout(1200);
    const dlg = page.getByRole('dialog');
    await dlg.waitFor({ state: 'visible', timeout: 4000 });
    const inside = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return !!(d && d.contains(document.activeElement));
    });
    assert(inside, '打开后焦点不在对话框中');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    assert(!(await page.getByRole('dialog').isVisible().catch(() => false)), 'Esc 没有关掉对话框');
    return '打开 / 焦点入内 / Esc 关闭 均通过';
  });

  /* ---------- A3 选择器：展开 aria-expanded 与键盘选中 ---------- */
  await soft(t.id, 'A3 Select：展开 aria-expanded → 键盘选中', async () => {
    await page.goto(url(t));
    await page.waitForTimeout(1000);
    const combo = page.getByRole('combobox').first();
    await combo.waitFor({ state: 'visible', timeout: 4000 });

    await combo.click();
    await page.waitForTimeout(500);
    assert((await combo.getAttribute('aria-expanded')) === 'true', '点击控件后没有展开（aria-expanded≠true）');

    // 不数 DOM 里有多少个 option：antd 用虚拟列表，只渲染可见项，数它等于测它的实现细节。
    const options = await page.getByRole('option').count();
    assert(options >= 1, '展开后没有任何 role="option"');

    // 键盘把高亮挪到第一个人工项，记下它的可访问名，回车后再回读 aria-selected。
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(200);
    const picked = await page.evaluate(() => {
      const cb = document.querySelector('[role="combobox"]');
      const id = cb?.getAttribute('aria-activedescendant');
      const el = id ? document.getElementById(id) : null;
      return (el?.textContent || '').trim();
    });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    assert((await combo.getAttribute('aria-expanded')) !== 'true', '选中后没有收起');

    assert(picked, '键盘没有落到任何选项上（aria-activedescendant 为空）');
    await combo.click();
    await page.waitForTimeout(500);
    const selected = await page.evaluate(() => {
      const el = document.querySelector('[role="option"][aria-selected="true"]');
      return el ? el.textContent.trim() : null;
    });
    assert(selected === picked, `重新展开后 aria-selected 的项是「${selected}」，期望「${picked}」`);
    return `${options} 个可见选项 / 键盘选中「${picked}」→ aria-selected 回读一致`;
  });

  /* ---------- A4 日期：点开面板、Esc 关闭 ---------- */
  const calendarOpen = () =>
    page.evaluate(() => {
      // 「看得见」= 中心点真的hit到自己。面板被 0 高度裁掉时，内部表格的 rect 仍是满高，
      // 只量 rect 会把「已关闭」永远判成「打开」——这正是上一轮 Esc 断言的假阳性来源。
      const perceivable = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) return false;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
        const x = Math.round(r.left + r.width / 2);
        const y = Math.round(r.top + r.height / 2);
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
        const hit = document.elementFromPoint(x, y);
        return !!(hit && (el === hit || el.contains(hit)));
      };
      const positioned = [...document.querySelectorAll('[role="grid"],[data-part="positioner"]')].filter(perceivable);
      const grids = [...document.querySelectorAll('table')].filter(
        (tb) => perceivable(tb) && tb.querySelectorAll('td').length >= 28,
      );
      return positioned.length + grids.length > 0;
    });

  await soft(t.id, 'A4 DatePicker：点开面板 → Esc 关闭', async () => {
    await page.goto(url(t));
    await page.waitForTimeout(1000);
    const label = page.getByText('生效日期', { exact: true }).first();
    await label.waitFor({ state: 'visible', timeout: 4000 });
    const box = label.locator('xpath=following::input[1]');
    await box.click();
    await page.waitForTimeout(800);
    assert(await calendarOpen(), '点击后没有出现日历面板');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    assert(!(await calendarOpen()), 'Esc 没有关闭日历面板');
    return '面板打开 → Esc 关闭';
  });

  /* ---------- A5 表格：行数与表头 ---------- */
  await soft(t.id, 'A5 Table：3 行数据 + 表头可见', async () => {
    await page.goto(url(t));
    await page.waitForTimeout(1000);
    const table = page.getByRole('table').first();
    await table.waitFor({ state: 'visible', timeout: 4000 });
    const rows = await table.locator('tbody tr').count();
    assert(rows === 3, `数据行数 ${rows}，期望 3`);
    for (const h of ['名称', '时区', '状态', '最近同步']) {
      assert(await page.getByRole('columnheader', { name: h }).first().isVisible(), `表头缺「${h}」`);
    }
    return '3 行 / 4 个表头';
  });

  /* ---------- A6 可访问性（axe，WCAG 2 A/AA） ---------- */
  if (!noA11y) {
    await soft(t.id, 'A6 a11y：基准页 axe serious/critical = 0', async () => {
      await page.goto(url(t));
      await page.waitForTimeout(900);
      const v = await runAxe(page);
      const bad = v.filter((x) => x.impact === 'serious' || x.impact === 'critical');
      const base = join(ROOT, 'conformance/a11y-baseline.json');
      const baseline = existsSync(base) ? JSON.parse(readFileSync(base, 'utf8')) : {};
      const allowed = new Set(baseline[t.id] || []);
      const fresh = bad.filter((x) => !allowed.has(x.id));
      assert(fresh.length === 0, fresh.map((x) => `${x.id}(${x.nodes}处) ${x.help}`).join(' | '));
      return bad.length ? `已知并已登记：${bad.map((x) => x.id).join(', ')}` : '0 处 serious/critical';
    });

    await soft(t.id, 'A7 a11y：弹层打开态 axe serious/critical = 0', async () => {
      await page.goto(url(t, '?open=dialog'));
      await page.waitForTimeout(1300);
      const v = await runAxe(page);
      const bad = v.filter((x) => x.impact === 'serious' || x.impact === 'critical');
      const base = join(ROOT, 'conformance/a11y-baseline.json');
      const baseline = existsSync(base) ? JSON.parse(readFileSync(base, 'utf8')) : {};
      const allowed = new Set(baseline[`${t.id}:dialog`] || []);
      const fresh = bad.filter((x) => !allowed.has(x.id));
      assert(fresh.length === 0, fresh.map((x) => `${x.id}(${x.nodes}处) ${x.help}`).join(' | '));
      return bad.length ? `已知并已登记：${bad.map((x) => x.id).join(', ')}` : '0 处 serious/critical';
    });
  }

  /* ---------- A8（观测项，不计入 PASS/FAIL）日历面板的可访问语义 ---------- */
  await observe(t.id, 'A8 观测：日历面板的可访问语义', async () => {
    await page.goto(url(t));
    await page.waitForTimeout(1000);
    await page.getByText('生效日期', { exact: true }).first().locator('xpath=following::input[1]').click();
    await page.waitForTimeout(800);

    // 先把「选中态」造出来：点掉 15 号，再重开面板读语义。空日历本来就没有选中项，
    // 上一版直接查 aria-selected 得到的是「没选」而不是「没语义」，属于测试自身的假阳性。
    const day = page.locator('[role="gridcell"], td').filter({ hasText: /^15$/ }).first();
    if (await day.count()) {
      await day.click();
      await page.waitForTimeout(400);
    }
    await page.getByText('生效日期', { exact: true }).first().locator('xpath=following::input[1]').click();
    await page.waitForTimeout(800);

    const sem = await page.evaluate(() => {
      const perceivable = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) return false;
        const x = Math.round(r.left + r.width / 2);
        const y = Math.round(r.top + r.height / 2);
        const hit = document.elementFromPoint(x, y);
        return !!(hit && (el === hit || el.contains(hit)));
      };
      const grid =
        [...document.querySelectorAll('[role="grid"]')].filter(perceivable)[0] ||
        [...document.querySelectorAll('table')].filter((tb) => perceivable(tb) && tb.querySelectorAll('td').length >= 28)[0];
      if (!grid) return { missing: ['面板未出现'] };
      const missing = [];
      if (!grid.getAttribute('role')) missing.push('role=grid');
      if (!grid.querySelector('[role="gridcell"]')) missing.push('role=gridcell');
      if (!grid.querySelector('[aria-selected="true"]')) missing.push('选中日的 aria-selected');
      if (!grid.getAttribute('aria-label') && !document.querySelector('[aria-live],[role="status"]')) missing.push('当前月份的朗读文本');
      return { missing, cells: grid.querySelectorAll('td').length };
    });
    deviations.push({ target: t.id, check: 'calendar-semantics', ...sem });
    return sem.missing.length ? `缺口：${sem.missing.join(' / ')}` : `${sem.cells} 格，语义完整`;
  });

  await ctx.close();
}
await browser.close();

const summary = {
  total: results.length,
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  warn: results.filter((r) => r.status === 'WARN').length,
};
mkdirSync(join(ROOT, 'conformance'), { recursive: true });
writeFileSync(join(ROOT, 'conformance/deviations.json'), JSON.stringify({ ts: new Date().toISOString(), deviations }, null, 2) + '\n');
writeFileSync(join(ROOT, 'conformance/last-run.json'), JSON.stringify({ ts: new Date().toISOString(), summary, results }, null, 2) + '\n');

if (jsonOut) {
  console.log(JSON.stringify({ summary, results }, null, 2));
} else {
  for (const t of TARGETS) {
    console.log(`\n【${t.label}】`);
    for (const r of results.filter((x) => x.target === t.id)) {
      const mark = r.status === 'PASS' ? '✓' : r.status === 'WARN' ? '⚠' : '✗';
      console.log(`  ${mark} ${r.name}${r.detail ? `  —— ${r.detail}` : ''}`);
    }
  }
  console.log(`\n合计 ${summary.total} 条：${summary.pass} PASS / ${summary.fail} FAIL${summary.warn ? ` / ${summary.warn} 观测` : ''}`);
}
process.exit(summary.fail ? 1 : 0);
