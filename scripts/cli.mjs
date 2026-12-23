#!/usr/bin/env node
/**
 * ds —— 唯一的入口。四个 harness、五个人、十个 agent 都只记这一条命令。
 *
 * 为什么要有它：之前的规则散在 5 个脚本 + 4 个 md 里，agent 得先「知道该跑哪个脚本」才能跑。
 * 那一步就是失败点 —— 不可调用的知识等于不存在（这正是 Astryx 绑 CLI 的教训）。
 *
 * 子命令：
 *   ds gen            契约 → 全部生成物（token / AGENTS.md / cheat-sheet / …）
 *   ds check          四方对齐 + 适配器闸门（一个命令跑完两道）
 *   ds lint <file..>  逐条规则，带错误码与 fix（AST 解析，注释/字符串里的示例代码不会误报）
 *   ds spec           行为验收（真 Chromium）
 *   ds build          构建两条实现的产物
 *   ds measure <f..>  三个指标：轮次到正确 / 先验残留 / 每元素决策数
 *   ds add <Name>     按契约生成新组件的脚手架（契约 + 适配器 + CSS 选择器）
 *   ds typecheck      tsc --noEmit：契约 props 在编译期兜底
 *   ds contract       契约 diff：相对最新发布快照，按 semver 判 major/minor/patch
 *   ds contract:snapshot <ver>  冻结当前契约
 *   ds contrast       对比度闸门：契约声明的 26 组配对，明暗两套，WCAG 1.4.3
 *   ds conformance    跨实现一致性 + axe（真 Chromium，跑两份语义对齐夹具）
 *   ds verify         全量静态闸门：gen + check + lint + typecheck + contrast + spec + measure
 *   ds verify --full  再加上 conformance（需要 Chromium，约 40s）
 *   ds doctor         环境自检：node / chromium / 依赖版本 / 闸门能否跑
 *
 * 所有子命令都支持 --json（给 agent 用）。
 */
import { requireChrome } from './lib/chrome.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const json = argv.includes('--json');

const node = process.execPath;
const run = (script, args = [], opts = {}) => {
  const r = spawnSync(node, [join(ROOT, 'scripts', script), ...args], { stdio: opts.capture ? 'pipe' : 'inherit', cwd: ROOT });
  return { code: r.status ?? 1, stdout: r.stdout?.toString() ?? '', stderr: r.stderr?.toString() ?? '' };
};

const COMMANDS = {
  gen: () => run('gen.mjs') && run('gen-antd.mjs'),
  'gen:antd': () => run('gen-antd.mjs'),
  check: () => {
    const a = run('check.mjs');
    const b = run('check-adapters.mjs');
    return { code: a.code || b.code };
  },
  lint: () => run('lint-ast.mjs', rest),
  typecheck: () => {
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsc'), ['--noEmit', '-p', 'tsconfig.json'], { cwd: ROOT, stdio: 'inherit' });
    return { code: r.status ?? 1 };
  },
  contract: () => run('contract-version.mjs', ['diff', ...rest]),
  'contract:snapshot': () => run('contract-version.mjs', ['snapshot', ...rest]),
  contrast: () => run('check-contrast.mjs', rest),
  conformance: () => run('conformance.mjs', rest),
  spec: () => run('spec.mjs'),
  measure: () => run('measure.mjs', rest),
  build: () => {
    const a = spawnSync('npm', ['run', '-s', 'build:behavior'], { cwd: ROOT, stdio: 'inherit' });
    const b = spawnSync('npm', ['run', '-s', 'build:react'], { cwd: ROOT, stdio: 'inherit' });
    return { code: (a.status ?? 1) || (b.status ?? 1) };
  },
  verify: () => {
    const steps = [
      ['gen.mjs', []],
      ['gen-antd.mjs', []],
      ['gen-fc-bridge.mjs', ['--check']],
      ['check.mjs', []],
      ['contract-version.mjs', ['diff', '--check']],
      ['check-adapters.mjs', []],
      ['lint-ast.mjs', ['examples/settings-page.fixed.tsx']],
      ['check-contrast.mjs', []],
      ['spec.mjs', []],
      ['measure.mjs', ['examples/settings-page.fixed.tsx']],
      // 传感面两道：声明↔实发对账（快，纯静态）+ 取数链路（真跑 CLI 与 MCP，数值断言）
      ['check-telemetry.mjs', []],
      ['check-observe.mjs', []],
    ];
    for (const [s, a] of steps) {
      const r = run(s, a);
      if (r.code) return { code: r.code };
    }
    // tsc 没装就不算「静默跳过」——直接报缺，而不是假装通过
    const tsc = spawnSync(join(ROOT, 'node_modules/.bin/tsc'), ['--noEmit', '-p', 'tsconfig.json'], { cwd: ROOT, stdio: 'inherit' });
    if (tsc.error || tsc.status !== 0) return { code: tsc.status ?? 1 };
    if (rest.includes('--full')) {
      // 先补 React 版 demo 的产物：闸门审的是**跑起来的那份 JS**，产物缺了会得到
      // ERR_FILE_NOT_FOUND 这种「看起来像仓坏了」的红（全新 clone 上必现）。
      // 构建失败要在这里停，而不是让后面 5 条断言以「定位超时」的形式替它背锅。
      const needBuild = ['demo-react/out/conformance.js', 'demo-react/out/telemetry-spec.js'].filter(
        (f) => !existsSync(join(ROOT, f)),
      );
      if (needBuild.length) {
        console.log(`\n补构建：${needBuild.join(', ')} 缺产物，先 build`);
        for (const s of ['build:conformance', 'build:telemetry-spec', 'build:react']) {
          const b = spawnSync('npm', ['run', s, '--silent'], { cwd: ROOT, stdio: 'inherit', env: process.env });
          if (b.status !== 0) return { code: b.status ?? 1 };
        }
      }
      const r = run('conformance.mjs');
      if (r.code) return { code: r.code };
      // 第十道闸门：迁移流水线自检。迁移包会随契约演进腐坏（映射到不存在的 prop、引擎跟上不类型），
      // 没有这条，pack 会在第一次真用的时候才崩。它跑的是真实工程 legacy-demo，不是单元测试桩。
      const dsm = spawnSync(process.execPath, [join(ROOT, 'packs/ds-migrate/bin/dsm.mjs'), 'verify', '--root', 'legacy-demo'], {
        cwd: ROOT,
        stdio: 'inherit',
      });
      if (dsm.status !== 0) {
        console.error('\n✗ 迁移流水线闸门红：packs/ds-migrate 在 legacy-demo 上跑不通（见上）');
        return { code: dsm.status ?? 1 };
      }
      // 红对照：一个全是原生控件的仓，plan 不许平静地说「0 个文件」，必须退 3 并说明映射缺口。
      // 没有这条，第一次对自有系统跑迁移会把 663 个原生控件读成「没有活干」。
      const gapProbe = spawnSync(process.execPath, [join(ROOT, 'packs/ds-migrate/bin/dsm.mjs'), 'plan', '--root', 'packs/ds-migrate/fixtures/native-only', '--strict'], {
        cwd: ROOT,
        stdio: 'pipe',
      });
      if (gapProbe.status !== 3) {
        console.error('\n✗ 映射缺口闸门红：原生控件仓的 plan 没有退 3（退出码 ' + gapProbe.status + '）—— 「0 个文件」会被误读成「没有活干」');
        return { code: 1 };
      }
      console.log('\n✓ 迁移流水线闸门：legacy-demo 上 scan→plan→migrate→verify 全绿');
      console.log('✓ 映射缺口闸门：非 antd 仓的 plan 退 3 并报出缺口（红对照成立）');

      // 第十四道闸门：native 车道（页面原生控件 → 本仓原子件）的自证。
      // 它防的是「换标签时顺手改了视觉」和「剩下的控件没人管也没写理由」两种静默腐坏。
      const nativeGate = spawnSync(process.execPath, [join(ROOT, 'scripts/check-native-lane.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (nativeGate.status !== 0) {
        console.error('\n✗ native 车道闸门红：换标签不再是恒等变换，或未分类控件被静默放过（见上）');
        return { code: nativeGate.status ?? 1 };
      }

      // 第十五道闸门：normalize 车道（裸原子件 → 命名配方）的分类规则。
      // 它防的是「归不了因的视觉类被悄悄丢掉」——那等于页面长相变了而没人察觉；也防表达式被猜着改。
      const normalizeGate = spawnSync(process.execPath, [join(ROOT, 'scripts/check-normalize-lane.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (normalizeGate.status !== 0) {
        console.error('\n✗ normalize 车道闸门红：分类不再保守（会悄悄改视觉），或不幂等（见上）');
        return { code: normalizeGate.status ?? 1 };
      }

      // 第十九道闸门：机械替换必须在语义上成立（不是「文件里有个裸模式」就放行）。
      // 它防的是两件已经真发生过的事：radix 复合控件被当原子件替换掉、同一模块两种写法导致符号重复声明。
      const atomShape = spawnSync(process.execPath, [join(ROOT, 'scripts/check-atom-shape.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (atomShape.status !== 0) {
        console.error('\n✗ 原子件结构闸门红：替换不再保证语义等价（见上）');
        return { code: atomShape.status ?? 1 };
      }

      // 第十八道闸门：缺模块（TS2307/TS2688）不许被记成历史债。
      // 它防的是「这条软链断了、这个 web 起不来」被 baseline 收编成绿。
      const infraGate = spawnSync(process.execPath, [join(ROOT, 'scripts/check-infra-not-baseline.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (infraGate.status !== 0) {
        console.error('\n✗ 缺模块不入基线闸门红：依赖缺失被当成历史债（见上）');
        return { code: infraGate.status ?? 1 };
      }

      // 第十七道闸门：审计在「迁移已提交」之后还能不能说实话。
      // 它防的是「对着正确的仓报红」——那种红会训练人忽略红灯，比不检查更坏。
      const auditPost = spawnSync(process.execPath, [join(ROOT, 'scripts/check-audit-postcommit.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (auditPost.status !== 0) {
        console.error('\n✗ 审计后置语义闸门红：已提交后的等价判据有假绿或假红（见上）');
        return { code: auditPost.status ?? 1 };
      }

      // 第十六道闸门：产品仓原子件的观测面（模板层）。
      // 它防的是「观测默认开着」「事件里夹了用户输入」「sink 抛错把点击弄坏」——三件一旦上线就很难回退的事。
      const atomObserve = spawnSync(process.execPath, [join(ROOT, 'scripts/check-atoms-observe.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (atomObserve.status !== 0) {
        console.error('\n✗ 原子件观测面闸门红：默认关闭/只发结构/不吞交互任一条不成立（见上）');
        return { code: atomObserve.status ?? 1 };
      }

      // 第二十道闸门：pack 模板 = 库实现的镜像。
      // 它防的是「init 把旧实现复制进新仓」——那个目录曾长期落后于 ds/atoms（少 6 件、button 是旧版），
      // 后果不是报错，是新仓天生缺件而它的 verify 照样绿。
      const packMirror = spawnSync(process.execPath, [join(ROOT, 'scripts/check-pack-mirror.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (packMirror.status !== 0) {
        console.error('\n✗ pack 模板不是库实现的镜像：init 会复制旧实现（见上）');
        return { code: packMirror.status ?? 1 };
      }

      // 传感面的行为闸门：真 Chromium、真点击，证明事件在正确的语义点发出（约 12s，故只在 --full）
      const tel = spawnSync(process.execPath, [join(ROOT, 'scripts/telemetry-spec.mjs')], { cwd: ROOT, stdio: 'inherit' });
      if (tel.status !== 0) {
        console.error('\n✗ 传感面行为闸门红：事件没有在语义点发出，或内容字段泄漏（见上）');
        return { code: tel.status ?? 1 };
      }
    }
    return { code: 0 };
  },
};

/* ---------------- ds add <Name>：把「13 行」也自动化掉 ---------------- */
function add(name) {
  if (!name || !/^[A-Z][A-Za-z0-9]*$/) {
    console.error('用法：ds add <PascalCaseName>，例如 ds add Toast');
    process.exit(2);
  }
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  const cls = 'ds-' + kebab;
  const contractPath = join(ROOT, 'contract/components', `${kebab}.json`);
  if (existsSync(contractPath)) {
    console.error(`✗ ${kebab}.json 已存在。要改就改契约，不要重新生成。`);
    process.exit(1);
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const adapterPath = `adapters/react/${kebab}.tsx`;

  const contract = {
    name,
    status: 'draft',
    summary: `${name}：TODO 一句话说清它解决什么问题（说不清就别加）。`,
    impl: {
      package: '@ds/ui',
      jsx: name,
      strategy: 'wrap',
      base: 'antd',
      baseVersion: pkg.dependencies.antd,
      adapter: adapterPath,
      cssClass: cls,
      note: '脚手架生成。实现借 antd，只保留契约维度；未完成的字段会被 gen 闸门拦下。',
    },
    variants: { size: ['sm', 'md', 'lg'] },
    props: [
      { name: 'children', type: 'ReactNode', required: false, description: '内容' },
      { name: 'size', type: 'string', required: false, default: 'md', enum: ['sm', 'md', 'lg'], description: '尺寸' },
    ],
    a11y: ['TODO：这个组件对读屏的最低要求是什么'],
    antiPatterns: [{ id: `${name.slice(0, 2).toUpperCase()}-01`, bad: 'TODO', good: 'TODO', why: 'TODO', rule: '' }],
    examples: [{ title: '默认', code: `<${name} />` }],
  };
  writeFileSync(contractPath, JSON.stringify(contract, null, 2) + '\n');

  const adapter = `import * as React from 'react';
import { ${name} as Ant${name} } from 'antd';
import type { ${name}Props } from '../../generated/react-props';

const SIZE = { sm: 'small', md: 'middle', lg: 'large' } as const;

/** 脚手架：把 antd 的 props 映射到契约维度，然后删掉这一行注释。 */
export function ${name}({ children, size = 'md' }: ${name}Props) {
  return <Ant${name} size={SIZE[size]}>{children}</Ant${name}>;
}
`;
  writeFileSync(join(ROOT, adapterPath), adapter);

  // CSS：drift 闸门要求每个声明的变体都有选择器，所以这里必须把 3 档都写出来
  const cssPath = join(ROOT, 'styles/ds.css');
  const css = readFileSync(cssPath, 'utf8');
  const block = `
  /* ---------- ${name}（ds add 生成） ---------- */
  .${cls} { font-size: var(--ds-font-size-md); }
  .${cls}[data-size="sm"] { font-size: var(--ds-font-size-sm); }
  .${cls}[data-size="md"] { font-size: var(--ds-font-size-md); }
  .${cls}[data-size="lg"] { font-size: var(--ds-font-size-lg); }
`;
  const marker = '\n}\n'; // @layer ds.components 的末尾
  const idx = css.lastIndexOf(marker);
  writeFileSync(cssPath, idx > 0 ? css.slice(0, idx) + block + css.slice(idx) : css + block);

  console.log(`✓ contract/components/${kebab}.json`);
  console.log(`✓ ${adapterPath}`);
  console.log(`✓ styles/ds.css（3 个尺寸选择器，少一个 drift 闸门就报错）`);
  console.log(`\n接着跑：ds gen && ds check   —— 闸门会告诉你还缺什么（description / a11y / 变体选择器）`);
}

/* ---------------- ds doctor ---------------- */
function doctor() {
  const checks = [];
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  checks.push(['node', process.version, Number(process.version.slice(1).split('.')[0]) >= 18]);
  checks.push(['antd', pkg.dependencies.antd ?? '(没装)', !!pkg.dependencies.antd]);
  checks.push(['react', pkg.dependencies.react ?? '(没装)', !!pkg.dependencies.react]);
  checks.push(['@zag-js/dialog', pkg.dependencies['@zag-js/dialog'] ?? '(没装)', !!pkg.dependencies['@zag-js/dialog']]);
  const chromium = findChrome();
  checks.push(['chromium', chromium ?? '(没找到，spec 会跳过)', !!chromium]);
  checks.push(['契约组件数', String(readdirSync(join(ROOT, 'contract/components')).filter((f) => f.endsWith('.json')).length), true]);
  checks.push(['antd 主题已生成', String(existsSync(join(ROOT, 'generated/antd-theme.json'))), existsSync(join(ROOT, 'generated/antd-theme.json'))]);

  if (json) {
    console.log(JSON.stringify(checks.map(([k, v, ok]) => ({ check: k, value: v, ok })), null, 2));
  } else {
    for (const [k, v, ok] of checks) console.log(`  ${ok ? '✓' : '✗'} ${k}: ${v}`);
  }
  process.exit(checks.every((c) => c[2]) ? 0 : 1);
}

if (cmd === 'add') add(rest.find((a) => !a.startsWith('--')));
else if (cmd === 'doctor') doctor();
else if (COMMANDS[cmd]) {
  const r = COMMANDS[cmd]();
  process.exit(r.code ?? 0);
} else {
  console.log(`ds —— DS 契约系统的唯一入口

用法：ds <command> [args]

  gen              契约 → 全部生成物
  gen:antd         契约 → antd 主题（明/暗）+ react props 类型
  check            四方对齐 + 适配器闸门
  lint <file..>    逐条规则（--json 给 agent）
  spec             行为验收（真 Chromium，绿 18/18）
  build            构建零依赖版 + antd 版产物
  measure <f..>    三个指标：轮次到正确 / 先验残留 / 每元素决策数
  add <Name>       按契约生成新组件脚手架
  verify           全量闸门
  doctor           环境自检

所有子命令支持 --json。`);
  process.exit(cmd ? 2 : 0);
}
