#!/usr/bin/env node
/**
 * dsm —— 把一个存量项目迁到契约组件库上的**可重放流程**，不是一次性脚本。
 *
 *   dsm scan        读代码：谁用了底座、用了什么、原生控件有多少
 *   dsm plan        出计划：每个文件能不能自动改、要改几处、卡在哪一句
 *   dsm migrate     落改动：只改「全自动」的文件，其余原样不动并记下理由
 *   dsm verify      判据：改完的文件过 lint + 整个项目过 tsc，不绿就不算迁完
 *   dsm status      台账：每个文件停在哪一步、试过几次、卡在什么
 *   dsm report      给人看的 Markdown 报告
 *
 * 所有命令都幂等：重跑只推进，不回退。台账在 <root>/.dsm/ledger.json。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { analyze, plan as makePlan, apply, analyzeNative, planNative, applyNative, listSources, moduleSpecifierFor } from '../lib/engine.mjs';
import { loadRecipesModule, loadTs, analyzeFile, applyEdits, countBare } from '../lib/normalize.mjs';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = resolve(HERE, '..');
const DS_ROOT = resolve(PACK, '..', '..');
const DS = resolve(PACK, '../..');            // 契约本体（本仓库）
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name, fallback = null) => (argv.includes(name) ? (argv[argv.indexOf(name) + 1] ?? true) : fallback);
const has = (name) => argv.includes(name);
const json = has('--json');
const LANE = String(flag('--lane', 'antd'));

const ROOT = resolve(String(flag('--root', process.cwd())));
const PROFILE_PATH = join(ROOT, '.dsm/profile.json');
const PROFILE = existsSync(PROFILE_PATH) ? JSON.parse(readFileSync(PROFILE_PATH, 'utf8')) : {};
const ALIASES = (() => {
  const out = { '@': 'src', ...(PROFILE.alias || {}) };
  const raw = flag('--alias');
  for (const pair of raw && raw !== true ? String(raw).split(',') : []) {
    const [from, to] = pair.split('=');
    if (from && to) out[from.replace(/\/$/, '')] = to;
  }
  return out;
})();
/** '@/components/ui/button' → <root>/src/components/ui/button.{tsx,ts,jsx}；找不到返回 null */
const resolveAlias = (spec) => {
  for (const [from, to] of Object.entries(ALIASES)) {
    if (!spec.startsWith(from + '/')) continue;
    const base = join(ROOT, to, spec.slice(from.length + 1));
    // 顺序必须跟打包器一致（Vite 默认 .mjs/.js/.mts/.ts/.jsx/.tsx/.json）。
    // 早先写成 .tsx 优先，于是「仓里已有 ui/select.jsx（radix 复合控件）」时，
    // 脚手架新落的 ui/select.tsx 会把它遮住：探针看到的是我们自己那份原生包装，
    // 判定放行，真实运行时打包器却加载 .jsx —— 页面上的 <select> 换成 radix 复合控件。
    for (const ext of ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json', '/index.js', '/index.jsx', '/index.ts', '/index.tsx']) {
      if (existsSync(base + ext)) return base + ext;
    }
    return null;
  }
  return null;
};
const TSCONFIG = resolve(String(flag('--tsconfig', join(ROOT, 'tsconfig.json'))));
// 别名只在「仓里的 tsconfig 认这个别名」时才能写进代码。认不出来就必须落相对路径，
// 否则补进去的 import 会让整仓编译不过 —— 这是跨仓迁移第一号坑（fd-wire 就是这种仓）。
const TS_PATHS = (() => {
  try {
    const t = JSON.parse(readFileSync(TSCONFIG, 'utf8'));
    return Object.keys(((t.compilerOptions || {}).paths) || {});
  } catch {
    return [];
  }
})();
const NATIVE_IMPORT =
  PROFILE.nativeImport || (TS_PATHS.some((k) => k.startsWith('@/')) ? 'alias' : 'relative');
// file 可能是绝对路径（处方式 analyze 传的是 abs），先折成仓相对路径，
// 否则相对 import 会算出 `../../../../../../../src/...` 这种爬出仓的路径（fd-wire 踩过）。
const specifierFor = (m, file) =>
  moduleSpecifierFor(m, path.isAbsolute(String(file)) ? relOf(String(file)) : String(file), {
    importStyle: NATIVE_IMPORT,
    roots: ALIASES,
  });
const LEDGER_DIR = join(ROOT, '.dsm');
const LEDGER = join(LEDGER_DIR, 'ledger.json');
const MAP = JSON.parse(readFileSync(join(PACK, 'map.json'), 'utf8'));
const CONTRACT_RAW = JSON.parse(readFileSync(join(DS, 'generated/contract.json'), 'utf8'));
// generated/contract.json 的 components 是数组（给 agent 按序读），引擎要按名查
const CONTRACT = {
  ...CONTRACT_RAW,
  components: Object.fromEntries((CONTRACT_RAW.components || []).map((c) => [c.name, c])),
};
const PACK_JSON = JSON.parse(readFileSync(join(PACK, 'pack.json'), 'utf8'));

/* ---------------- 台账 ---------------- */
const loadLedger = () => {
  if (existsSync(LEDGER)) return JSON.parse(readFileSync(LEDGER, 'utf8'));
  return {
    pack: { id: PACK_JSON.id, version: PACK_JSON.version },
    contract: { version: CONTRACT.contractVersion, hash: CONTRACT.contractHash },
    files: {},
    rounds: [],
  };
};
const saveLedger = (l) => {
  mkdirSync(LEDGER_DIR, { recursive: true });
  writeFileSync(LEDGER, JSON.stringify(l, null, 2) + '\n');
};
const entry = (l, rel) => (l.files[rel] ||= { status: 'new', attempts: 0, actions: [], blockers: [] });
const note = (l, command, extra) => l.rounds.push({ at: new Date().toISOString(), command, ...extra });
const relOf = (p) => relative(ROOT, p).split(path.sep).join('/');

/* ---------------- 闸门 ---------------- */
const runLint = (files) => {
  const r = spawnSync(process.execPath, [join(DS, 'scripts/lint-ast.mjs'), ...files, '--json'], { encoding: 'utf8' });
  try {
    const parsed = JSON.parse(r.stdout || '{}');
    return { ok: (parsed.findings || []).filter((f) => f.severity === 'error').length === 0, errors: (parsed.findings || []).filter((f) => f.severity === 'error').length, findings: parsed.findings || [] };
  } catch {
    // 拿不到 JSON 一律当失败：把「没测到」当「没问题」是最坏的一种绿
    return { ok: false, errors: -1, findings: [], raw: (r.stdout || r.stderr || '').slice(0, 400) };
  }
};
const shell = (cmd) => spawnSync('sh', ['-c', cmd], { encoding: 'utf8', cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
/** 类型检查：优先用本仓 profile 里的命令；没有就退回 tsc -p <tsconfig> */
const runTsc = () => {
  // 「本仓明确没配类型检查」和「profile 里没有这一项」是两件事，跟 lint 同一个口径：
  // 前者说明这个仓眼下没有可用的 tsc（依赖没装 / 不是 TS 工程），跳过并写明；
  // 后者才退回 ds 自己的 tsc —— 那是给契约仓自检的，拿它去审一个装不上依赖的仓只会报满屏 module-not-found。
  const declared = !!(PROFILE.gates && Object.prototype.hasOwnProperty.call(PROFILE.gates, 'typecheck'));
  const cmd = (PROFILE.gates && PROFILE.gates.typecheck) || null;
  if (declared && !cmd) {
    return { ok: true, errors: 0, keys: [], skipped: '本仓未配置类型检查命令（跳过，不算通过）' };
  }
  if (cmd) {
    const r = shell(cmd);
    const output = `${r.stdout || ''}${r.stderr || ''}`.trim();
    const keys = [...output.matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+)/gm)].map((m) => `${m[1]}(${m[2]},${m[3]}): ${m[4]}`);
    const errors = (output.match(/error TS/g) || []).length;
    // 「退出码非 0 但一条 error TS 都没有」= 命令本身没跑起来（没装 tsc / tsconfig 路径错 / npx 拉不到包）。
    // 这不是「0 个错误」：把它当通过，会让没装 typescript 的仓静默拿到绿 —— 之后所有类型回归都无人拦。
    const toolFailure = r.status !== 0 && errors === 0;
    // TS2307 / TS2688 不是「这行代码写错了」，是「这个包根本没装 / 没构建」。
    // 它们能进基线，就等于把一个跑不起来的仓记成「本来就没错」——之后所有真实回归都被它盖住。
    // 实证：paas-tide 与三个产品仓都曾因为一条指向 /tmp 的死软链，把「web 起不来」记成 5 条/2 条历史债。
    const INFRA = /(TS2307|TS2688)$/;
    const infra = keys.filter((k) => INFRA.test(k));
    return {
      cmd,
      ok: r.status === 0,
      errors,
      keys,
      infra,
      toolFailure,
      output: output.split('\n').slice(0, 60).join('\n'),
    };
  }
  const bin = join(DS, 'node_modules/.bin/tsc');
  if (!existsSync(bin)) return { ok: false, errors: 1, keys: [], output: '找不到 tsc（先在契约仓库 npm i），也没有本仓 profile 的类型检查命令' };
  const r = spawnSync(bin, ['--noEmit', '-p', TSCONFIG], { encoding: 'utf8', cwd: ROOT });
  const output = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const keys = [...output.matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+)/gm)].map((m) => `${m[1]}(${m[2]},${m[3]}): ${m[4]}`);
  return { ok: r.status === 0, errors: (output.match(/error TS/g) || []).length, keys, output: output.split('\n').slice(0, 40).join('\n') };
};
/** 结构 lint：跑本仓自己的 linter（biome/eslint），只用改过的文件，避免历史噪音 */
const runLintProfile = (files) => {
  const cmd = PROFILE.gates && PROFILE.gates.lint;
  if (!cmd) return null;
  const r = shell(`${cmd} ${files.map((f) => `'${f}'`).join(' ')}`);
  const output = `${r.stdout || ''}${r.stderr || ''}`.trim();
  return { cmd, ok: r.status === 0, output: output.split('\n').slice(0, 60).join('\n') };
};

/* ---------------- 命令 ---------------- */
function scan() {
  const ledger = loadLedger();
  const files = listSources(ROOT, fs, path);
  const rows = [];
  for (const abs of files) {
    const src = readFileSync(abs, 'utf8');
    const a = analyze(abs, src);
    const rel = relOf(abs);
    if (!a.antdNamed.length && !a.elements.length) continue;
    const e = entry(ledger, rel);
    if (e.status === 'new') e.status = 'scanned';
    e.inventory = { antd: a.antdNamed, elements: a.elements.length, lines: a.lines, raw: a.raw };
    e.updatedAt = new Date().toISOString();
    rows.push({ file: rel, antd: a.antdNamed, elements: a.elements.length, raw: a.raw, lines: a.lines });
  }
  note(ledger, 'scan', { files: rows.length });
  saveLedger(ledger);
  return { root: ROOT, files: rows };
}

function planNativeLane(ledger, files) {
  const out = [];
  const keepCount = {};
  let controls = 0;
  let kept = 0;
  let bareDebt = 0;
  for (const abs of files) {
    const src = readFileSync(abs, 'utf8');
    const a = analyzeNative(abs, src);
    if (!a.elements.length) continue;
    const p = planNative(a, MAP, { atomExists: resolveAlias, atomSupportsBare, atomRendersNative, sameModule, keepExtra: PROFILE.nativeKeep });
    const rel = relOf(abs);
    const e = entry(ledger, rel);
    e.lane = 'native';
    // 状态从事实推，不从历史推：已尝试过、且再没有可自动处理的原生控件 = 已迁移
    // （剩下的都是显式 keep）。这样「仍保留 table/checkbox 的文件」不会被 plan 降级，
    // 也不会因为某次 plan 被误写成 planned 就永远从 audit 的覆盖面里消失。
    if ((e.attempts || 0) > 0 && !p.actions.length && !p.blockers.length) {
      e.status = e.gate && e.gate.lint === 0 && e.gate.tsc === 0 ? 'verified' : 'migrated';
    } else if (!['migrated', 'verified'].includes(e.status)) {
      e.status = p.blocked ? 'blocked' : 'planned';
    }
    e.inventory = { controls: a.elements.length, lines: a.lines };
    e.actions = p.actions;
    e.blockers = p.blockers;
    e.keeps = p.keeps;
    e.bareDebt = p.bareDebt;
    e.updatedAt = new Date().toISOString();
    controls += a.elements.length;
    kept += p.keeps.length;
    bareDebt += p.bareDebt;
    for (const k of p.keeps) keepCount[k.reason] = (keepCount[k.reason] || 0) + 1;
    if (!p.actions.length && !p.blockers.length) continue;
    out.push({ file: rel, mappable: p.mappable, controls: p.actions.length + p.blockers.length + p.keeps.length, actions: p.actions.length, blockers: p.blockers, keeps: p.keeps.length, estMinutes: p.estMinutes });
  }
  const mappable = out.filter((f) => f.mappable).length;
  const blocked = out.filter((f) => !f.mappable).length;
  // 还剩多少「没被分类」的控件：显式 keep 的不算沉默，只有既没动作也没理由的才算
  const unclassified = controls - kept;
  note(ledger, 'plan --lane native', { files: out.length, mappable });
  saveLedger(ledger);
  return {
    root: ROOT,
    lane: 'native',
    files: out,
    summary: { controls, files: out.length, mappable, blocked, kept, bareDebt, unclassified },
    keeps: Object.entries(keepCount).sort((x, y) => y[1] - x[1]),
    // 静默守卫：一个动作都给不出、却有控件 → 退 3
    silencesEverything: mappable === 0 && unclassified > 0,
  };
}

async function plan() {
  const ledger = loadLedger();
  const files = listSources(ROOT, fs, path);
  if (LANE === 'normalize') return planNormalizeLane(ledger, files);
  if (LANE === 'native') return planNativeLane(ledger, files);
  const out = [];
  // 映射缺口记账：本仓第一次对真实自有系统跑 plan 时，251 个文件里有 150 个含原生控件，
  // 但 map 只认 antd → 「计划 0 个文件，可自动 0 / 阻塞 0」，看上去像「没什么要迁的」。
  // 这是**假绿**：工具没话说，不等于工程没活。缺口必须显式报出来。
  const gap = { nativeControls: 0, filesWithNative: 0, unknownUiImports: new Set() };
  for (const abs of files) {
    const src = readFileSync(abs, 'utf8');
    const a = analyze(abs, src);
    const rel = relOf(abs);
    if (!a.antdNamed.length) {
      const nativeCount = Object.values(a.raw || {}).reduce((x, y) => x + y, 0);
      if (nativeCount > 0) {
        gap.nativeControls += nativeCount;
        gap.filesWithNative++;
        // 本仓自研原子件的导入（@/components/ui/*、facet-components）也是「有 UI 但 map 不认」
        for (const m of src.matchAll(/from\s+['"]([^'"]*(?:components\/ui|facet-components)[^'"]*)['"]/g)) gap.unknownUiImports.add(m[1]);
      }
      // 已经不含 antd 用法：可能是刚建的新文件，也可能是人按阻塞理由改完了。
      // 早先这里直接 continue，于是「人改完」的文件会永远停在 blocked、阻塞项也不清 —— 台账开始说谎。
      const e = ledger.files[rel];
      // 迁过的文件（attempts>0）不能被降级成 clean：clean 是「本来就不用迁」，verified 是「迁完且绿了」。
      // 混为一谈，报告就会把已完成的工作说成没发生过。
      if (e && e.attempts > 0) {
        // 状态从事实推：改过（attempts>0）+ 当前闸门绿 = verified。台账被历史误写过也能自愈。
        e.status = e.gate && e.gate.lint === 0 && e.gate.tsc === 0 ? 'verified' : 'migrated';
        e.blockers = [];
        continue;
      }
      if (e && e.status !== 'clean') {
        e.status = 'clean';
        e.actions = [];
        e.blockers = [];
        e.elements = a.elements.length;
        e.updatedAt = new Date().toISOString();
      }
      continue;
    }
    const p = makePlan(a, CONTRACT, MAP);
    const e = entry(ledger, rel);
    e.status = p.blocked ? 'blocked' : 'planned';
    e.actions = p.actions;
    e.blockers = p.blockers;
    e.elements = p.elements;
    e.effort = p.effort;
    e.estMinutes = p.estMinutes;
    e.updatedAt = new Date().toISOString();
    out.push({ file: rel, mappable: p.mappable, elements: p.elements, actions: p.actions.length, blockers: p.blockers, estMinutes: p.estMinutes });
  }
  note(ledger, 'plan', { files: out.length, mappable: out.filter((x) => x.mappable).length });
  saveLedger(ledger);
  return {
    root: ROOT,
    files: out,
    gap: {
      nativeControls: gap.nativeControls,
      filesWithNative: gap.filesWithNative,
      unknownUiImports: [...gap.unknownUiImports].sort(),
      // 只有「一个有动作的文件都没有」时才是真缺口：否则说明 map 至少在这个仓里有覆盖
      silencesEverything: out.filter((f) => f.actions > 0 || f.blockers.length > 0).length === 0 && gap.nativeControls > 0,
    },
  };
}

/* ---------------- 视觉归一车道（--lane normalize） ----------------
 *
 * 与 native 车道的分工：
 *   native     ：原生标签 → 本仓原子件，零视觉（换皮之前先把调用点收进可观测的接入面）
 *   normalize  ：裸原子件 → 配方（把 442 种写法收敛成有名字的口径，几何由测量台判定）
 *
 * 只动字面量 className；表达式（cn(...)）一律报给人工。这是故意的：
 * 表达式里通常混着业务状态，猜错就是无声的视觉改动。
 */
const RECIPE_CACHE = new Map();
async function recipes(repoRoot) {
  if (!RECIPE_CACHE.has(repoRoot)) RECIPE_CACHE.set(repoRoot, await loadRecipesModule(repoRoot, recipesRel()));
  return RECIPE_CACHE.get(repoRoot);
}
const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const bareOf = (ts, abs, src) => countBare(ts, abs, src);

async function planNormalizeLane(ledger, files) {
  const mod = await recipes(ROOT);
  const ts = await loadTs(ROOT);
  const out = [];
  let controls = 0, mappable = 0, skippedTotal = 0, debtLeft = 0;
  for (const abs of files) {
    const rel = relOf(abs);
    const src = readFileSync(abs, 'utf8');
    const bare = bareOf(ts, abs, src);
    if (!bare) continue;
    const { edits, skipped } = analyzeFile(ts, abs, src, mod);
    controls += bare;
    debtLeft += bare;
    const e = entry(ledger, rel);
    e.lane = 'native';
    e.bareDebt = bare;
    e.status = e.status === 'verified' ? 'verified' : e.status || 'migrated';
    // 每个还有裸控件的文件都要进报表：只说「可自动」的文件，会让人以为剩下 575 处不存在
    if (edits.length) mappable += edits.length;
    out.push({ file: rel, edits: edits.length, skipped, bare, mappable: edits.length > 0 });
    skippedTotal += skipped.length;
  }
  note(ledger, 'plan --lane normalize', { files: out.length, edits: mappable });
  saveLedger(ledger);
  return {
    root: ROOT,
    lane: 'normalize',
    files: out,
    summary: { controls, files: out.length, edits: mappable, needsHands: skippedTotal, bareLeft: debtLeft - mappable },
    needsHands: out.flatMap((f) => f.skipped.map((s) => ({ file: f.file, ...s }))),
  };
}

async function migrateNormalizeLane(ledger, files, dry) {
  const mod = await recipes(ROOT);
  const ts = await loadTs(ROOT);
  const done = [];
  let editsTotal = 0;
  for (const abs of files) {
    const rel = relOf(abs);
    const src = readFileSync(abs, 'utf8');
    const { edits, skipped } = analyzeFile(ts, abs, src, mod);
    const bare = bareOf(ts, abs, src);
    const recipeCount = (src.match(/\brecipe="/g) || []).length;
    // 没得改、也没裸控件、更没配方：这个文件不归归一车道管
    if (!edits.length && !bare && !recipeCount) continue;
    const e = entry(ledger, rel);
    e.lane = 'native';
    if (edits.length) {
      const next = applyEdits(src, edits);
      if (!dry) writeFileSync(abs, next);
      editsTotal += edits.length;
      const bareAfter = bareOf(ts, abs, next);
      e.state = bareAfter || skipped.length ? 'normalized-partial' : 'normalized';
      e.recipes = (next.match(/\brecipe="/g) || []).length;
      e.bareDebt = bareAfter;
      e.needsHands = skipped;
      if (!dry) e.hash = sha(next);
      e.attempts = (e.attempts || 0) + 1;
      e.updatedAt = new Date().toISOString();
      done.push({ file: rel, edits: edits.length, needsHands: skipped.length, bareDebt: bareAfter });
      continue;
    }
    // 没有可自动化的编辑：要么已经归一（只欠记账），要么整份都得人看
    e.needsHands = skipped;
    if (!bare && (recipeCount || String(e.state || '').startsWith('normalized'))) {
      e.state = skipped.length ? 'normalized-partial' : 'normalized';
      e.recipes = recipeCount;
      e.bareDebt = 0;
      if (!dry) e.hash = sha(src);
      e.updatedAt = new Date().toISOString();
    } else {
      e.bareDebt = bare;
    }
    done.push({ file: rel, edits: 0, needsHands: skipped.length, bareDebt: bare });
  }
  note(ledger, dry ? 'migrate --lane normalize --dry' : 'migrate --lane normalize', { files: done.length, edits: editsTotal });
  saveLedger(ledger);
  return { root: ROOT, lane: 'normalize', dry, files: done, edits: editsTotal };
}

function migrateNativeLane(ledger, files, dry) {
  const done = [];
  for (const abs of files) {
    const rel = relOf(abs);
    const src = readFileSync(abs, 'utf8');
    const a = analyzeNative(abs, src);
    if (!a.elements.length) continue;
    const p = planNative(a, MAP, { atomExists: resolveAlias, atomSupportsBare, atomRendersNative, sameModule, keepExtra: PROFILE.nativeKeep });
    const e = entry(ledger, rel);
    e.lane = 'native';
    if (!p.mappable) {
      if (p.blockers.length) {
        e.status = 'blocked';
        e.blockers = p.blockers;
        e.actions = p.actions;
        e.updatedAt = new Date().toISOString();
      }
      if (p.blockers.length) done.push({ file: rel, result: 'blocked', blockers: p.blockers.length, actions: 0 });
      continue;
    }
    const res = applyNative(a, src, p, MAP, { specifier: specifierFor, sameModule });
    if (!dry && res.changed) writeFileSync(abs, res.text);
    // 两个指纹：before 是「这次替换的输入」，after 是「替换的产物」。
    // audit 一旦发现 HEAD 里已经是迁移后的样子（提交过之后再跑 audit 就会这样），
    // 就没法再拿 HEAD 当基线重放 —— 那时只能靠 after 指纹认账，而不是误报「台账与代码不一致」。
    if (!dry) {
      e.beforeHash = sha(src);
      e.afterHash = sha(res.text);
    }
    e.status = 'migrated';
    e.attempts = (e.attempts || 0) + 1;
    e.actions = p.actions;
    e.blockers = [];
    e.keeps = p.keeps;
    e.bareDebt = p.bareDebt;
    e.edits = res.edits;
    e.updatedAt = new Date().toISOString();
    done.push({ file: rel, result: dry ? 'would-migrate' : 'migrated', actions: p.actions.length, edits: res.edits, keeps: p.keeps.length });
  }
  note(ledger, dry ? 'migrate --lane native --dry' : 'migrate --lane native', { files: done.length });
  saveLedger(ledger);
  return { root: ROOT, lane: 'native', dry, files: done };
}

async function migrate() {
  const ledger = loadLedger();
  const only = flag('--file');
  const dry = has('--dry');
  const files = listSources(ROOT, fs, path).filter((p) => !only || relOf(p) === String(only).replace(/^\.\//, ''));
  if (LANE === 'normalize') return migrateNormalizeLane(ledger, files, dry);
  if (LANE === 'native') return migrateNativeLane(ledger, files, dry);
  const done = [];
  for (const abs of files) {
    const rel = relOf(abs);
    const src = readFileSync(abs, 'utf8');
    const a = analyze(abs, src);
    if (!a.antdNamed.length) continue;
    const p = makePlan(a, CONTRACT, MAP);
    const e = entry(ledger, rel);
    if (!p.mappable) {
      e.status = 'blocked';
      e.blockers = p.blockers;
      e.actions = p.actions;
      e.updatedAt = new Date().toISOString();
      done.push({ file: rel, result: 'blocked', blockers: p.blockers.length, actions: 0 });
      continue;
    }
    const res = apply(a, src, p, MAP);
    if (!dry && res.changed) writeFileSync(abs, res.text);
    e.status = 'migrated';
    e.attempts = (e.attempts || 0) + 1;
    e.actions = p.actions;
    e.blockers = [];
    e.edits = res.edits;
    e.updatedAt = new Date().toISOString();
    done.push({ file: rel, result: dry ? 'would-migrate' : 'migrated', actions: p.actions.length, edits: res.edits });
  }
  note(ledger, dry ? 'migrate --dry' : 'migrate', { files: done.length });
  saveLedger(ledger);
  return { root: ROOT, dry, files: done };
}

/**
 * audit —— 机械不变量的机器检查：
 *   「工作区文件」必须逐字节等于「HEAD 的该文件 + 计划里的那些编辑」。
 * 为什么需要：native 换标签是恒等变换，任何超出计划的多余改动（顺手改样式、顺手删属性）
 * 都会让这次迁移从「可回退的接入面搬迁」变成「无声的视觉改动」。这条检查让它无法发生。
 */
/**
 * JS 工程的编译闸门：本仓没有 tsc 时，用本仓的 esbuild 把改过的文件逐个 parse 一遍。
 *
 * 为什么不能「没有 tsc 就跳过」：JS 仓一样会被机械改动改坏（少一个括号、JSX 标签没闭合），
 * 而我们注入的 import 与属性替换恰恰是往 JSX 里塞东西。没有这道闸门，JS 仓的迁移就是
 * 「审计说改得对、但没人证明它还跑得起来」——审计只证明改动等于计划，不证明计划能跑。
 */
function runSyntaxGate(files) {
  const mod = join(ROOT, 'node_modules/esbuild/lib/main.js');
  const cli = join(ROOT, 'node_modules/esbuild/bin/esbuild');
  if (!existsSync(mod) || !existsSync(cli)) {
    return { ok: true, errors: 0, skipped: '本仓没有 esbuild，语法闸门跳过（不算通过）：npm i -D esbuild' };
  }
  // `bin/esbuild` 在旧版本里是**编译好的可执行文件**，新版本里是 `#!/usr/bin/env node` 的壳。
  // 早先一律用 node 去跑它，旧版本仓全报「解析失败」——闸门自己坏了，比没有闸门更糟。
  const head = readFileSync(cli).subarray(0, 2).toString('latin1');
  const isNodeShim = head === '#!';
  const problems = [];
  for (const abs of files) {
    const src = readFileSync(abs, 'utf8');
    const loader = /\.(jsx|js)$/.test(abs) ? 'jsx' : 'tsx';
    const args = isNodeShim ? [cli, '--loader=' + loader, '--log-level=silent'] : ['--loader=' + loader, '--log-level=silent'];
    const r = spawnSync(isNodeShim ? process.execPath : cli, args, { input: src, encoding: 'utf8' });
    if (r.status !== 0) {
      const raw = (r.stderr || '') + (r.stdout || '') + (r.error ? String(r.error.message) : '');
      const line = (raw.trim().split('\n').find((l) => /ERROR|error|SyntaxError/.test(l)) || raw.trim().split('\n')[0] || '解析失败').slice(0, 200);
      problems.push(`${relOf(abs)}: ${line}`);
    }
  }
  return { ok: problems.length === 0, errors: problems.length, findings: problems, cmd: 'esbuild parse（本仓 node_modules）' };
}

/**
 * 认「裸」还不够，还要认「它是同一个原生标签的包装」。
 *
 * lawcraw 的教训：那个仓的 ui/select.jsx 是 radix 的复合控件（Select→Trigger→Content→Item），
 * 我给它补了 unstyled 之后探针就放行了，于是机械替换把 `<select><option>` 换成了 `<Select>` ——
 * 页面里剩下的一堆 <option> 谁都不认，选值逻辑整片失效，而审计、语法、类型三道闸门全绿
 * （因为它们只证明「改动等于计划」，不证明「计划等于原来的语义」）。
 * 所以判据必须是结构性的：这个模块里得真的渲染出那个原生标签。
 */
/** 两个 import 写法是不是同一个文件（`@/x` 与 `../x` 可以指同一个文件） */
function sameModule(a, b) {
  const ra = resolveAlias(a);
  const rb = resolveAlias(b);
  return Boolean(ra) && ra === rb;
}

function atomRendersNative(moduleRel, tag) {
  const hit = resolveAlias(moduleRel);
  if (!hit) return false;
  let src = '';
  try {
    src = readFileSync(hit, 'utf8');
  } catch {
    return false;
  }
  if (tag === 'button') return /<(button|Comp)[\s>]/.test(src);
  if (tag === 'input') return /<input[\s>]/.test(src);
  if (tag === 'textarea') return /<textarea[\s>]/.test(src);
  if (tag === 'select') return /<select[\s>]/.test(src);
  return true;
}

/** 这个模块路径上的文件认不认「裸」：bare（Button）或 unstyled（Input/Select/Textarea） */
function atomSupportsBare(moduleRel) {
  const hit = resolveAlias(moduleRel);
  if (!hit) return false;
  try {
    const src = readFileSync(hit, 'utf8');
    return /\bbare\b/.test(src) || /\bunstyled\b/.test(src);
  } catch {
    return false;
  }
}

function audit() {
  const ledger = loadLedger();
  const lane = String(flag('--lane', 'native'));
  const adopt = has('--adopt');
  // --reason 是「采纳工作区现状」的开关：写成非空理由才允许采纳 HEAD≠工作区 的文件。
  // 没有理由就只能采纳 HEAD==工作区（人已提交、产物就在 HEAD 里），否则一律红。
  const adoptReason = String(flag('--reason', '') || '').trim();
  const adopted = [];
  const rows = [];
  // 台账里的路径相对 ROOT，但 git 的 :path 相对仓库根：web/src/x 不等于 src/x
  const pref = spawnSync('git', ['-C', ROOT, 'rev-parse', '--show-prefix'], { encoding: 'utf8' });
  if (pref.status !== 0) return { lane, total: 0, ok: false, bad: [{ file: ROOT, reason: '不是 git 仓库，audit 无法取基线' }], rows: [] };
  const PREFIX = (pref.stdout || '').trim();
  for (const [rel, v] of Object.entries(ledger.files)) {
    if (lane === 'native' && v.lane !== 'native') continue;
    if (!['migrated', 'verified'].includes(v.status)) continue;
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) {
      rows.push({ file: rel, ok: false, reason: '台账里有、工作区里没有（文件被删或改名）' });
      continue;
    }
    // 已归一的文件不再是「HEAD + 计划」的恒等式，而是「内容指纹」的恒等式：
    // 配方是设计决策，不能靠重放推出来，只能记下来，之后任何偏离都要重新记账。
    if (v.state && String(v.state).startsWith('normalized')) {
      const actual = readFileSync(abs, 'utf8');
      const now = sha(actual);
      if (v.hash && now !== v.hash) {
        if (adopt && adoptReason) {
          // 归一产物在提交之前又被同一轮修错动过（例如勾选换成 Checkbox 后不再传 type）：
          // 归一的指纹只能记下来不能重放，所以这里必须由人写理由重新记账。
          v.repair = { at: new Date().toISOString(), reason: adoptReason, beforeHash: v.hash };
          v.hash = now;
          adopted.push(rel);
          rows.push({ file: rel, ok: true, reason: `已采纳工作区现状（理由：${adoptReason}）` });
          continue;
        }
        rows.push({ file: rel, ok: false, reason: `归一后又改过（台账 ${v.hash} / 实际 ${now}）：重跑 migrate --lane normalize 重新记账，别让台账说谎` });
        continue;
      }
      rows.push({ file: rel, ok: true, reason: `已归一：${v.recipes ?? 0} 处配方，${v.bareDebt ?? 0} 处待人工` });
      continue;
    }
    const head = spawnSync('git', ['-C', ROOT, 'show', `HEAD:${PREFIX}${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (head.status !== 0) {
      rows.push({ file: rel, ok: false, reason: 'HEAD 里没有这个文件（新增文件不能这样审）' });
      continue;
    }
    const base = head.stdout;
    const current = readFileSync(abs, 'utf8');
    // 情况一：迁移已经提交（HEAD 就是迁移后的样子）。这时「HEAD + 计划」重放不出任何编辑，
    // 不能据此判红 —— 只能拿迁移时记下的产物指纹认账。
    if (v.afterHash) {
      const now = sha(current);
      const headIsProduct = sha(base) === v.afterHash;
      if (now === v.afterHash && headIsProduct) {
        rows.push({ file: rel, ok: true, reason: '已提交：内容等于迁移产物指纹' });
        continue;
      }
      if (adopt && adoptReason && now !== v.afterHash) {
        // 迁移产物之后又被同一轮修错动过（典型：换成原子件后把冗余属性去掉）。
        // 归一的指纹与审计的产物指纹都只能「记下来」，所以必须让人写理由再改基线。
        v.repair = { at: new Date().toISOString(), reason: adoptReason, beforeHash: v.afterHash };
        v.afterHash = now;
        adopted.push(rel);
        rows.push({ file: rel, ok: true, reason: `已采纳工作区现状（理由：${adoptReason}）` });
        continue;
      }
      if (!headIsProduct && now === v.afterHash) {
        // HEAD 已经不是台账记的那版产物（例如又提交了别的改动），但工作区恰好等于产物：
        // 这不叫「漂移」，把 HEAD 版记进 repair.beforeHash 后照样认账。
        rows.push({ file: rel, ok: true, reason: '工作区等于迁移产物指纹（HEAD 后续又提交过其它改动）' });
        continue;
      }
      rows.push({
        file: rel,
        ok: false,
        reason: `提交后又改过（台账 ${v.afterHash} / 实际 ${now}）：改了什么要重新记账，别让指纹过期（确认无误后加 --reason 采纳）`,
      });
      continue;
    }
    const a = analyzeNative(abs, base);
    const p = planNative(a, MAP, { atomExists: resolveAlias, atomSupportsBare, atomRendersNative, sameModule, keepExtra: PROFILE.nativeKeep });
    if (!p.mappable) {
      const same = sha(base) === sha(current);
      if (adopt && (same || adoptReason)) {
        // 人已经确认「提交进去的就是想要的迁移结果」：把产物指纹采纳为基线。
        v.afterHash = sha(current);
        if (!same) v.repair = { at: new Date().toISOString(), reason: adoptReason, beforeHash: sha(base) };
        adopted.push(rel);
        rows.push({ file: rel, ok: true, reason: same ? '已采纳：HEAD 与工作区一致，作为迁移产物基线' : `已采纳工作区现状（理由：${adoptReason}）` });
        continue;
      }
      rows.push({
        file: rel,
        ok: false,
        reason: v.afterHash && same
          ? `提交之后又改过（台账产物指纹 ${v.afterHash} / 实际 ${sha(current)}）：改了什么要重新记账，别让指纹过期`
          : same
            ? 'HEAD 已经是迁移后的样子，无法重放（多半是迁移已提交）：确认无误后跑 dsm audit --adopt'
            : '该文件按 HEAD 重放不出计划，且 HEAD 与工作区不同（台账与代码不一致，先重跑 plan）',
      });
      continue;
    }
    const expected = applyNative(a, base, p, MAP, { specifier: specifierFor, sameModule }).text;
    const actual = readFileSync(abs, 'utf8');
    if (expected === actual) {
      rows.push({ file: rel, ok: true, reason: `${p.actions.length} 处编辑，逐字节一致` });
      continue;
    }
    if (adopt && adoptReason) {
      // 「迁移产物 + 同一轮修错」：超计划的改动被人确认过，就把它记成新的产物指纹，
      // 但同时把 HEAD 版本留成 beforeHash —— 之后再动它照样红，且能看出人改过。
      v.afterHash = sha(actual);
      v.repair = { at: new Date().toISOString(), reason: adoptReason, beforeHash: sha(base) };
      adopted.push(rel);
      rows.push({ file: rel, ok: true, reason: `已采纳工作区现状（理由：${adoptReason}）` });
      continue;
    }
    rows.push({ file: rel, ok: false, reason: '与「HEAD + 计划」不一致：有超出计划的改动（确认无误后加 --reason 采纳）' });
  }
  if (adopted.length) {
    ledger.rounds.push({ at: new Date().toISOString(), cmd: adoptReason ? 'audit --adopt --reason' : 'audit --adopt', adopted: adopted.length, ...(adoptReason ? { reason: adoptReason } : {}) });
    saveLedger(ledger);
  }
  const bad = rows.filter((r) => !r.ok);
  return { lane, total: rows.length, ok: bad.length === 0, bad, adopted, rows, adoptReason };
}

/* ---------------- 配方债务报表（dsm recipes） ----------------
 *
 * 这是 Wave 0.5 的进度表：一个仓里还有多少种不同的控件写法、每一种该去哪。
 * 「收敛」不是一个主观判断，是分子/分母：
 *   分母 = 配方之外仍在手写视觉类的 distinct className
 *   分子 = 已进配方（RECIPE_FROM）的数量
 */
async function recipesReport() {
  // 归一车道的解析要 esbuild/ts-morph；没有就明确说「跑不了」，不要甩一个栈。
  // 这个仓可能只走到 native 车道（接入面），配方报表只是可选诊断，不该让整条命令崩掉。
  let mod;
  try {
    mod = await recipes(ROOT);
  } catch (e) {
    return {
      unavailable: String(e && e.message ? e.message : e),
      hint: '本仓没有装归一车道需要的解析器（esbuild / typescript）。先 npm i -D esbuild，或只走 native 车道',
    };
  }
  const ts = await loadTs(ROOT);
  const { RECIPE, RECIPE_FROM, LAYOUT_TOKENS } = mod;
  const ATOMS = new Set(['Button', 'Input', 'Select', 'Textarea']);
  const files = listSources(ROOT, fs, path);
  const lit = new Map();
  const layoutOnly = new Map();
  const unmapped = new Map();
  let controls = 0, noClass = 0, dynamic = 0, inRecipe = 0, bare = 0;
  for (const abs of files) {
    const src = readFileSync(abs, 'utf8');
    bare += bareOf(ts, abs, src);
    const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (n) => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const name = n.tagName.getText(sf);
        if (ATOMS.has(name)) {
          controls++;
          const attrs = n.attributes.properties.filter(ts.isJsxAttribute);
          const get = (k) => attrs.find((a) => a.name.getText(sf) === k);
          if (get('recipe')) inRecipe++;
          const cn = get('className');
          if (!cn) noClass++;
          else if (!ts.isStringLiteral(cn.initializer)) dynamic++;
          else {
            const cls = cn.initializer.text.trim();
            if (!cls) noClass++;
            else if (RECIPE_FROM[cls]) lit.set(cls, (lit.get(cls) || 0) + 1);
            else {
              const toks = cls.split(/\s+/).filter(Boolean);
              if (toks.every((t) => LAYOUT_TOKENS.includes(t))) layoutOnly.set(cls, (layoutOnly.get(cls) || 0) + 1);
              else unmapped.set(cls, (unmapped.get(cls) || 0) + 1);
            }
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return {
    root: ROOT,
    recipes: Object.keys(RECIPE).length,
    controls,
    inRecipe,
    bare,
    noClass,
    dynamic,
    distinctMapped: lit.size,
    distinctLayoutOnly: layoutOnly.size,
    distinctUnmapped: unmapped.size,
    unmapped: [...unmapped.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([cls, n]) => ({ cls, n })),
  };
}

/* ---------------- 配方测量（dsm visual） ----------------
 * 真 Chrome 量几何：配方必须逐字段等于旧写法的长相，或在 recipes.ts 里显式声明差异。
 */
async function visual() {
  const { verifyRecipes } = await import('../lib/recipes.mjs');
  if (PROFILE.cssBuild && !has('--no-build')) {
    const r = spawnSync('sh', ['-c', PROFILE.cssBuild], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) return { ok: false, stage: 'css', output: (r.stdout || '') + (r.stderr || '') };
  }
  const res = await verifyRecipes({
    repoRoot: ROOT,
    cssOut: PROFILE.css || '.dsm/.cache/measure.css',
    recipesFile: recipesRel(),
    chromePath: flag('--chrome') || undefined,
    record: has('--record'),
  });
  return { ok: res.mismatch === 0 && res.drift.length === 0, stage: 'measure', ...res };
}

function verify() {
  const ledger = loadLedger();
  const touched = Object.entries(ledger.files)
    .filter(([, v]) => ['migrated', 'verified', 'blocked'].includes(v.status))
    .map(([k]) => k);
  const targets = touched
    .filter((rel) => {
      const v = ledger.files[rel];
      return v.status !== 'blocked' && !['new', 'scanned'].includes(v.status);
    })
    .map((rel) => join(ROOT, rel));

  // 结构 lint：本仓 profile 有命令就用本仓的（改过的文件），否则退回 ds 的 lint-ast
  // 「本仓明确没配 lint」和「profile 不存在」是两件事：
  // 前者要跳过并写明（不拿 ds 自己的 lint-ast 去审产品代码，那会报一堆假错）；
  // 后者才是契约仓自己，退回 ds lint-ast。
  const declaredLint = PROFILE.gates && Object.prototype.hasOwnProperty.call(PROFILE.gates, 'lint');
  let lint;
  const profileLint = targets.length && (!declaredLint || PROFILE.gates.lint) ? runLintProfile(targets) : null;
  if (declaredLint && !PROFILE.gates.lint) lint = { ok: true, errors: 0, findings: [], cmd: null, skipped: '本仓未配置 lint 命令（跳过，不算通过）' };
  else if (profileLint) lint = { ok: profileLint.ok, errors: profileLint.ok ? 0 : 1, findings: [], cmd: profileLint.cmd, output: profileLint.output };
  else lint = targets.length ? runLint(targets) : { ok: true, errors: 0, findings: [] };

  let tsc = runTsc();
  // 没有 tsc 的仓（JS 工程）不等于「没得检查」：用本仓 esbuild 把改过的文件逐个 parse。
  // 只有「本仓明确没配 typecheck」才会走到这里；命令配了但跑不起来仍是 toolFailure（红）。
  if (tsc.skipped && PROFILE.gates && PROFILE.gates.typecheck === null) {
    const syn = runSyntaxGate(touched.map((r) => join(ROOT, r)));
    tsc = { ...tsc, syntax: syn, ok: syn.ok, errors: syn.errors };
    if (!syn.skipped) tsc.skipped = null;
  }
  // 基线：仓库本来就有错的地方不算这次的回归，但**新出现的**必须拦下
  const baseKeys = (PROFILE.baseline && PROFILE.baseline.typecheck) || null;
  const current = new Set(tsc.keys || []);
  const newKeys = baseKeys ? [...current].filter((k) => !baseKeys.includes(k)) : [];
  const fixedKeys = baseKeys ? baseKeys.filter((k) => !current.has(k)) : [];
  const infra = tsc.infra || [];
  const syntaxBad = tsc.syntax && !tsc.syntax.skipped && !tsc.syntax.ok;
  const tscOk = tsc.toolFailure || infra.length > 0 || syntaxBad ? false : baseKeys ? newKeys.length === 0 : tsc.ok;

  for (const rel of touched) {
    const e = ledger.files[rel];
    e.gate = { lint: lint.ok ? 0 : 1, tsc: newKeys.length, at: new Date().toISOString() };
    if (e.status === 'migrated') e.status = lint.ok && tscOk ? 'verified' : 'migrated';
  }
  note(ledger, 'verify', { files: targets.length, lint: lint.ok, newErrors: newKeys.length });
  saveLedger(ledger);
  return { lint, tsc: { ...tsc, ok: tscOk, newKeys, fixedKeys, baseline: baseKeys ? baseKeys.length : null }, files: targets.length };
}

/** baseline：把当前类型错误的**指纹集合**记进本仓 profile，之后 verify 只拦新增 */
function baseline() {
  const tsc = runTsc();
  if (tsc.toolFailure) {
    return {
      ok: false,
      error: `类型检查跑不起来（退出码非 0 且没有 error TS）：${tsc.cmd || '内置 tsc'}`,
      output: tsc.output,
      hint: '先在本仓装上 typescript，或把 profile.gates.typecheck 指向可用的命令；不要拿一份空基线当「本来就没错」',
    };
  }
  if ((tsc.infra || []).length) {
    return {
      ok: false,
      error: `拒绝记基线：${tsc.infra.length} 条是「模块找不到」（TS2307/TS2688），不是历史债`,
      output: tsc.infra.join('\n'),
      hint: '缺模块说明这个仓现在跑不起来（依赖没装 / 包没构建 / 软链断了）。先把依赖补上再记基线；把这类错误记为「本来就错」会让这个仓永远绿着坏掉',
    };
  }
  PROFILE.baseline = { ...(PROFILE.baseline || {}), typecheck: tsc.keys || [], at: new Date().toISOString(), count: tsc.errors };
  mkdirSync(LEDGER_DIR, { recursive: true });
  writeFileSync(PROFILE_PATH, JSON.stringify(PROFILE, null, 2) + '\n');
  return { ok: true, count: tsc.errors, keys: tsc.keys || [] };
}

/** init：给一个仓写接入 profile（别名 + 本仓自己的判据命令），之后所有命令都用它 */
function init() {
  const alias = PROFILE.alias || { '@': 'src' };
  const hasWebTsc = existsSync(join(ROOT, 'node_modules/typescript/bin/tsc'));
  const gates = PROFILE.gates || {
    typecheck: existsSync(join(ROOT, 'tsconfig.json')) ? 'npx --no-install tsc --noEmit -p tsconfig.json' : null,
    lint: null,
  };
  const next = { ...PROFILE, alias, gates, nativeImport: NATIVE_IMPORT };
  mkdirSync(LEDGER_DIR, { recursive: true });
  writeFileSync(PROFILE_PATH, JSON.stringify(next, null, 2) + '\n');
  // 接入面脚手架：仓里没有 ui/button.tsx 时把模板落进去（不覆盖已有文件）。
  // 没有这一步，native 车道在「没有自研原子件」的仓里只会报 atom-missing，一个控件都换不动。
  const scaffolded = scaffoldAtoms(alias);
  return { path: PROFILE_PATH, profile: next, hasWebTsc, scaffolded };
}

/* ---------------- 开测量台（dsm measure-init） ----------------
 * 测量台的三个文件（entry.css / entry.html / build.mjs）跟仓的目录习惯有关，抄一遍
 * 容易抄错路径，所以做成一条命令：探测 globals.css 与 vite 配置，写文件，回填
 * profile.gates.cssBuild + profile.css。
 *
 * 它只负责「开台」，不负责「有戏」：配方一个没接进调用点的仓，量出来就是 0 组对照。
 * 那种仓该做的是归一（dsm plan --lane normalize），不是装测量台。
 */

/** 配方文件的唯一定位点：显式配置 > 按仓的形态自动挑（TS 仓 recipes.ts，JS 仓 recipes.js）。 */
function recipesRel() {
  if (PROFILE.recipesFile) return PROFILE.recipesFile;
  const base = join(ROOT, (PROFILE.alias && PROFILE.alias['@']) || 'src', 'components/ui');
  for (const f of ['recipes.ts', 'recipes.js', 'recipes.tsx', 'recipes.jsx']) {
    if (existsSync(join(base, f))) return f.replace(/^/, `${(PROFILE.alias && PROFILE.alias['@']) || 'src'}/components/ui/`);
  }
  return 'src/components/ui/recipes.ts';
}

function measureInit() {
  const CSS_CANDS = [
    'src/styles/globals.css',
    'src/app/globals.css',
    'src/globals.css',
    'src/index.css',
    'src/main.css',
    'src/style.css',
    'src/styles/index.css',
  ];
  const explicit = flag('--css');
  const cssRel = explicit ? String(explicit) : CSS_CANDS.find((p) => existsSync(join(ROOT, p)));
  if (!cssRel || !existsSync(join(ROOT, cssRel))) {
    return { ok: false, reason: 'no-css', tried: CSS_CANDS, hint: '用 --css <相对路径> 指定入口样式（含 @tailwind 或 @import "tailwindcss" 的那个）' };
  }
  const viteRepo = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'].some((f) => existsSync(join(ROOT, f)));
  if (!viteRepo) return { ok: false, reason: 'no-vite', hint: '测量台用 vite 单独打一份 CSS；这个仓没有 vite 配置，需要先确认打包器' };
  if (!existsSync(join(ROOT, 'node_modules/vite'))) return { ok: false, reason: 'no-vite-dep', hint: 'npm i -D vite（或先 npm i）' };

  const dir = join(ROOT, '.dsm/measure');
  mkdirSync(dir, { recursive: true });
  const written = [];
  const w = (name, body) => {
    const p = join(dir, name);
    if (existsSync(p) && !has('--force')) return false;
    writeFileSync(p, body);
    written.push(name);
    return true;
  };
  // entry.css 只引用仓里的入口样式：Tailwind 的 @source / @theme 都在那份文件里，重写一遍必错。
  w('entry.css', `@import "${'../../' + cssRel}";\n`);
  w(
    'entry.html',
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./entry.css"></head><body><div id="root"></div></body></html>\n'
  );
  w(
    'build.mjs',
    `// 产出测量台要用的 CSS：从当前源码重新跑一遍 Tailwind，落成固定路径的单文件。
// 为什么不用 dist/：dist 是上次 release 的产物，可能落后于源码，量它会张冠李戴。
import { build } from "vite"
import fs from "node:fs"
import path from "node:path"

const here = path.dirname(new URL(import.meta.url).pathname)
const web = path.resolve(here, "../..")
const outDir = path.join(web, ".dsm/.cache/css")
const cfg = ["vite.config.ts", "vite.config.js", "vite.config.mjs"].map((f) => path.join(web, f)).find((f) => fs.existsSync(f))

await build({
  ...(cfg ? { configFile: cfg } : {}),
  root: web,
  logLevel: "warn",
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: path.join(here, "entry.html") },
    cssMinify: false,
  },
})

// 出口目录结构是仓自己的事（assets/、static/css/、自定义 assetsDir 都见过），
// 所以按内容找而不是按路径约定找：递归收一个 css，多一个少一个都算错。
const found = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === ".dsm" || e.name === "node_modules") continue
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith(".css")) found.push(p)
  }
}
walk(outDir)
if (found.length !== 1) throw new Error(\`期望 1 个 CSS，实际 \${found.length} 个：\${found.join(", ")}\`)
fs.mkdirSync(path.join(web, ".dsm/.cache"), { recursive: true })
fs.copyFileSync(found[0], path.join(web, ".dsm/.cache/measure.css"))
console.log("measure.css", fs.statSync(path.join(web, ".dsm/.cache/measure.css")).size, "bytes")
`
  );

  const next = {
    ...PROFILE,
    css: '.dsm/.cache/measure.css',
    gates: { ...(PROFILE.gates || {}), cssBuild: 'node .dsm/measure/build.mjs' },
  };
  writeFileSync(PROFILE_PATH, JSON.stringify(next, null, 2) + '\n');

  // 开完立刻打一次 CSS：写在 profile 里的命令没人跑过，等于没开。
  let build = null;
  if (!has('--no-build')) {
    const r = spawnSync('sh', ['-c', next.gates.cssBuild], { cwd: ROOT, encoding: 'utf8' });
    build = { status: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-4).join('\n') };
  }
  return { ok: true, css: cssRel, measureDir: '.dsm/measure', written, profile: PROFILE_PATH, build };
}

function scaffoldAtoms(alias = { '@': 'src' }) {
  const home = join(ROOT, alias['@'] || 'src', 'components/ui');
  // 语言形态由仓自己决定，不由模板决定：JS 工程塞 .tsx 进去，等于让接入面一落地就编译不过。
  // 判据是「这个仓有没有 TS」——有 tsconfig 或有 typescript 依赖就是 TS 工程。
  const isTs = existsSync(join(ROOT, 'tsconfig.json')) || existsSync(join(ROOT, 'node_modules/typescript'));
  const tpl = join(PACK, isTs ? 'atoms' : 'atoms-js');
  if (!existsSync(tpl)) return { skipped: '包内没有 atoms 模板' };
  mkdirSync(home, { recursive: true });
  const written = [];
  // observe 必须在这张清单里：四个原子件都 import 它，漏一个就是整仓 TS2307。
  // （这条漏过一次：第 18 道闸门当场把 init 后立刻测试的仓判红，才没让新仓带着跑不起来的接入面出生。）
  // 清单读目录，不写死。曾经这里固定 13 项，库里扩到 16 件后新仓的接入面就天生缺 3 件，
  // 而它的 verify 照样绿——因为没人比过「库有什么、这个仓有什么」。
  // tokens.css 不落盘：它由宿主 CSS 用 @import 直接指向库里的那份，复制进来只会多一份要同步的东西。
  const tmplFiles = readdirSync(tpl).filter((f) => !/^recipes\./.test(f) && !/\.css$/.test(f));
  const files = isTs ? tmplFiles : tmplFiles.map((f) => f.replace(/\.tsx?$/, (m) => (m === '.tsx' ? '.jsx' : '.js')));
  const skipped = [];
  for (const f of files) {
    const dst = join(home, f);
    if (existsSync(dst)) continue;
    // 同名不同扩展 = 会互相遮蔽的模块。仓里已有 ui/select.jsx 时再落一个 ui/select.tsx，
    // 打包器只会加载其中一个，另一个成了「看不见的接入面」——判定和执行看的不是同一个文件。
    // 这种情况不落盘，交给人决定。
    const base = f.replace(/\.[^.]+$/, '');
    const shadow = readdirSync(home).find((x) => x.replace(/\.[^.]+$/, '') === base && x !== f);
    if (shadow) {
      skipped.push(`src/components/ui/${f}（已有 ${shadow}，同名模块会互相遮蔽）`);
      continue;
    }
    writeFileSync(dst, readFileSync(join(tpl, f), 'utf8'));
    written.push(`src/components/ui/${f}`);
  }
  return { home, written, skipped, mode: isTs ? 'ts' : 'js' };
}

/**
 * 把接入面的原子件同步到本仓：补齐缺的、列出被改过的。
 *
 * 为什么需要这个命令：接入面不是一个仓的东西。同一个契约要让所有产品仓「同一版本」，
 * 否则今天补的 indeterminate、明天补的 observe 字段，只活在当初那一个仓里，
 * 剩下的仓会永远停在老版本，而它们的 verify 照样绿——因为没人比过。
 *
 * 默认只补「缺的」，不覆盖已有文件：仓里的原子件很可能被本地化过（paas-tide 是定制品，
 * lawcraw 用的是自己的 shadcn）。要覆盖必须显式 --force，并且先看清楚 diff。
 */
/**
 * wire：把组件库接到本仓（atoms + blocks 两层）。
 *
 * 为什么要在 pack 里有个入口：改项目这件事不该需要人记住「接线归某个 script、迁移归某个 CLI」。
 * 一个入口 = 一条能被 AI 照着走的路径；两个入口 = 两套要各自维护的口径。
 *
 * 底层是 ds/scripts/atoms-wire.mjs（唯一实现：alias/paths/@source/shim/tokens 都在那里判），
 * 这里只负责把 --root 对齐到 pack 已经解析出来的 ROOT，免得两个入口对「本仓」的理解不一致。
 */
function wire() {
  const script = join(DS, 'scripts', 'atoms-wire.mjs');
  if (!existsSync(script)) return { ok: false, error: `找不到 ${script}` };
  const rest = argv.slice(1).filter((a, i, all) => a !== '--root' && all[i - 1] !== '--root');
  const r = spawnSync(process.execPath, [script, '--root', ROOT, ...rest], { cwd: ROOT, stdio: 'inherit' });
  return { ok: r.status === 0, code: r.status ?? 1 };
}

function syncAtoms() {
  const isTs = existsSync(join(ROOT, 'tsconfig.json')) || existsSync(join(ROOT, 'node_modules/typescript'));
  const tpl = join(PACK, isTs ? 'atoms' : 'atoms-js');
  const home = join(ROOT, (ALIASES['@'] || 'src'), 'components/ui');
  if (!existsSync(tpl)) return { ok: false, error: '包内没有 atoms 模板' };
  if (!existsSync(home)) return { ok: false, error: `本仓没有接入面目录 ${relOf(home)}，先跑 dsm init` };
  const force = has('--force');
  const added = [];
  const drifted = [];
  const same = [];
  for (const f of readdirSync(tpl).sort()) {
    if (/^recipes\./.test(f)) continue; // recipes 是「本仓的设计决策」，绝不能被模板覆盖
    const to = join(home, f);
    if (!existsSync(to)) {
      writeFileSync(to, readFileSync(join(tpl, f), 'utf8'));
      added.push(relOf(to));
      continue;
    }
    const a = readFileSync(to, 'utf8');
    const b = readFileSync(join(tpl, f), 'utf8');
    if (a === b) {
      same.push(f);
      continue;
    }
    if (force) {
      writeFileSync(to, b);
      added.push(`${relOf(to)}（覆盖）`);
    } else {
      drifted.push(f);
    }
  }
  return { ok: true, mode: isTs ? 'ts' : 'js', home: relOf(home), added, drifted, same, force };
}

function status() {
  const ledger = loadLedger();
  const rows = Object.entries(ledger.files).map(([file, v]) => ({
    file,
    status: v.status,
    elements: v.elements ?? null,
    actions: (v.actions || []).length,
    blockers: (v.blockers || []).length,
    attempts: v.attempts || 0,
    gate: v.gate || null,
    firstBlocker: (v.blockers || [])[0] || null,
  }));
  const by = {};
  for (const row of rows) by[row.status] = (by[row.status] || 0) + 1;
  const summary = { total: rows.length, by };
  return { contract: ledger.contract, pack: ledger.pack, rounds: ledger.rounds.length, summary, files: rows };
}

/** 报告里的「当前契约」必须现读，不能只用台账里的旧值 —— 否则报告会安静地骗人 */
function currentVersion() {
  try {
    const v = JSON.parse(readFileSync(join(DS_ROOT, 'generated/version.json'), 'utf8'));
    return { version: v.contractVersion, hash: v.contractHash };
  } catch {
    return null;
  }
}

function report() {
  const st = status();
  const lines = [
    '# 迁移台账',
    '',
    `- 迁移时契约：${st.contract?.version || '—'}（${st.contract?.hash || '—'}）`,
    `- 当前契约：${currentVersion()?.version || '—'}（${currentVersion()?.hash || '—'}）`,
    `- 迁移包：${st.pack?.id} v${st.pack?.version}`,
    `- 已记录轮次：${st.rounds}`,
    ...(st.contract?.version && st.contract.version !== currentVersion()?.version
      ? ['', `> ⚠ 台账记录的契约是 ${st.contract.version}，当前已是 ${currentVersion()?.version}：映射可能已经漂了，先重跑 scan + plan 再判断。`]
      : []),
    '',
    '| 文件 | 状态 | 组件元素 | 自动动作 | 阻塞 | 尝试 | 闸门 | 首个阻塞原因 |',
    '|---|---|---|---|---|---|---|---|',
    ...st.files.map(
      (f) =>
        `| ${f.file} | ${f.status} | ${f.elements ?? '—'} | ${f.actions} | ${f.blockers} | ${f.attempts} | ${
          f.gate ? `lint ${f.gate.lint} / tsc ${f.gate.tsc}` : '—'
        } | ${f.firstBlocker ? `${f.firstBlocker.at}：${f.firstBlocker.reason}` : '—'} |`,
    ),
    '',
    `合计 ${st.summary.total} 个文件：${Object.entries(st.summary.by).map(([k, v]) => `${k} ${v}`).join(' / ')}`,
    '',
  ];
  return { markdown: lines.join('\n'), status: st };
}

/* ---------------- 输出 ---------------- */
const out = (data) => {
  if (json) return console.log(JSON.stringify(data, null, 2));
  switch (cmd) {
    case 'scan':
      console.log(`扫描 ${data.files.length} 个文件（root=${data.root}）`);
      for (const f of data.files) console.log(`  ${f.file}  antd[${f.antd.join(',')}]  JSX ${f.elements}  原生控件 ${JSON.stringify(f.raw)}`);
      break;
    case 'plan':
      if (data.lane === 'normalize') {
        console.log(`【归一车道】${data.summary.files} 个文件还有裸控件：可自动 ${data.summary.edits} 处，需人看 ${data.summary.needsHands} 处，裸控件共 ${data.summary.controls}`);
        for (const f of data.files) console.log(`  ✓ ${f.file}  ${f.edits} 处可自动${f.skipped.length ? `，${f.skipped.length} 处需人看` : ''}`);
        for (const h of data.needsHands) console.log(`    · ${h.file}:${h.line} —— ${h.reason}${h.cls ? `｜${h.cls.slice(0, 70)}` : ''}`);
        break;
      }
      if (data.lane === 'native') {
        console.log(`【原生控件车道】${data.summary.files} 个文件 / ${data.summary.controls} 个控件：可自动 ${data.summary.mappable} 个文件，阻塞 ${data.summary.blocked}`);
        console.log(`  换到接入面 ${data.summary.bareDebt} 个控件（裸模式，视觉恒等）；按设计保留 ${data.summary.kept} 个`);
        if (data.summary.mappable === 0) console.log('  ✓ 这个仓的控件已经全部有归属（换掉了，或写明理由保留）：没有未分类的控件。');
        if (data.keeps.length) {
          console.log('  —— 保留（有理由，不是漏掉）');
          for (const [reason, n] of data.keeps) console.log(`    ${n}× ${reason}`);
        }
        for (const f of data.files.filter((x) => !x.mappable)) {
          console.log(`\n  ✗ ${f.file} —— 控件 ${f.controls}，可自动 ${f.actions}`);
          for (const b of f.blockers) console.log(`      ✗ ${b.at} —— ${b.reason}`);
        }
        if (data.silencesEverything) console.log('\n  ✗ 一个控件都换不了：先看 map.native 是不是和这个仓的原子件路径对不上。');
        break;
      }
      console.log(`计划 ${data.files.length} 个文件：可自动 ${data.files.filter((f) => f.mappable).length} / 阻塞 ${data.files.filter((f) => !f.mappable).length}`);
      if (data.gap && data.gap.nativeControls > 0) {
        console.log(`\n⚠ 映射缺口：${data.gap.filesWithNative} 个文件里还有 ${data.gap.nativeControls} 个原生控件 / 自研原子件调用，当前 map 一条都接不住。`);
        if (data.gap.unknownUiImports.length) console.log(`  未覆盖的 UI 来源：${data.gap.unknownUiImports.slice(0, 6).join(' · ')}${data.gap.unknownUiImports.length > 6 ? ` …共 ${data.gap.unknownUiImports.length} 个` : ''}`);
        if (data.gap.silencesEverything) console.log('  ✗ 「计划 0 个文件」不代表没活干：是这个仓的 UI 形态不在 map 的覆盖里（先补映射，别宣布无事可做）。');
      }
      for (const f of data.files) {
        console.log(`\n  ${f.mappable ? '✓' : '✗'} ${f.file} —— 元素 ${f.elements}，动作 ${f.actions}，预计 ${f.estMinutes} 分钟`);
        for (const b of f.blockers) console.log(`      ✗ ${b.at} —— ${b.reason}`);
      }
      break;
    case 'migrate':
      console.log(`${data.dry ? '演练' : '执行'}（${data.lane || 'antd'} 车道）：${data.files.length} 个文件`);
      for (const f of data.files) {
        if (data.lane === 'normalize') {
          console.log(`  ✓ ${f.file}  ${f.edits} 处配方${f.needsHands ? `，${f.needsHands} 处待人工` : ''}，剩余裸控件 ${f.bareDebt}`);
        } else {
          console.log(`  ${f.result === 'blocked' ? '✗' : '✓'} ${f.file}  ${f.result}${f.edits ? `（${f.edits} 处编辑）` : ''}`);
        }
      }
      break;
    case 'verify':
      // 观测面接线：原子件有没有 import observe。没接线 = 「取数包」在这仓是空转的，
      // 页面跑起来一条结构事件都没有，agent 拿不到任何可用于迭代的信号。
      {
        const home = join(ROOT, 'src/components/ui');
        const obs = existsSync(home) ? readdirSync(home).filter((f) => /^(button|input|select|textarea|checkbox|radio|file-input|range|color-input)\.(tsx|jsx)$/.test(f)) : [];
        const wired = obs.filter((f) => /from "\.\/observe"/.test(readFileSync(join(home, f), 'utf8')));
        if (obs.length) {
          const bad = obs.filter((f) => !wired.includes(f));
          console.log(`观测面：${wired.length}/${obs.length} 个原子件已接线${bad.length ? `（未接：${bad.join('、')}）` : ''}`);
        }
      }
      if (data.tsc.syntax) {
        if (data.tsc.syntax.skipped) console.log(`syntax：${data.tsc.syntax.skipped}`);
        else {
          console.log(`syntax：${data.tsc.syntax.cmd} → ${data.tsc.syntax.ok ? '✓' : `✗ ${data.tsc.syntax.errors} 个文件解析不了`}`);
          for (const f of (data.tsc.syntax.findings || []).slice(0, 8)) console.log(`  ✗ ${f}`);
        }
      } else if (data.tsc.skipped) console.log(`tsc ：${data.tsc.skipped}`);
      if (data.tsc.toolFailure) console.log(`tsc ：✗ 类型检查跑不起来（${data.tsc.cmd || '内置 tsc'}）—— 不是「0 个错误」`);
      console.log(`lint：${data.lint.skipped ? data.lint.skipped : data.lint.cmd ? data.lint.cmd : 'ds lint-ast'}${data.lint.skipped ? '' : ` → ${data.lint.ok ? '✓' : '✗'}`}`);
      if (!data.lint.ok && data.lint.output) console.log(data.lint.output);
      if (data.tsc.skipped) {
        // 已经写明跳过了，不再打一行「0 个 error」冒充通过
      } else if (data.tsc.baseline !== null && data.tsc.baseline !== undefined) {
        console.log(`tsc ：${data.tsc.errors} 个 error（基线 ${data.tsc.baseline}，新增 ${data.tsc.newKeys.length}，修掉 ${data.tsc.fixedKeys.length}）  ${data.tsc.ok ? '✓' : '✗'}`);
      } else {
        console.log(`tsc ：${data.tsc.errors} 个 error  ${data.tsc.ok ? '✓' : '✗'}${data.tsc.baseline === null ? '（没有基线：本次不判回归，先跑 dsm baseline）' : ''}`);
      }
      for (const k of data.tsc.newKeys || []) console.log(`  ✗ 新增：${k}`);
      if ((data.tsc.infra || []).length) {
        console.log(`  ✗ 依赖没到位（${data.tsc.infra.length} 条，恒红且不许记基线）：这个仓现在跑不起来，不是「历史债」`);
        for (const k of data.tsc.infra.slice(0, 5)) console.log(`     ${k}`);
      }
      if (!data.tsc.ok && data.tsc.output) console.log(data.tsc.output);
      if (!data.lint.ok) for (const f of (data.lint.findings || []).slice(0, 10)) console.log(`  ${f.code} ${f.file}:${f.line} ${f.message}`);
      break;
    case 'status': {
      for (const f of data.files) console.log(`  ${f.status.padEnd(9)} ${f.file}  动作${f.actions} 阻塞${f.blockers} 尝试${f.attempts}${f.gate ? `  lint${f.gate.lint}/tsc${f.gate.tsc}` : ''}`);
      console.log(`\n汇总：${Object.entries(data.summary.by).map(([k, v]) => `${k} ${v}`).join(' / ')}（共 ${data.summary.total}）`);
      break;
    }
    case 'report':
      console.log(data.markdown);
      break;
    case 'baseline':
      if (data.ok === false) {
        console.error(`✗ ${data.error}\n${data.hint}`);
        if (data.output) console.error(data.output);
        break;
      }
      console.log(`基线已记录：${data.count} 个类型错误指纹 → .dsm/profile.json`);
      for (const k of data.keys) console.log(`  · ${k}`);
      break;
    case 'init':
      console.log(`已写 ${data.path}`);
      if (data.scaffolded && data.scaffolded.mode) {
        console.log(`接入面形态：${data.scaffolded.mode === 'js' ? 'JS（.js/.jsx，本仓没有 TS）' : 'TS（.ts/.tsx）'}｜新落 ${data.scaffolded.written.length} 个文件`);
        for (const sk of (data.scaffolded.skipped || [])) console.log(`  ! 没落 ${sk}：先由人决定用哪一份`);
      }
      console.log(JSON.stringify(data.profile, null, 2));
      break;
    case 'wire': {
      const r = wire(); // spawnSync，同步
      return { ok: r.ok, wire: r };
    }
    case 'sync-atoms': {
      if (data.ok === false) { console.error(`✗ ${data.error}`); break; }
      console.log(`接入面：${data.home}（${data.mode === 'js' ? 'JS' : 'TS'} 形态）`);
      console.log(`  补齐 ${data.added.length} 个 / 一致 ${data.same.length} 个 / 有差异 ${data.drifted.length} 个${data.force ? '（--force 已覆盖）' : ''}`);
      for (const f of data.added) console.log(`  + ${f}`);
      for (const f of data.drifted) console.log(`  ≠ ${f}（本仓改过；确认后加 --force 覆盖，或把改动回灌模板）`);
      break;
    }
    case 'audit':
      if (data.adopted && data.adopted.length) console.log(`已采纳 ${data.adopted.length} 个文件的现状作为基线（--adopt${data.adoptReason ? ` --reason “${data.adoptReason}”` : ''}）`);
      console.log(`审 ${data.total} 个文件（${data.lane} 车道）：${data.ok ? '✓ 全部等于台账（HEAD + 计划 / 归一指纹）' : `✗ ${data.bad.length} 个偏离台账`}`);
      for (const b of data.bad) console.log(`  ✗ ${b.file} —— ${b.reason}`);
      break;
    case 'recipes':
      if (data.unavailable) {
        console.error(`✗ 配方报表跑不了：${data.unavailable}`);
        console.error(data.hint);
        break;
      }
      console.log(`配方 ${data.recipes} 个｜控件 ${data.controls}：已进配方 ${data.inRecipe}，裸模式 ${data.bare}，无 className ${data.noClass}，表达式 ${data.dynamic}`);
      console.log(`写法（distinct）：已映射 ${data.distinctMapped}｜纯布局 ${data.distinctLayoutOnly}｜未映射 ${data.distinctUnmapped}`);
      if (data.unmapped.length) {
        console.log('  —— 未映射里出现最多的（这些就是下一步要收敛的写法）');
        for (const u of data.unmapped) console.log(`    ${String(u.n).padStart(3)}× ${u.cls.slice(0, 110)}`);
      }
      break;
    case 'measure-init': {
      if (!data.ok) {
        console.log(`✗ 测量台没开成：${data.reason}`);
        if (data.tried) console.log(`  探过的入口样式：${data.tried.join(' / ')}`);
        console.log(`  ${data.hint}`);
        break;
      }
      console.log(`测量台已开：入口样式 ${data.css} → .dsm/measure（写入 ${data.written.length} 个文件：${data.written.join(', ')}）`);
      console.log(`profile 已回填 gates.cssBuild + css=${PROFILE_PATH.replace(ROOT + '/', '')}`);
      if (data.build) console.log(`  构建：${data.build.status === 0 ? '✓' : '✗'} ${data.build.out}`);
      break;
    }
    case 'visual': {
      if (data.stage === 'css') {
        console.log(`✗ CSS 构建失败：\n${data.output}`);
        break;
      }
      console.log(`配方测量（真 Chrome）：配方 ${data.recipes} 个，对照 ${data.pairs} 组 → 逐字段相同 ${data.exact}，已声明差异 ${data.declared}，未声明 ${data.mismatch}  ${data.ok ? '✓' : '✗'}`);
      for (const row of data.rows) {
        if (row.verdict === 'exact') continue;
        console.log(`\n  【${row.verdict}】${row.pair}`);
        for (const [theme, d] of Object.entries(row.diffs)) if (Object.keys(d).length) console.log(`     ${theme} ${JSON.stringify(d)}`);
      }
      for (const d of data.drift) console.log(`  ✗ 基线漂移：${d.recipe} ${d.theme || ''} ${JSON.stringify(d.diff || d.why)}`);
      if (data.baseline) console.log(`  基线已写入 ${data.baseline}`);
      break;
    }
    default:
      console.log('用法：dsm <scan|plan|migrate|verify|status|report> [--root .] [--json] [--dry] [--file <rel>]');
      process.exit(2);
  }
};

const COMMANDS = { scan, plan, migrate, verify, status, report, audit, baseline, init, 'measure-init': measureInit, 'sync-atoms': syncAtoms, recipes: recipesReport, visual, wire };
if (!COMMANDS[cmd]) {
  console.error('用法：dsm <scan|plan|migrate|verify|status|report> [--root .] [--json] [--dry] [--file <rel>]');
  process.exit(2);
}
const result = await COMMANDS[cmd]();
out(result);
// 闸门语义：verify 不绿就非零，好让 CI / MCP 客户端能判
if (cmd === 'verify' && !(result.lint.ok && result.tsc.ok)) process.exit(1);
// recipes 跑不起来（缺解析器）也退 3：别把「没测到」当「没有配方可收敛」
if (cmd === 'recipes' && result && result.unavailable) process.exit(3);
// baseline 跑不起来（没装 tsc 之类）不能静默写空基线
if (cmd === 'baseline' && result.ok === false) process.exit(3);
// audit 不是给人看的报告，是闸门：偏离台账就非零
if (cmd === 'audit' && !result.ok) process.exit(1);
// visual 是闸门：出现未声明的几何/配色差异就非零
if (cmd === 'visual' && !result.ok) process.exit(1);
// --strict：看见 UI 却一个动作都给不出 → 退 3（区别于「真没有活」的 0）
if (cmd === 'plan' && has('--strict') && ((result.gap && result.gap.silencesEverything) || result.silencesEverything)) process.exit(3);
if (cmd === 'report' && has('--out')) writeFileSync(String(flag('--out')), result.markdown);
