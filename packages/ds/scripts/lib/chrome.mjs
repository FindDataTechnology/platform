// 找一台真 Chrome/Chromium。
//
// 为什么单独一个文件：闸门脚本原来各自把 `/usr/local/bin/chromium` 写死，
// 结果同一个仓在 Linux（chromium 装在 /usr/local/bin）和 macOS（Chrome 装成 app）
// 上行为不同 —— 在 mac 上 `verify --full` 会直接崩在浏览器启动，看起来像「仓坏了」。
// 环境差异要在这里收口，不要散在每道闸门里。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 优先级：显式覆盖（CHROMIUM 环境变量）→ 平台常见安装位置 → playwright 缓存。 */
export function chromeCandidates() {
  const home = os.homedir();
  const list = [
    '/usr/local/bin/chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ];
  // playwright 的缓存目录（大小写因版本而异），有就直接用，省得再装一份
  for (const base of [
    path.join(home, 'Library/Caches/ms-playwright'),
    path.join(home, '.cache/ms-playwright'),
  ]) {
    try {
      for (const d of fs.readdirSync(base)) {
        if (!d.startsWith('chromium')) continue;
        for (const rel of [
          'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
          'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
          'chrome-linux/chrome',
        ]) {
          list.push(path.join(base, d, rel));
        }
      }
    } catch {}
  }
  return list;
}

/** 返回第一个存在的浏览器路径；都没有则返回 null（调用方决定是跳过还是报错）。 */
export function findChrome(explicit) {
  const cands = explicit ? [explicit, ...chromeCandidates()] : chromeCandidates();
  const env = process.env.CHROMIUM;
  if (env) cands.unshift(env);
  for (const p of cands) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

/** 要浏览器但没有时统一抛这个，提示怎么修，而不是丢一个 spawn ENOENT。 */
export function requireChrome(explicit) {
  const p = findChrome(explicit);
  if (!p) {
    throw new Error(
      '找不到 Chrome/Chromium：装一个，或用 CHROMIUM=/path/to/chrome 指定（macOS 默认在 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome）',
    );
  }
  return p;
}
