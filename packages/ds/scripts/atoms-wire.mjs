#!/usr/bin/env node
// atoms-wire：把一个存量仓接到组件库的 @ds/atoms 上，并把"看起来接上了"和"真的接上了"分开。
//
// 为什么要有这条命令：手工接一个仓要改四处（12 个 shim、CSS 的 @source、vite alias、
// tsconfig paths），其中 @source 最阴——路径算错一级，Tailwind 静默忽略，`vite build`
// 照常成功、CSS 大小看着也正常（全是仓内 recipes 的类），只有真看页面才发现样式丢了一半。
// 所以本命令的通过判据不是 "build 成功"，而是**构建产物的 CSS 里必须出现只有 atoms 才有的类**。
//
//   node scripts/atoms-wire.mjs --root <仓>            # 只探测，打印计划（默认）
//   node scripts/atoms-wire.mjs --root <仓> --apply    # 改文件并立刻验证，失败自动回滚
//   node scripts/atoms-wire.mjs --root <仓> --check    # 只验证已接线的仓是否真的接上了
import { readdir, readFile, writeFile, stat, readlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const DS = resolve(HERE, '..');
const ATOMS = join(DS, 'atoms');

const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const flag = (n) => args.includes(`--${n}`);

const ROOT = resolve(arg('root', process.cwd()));
const APPLY = flag('apply');
const KEEP = flag('keep'); // 失败也不回滚：排查用
const CHECK = flag('check');
const BLOCKS = join(DS, 'blocks');
// 目录即清单。这里曾经写死 10 件，atoms 扩到 16 件后脚本还在按旧的算——
// 于是「新件已在库里有实现」这件事脚本自己不知道，接线能力悄悄落后于库。
const listTsx = async (d) =>
  (await readdir(d).catch(() => [])).filter((f) => f.endsWith('.tsx') && !['icons.tsx', 'README.md'].includes(f));
const ATOM_FILES = [...(await listTsx(ATOMS)).map((f) => f.replace(/\.tsx$/, '')), 'cn', 'observe'];
const BLOCK_FILES = (await listTsx(BLOCKS)).map((f) => f.replace(/\.tsx$/, ''));
// blocks 里只有一个非组件模块（toast 的纯 reducer），它落在宿主的 src/lib 而不是 src/components/ui
const BLOCK_LIB = ['toast-core'];
const ATOM_SHIMS = [...ATOM_FILES.map((n) => `${n}.tsx`), 'cn.ts', 'observe.ts'];
const BLOCK_SHIMS = [...BLOCK_FILES.map((n) => `${n}.tsx`), ...BLOCK_LIB.map((n) => `${n}.ts`)];
const SHIMS = [...ATOM_SHIMS, ...BLOCK_SHIMS];

const log = (s) => console.log(s);
const plan = [];
const blockers = [];

const exists = async (p) => !!(await stat(p).catch(() => null));

// ── 探测 ────────────────────────────────────────────────────────────────────
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8').catch(() => '{}'));
const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
const twVersion = deps.tailwindcss ?? null;
const twMajor = twVersion ? Number(String(twVersion).replace(/[^0-9.]/g, '').split('.')[0]) : null;

const uiDir = join(ROOT, 'src', 'components', 'ui');
const hasUi = await exists(uiDir);
if (!hasUi) blockers.push('没有 src/components/ui：这个仓不是 native 车道，先确认它该不该接 atoms');

// CSS 入口：Tailwind 4 认 @import "tailwindcss"
let cssEntry = null;
async function findCss(dir) {
  let ents = [];
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!['node_modules', 'dist', '.git'].includes(e.name)) await findCss(full);
    } else if (e.name.endsWith('.css')) {
      const s = await readFile(full, 'utf8');
      if (/@import\s+["']tailwindcss["']/.test(s)) cssEntry = cssEntry ?? full;
    }
  }
}
await findCss(join(ROOT, 'src'));

const viteCfg = ['vite.config.ts', 'vite.config.mts', 'vite.config.js'].map((f) => join(ROOT, f)).find(async () => true);
let vitePath = null;
for (const f of ['vite.config.ts', 'vite.config.mts', 'vite.config.js']) if (await exists(join(ROOT, f))) vitePath = join(ROOT, f);
const tsPath = join(ROOT, 'tsconfig.json');
const hasBaseline = await exists(join(ROOT, '.dsm', 'recipes.baseline.json'));

log(`\natoms-wire · ${relative(process.cwd(), ROOT) || '.'}`);
log(`  tailwind ${twVersion ?? '（未声明）'}${twMajor ? ` → v${twMajor}` : ''} · CSS 入口 ${cssEntry ? relative(ROOT, cssEntry) : '无'} · 测量基线 ${hasBaseline ? '有' : '无'}`);

if (twMajor === 3) blockers.push('Tailwind v3：用 postcss content 数组而非 @source，本命令不支持，需手工把 atoms 加进 content');
if (!cssEntry) blockers.push('找不到 @import "tailwindcss" 的 CSS：不确定样式从哪来，先人工确认');

// ── 计划 ────────────────────────────────────────────────────────────────────
const toShim = [];
for (const name of SHIMS) {
  // toast-core 这类模块落在宿主的 src/lib，不在 src/components/ui
  const cand = [join(uiDir, name), join(ROOT, 'src', 'lib', name)];
  let target = null;
  for (const c of cand) if (await exists(c)) { target = c; break; }
  if (!target) continue;
  const s = await readFile(target, 'utf8');
  if (s.includes('@ds/atoms') || s.includes('@ds/blocks')) continue;
  toShim.push({ name, path: target, layer: ATOM_SHIMS.includes(name) ? 'atoms' : 'blocks' });
}
for (const layer of ['atoms', 'blocks']) {
  const g = toShim.filter((x) => x.layer === layer);
  if (g.length) plan.push(`${g.length} 个${layer === 'atoms' ? '原子件' : '组合件'}改 shim：${g.map((x) => x.name).join(', ')}`);
}

const cssPatches = [];
if (cssEntry) {
  const s = await readFile(cssEntry, 'utf8');
  for (const [key, dir] of [['atoms', ATOMS], ['blocks', BLOCKS]]) {
    if (new RegExp(`ds/${key}["']`).test(s)) continue;
    // 相对基准是 CSS 文件自己所在的目录 —— 算错一级就是静默失效
    const rel = relative(dirname(cssEntry), dir).replace(/\\/g, '/');
    cssPatches.push({ key, rel, snippet: `@source "${rel}";` });
    plan.push(`CSS 加 @source "${rel}"`);
  }
}

// 语义色 token：Tailwind v4 对未定义的 token 不生成 utility——类写了、构建成功、样式不存在。
// 实测：6 个接入了 atoms 的仓里 Card/Input/Tooltip 的背景、描边、焦点环一直是丢的。
let tokenPatch = null;
if (cssEntry) {
  const cs = await readFile(cssEntry, 'utf8');
  if (!cs.includes('tokens.css')) {
    const tokenNames = [...(await readFile(join(ATOMS, 'tokens.css'), 'utf8').catch(() => '')).matchAll(/--color-([a-z-]+)\s*:/g)].map((m) => m[1]);
    const defined = new Set([...cs.matchAll(/--color-([a-z-]+)\s*:/g)].map((m) => m[1]));
    const missTokens = tokenNames.filter((t) => !defined.has(t));
    if (missTokens.length) {
      tokenPatch = {
        rel: relative(dirname(cssEntry), join(ATOMS, 'tokens.css')).replace(/\\/g, '/'),
        miss: missTokens,
      };
      plan.push(`CSS 补 @import tokens.css（本仓未定义的语义色 ${missTokens.length} 个：${missTokens.join(' ')}）`);
    }
  }
}

// 运行时单实例与测试解析：atoms/blocks 的文件在项目根之外，Node 从**它们所在位置**
// 向上找 node_modules，会拿到 ds 仓自己那份 react —— 页面与组件两个 React，
// hooks 报 "Cannot read properties of null (reading 'useMemo')"。
// 这个洞在只跑 tsc+build 的时候完全看不见：build 把 react 当 external，dev 与 test 才炸。
const runtimePatches = [];
for (const f of ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vitest.config.ts', 'vitest.config.mts', 'vitest.config.js']) {
  const p = join(ROOT, f);
  if (!(await exists(p))) continue;
  const s = await readFile(p, 'utf8');
  const needDedupe = !/dedupe\s*:\s*\[[^\]]*["']react["']/.test(s);
  const isVitest = f.startsWith('vitest');
  const needAlias = isVitest && !s.includes('"@ds/blocks"') && !s.includes("'@ds/blocks'");
  if (needDedupe || needAlias) {
    runtimePatches.push({ file: p, name: f, needDedupe, needAlias });
    const bits = [needDedupe && 'dedupe(react)', needAlias && '@ds/* alias'].filter(Boolean).join(' + ');
    plan.push(`${f} 补 ${bits}`);
  }
}

let vitePatch = null;
const missVite = { atoms: false, blocks: false, recipes: false };
if (vitePath) {
  const s = await readFile(vitePath, 'utf8');
  missVite.atoms = !s.includes('"@ds/atoms"');
  missVite.blocks = !s.includes('"@ds/blocks"');
  missVite.recipes = !s.includes('"@ds/recipes"');
  if (missVite.atoms || missVite.blocks || missVite.recipes) {
    // 已有 resolve/alias 也照样改：apply 阶段按「有 alias 表 / 只有 resolve / 都没有」三种情形分别插入，
    // 不新建第二个同名键（那会 TS1117）。早先这里硬拦，等于把所有用过 alias 的仓挡在门外。
    vitePatch = s;
    const want = [
      missVite.atoms && '@ds/atoms',
      missVite.blocks && '@ds/blocks',
      missVite.recipes && '@ds/recipes',
    ].filter(Boolean).join(' / ');
    plan.push(`vite.config 补 alias：${want}`);
  }
} else blockers.push('没有 vite.config：不自动改构建配置');

const tsPatches = [];
{
  const all = (await readdir(ROOT).catch(() => [])).filter((f) => /^tsconfig.*\.json$/.test(f));
  for (const f of all) {
    const full = join(ROOT, f);
    const s = await readFile(full, 'utf8');
    const miss = {
      atoms: !s.includes('"@ds/atoms/*"'),
      blocks: !s.includes('"@ds/blocks/*"'),
      recipes: !s.includes('"@ds/recipes"'),
    };
    if (!miss.atoms && !miss.blocks && !miss.recipes) continue;
    const includesSrc = /"include"\s*:\s*\[[^\]]*src[^\]]*\]/.test(s);
    if (!includesSrc) continue; // 只覆盖 vite.config.ts 的那份不需要
    if (/"paths"\s*:/.test(s)) {
      tsPatches.push({ file: join(ROOT, f), name: f, body: s, merge: true, miss });
      continue;
    }
    tsPatches.push({ file: full, name: f, body: s, miss });
  }
  // React 版本：atoms 按 React 19 的类型写。18 的 @types/react 下会报 TS2786（'Button' cannot be used
  // as a JSX component），报错点看起来在调用方，根因是版本。升级属于改动，所以只拦不自作主张。
  try {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
    const rv = String(pkg.dependencies?.react || pkg.devDependencies?.react || '');
    if (rv && !/19/.test(rv)) blockers.push(`React ${rv}：atoms 需要 React 19（否则报 TS2786），先升级`);
  } catch {}

  if (tsPatches.length)
    plan.push(
      `tsconfig 补 paths：${tsPatches
        .map((t) => `${t.name}（${[t.miss.atoms && '@ds/atoms/*', t.miss.blocks && '@ds/blocks/*', t.miss.recipes && '@ds/recipes'].filter(Boolean).join(' ') || '类型单源'}）`)
        .join('、')}`,
    );
  if (!all.length) blockers.push('没有 tsconfig*.json');
}

if (!plan.length) log('  已经是接线状态（无需改动）');
else for (const p of plan) log(`  · ${p}`);
if (blockers.length) for (const b of blockers) log(`  ✗ ${b}`);

// ── 应用 ────────────────────────────────────────────────────────────────────
const touched = [];
async function write(p, s) {
  await writeFile(p, s);
  touched.push(p);
}

if (APPLY && !blockers.length) {
  for (const item of toShim) {
    const base = item.name.replace(/\.(tsx|ts)$/, '');
    const pkg = item.layer === 'atoms' ? '@ds/atoms' : '@ds/blocks';
    const why =
      base === 'cn' ? 'cn 统一由组件库提供（各仓逐字节相同）。'
      : base === 'observe' ? 'observe 必须单实例：页面配的 sink 与组件发事件要是同一个模块。'
      : `实现只有一份：${pkg}（ds/${item.layer}/${base}）。本文件只做转发，不要再写实现。`;
    await write(item.path, `// ${why}\nexport * from "${pkg}/${base}";\n`);
  }

  if (tokenPatch) {
    let s = await readFile(cssEntry, 'utf8');
    s = s.replace(
      /(@import\s+["']tailwindcss["'];)/,
      `$1\n\n/* 组件库依赖的语义色 token 默认值（Card/Input/Tooltip 要用）。本仓 @theme 里重写同名变量即可覆盖；\n   必须放在本文件 @theme 之前——后出现的胜出。 */\n@import "${tokenPatch.rel}";`,
    );
    await write(cssEntry, s);
  }

  for (const rp of runtimePatches) {
    let s = await readFile(rp.file, 'utf8');
    if (rp.needAlias) {
      // 测试配置常常是独立的、只有 test 段：@ds/* 用字符串 find（前缀匹配子路径），
      // react 交给 dedupe（字符串 "react" 会前缀匹配到 react-dom，反而更糟）。
      const dsRelA = relative(ROOT, ATOMS).replace(/\\/g, '/');
      const dsRelB = relative(ROOT, BLOCKS).replace(/\\/g, '/');
      const block = `  resolve: {\n    dedupe: ["react", "react-dom"],\n    alias: [\n      { find: "@ds/atoms", replacement: path.resolve(import.meta.dirname, ${JSON.stringify(dsRelA)}) },\n      { find: "@ds/blocks", replacement: path.resolve(import.meta.dirname, ${JSON.stringify(dsRelB)}) },\n      { find: "@ds/recipes", replacement: path.resolve(import.meta.dirname, "src/components/ui/recipes.ts") },\n    ],\n  },\n`;
      if (!/from\s+["']node:path["']/.test(s)) s = `import path from "node:path";\n${s}`;
      if (/\bresolve\s*:\s*\{/.test(s)) {
        s = s.replace(/(\bresolve\s*:\s*\{)/, `$1\n    dedupe: ["react", "react-dom"],`);
        rp.needDedupe = false;
      } else {
        s = s.replace(/export default defineConfig\(\{/, `export default defineConfig({\n${block}`);
        rp.needDedupe = false;
      }
    }
    if (rp.needDedupe) {
      if (/\bresolve\s*:\s*\{/.test(s)) {
        s = s.replace(/(\bresolve\s*:\s*\{)/, `$1\n    dedupe: ["react", "react-dom"],`);
      } else {
        s = s.replace(/export default defineConfig\(\{/, `export default defineConfig({\n  resolve: { dedupe: ["react", "react-dom"] },`);
      }
    }
    await write(rp.file, s);
  }

  if (cssPatches.length) {
    let s = await readFile(cssEntry, 'utf8');
    for (const cp of cssPatches) {
      // 已有的 @source 行之后追加，没有就挂在 tailwind 导入后面
      const note = `/* ${cp.key} 的实现在项目根之外：不声明这一条，Tailwind 提取不到它的类——构建照样成功，样式静默丢失 */`;
      if (/@source\s+["'][^"']+["'];/.test(s)) {
        s = s.replace(/(@source\s+["'][^"']+["'];)/, `$1\n${cp.snippet}`);
      } else {
        s = s.replace(/(@import\s+["']tailwindcss["'];)/, `$1\n\n${note}\n${cp.snippet}`);
      }
    }
    await write(cssEntry, s);
  }

  if (vitePatch) {
    const dsRel = relative(ROOT, DS).replace(/\\/g, '/');
    const hasServer = /\bserver\s*:/.test(vitePatch);
    const hasAlias = /\balias\s*:\s*\{/.test(vitePatch);
    const hasResolve = /\bresolve\s*:\s*\{/.test(vitePatch);
    if (hasServer) log('  注：vite.config 已有 server 段，跳过 fs.allow（只影响 dev，build 不受影响）');
    // 只补缺的那几项：已经接了 atoms 的仓不该被再写一遍 atoms（重复键 = TS1117）
    const need = [
      missVite.atoms && `"@ds/atoms": path.resolve(import.meta.dirname, ${JSON.stringify(dsRel + '/atoms')}),`,
      missVite.blocks && `"@ds/blocks": path.resolve(import.meta.dirname, ${JSON.stringify(dsRel + '/blocks')}),`,
      missVite.recipes && `"@ds/recipes": path.resolve(import.meta.dirname, "src/components/ui/recipes.ts"),`,
    ].filter(Boolean);
    let s = vitePatch;
    if (hasAlias) {
      log(`  注：vite.config 已有 resolve.alias，补 ${need.length} 项`);
      s = s.replace(/(\balias\s*:\s*\{)/, `$1\n      ${need.join('\n      ')}`);
      if (!/from\s+["']node:path["']/.test(s)) s = `import path from "node:path";\n${s}`;
    } else if (hasResolve) {
      log('  注：vite.config 已有 resolve 段但没有 alias，补一个 alias 表');
      s = s.replace(/(\bresolve\s*:\s*\{)/, `$1\n    alias: {\n      ${need.join('\n      ')}\n    },`);
      if (!/from\s+["']node:path["']/.test(s)) s = `import path from "node:path";\n${s}`;
    } else {
      if (!/from\s+["']node:path["']/.test(s)) s = `import path from "node:path";\nimport { fileURLToPath } from "node:url";\n${s}`;
      s = s.replace(
        /export default defineConfig\(\{/,
        `const __here = path.dirname(fileURLToPath(import.meta.url));\nconst DS = path.resolve(__here, ${JSON.stringify(dsRel)});\n\nexport default defineConfig({\n  resolve: {\n    alias: {\n      // 组件库实现只有一份；recipes 是皮肤事实源，按仓注入\n      "@ds/atoms": path.join(DS, "atoms"),\n      "@ds/blocks": path.join(DS, "blocks"),\n      "@ds/recipes": path.resolve(__here, "src/components/ui/recipes.ts"),\n    },\n  },\n  ${hasServer ? '' : 'server: { fs: { allow: [path.resolve(__here, ".."), DS] } },'}`,
      );
    }
    await write(vitePath, s);
  }

  for (const t of tsPatches) {
    const dsRel = relative(dirname(t.file), join(DS, 'atoms')).replace(/\\/g, '/');
    const dsRelBlocks = dsRel.replace(/atoms$/, 'blocks');
    let s = t.body;
    if (/"types"\s*:\s*\[/.test(s) && !/"node"/.test(s)) {
      s = s.replace(/"types"\s*:\s*\[/, '"types": [\n      "node",');
    }
    const s0 = s;
    if (t.merge) {
      const ins = [
        t.miss.atoms && `"@ds/atoms/*": ["./${dsRel}/*"],`,
        t.miss.blocks && `"@ds/blocks/*": ["./${dsRelBlocks}/*"],`,
        t.miss.recipes && `"@ds/recipes": ["./src/components/ui/recipes.ts"],`,
        !/"react": \[/.test(s0) && `"react": ["./node_modules/@types/react"],`,
        !/"react\/jsx-runtime": \[/.test(s0) && `"react/jsx-runtime": ["./node_modules/@types/react/jsx-runtime"],`,
        !/"react-dom": \[/.test(s0) && `"react-dom": ["./node_modules/@types/react-dom"],`,
        !/"csstype": \[/.test(s0) && `"csstype": ["./node_modules/csstype"],`,
      ].filter(Boolean).join('\n      ') + '\n      ';
      const merged = s0.replace(/"paths"\s*:\s*\{/, (m) => m + '\n      ' + ins);
      await write(t.file, merged);
      continue;
    }
    s = s0.replace(
      /"compilerOptions"\s*:\s*\{/,
      `"compilerOptions": {\n    "paths": {\n      "@ds/atoms/*": ["./${dsRel}/*"],\n      "@ds/blocks/*": ["./${dsRelBlocks}/*"],\n      "@ds/recipes": ["./src/components/ui/recipes.ts"],\n      "react": ["./node_modules/@types/react"],\n      "react/jsx-runtime": ["./node_modules/@types/react/jsx-runtime"],\n      "react-dom": ["./node_modules/@types/react-dom"],\n      "csstype": ["./node_modules/csstype"]\n    },`,
    );
    await write(t.file, s);
  }
  log(`\n  已改 ${touched.length} 个文件`);
}

// ── 验证：build 成功不算通过，CSS 里得有 atoms 独有的类 ─────────────────────────
async function tokensOf(files) {
  const out = new Set();
  for (const f of files) {
    const s = await readFile(f, 'utf8').catch(() => '');
    for (const m of s.matchAll(/["'`]([^"'`]{2,200})["'`]/g)) {
      for (const tok of m[1].split(/\s+/)) {
        // 只认可能真是类名的 token：必须字母/方括号开头、含 - 或 :、不是纯碎片。
        // 曾把 "-1"（某个数值字面量的残片）算进候选，于是判据永远差一两个，看着像样式丢失。
        if (
          /^[a-z[\]]/.test(tok) &&
          tok.length > 3 &&
          /[-:]/.test(tok) &&
          /^[a-z0-9:[\]/\-.%#(),]+$/.test(tok) &&
          !tok.endsWith(':') &&
          !tok.startsWith('//')
        )
          out.add(tok);
      }
    }
  }
  return out;
}
async function walk(dir, acc = [], exts = /\.(tsx|ts)$/) {
  let ents = [];
  try {
    ents = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of ents) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!['node_modules', 'dist', '.git'].includes(e.name)) await walk(full, acc, exts);
    } else if (exts.test(e.name)) acc.push(full);
  }
  return acc;
}
const esc = (t) => t.replace(/([:\[\]\/.,%()#])/g, '\\$1');

async function verify() {
  const r = { tsc: null, build: null, cssHasAtoms: null, visual: null, ok: false };
  // 1) 类型检查
  try {
    const tscBin = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    if (await exists(tscBin)) {
      const targets = (await readdir(ROOT)).filter((f) => /^tsconfig.*\.json$/.test(f));
      const checked = [];
      for (const f of targets) {
        const body = await readFile(join(ROOT, f), 'utf8');
        if (!/"include"\s*:\s*\[[^\]]*src[^\]]*\]/.test(body)) continue;
        await run(process.execPath, [tscBin, '--noEmit', '-p', join(ROOT, f)], { cwd: ROOT, timeout: 240000 });
        checked.push(f);
      }
      r.tsc = checked.length ? `pass(${checked.join(',')})` : 'skip(no src tsconfig)';
    } else r.tsc = 'skip(no typescript)';
  } catch (e) {
    r.tsc = `fail: ${String(e.stdout || e.message).split('\n')[0]}`;
  }
  // 2) 构建
  const t0 = Date.now();
  try {
    await run('npm', ['run', 'build'], { cwd: ROOT, timeout: 300000, shell: false });
    r.build = 'pass';
  } catch (e) {
    r.build = `fail: ${String(e.stderr || e.message).split('\n').slice(-2)[0] ?? ''}`;
  }
  // 3) 产物 CSS 里必须有 atoms 独有的类 —— 这条才是"真的接上了"
  try {
    const distCss = await walk(join(ROOT, 'dist'), [], /\.css$/);
    // 只认这一轮构建写出来的 CSS。上一次构建的产物里同样有 atoms 的类，拿它判定等于用旧证据
    // 证明新改动 —— build 没跑起来时尤其危险（paas-tide 就是：vite 没装，dist 是 5 小时前的，判据照样 7/7）。
    const fresh = [];
    for (const f of distCss) {
      try {
        if ((await stat(f)).mtimeMs >= t0) fresh.push(f);
      } catch {}
    }
    const atomsTok = await tokensOf((await readdir(ATOMS)).filter((f) => f.endsWith('.tsx')).map((f) => join(ATOMS, f)));
    const repoTok = await tokensOf(await walk(join(ROOT, 'src')));
    const only = [...atomsTok].filter((t) => !repoTok.has(t));
    if (!fresh.length) {
      r.cssHasAtoms = `skip(本轮没有产出新 CSS，旧产物不采信；build=${r.build})`;
      r.ok = false;
    } else {
      const css = (await Promise.all(fresh.map((f) => readFile(f, 'utf8')))).join('\n');
      const hit = only.filter((t) => css.includes(`.${esc(t)}`));
      r.cssHasAtoms = `${hit.length}/${only.length}`;
      r.ok = only.length > 0 && hit.length === only.length;
      // 缺了要说清缺什么，否则只看到一个 N/M 没法查（判据本身不该是个黑盒）
      const miss = only.filter((t) => !css.includes(`.${esc(t)}`));
      if (miss.length) r.cssMissing = miss.slice(0, 6);
    }
  } catch (e) {
    r.cssHasAtoms = `fail: ${e.message}`;
  }
  // 4) 有基线才跑测量台
  if (hasBaseline) {
    try {
      await run(process.execPath, [join(DS, 'packs', 'ds-migrate', 'bin', 'dsm.mjs'), 'visual', '--root', ROOT], { cwd: ROOT, timeout: 300000 });
      r.visual = 'pass';
    } catch (e) {
      r.visual = `fail: exit ${e.code}`;
      const out = String(e.stdout || '') + String(e.stderr || '');
      if (out.trim()) log('    visual 输出尾：\n' + out.trim().split('\n').slice(-8).map((l) => '      ' + l).join('\n'));
    }
  } else r.visual = 'skip(no baseline)';
  return r;
}

async function tryBuild() {
  try {
    await run('npm', ['run', 'build'], { cwd: ROOT, timeout: 300000 });
    return true;
  } catch {
    return false;
  }
}

if (CHECK || APPLY) {
  const baseBuildOk = await tryBuild();
  if (!baseBuildOk) log('  注：本仓改动前 build 就不通过（既有问题），判据只要求"没变更坏"');
  log('\n  验证中（tsc → build → 产物 CSS 含 atoms 类 → visual）…');
  const r = await verify();
  log(`  tsc: ${r.tsc}`);
  log(`  build: ${r.build}`);
  log(`  产物 CSS 含 atoms 独有类: ${r.cssHasAtoms}${r.ok ? ' ✓' : ' ✗'}`);
  if (r.cssMissing) log(`  缺的类：${r.cssMissing.join('  ')}`);
  log(`  visual: ${r.visual}`);
  const buildRegressed = baseBuildOk && r.build !== 'pass';
  const passed = !String(r.tsc).startsWith('fail') && !buildRegressed && r.ok && !String(r.visual).startsWith('fail');
  log(`  基线 build: ${baseBuildOk ? 'pass' : 'fail（既有，不计本次）'}`);
  log(`\n  ${passed ? '✓ 接上了' : '✗ 未通过'}`);

  await writeFile(join(ROOT, '.dsm', 'atoms-wire.json'), JSON.stringify({ at: new Date().toISOString(), root: ROOT, result: r, passed, blockers }, null, 2)).catch(() => {});

  if (!passed && APPLY && touched.length && !KEEP) {
    log('  回滚改动（git checkout）…');
    await run('git', ['checkout', '--', ...touched.map((p) => relative(ROOT, p))], { cwd: ROOT }).catch(() => {});
    log('  已回滚');
  }
  process.exit(passed ? 0 : 1);
}
