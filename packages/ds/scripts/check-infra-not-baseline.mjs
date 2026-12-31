#!/usr/bin/env node
/* 第十八道闸门：缺模块不许被记成「历史债」。
 *
 * 真实事故：paas-tide 报 5 条、三个产品仓各 2 条 TS2307（Cannot find module '@finddatatechnology/chat-kit'），
 * 被 baseline 收进基线，verify 从此「0 新增 0 修掉」全绿。
 * 而真实原因是 web/node_modules 里那条软链指向 /tmp/chatkit-shim（重启即失）——
 * 也就是说这几个 web 当时根本构建不起来，闸门却绿着。
 *
 * 这类错误的性质不是「这行代码写错了」，而是「依赖不在位」，它必须恒红：
 *   · baseline 拒绝写入（退 3），并告诉人去补依赖，而不是调阈值；
 *   · verify 见到它就红，不受基线豁免；
 *   · 真正的类型错（如 TS2322）仍然可以进基线 —— 否则闸门会把「存量本来就错」变成「寸步难行」。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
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

// 假 tsc：被要求报什么就报什么。这样测的是 dsm 的政策，不是本机有没有装 tsc。
const FAKE = `const code = process.argv[2] || 'TS2322';
const line = code === 'TS2307'
  ? 'src/a.ts(1,1): error TS2307: Cannot find module \\'@nope/x\\' or its corresponding type declarations.'
  : 'src/a.ts(3,9): error ' + code + ': Type \\'string\\' is not assignable to type \\'number\\'.';
console.error(line);
process.exit(1);
`;

const tmp = mkdtempSync(join(tmpdir(), 'ds-infra-'));
const web = join(tmp, 'web');
try {
  mkdirSync(join(web, 'src'), { recursive: true });
  mkdirSync(join(web, '.dsm'), { recursive: true });
  writeFileSync(join(web, 'src/a.ts'), 'export const a = 1\n');
  writeFileSync(join(web, 'fake-tsc.js'), FAKE);
  const profile = (code) => ({
    alias: { '@': 'src' },
    gates: { typecheck: `node fake-tsc.js ${code}`, lint: null },
  });
  const writeProfile = (code) => writeFileSync(join(web, '.dsm/profile.json'), JSON.stringify(profile(code), null, 2));
  spawnSync('git', ['init', '-q', '.'], { cwd: tmp });
  spawnSync('git', ['add', '-A'], { cwd: tmp });

  // ① 缺模块：baseline 必须拒绝，且退 3（不是「记下来了」）
  writeProfile('TS2307');
  const b1 = dsm(['baseline'], web);
  ok('缺模块时 baseline 拒绝记基线（退 3）', b1.code === 3, `exit=${b1.code}`);
  ok('拒绝时说清是「模块找不到」而不是含糊的「记不下来」', /TS2307/.test(b1.out) && /模块找不到/.test(b1.out), b1.out.split('\n')[0]);
  ok('拒绝时给的是「补依赖」，不是「调阈值」', /依赖补上|补上依赖|补依赖/.test(b1.out) && !/阈值/.test(b1.out), b1.out.split('\n')[1]);
  ok('拒绝之后 profile 里没有被写下基线', !JSON.parse(readFileSync(join(web, '.dsm/profile.json'), 'utf8')).baseline);

  // ② 缺模块：verify 必须红，即便（人工）把基线写成空的
  writeFileSync(
    join(web, '.dsm/profile.json'),
    JSON.stringify({ ...profile('TS2307'), baseline: { typecheck: [], count: 0 } }, null, 2),
  );
  const v1 = dsm(['verify'], web);
  ok('缺模块时 verify 红（基线为空也拦）', v1.code === 1, `exit=${v1.code}`);
  ok('verify 把它归为「依赖没到位」，不是「新增类型错误」', /依赖没到位/.test(v1.out), v1.out.split('\n').filter((l) => l.includes('依赖')).join(' | '));

  // ③ 缺模块被写进基线（历史台账遗留）：仍然红，不被豁免
  writeFileSync(
    join(web, '.dsm/profile.json'),
    JSON.stringify({ ...profile('TS2307'), baseline: { typecheck: ['src/a.ts(1,1): TS2307'], count: 1 } }, null, 2),
  );
  const v2 = dsm(['verify'], web);
  ok('历史基线里就有这条缺模块，verify 仍然红（基线不豁免依赖缺失）', v2.code === 1, `exit=${v2.code}`);

  // ④ 真实类型错：可以进基线，且进基线后 verify 绿 —— 闸门不能被「存量本来就错」卡死
  writeProfile('TS2322');
  const b2 = dsm(['baseline'], web);
  ok('真实类型错（TS2322）可以记基线（退 0）', b2.code === 0, `exit=${b2.code} ${b2.out.split('\n')[0]}`);
  const v3 = dsm(['verify'], web);
  ok('记完基线后 verify 绿：存量类型债不阻塞迁移', v3.code === 0 && /新增 0/.test(v3.out), v3.out.split('\n').filter((l) => l.startsWith('tsc')).join(' | '));

  // ⑤ 换成缺模块：同一条 profile 立刻红（说明政策真的按错误码分流，不是靠仓的状态）
  writeProfile('TS2307');
  const v4 = dsm(['verify'], web);
  ok('同一份配置换成缺模块就红：分流看的是错误码', v4.code === 1 && /依赖没到位/.test(v4.out), `exit=${v4.code}`);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}

console.log(
  fails.length
    ? `\n✗ 缺模块不入基线闸门红：${fails.length} 项断言失败\n${fails.map((f) => `  - ${f}`).join('\n')}`
    : `\n✓ 缺模块不入基线闸门：TS2307/TS2688 恒红且不许记基线，真实类型债仍可记 全绿（${pass} 项）`,
);
process.exit(fails.length ? 1 : 0);
