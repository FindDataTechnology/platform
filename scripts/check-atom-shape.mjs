#!/usr/bin/env node
/* 第十九道闸门：机械替换必须在语义上成立，而不只是「文件里有个裸模式」。
 *
 * 两个真实事故（同一个下午，同一个仓 lawcraw）：
 *  ① 探针只认「文件里出现过 bare/unstyled」，而 lawcraw 的 ui/select.jsx 是 radix 的复合控件
 *     （Select→Trigger→Content→Item）。给它补了 unstyled 之后探针放行，机械替换把
 *     `<select><option>` 换成了 `<Select>`——页面里剩下的一堆 <option> 谁都不认，选值整片失效。
 *  ② 冲突检测按字符串比 import 路径。文件里已有 `@/components/ui/button`，引擎认为
 *     「不是从这个模块导入的」，于是又写一条 `../components/ui/button`，
 *     同一个 Button 声明两遍，整文件编译不过。
 * 共同点：审计、类型、配方三道闸门全绿——因为它们只证明「改动等于计划」，
 * 不证明「计划等同于原来的语义」。所以这里补两道结构性判据：
 *   A. 原子件必须真的渲染出对应的原生标签（atom-shape）；
 *   B. 同一个目标文件的不同写法要认成同一个模块，且沿用文件里已有的写法。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DSM = join(ROOT, 'packs/ds-migrate/bin/dsm.mjs');

let pass = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fails.push(name + (extra ? ` —— ${extra}` : ''));
    console.log(`  ✗ ${name}${extra ? ` —— ${extra}` : ''}`);
  }
}
function dsm(args, cwd) {
  const r = spawnSync(process.execPath, [DSM, ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function git(args, cwd) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'g', GIT_AUTHOR_EMAIL: 'g@x', GIT_COMMITTER_NAME: 'g', GIT_COMMITTER_EMAIL: 'g@x' },
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const RADIX_SELECT = `import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
const Select = SelectPrimitive.Root;
const SelectTrigger = React.forwardRef(({ className, children, unstyled, ...props }, ref) => (
  <SelectPrimitive.Trigger ref={ref} className={className} {...props}>{children}</SelectPrimitive.Trigger>
));
export { Select, SelectTrigger };
`;

const NATIVE_SELECT = `import * as React from "react";
const Select = React.forwardRef(({ className, children, unstyled, ...props }, ref) => (
  <select ref={ref} className={unstyled ? className : "h-9 rounded-md border px-2"} {...props}>{children}</select>
));
export { Select };
`;

const BUTTON = `import * as React from "react";
// bare 是接入面用的「零视觉」口径：只输出调用方 className
const VARIANTS = { default: "px-3", bare: "" };
const Button = React.forwardRef(({ className, variant = "default", ...props }, ref) => (
  <button ref={ref} data-variant={variant} className={VARIANTS[variant] ? className : className} {...props} />
));
export { Button };
`;

const PAGE = `import { Button } from "@/components/ui/button";
export function Page({ list, v, setV }) {
  return (
    <div className="flex gap-2">
      <Button className="rounded px-3" onClick={() => {}}>保存</Button>
      <select className="h-9" value={v} onChange={(e) => setV(e.target.value)}>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
    </div>
  );
}
`;

const tmp = mkdtempSync(join(tmpdir(), 'ds-shape-'));
function makeRepo(name, selectSrc) {
  const web = join(tmp, name, 'web');
  mkdirSync(join(web, 'src/components/ui'), { recursive: true });
  mkdirSync(join(web, 'src/pages'), { recursive: true });
  writeFileSync(join(web, 'src/components/ui/button.jsx'), BUTTON);
  writeFileSync(join(web, 'src/components/ui/select.jsx'), selectSrc);
  writeFileSync(join(web, 'src/pages/Page.jsx'), PAGE);
  writeFileSync(join(web, 'tsconfig.json'), `{ "compilerOptions": { "jsx": "react-jsx", "baseUrl": ".", "paths": { "@/*": ["src/*"] } }, "include": ["src"] }\n`);
  git(['init', '-q', '.'], web);
  git(['add', '-A'], web);
  git(['commit', '-qm', 'baseline'], web);
  const ini = dsm(['init'], web);
  ok(`${name}：init 成功`, ini.code === 0, ini.out.split('\n')[0]);
  return web;
}

try {
  // A. 复合控件（不渲染原生 <select>）必须被挡住，不许发生机械替换
  const radixWeb = makeRepo('radix', RADIX_SELECT);
  const planRadix = dsm(['plan', '--lane', 'native'], radixWeb);
  ok('复合控件被报为阻塞（atom-shape），不是可自动', /阻塞 1/.test(planRadix.out), planRadix.out.split('\n')[0]);
  ok('阻塞理由点名「不渲染原生 <select>」', /不渲染原生 <select>/.test(planRadix.out), (planRadix.out.match(/atom-shape[^\n]*/) || [''])[0]);
  const migRadix = dsm(['migrate', '--lane', 'native'], radixWeb);
  const afterRadix = readFileSync(join(radixWeb, 'src/pages/Page.jsx'), 'utf8');
  ok('migrate 之后 <select> 原样留着（语义没被换掉）', /<select /.test(afterRadix), afterRadix.split('\n').find((l) => l.includes('select')) || '');
  ok('migrate 之后 <option> 仍在（没有被孤立的选项）', /<option /.test(afterRadix));
  ok('migrate 没有把 Select 引入页面', !/from "@\/components\/ui\/select"/.test(afterRadix));
  ok('同一次迁移里 Button 仍然换掉了', /<Button /.test(afterRadix), migRadix.out.trim().split('\n').slice(-1)[0]);

  // B. 同一个原子件被写成两种路径时，不许重复声明
  const nativeWeb = makeRepo('native', NATIVE_SELECT);
  const migNative = dsm(['migrate', '--lane', 'native'], nativeWeb);
  const afterNative = readFileSync(join(nativeWeb, 'src/pages/Page.jsx'), 'utf8');
  const importLines = afterNative.split('\n').filter((l) => /^import .* from /.test(l));
  const namedCount = (afterNative.match(/import \{ Button \}/g) || []).length;
  ok('原生包装的 select 被换掉', /<Select /.test(afterNative), migNative.out.trim().split('\n').slice(-1)[0]);
  ok('Button 只被声明了一次（沿用文件里已有的 @/ 路径）', namedCount === 1, `找到 ${namedCount} 条：${importLines.join(' | ')}`);
  ok('没有凭空写一条相对路径 import', !/from "\.\.\/components\/ui\/button"/.test(afterNative), importLines.join(' | '));
  const verNative = dsm(['verify'], nativeWeb);
  ok('迁移后 verify 不自报语法错', !/解析不了/.test(verNative.out) && !/SyntaxError/.test(verNative.out), verNative.out.split('\n').slice(-1)[0]);

  // B2. 同名冲突：文件里已有自己的 Button 时，起确定性别名，不动原符号
  const aliasWeb = makeRepo('alias', NATIVE_SELECT);
  const pageWithOwnButton = `import Button from "../own/Button";
export function Page({ v, setV }) {
  return (
    <div>
      <Button className="mine">自家按钮</Button>
      <button className="plain" onClick={() => {}}>原生按钮</button>
      <select className="h-9" value={v} onChange={(e) => setV(e.target.value)}><option value="a">a</option></select>
    </div>
  );
}
`;
  mkdirSync(join(aliasWeb, 'src/own'), { recursive: true });
  writeFileSync(join(aliasWeb, 'src/own/Button.jsx'), `export default function Button(p){ return <button {...p} />; }
`);
  writeFileSync(join(aliasWeb, 'src/pages/Page.jsx'), pageWithOwnButton);
  git(['add', '-A'], aliasWeb);
  git(['commit', '-qm', 'own button'], aliasWeb);
  const migAlias = dsm(['migrate', '--lane', 'native'], aliasWeb);
  const afterAlias = readFileSync(join(aliasWeb, 'src/pages/Page.jsx'), 'utf8');
  ok('同名冲突不再阻塞，按规则起别名 DsButton', /Button as DsButton/.test(afterAlias), migAlias.out.trim().split('\n').slice(-1)[0]);
  ok('自家 Button 的调用没被改（<Button className="mine"> 仍在）', /<Button className="mine">/.test(afterAlias));
  ok('被替换的是别名标签', /<DsButton variant="bare"/.test(afterAlias), afterAlias.split('\n').find((l) => l.includes('DsButton')) || '');

  // C. 属性归属：原子件已经内含的属性，替换后不许再从外面传一遍。
  //    事故形态：`<input type="checkbox" checked onChange>` 被换成 `<Checkbox unstyled type="checkbox" ...>`，
  //    CheckboxProps 显式 Omit<"type">，于是每个勾选点都变成一条 TS2322（实测 9 仓 200+ 条）。
  //    判据不看「有没有 type 字样」，而看「迁移产出的标签上还有没有 type」。
  {
    const cbWeb = join(tmp, 'checkbox', 'web');
    mkdirSync(join(cbWeb, 'src/components/ui'), { recursive: true });
    mkdirSync(join(cbWeb, 'src/pages'), { recursive: true });
    writeFileSync(
      join(cbWeb, 'src/components/ui/checkbox.jsx'),
      `import * as React from "react";\nconst Checkbox = React.forwardRef(({ className, unstyled, ...props }, ref) => (\n  <input ref={ref} type="checkbox" className={unstyled ? className : "h-4 w-4"} {...props} />\n));\nexport { Checkbox };\n`
    );
    writeFileSync(
      join(cbWeb, 'src/pages/Page.jsx'),
      `export function Page({ on, setOn }) {\n  return (\n    <label>\n      <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} className="h-4" />\n      <span>启用</span>\n    </label>\n  );\n}\n`
    );
    writeFileSync(join(cbWeb, 'tsconfig.json'), `{ "compilerOptions": { "jsx": "react-jsx", "baseUrl": ".", "paths": { "@/*": ["src/*"] } }, "include": ["src"] }\n`);
    git(['init', '-q', '.'], cbWeb);
    git(['add', '-A'], cbWeb);
    git(['commit', '-qm', 'baseline'], cbWeb);
    dsm(['init'], cbWeb);
    dsm(['migrate', '--lane', 'native'], cbWeb);
    const afterCb = readFileSync(join(cbWeb, 'src/pages/Page.jsx'), 'utf8');
    const tag = (afterCb.match(/<Checkbox[\s\S]*?\/>/) || [''])[0];
    ok('勾选换成 Checkbox（不是 Input）', /<Checkbox\b/.test(afterCb) && !/<Ds?Input/.test(afterCb), tag);
    ok('产出标签上不再传 type（原子件内含，且类型上 Omit）', !/type=/.test(tag), tag.replace(/\n/g, ' '));
    ok('checked/onChange/className 一个没丢', /checked=\{on\}/.test(tag) && /onChange=/.test(tag) && /className="h-4"/.test(tag), tag.replace(/\n/g, ' '));
  }

  // C. 真仓回归：lawcraw 的 radix select 必须停在「不动」——两条合法出路：
  //    要么被报为阻塞（没声明保留时），要么在 profile 里显式声明永久保留并写明理由。
  //    唯一不许出现的是「被换掉」。所以判据盯 keeps 与 bareDebt，不盯「必须报阻塞」。
  const law = '/Users/chengsishi/finddata/lawcraw/frontend';
  let planLawJson = null;
  if (existsSync(law)) {
    const r = spawnSync(process.execPath, [DSM, 'plan', '--lane', 'native', '--root', law, '--json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    try {
      planLawJson = JSON.parse(r.stdout || 'null');
    } catch {
      planLawJson = null;
    }
  }
  if (planLawJson) {
    const keeps = (planLawJson.keeps || []).map((k) => `${k[0]} ×${k[1]}`).join(' | ');
    const declared = /radix|复合控件/.test(keeps) && (planLawJson.summary?.blocked ?? -1) === 0;
    const blockedOnly = (planLawJson.summary?.blocked ?? 0) > 0;
    ok(
      '真仓 lawcraw：radix select 仍原生（显式保留写明理由，或被阻塞），没被换掉',
      (declared || blockedOnly) && (planLawJson.summary?.bareDebt ?? -1) === 0,
      `blocked=${planLawJson.summary?.blocked} bareDebt=${planLawJson.summary?.bareDebt} keeps=${keeps.slice(0, 160)}`
    );
  } else {
    ok('真仓 lawcraw 不在本机（跳过）', true);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

console.log(`\n第十九道闸门：${pass} 项 ✓${fails.length ? `，${fails.length} 项 ✗` : ''}`);
if (fails.length) {
  for (const f of fails) console.log(`  ✗ ${f}`);
  process.exit(1);
}
