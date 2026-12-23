#!/usr/bin/env node
/* 第十七道闸门：审计在「迁移已提交」之后还能不能说实话。
 *
 * 为什么需要这道闸门：
 * audit 的原始承诺是「当前文件 == HEAD 版本 + 台账里记的计划」，逐字节可重放。
 * 这条承诺只在**迁移还没提交**时成立。一旦迁移进了 HEAD，HEAD 本身就是迁移结果，
 * 再拿 HEAD 重放当然一个编辑都算不出来 —— 于是 audit 会对着一份完全正确的仓报
 * 「台账与代码不一致，先重跑 plan」。人照着提示重跑 plan，什么都不会变，红也不会消。
 *
 * 这种红比不检查更坏：它训练人忽略红灯。正确的做法是承认两种可证的等价之一：
 *   ① 重放：current == replay(HEAD, 计划)          —— HEAD 还没含迁移时成立
 *   ② 指纹：current == 迁移时记下的产物指纹        —— HEAD 已含迁移时成立
 * 两种都不成立才是真漂移。
 *
 * 另外，历史台账（指纹字段出现之前写的）没法走 ②。这时必须：
 *   不解则红，且提示里给出唯一的出路（--adopt），而不是含糊的「重跑 plan」；
 *   显式 --adopt 才采纳当前 HEAD 作为基线；采纳之后再改文件照样红。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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

const tmp = mkdtempSync(join(tmpdir(), 'ds-audit-'));
const web = join(tmp, 'web');
try {
  mkdirSync(join(web, 'src'), { recursive: true });
  writeFileSync(
    join(web, 'src/App.tsx'),
    `export function App() {\n  return (\n    <form className="flex gap-2">\n      <input className="h-8 px-2" placeholder="名字" />\n      <button className="rounded px-3" onClick={() => {}}>保存</button>\n    </form>\n  );\n}\n`,
  );
  writeFileSync(join(web, 'tsconfig.json'), `{ "compilerOptions": { "jsx": "react-jsx" }, "include": ["src"] }\n`);
  writeFileSync(join(web, 'index.d.ts'), `declare namespace JSX { interface IntrinsicElements { [k: string]: any } }\n`);

  git(['init', '-q', '.'], tmp);
  git(['add', '-A'], tmp);
  git(['commit', '-qm', 'baseline'], tmp);

  const ini = dsm(['init'], web);
  ok('init 落好了接入面脚手架', ini.code === 0 && /profile/.test(ini.out), ini.out.split('\n')[0]);
  const mig = dsm(['migrate', '--lane', 'native'], web);
  ok('migrate 换掉了页面原生控件', mig.code === 0 && /1 个文件/.test(mig.out), mig.out.trim().split('\n').slice(-1)[0]);

  // ① 未提交：靠重放认账
  const a1 = dsm(['audit', '--lane', 'native'], web);
  ok('未提交时 audit 绿（重放路径）', a1.code === 0, a1.out.split('\n')[1]);

  // 「绿」可能是被指纹糊住的。把指纹抹掉再跑一次：还绿，才证明重放路径真的能独立成立。
  const led0Path = join(web, '.dsm/ledger.json');
  const saved = readFileSync(led0Path, 'utf8');
  const led0 = JSON.parse(saved);
  for (const v of Object.values(led0.files)) {
    delete v.beforeHash;
    delete v.afterHash;
  }
  writeFileSync(led0Path, JSON.stringify(led0, null, 2));
  const a1b = dsm(['audit', '--lane', 'native'], web);
  ok('抹掉指纹后仍然绿：未提交时靠的是重放，不是被指纹糊住', a1b.code === 0, a1b.out.split('\n').slice(1, 2).join(' | '));
  writeFileSync(led0Path, saved);

  // ② 迁移进 HEAD：不该红
  git(['add', '-A'], tmp);
  git(['commit', '-qm', 'migrate'], tmp);
  const a2 = dsm(['audit', '--lane', 'native'], web);
  ok('迁移提交之后 audit 仍然绿（指纹路径，而不是「重放不出计划」）', a2.code === 0, a2.out.split('\n').slice(1, 3).join(' | '));
  const shaOf = (s) => spawnSync(process.execPath, ['-e', `process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(${JSON.stringify(s)})).digest("hex").slice(0,16))`], { encoding: 'utf8' }).stdout;
  const led1 = JSON.parse(readFileSync(led0Path, 'utf8'));
  const rec = Object.values(led1.files).find((v) => v.status === 'migrated');
  ok('台账里确实落了迁移产物指纹（afterHash）', !!rec.afterHash, JSON.stringify(rec && Object.keys(rec)));
  const realAfter = rec.afterHash;
  rec.afterHash = 'deadbeefdeadbeef';
  writeFileSync(led0Path, JSON.stringify(led1, null, 2));
  const a2b = dsm(['audit', '--lane', 'native'], web);
  ok('指纹对不上就红：说明提交后的绿确实由指纹裁决', a2b.code === 1 && /改过/.test(a2b.out), a2b.out.split('\n').slice(1, 2).join(' | '));
  rec.afterHash = realAfter;
  writeFileSync(led0Path, JSON.stringify(led1, null, 2));
  void shaOf;

  // ③ 提交后再动手：必须红
  const appPath = join(web, 'src/App.tsx');
  writeFileSync(appPath, readFileSync(appPath, 'utf8').replace('rounded px-3', 'rounded px-4'));
  const a3 = dsm(['audit', '--lane', 'native'], web);
  ok('提交后顺手改了样式，audit 红', a3.code === 1 && /改过|不一致/.test(a3.out), a3.out.split('\n').slice(1, 3).join(' | '));
  writeFileSync(appPath, readFileSync(appPath, 'utf8').replace('rounded px-4', 'rounded px-3'));

  // ④ 历史台账（没有指纹字段）：只能靠 --adopt，且采纳要显式
  const ledgerPath = join(web, '.dsm/ledger.json');
  const led = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  for (const v of Object.values(led.files)) {
    delete v.beforeHash;
    delete v.afterHash;
  }
  writeFileSync(ledgerPath, JSON.stringify(led, null, 2));
  const a4 = dsm(['audit', '--lane', 'native'], web);
  ok('没有指纹的历史台账：红，且提示里给的是 --adopt 而不是「重跑 plan」', a4.code === 1 && /--adopt/.test(a4.out) && !/先重跑 plan/.test(a4.out), a4.out.split('\n').slice(1, 3).join(' | '));
  const a5 = dsm(['audit', '--lane', 'native', '--adopt'], web);
  ok('显式 --adopt 之后转绿，并说明采纳了几个文件', a5.code === 0 && /已采纳 \d+ 个文件/.test(a5.out), a5.out.split('\n')[0]);
  const led2 = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  ok('采纳确实写进台账（afterHash 落盘，不是只在内存里绿一下）', Object.values(led2.files).some((v) => v.afterHash));
  ok('采纳记进了台账轮次（可追溯）', (led2.rounds || []).some((r) => r.cmd === 'audit --adopt'));

  writeFileSync(appPath, readFileSync(appPath, 'utf8').replace('rounded px-3', 'rounded px-5'));
  const a6 = dsm(['audit', '--lane', 'native'], web);
  ok('采纳之后再改文件，照样红（采纳不是免检）', a6.code === 1, a6.out.split('\n').slice(1, 2).join(' | '));

  // ⑤ 迁移产物 + 同一轮修错（HEAD≠工作区，但人确认现在这份才是真相）
  //    没有理由的 --adopt 不许把这种文件洗绿；写了理由才采纳，并留 beforeHash 以便追溯。
  const a7 = dsm(['audit', '--lane', 'native', '--adopt'], web);
  ok('HEAD≠工作区时，无理由的 --adopt 不许洗绿', a7.code === 1, a7.out.split('\n').slice(0, 2).join(' | '));
  const a8 = dsm(['audit', '--lane', 'native', '--adopt', '--reason', '同一轮修错：换成原子件后不再外传 type'], web);
  ok('写了理由才允许采纳工作区现状（--adopt --reason）', a8.code === 0 && /已采纳 1 个文件/.test(a8.out), a8.out.split('\n').slice(0, 2).join(' | '));
  const led3 = JSON.parse(readFileSync(join(web, '.dsm/ledger.json'), 'utf8'));
  const repaired = Object.values(led3.files).filter((v) => v.repair);
  ok(
    '采纳修错要留证据：repair.reason 非空、beforeHash 指向 HEAD 那版',
    repaired.length > 0 && repaired.every((v) => v.repair.reason && /^[0-9a-f]{16}$/.test(v.repair.beforeHash || '')),
    JSON.stringify(repaired[0] || {}).slice(0, 160)
  );
  ok('采纳修错记进台账轮次（cmd 与理由都在）', (led3.rounds || []).some((r) => r.cmd === 'audit --adopt --reason' && r.reason));

  writeFileSync(appPath, readFileSync(appPath, 'utf8').replace('rounded px-5', 'rounded px-6'));
  const a9 = dsm(['audit', '--lane', 'native'], web);
  ok('采纳修错之后再改，照样红（修错也不是免检）', a9.code === 1, a9.out.split('\n').slice(1, 2).join(' | '));
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}

console.log(
  fails.length
    ? `\n✗ 审计后置语义闸门红：${fails.length} 项断言失败\n${fails.map((f) => `  - ${f}`).join('\n')}`
    : `\n✓ 审计后置语义闸门：已提交后仍能说实话、历史台账必须显式采纳、采纳不是免检 全绿（${pass} 项）`,
);
process.exit(fails.length ? 1 : 0);
