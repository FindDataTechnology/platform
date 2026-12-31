#!/usr/bin/env node
/* native 车道闸门：页面里的原生控件 → 本仓原子件（裸模式），替换必须视觉与行为双恒等。
 *
 * 这条车道的承诺只有一句：**只换标签，不改语义**。所以判据都盯着「换完之后原样的东西还在不在」：
 *   className / aria-label / data-* / onClick 一个不动；
 *   <select> 的 <option> 还在；<table> 的 thead/tbody/tr/td 还在；
 *   原子件已经内含的属性（type）不许再从外面传一遍——重复语义会让契约的类型闸门整片红。
 *
 * 原子件本体里的原生标签（_atomHome_ 下）记「保留」，不算待迁；那是它的实现。
 * 仓里真的不想迁的控件走 profile 的 nativeKeep，并且必须写理由——那不是「漏掉」。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DS = join(HERE, '..');
const DSM = join(DS, 'packs/ds-migrate/bin/dsm.mjs');

const ATOMS = {
  'button.tsx': `import * as React from "react"\nexport interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { variant?: "default" | "bare" }\nconst Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant = "default", ...props }, ref) => (\n  <button ref={ref} data-variant={variant} className={variant === "bare" ? className : "bg-primary " + (className ?? "")} {...props} />\n))\nexport { Button }\n`,
  'input.tsx': `import * as React from "react"\nexport interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> { unstyled?: boolean }\nconst Input = React.forwardRef<HTMLInputElement, InputProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} className={unstyled ? className : "border " + (className ?? "")} {...props} />\n))\nexport { Input }\n`,
  'select.tsx': `import * as React from "react"\nexport interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> { unstyled?: boolean }\nconst Select = React.forwardRef<HTMLSelectElement, SelectProps>(({ className, unstyled, children, ...props }, ref) => (\n  <select ref={ref} className={unstyled ? className : "border " + (className ?? "")} {...props}>{children}</select>\n))\nexport { Select }\n`,
  'textarea.tsx': `import * as React from "react"\nexport interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> { unstyled?: boolean }\nconst Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, unstyled, ...props }, ref) => (\n  <textarea ref={ref} className={unstyled ? className : "border " + (className ?? "")} {...props} />\n))\nexport { Textarea }\n`,
  // 下面五个都是「原生 <input> 的包装，类型上 Omit<"type">」：type 归原子件所有
  'checkbox.tsx': `import * as React from "react"\nexport interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> { unstyled?: boolean; indeterminate?: boolean }\nconst Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="checkbox" className={unstyled ? className : "h-4 w-4 " + (className ?? "")} {...props} />\n))\nexport { Checkbox }\n`,
  'radio.tsx': `import * as React from "react"\nexport interface RadioProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> { unstyled?: boolean }\nconst Radio = React.forwardRef<HTMLInputElement, RadioProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="radio" className={unstyled ? className : "h-4 w-4 " + (className ?? "")} {...props} />\n))\nexport { Radio }\n`,
  'file-input.tsx': `import * as React from "react"\nexport interface FileInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> { unstyled?: boolean }\nconst FileInput = React.forwardRef<HTMLInputElement, FileInputProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="file" className={unstyled ? className : "text-sm " + (className ?? "")} {...props} />\n))\nexport { FileInput }\n`,
  'range.tsx': `import * as React from "react"\nexport interface RangeProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> { unstyled?: boolean }\nconst Range = React.forwardRef<HTMLInputElement, RangeProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="range" className={unstyled ? className : "w-full " + (className ?? "")} {...props} />\n))\nexport { Range }\n`,
  'color-input.tsx': `import * as React from "react"\nexport interface ColorInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> { unstyled?: boolean }\nconst ColorInput = React.forwardRef<HTMLInputElement, ColorInputProps>(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="color" className={unstyled ? className : "h-9 w-12 " + (className ?? "")} {...props} />\n))\nexport { ColorInput }\n`,
  // 表格只包原生 <table>：thead/tbody/tr/th/td 是 HTML 语义，不归原子件
  'table.tsx': `import * as React from "react"\nexport interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> { unstyled?: boolean }\nconst Table = React.forwardRef<HTMLTableElement, TableProps>(({ className, unstyled, ...props }, ref) => (\n  <table ref={ref} className={unstyled ? className : "w-full " + (className ?? "")} {...props} />\n))\nexport { Table }\n`,
};

const PAGE = `import { useState } from "react";

export function Page() {
  const [q, setQ] = useState("");
  return (
    <div>
      <button type="button" onClick={() => setQ("")} className="rounded-md p-2 hover:bg-muted" aria-label="清空">
        <span aria-hidden="true">x</span>
      </button>
      <input value={q} onChange={(e) => setQ(e.target.value)} className="w-full rounded-md border" />
      <input type="checkbox" checked={false} onChange={() => {}} />
      <input type="radio" name="r" checked={false} onChange={() => {}} />
      <input type="file" className="text-sm" aria-label="上传" />
      <input type="range" min="0" max="10" />
      <input type="color" value="#000000" onChange={() => {}} />
      <select className="h-8"><option value="a">A</option></select>
      <textarea className="min-h-20" />
      <table className="w-full"><tbody><tr><td>1</td></tr></tbody></table>
    </div>
  );
}
`;

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

function fixture({ atoms = true, page = PAGE, profile = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsm-native-'));
  mkdirSync(join(dir, 'src/components/ui'), { recursive: true });
  if (atoms) for (const [f, src] of Object.entries(ATOMS)) writeFileSync(join(dir, 'src/components/ui', f), src);
  writeFileSync(join(dir, 'src/Page.tsx'), page);
  mkdirSync(join(dir, '.dsm'), { recursive: true });
  writeFileSync(join(dir, '.dsm/profile.json'), JSON.stringify({ alias: { '@': 'src' }, ...profile }, null, 2));
  return dir;
}

const dsm = (args, root) =>
  spawnSync(process.execPath, [DSM, ...args, '--root', root, '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const parse = (r) => {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
};

/* 1. 正常仓：10 个可换（button/input/checkbox/radio/file/range/color/select/textarea/table），一个不阻塞 */
{
  const dir = fixture();
  const plan = parse(dsm(['plan', '--lane', 'native'], dir));
  const mig = dsm(['migrate', '--lane', 'native'], dir);
  const after = readFileSync(join(dir, 'src/Page.tsx'), 'utf8');
  check('native 车道认出全部 10 个可换控件', plan?.summary?.bareDebt === 10, `实际 ${plan?.summary?.bareDebt}`);
  // keeps 只剩「原子件本体」那一条；真正的语义保留（可疑的、没做原子件的）必须没有
  const keepRows = (plan?.keeps || []).map((k) => String(k[0]));
  check(
    '没有「按语义保留」的控件了（只剩原子件本体那一条）',
    keepRows.length === 1 && /原子件本体/.test(keepRows[0]),
    keepRows.join(' | ').slice(0, 120)
  );
  check('原子件本体里的原生标签记为保留，不算待迁', plan?.summary?.kept === 10, `kept=${plan?.summary?.kept}`);
  check(
    'migrate 后十个标签都换成原子件且带上裸模式',
    ['<Button variant="bare"', '<Input unstyled', '<Select unstyled', '<Textarea unstyled', '<Checkbox unstyled', '<Radio unstyled', '<FileInput unstyled', '<Range unstyled', '<ColorInput unstyled', '<Table unstyled'].every(
      (s) => after.includes(s)
    ),
    after.split('\n').filter((l) => /<(Checkbox|Radio|FileInput|Range|ColorInput|Table)\b/.test(l)).join(' | ').slice(0, 200)
  );
  check(
    'migrate 补上了原子件 import（别名仓写别名、非别名仓写相对路径，二者都认）',
    /import \{ Button \} from "(@\/components\/ui\/button|\.\.?\/[^"]*components\/ui\/button)";/.test(after),
    after.split('\n').filter((l) => l.includes('components/ui/button')).join(' | ')
  );
  check('换完之后没有未分类控件（--strict 应退 0）', plan?.silencesEverything === false, '');
  check(
    'className / aria-label / data-* / onClick 一个都没动',
    after.includes('className="rounded-md p-2 hover:bg-muted"') &&
      after.includes('aria-label="清空"') &&
      after.includes('aria-label="上传"') &&
      after.includes('onClick={() => setQ("")}'),
    ''
  );
  // 属性归属：type 归原子件，外面再传一遍就是重复语义 + 类型闸门红
  const typed = (after.match(/<(Checkbox|Radio|FileInput|Range|ColorInput)\b[^>]*\btype=/g) || []).join(' | ');
  check('五个 input 型原子件的标签上都不再传 type（原子件内含，契约里 Omit<"type">）', typed === '', typed);
  check('checkbox/radio 的 checked 与开关语义保留', /<Checkbox unstyled[^>]*checked=/.test(after) && /<Radio unstyled[^>]*name="r"/.test(after), '');
  check('select 的 <option> 还在（没有被孤立的选项）', /<Select unstyled[\s\S]{0,200}<option /.test(after), '');
  check('table 换成 <Table unstyled> 且 tr/td 原样还在（只换标签，不吃结构）', /<Table unstyled[^>]*>[\s\S]*<tbody>[\s\S]*<tr>[\s\S]*<td>/.test(after), '');
  check('migrate 退出码为 0', mig.status === 0, `status=${mig.status}`);
  rmSync(dir, { recursive: true, force: true });
}

/* 2. 红对照：原子件文件不存在 → 不许静默放过，必须退 3 */
{
  const dir = fixture();
  rmSync(join(dir, 'src/components/ui/button.tsx'), { force: true });
  const r = dsm(['plan', '--lane', 'native', '--strict'], dir);
  const plan = parse(r);
  check('红：原子件缺失时 plan --strict 退 3（不是「计划 0 个文件」）', r.status === 3, `status=${r.status}`);
  check('红：缺原子的控件被记为阻塞，理由指名文件', (plan?.files || []).some((f) => (f.blockers || []).some((b) => b.kind === 'atom-missing')), '');
  rmSync(dir, { recursive: true, force: true });
}

/* 3. 红对照：只剩「仓级显式保留」的控件 → 这才是真的没事干，必须退 0
 *    nativeKeep 是仓自己的决定，必须带理由；它不是「漏了没做」。 */
{
  const dir = fixture({
    page: 'export function P() {\n  return <div><table><tbody /></table></div>;\n}\n',
    profile: { nativeKeep: { table: '本仓用虚拟化表格组件，不使用原子件 Table' } },
  });
  const r = dsm(['plan', '--lane', 'native', '--strict'], dir);
  const plan = parse(r);
  check(
    '红：只剩仓级显式保留（nativeKeep 带理由）时 --strict 退 0（全部分类完毕 ≠ 有缺口）',
    r.status === 0 && plan?.summary?.bareDebt === 0 && (plan?.keeps || []).some((k) => /虚拟化表格/.test(k[0])),
    `status=${r.status} debt=${plan?.summary?.bareDebt} keeps=${JSON.stringify(plan?.keeps || []).slice(0, 100)}`
  );
  rmSync(dir, { recursive: true, force: true });
}

/* 4. 幂等：再跑一次 migrate 不应再产生任何编辑 */
{
  const dir = fixture();
  dsm(['migrate', '--lane', 'native'], dir);
  const before = readFileSync(join(dir, 'src/Page.tsx'), 'utf8');
  const again = dsm(['migrate', '--lane', 'native'], dir);
  const after = readFileSync(join(dir, 'src/Page.tsx'), 'utf8');
  check('幂等：第二次 migrate 不再改文件', before === after && again.status === 0, '');
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `  ← ${r.detail}`}`);
console.log(`\n${results.length} 项：PASS ${results.length - failed.length} / FAIL ${failed.length}`);
process.exit(failed.length ? 1 : 0);
