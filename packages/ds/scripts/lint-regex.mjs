#!/usr/bin/env node
/**
 * 契约级 lint：把"契约里的规则"变成 agent 能自愈的机器反馈。
 * v0 是正则级（跨框架、零依赖、可立刻跑）；接 AST 后规则码不变，只换实现。
 * 用法：node scripts/lint.mjs <file...> [--json]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CONTRACT = join(ROOT, 'contract');
const readJson = (rel) => JSON.parse(readFileSync(join(CONTRACT, rel), 'utf8'));

const conventions = readJson('conventions.json');
const surfaces = readJson('surfaces.json').surfaces;
const components = readdirSync(join(CONTRACT, 'components'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => readJson(join('components', f)));

const byName = new Map(components.map((c) => [c.name, c]));
const knownComponents = new Set(components.map((c) => c.name));
for (const s of Object.values(surfaces)) for (const a of s.allowed) knownComponents.add(a);
const bannedRoots = ['antd', '@mui', '@radix-ui', 'element-plus', 'naive-ui', '@chakra-ui', '@headlessui'];
const IGNORE_TAGS = new Set(['React', 'Fragment', 'ReactNode']);

const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) {
  console.error('用法：node scripts/lint.mjs <file...> [--json]');
  process.exit(2);
}

const lineCol = (text, index) => {
  let line = 1, col = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') {
      line++;
      col = 1;
    } else col++;
  }
  return { line, col };
};

const findings = [];
const add = (code, file, text, index, message, extra = {}) => {
  const meta = conventions.errorCodes.find((e) => e.code === code) || { severity: 'error', title: code, fix: '' };
  const { line, col } = lineCol(text, index);
  findings.push({ code, severity: meta.severity, file, line, col, message: message || meta.title, fix: extra.fix ?? meta.fix });
};

for (const file of files) {
  const text = readFileSync(file, 'utf8');

  // DS001 硬编码颜色
  for (const m of text.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g)) {
    add('DS001', file, text, m.index, `硬编码颜色 "${m[0]}"`);
  }

  // DS002 硬编码间距/尺寸
  for (const m of text.matchAll(/(?:padding|margin|gap|rowGap|columnGap|top|right|bottom|left|width|height|minWidth|minHeight|fontSize|borderRadius)\s*:\s*['"]?\d+(?:\.\d+)?(?:px|rem)/g)) {
    add('DS002', file, text, m.index, `硬编码尺寸 "${m[0].trim()}"`);
  }

  // DS003 !important
  for (const m of text.matchAll(/!\s*important/g)) add('DS003', file, text, m.index);

  // DS014 用了底层库的记忆型 prop（模型的先验是 antd 的，不是我们的）
  for (const alias of (conventions.priorAliases?.items || [])) {
    if (alias.antd === alias.ours) continue;
    const attr = alias.antd;
    // 布尔型别名（danger / ghost）在 JSX 里通常写成裸属性，`="true"` 只是备选写法
    const valRe =
      alias.value === '*'
        ? ''
        : alias.value === 'true'
          ? `(?:=(?:["']?true["']?|{[^}]*}))?`
          : `=["']?${alias.value}["']?`;
    const re = new RegExp(`<([A-Z][A-Za-z0-9]*)\\b[^>]*?\\b${attr}\\b${valRe}`, 'g');
    for (const m of text.matchAll(re)) {
      const comp = m[1];
      if (!byName.has(comp)) continue; // 只判我们的组件
      const ourAttr = alias.ours;
      const want = alias.ourValue;
      // 已经有正确维度就不重复报（例如同时写了 type="primary" variant="primary"）
      if (new RegExp(`\\b${ourAttr}\\b`).test(m[0])) continue;
      add('DS014', file, text, m.index, `${comp} 写了 ${attr}${alias.value === '*' ? '' : `="${alias.value}"`}（底层库的词），契约里没有这个 prop`, {
        fix: `改成 ${ourAttr}="${want}"`,
      });
    }
  }

  // DS004 不存在的 variant / size / status
  for (const m of text.matchAll(/<(?:DS)?([A-Z][A-Za-z0-9]*)\b[^>]*?\b(variant|size|status)=["']([^"']+)["']/g)) {
    const [, comp, dim, value] = m;
    const def = byName.get(comp);
    if (!def || !def.variants || !def.variants[dim]) continue;
    if (!def.variants[dim].includes(value)) {
      add('DS004', file, text, m.index, `${comp} 没有 ${dim}="${value}"，合法值：${def.variants[dim].join(' | ')}`, {
        fix: `改成 ${def.variants[dim].map((v) => `${dim}="${v}"`).join(' / ')} 之一`,
      });
    }
  }

  // DS005 图标按钮缺 label
  for (const m of text.matchAll(/<(?:DS)?Button\b([^>]*?)\/?>/g)) {
    const attrs = m[1] || '';
    if (/isIconOnly/.test(attrs) && !/\blabel\s*=/.test(attrs)) {
      add('DS005', file, text, m.index, 'isIconOnly 的 Button 没有 label，读屏会得到空节点');
    }
  }

  // DS006 页面越界
  const surfaceMatch = text.match(/@surface\s+([a-zA-Z]+)/);
  if (surfaceMatch) {
    const key = surfaceMatch[1];
    const surface = surfaces[key];
    if (!surface) {
      add('DS006', file, text, surfaceMatch.index, `未知页面类型 "${key}"，可用：${Object.keys(surfaces).join(' / ')}`, {
        fix: `在文件头写 // @surface ${Object.keys(surfaces)[0]}（或到 surfaces.json 新增）`,
      });
    } else {
      const allowed = new Set(surface.allowed);
      const seen = new Set();
      for (const m of text.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)) {
        const tag = m[1];
        if (IGNORE_TAGS.has(tag) || seen.has(tag)) continue;
        seen.add(tag);
        if (knownComponents.has(tag) && !allowed.has(tag)) {
          const forbidden = (surface.forbidden || []).find((f) => f.component === tag);
          add('DS006', file, text, m.index, `${tag} 不允许出现在 ${surface.title}${forbidden ? `：${forbidden.because}` : ''}`, {
            fix: `改用 ${surface.allowed.slice(0, 4).join(' / ')} 等允许的组件`,
          });
        }
      }
    }
  }

  // DS007 直连底座
  for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (bannedRoots.some((b) => spec === b || spec.startsWith(b + '/'))) {
      add('DS007', file, text, m.index, `禁止从 "${spec}" 直接引用，业务只能用 ${conventions.package}`, {
        fix: `改为 import ... from '${conventions.package}'`,
      });
    }
  }

  // DS008 裸 Input
  if (/<Input\b/.test(text) && !/<FormField\b/.test(text)) {
    const idx = text.search(/<Input\b/);
    add('DS008', file, text, idx, 'Input 未包在 FormField 里，label 与错误态会丢失');
  }

  // DS011 手写弹层（非 dialog/Modal 却带 role=dialog）
  for (const m of text.matchAll(/<([A-Za-z][\w]*)\b[^>]*\brole=["']dialog["']/g)) {
    const tag = m[1];
    if (tag === 'dialog' || tag === 'Modal') continue;
    add('DS011', file, text, m.index, `用 <${tag}> 手写弹层，缺少焦点陷阱与 inert 背景`, {
      fix: '改用 Modal（原生 <dialog>.showModal()）',
    });
  }

  // DS012 combobox 缺 aria-expanded / aria-controls
  for (const m of text.matchAll(/<([A-Za-z][\w]*)\b([^>]*\brole=["']combobox["'][^>]*)>/g)) {
    const attrs = m[2] || '';
    const missing = ['aria-expanded', 'aria-controls'].filter((a) => !attrs.includes(a));
    if (missing.length) {
      add('DS012', file, text, m.index, `combobox 缺 ${missing.join(' / ')}，读屏无法播报展开状态`, {
        fix: '改用 Select，或补齐这两个属性',
      });
    }
  }

  // DS013 未登记组件（自造一个没人审过的组件，是「用哪个」这条约束的主要漏洞）
  const allowedExtra = new Set([...text.matchAll(/@allow-component\s+([A-Z][A-Za-z0-9]*)/g)].map((m) => m[1]));
  const localDefs = new Set([
    ...[...text.matchAll(/(?:function|class)\s+([A-Z][A-Za-z0-9]*)/g)].map((m) => m[1]),
    ...[...text.matchAll(/(?:const|let)\s+([A-Z][A-Za-z0-9]*)\s*=/g)].map((m) => m[1]),
  ]);
  const reported = new Set();
  for (const m of text.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)) {
    const tag = m[1];
    if (IGNORE_TAGS.has(tag) || knownComponents.has(tag) || allowedExtra.has(tag) || localDefs.has(tag) || reported.has(tag)) continue;
    reported.add(tag);
    add('DS013', file, text, m.index, `<${tag}> 不在契约里（既不是登记组件，也不是本文件定义的）`, {
      fix: `改用 surfaces 允许的组件；确实需要新组件：先在 contract/components/ 建契约，再 gen`,
    });
  }

  // DS010 手搓原生控件
  for (const m of text.matchAll(/<(button|input|select|textarea)\b/g)) {
    add('DS010', file, text, m.index, `手写原生 <${m[1]}>，会绕过尺寸/焦点/错误态`, {
      fix: `改用 ${m[1] === 'button' ? 'Button' : 'Input'} 等 DS 组件`,
    });
  }
}

findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
const errors = findings.filter((f) => f.severity === 'error').length;
const warns = findings.filter((f) => f.severity === 'warn').length;

if (jsonOut) {
  console.log(JSON.stringify({ ok: errors === 0, summary: { errors, warnings: warns }, findings }, null, 2));
} else {
  let last = null;
  for (const f of findings) {
    if (f.file !== last) {
      console.log(`\n${relative(process.cwd(), f.file)}`);
      last = f.file;
    }
    console.log(`  ${f.line}:${f.col}  ${f.code}  ${f.severity === 'error' ? '✗' : '!'}  ${f.message}`);
    if (f.fix) console.log(`             → ${f.fix}`);
  }
  console.log(`\n${errors} error, ${warns} warning`);
}
process.exit(errors > 0 ? 1 : 0);
