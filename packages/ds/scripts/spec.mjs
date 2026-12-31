#!/usr/bin/env node
/**
 * 行为层验收：真跑 Chromium（实时，不用虚拟时间），跑一次绿、一次红。
 *   绿 = 正常初始化，必须 18/18 全过
 *   红 = ?disable=1 关掉行为层，必须至少 1 条 FAIL —— 证明判据有区分力，不是空转
 *
 * 为什么不用 chromium --dump-dom --virtual-time-budget：虚拟时间会压掉 rAF 帧，
 * 机器驱动的键盘状态迁移跑不完，判据会假红（本仓库踩过这个坑）。
 *
 * 用法：node scripts/spec.mjs            # CHROMIUM=/path/to/chromium 可覆盖
 */
import { requireChrome } from './lib/chrome.mjs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const PAGE = 'file://' + resolve(ROOT, 'demo/behavior-spec.html');
const BIN = requireChrome();

const parse = (text) => {
  const total = /TOTAL (\d+) PASS (\d+) FAIL (\d+)/.exec(text);
  return { text, pass: total ? +total[2] : 0, fail: total ? +total[3] : -1, total: total ? +total[1] : 0 };
};

async function runOnce(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(
    () => /TOTAL \d+ PASS \d+ FAIL \d+/.test(document.getElementById('out')?.textContent || ''),
    null,
    { timeout: 8000 }
  );
  const text = await page.locator('#out').innerText();
  await page.close();
  return { ...parse(text), errors };
}

const browser = await chromium.launch({ executablePath: BIN, args: ['--no-sandbox', '--disable-gpu'] });

console.log('【绿】正常初始化');
const green = await runOnce(browser, PAGE);
console.log(green.text.split('\n').map((l) => '  ' + l).join('\n'));

console.log('\n【红】?disable 关闭行为层（判据必须失败）');
const red = await runOnce(browser, PAGE + '?disable=1');
const redFails = red.text.split('\n').filter((l) => l.startsWith('FAIL'));
console.log(`  红样本 FAIL 数：${red.fail}${redFails.length ? '（示例：' + redFails[0] + '）' : ''}`);

await browser.close();

const okGreen = green.fail === 0 && green.pass > 0;
const okRed = red.fail > 0;
if (green.errors.length) console.log('\n绿样本页面报错：\n  ' + green.errors.join('\n  '));
console.log(`\n${okGreen ? '✓' : '✗'} 绿样本 ${green.pass}/${green.total} 通过`);
console.log(`${okRed ? '✓' : '✗'} 红样本如预期失败（${red.fail} 条）`);
if (!okGreen || !okRed) {
  if (!okGreen) console.log('\n注意：绿样本有失败项，行为层实现有问题。');
  if (!okRed) console.log('\n注意：红样本也全过，说明验收判据是空转的。');
  process.exit(1);
}
process.exit(0);
