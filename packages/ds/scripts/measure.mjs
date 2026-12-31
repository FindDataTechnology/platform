#!/usr/bin/env node
/**
 * ds measure —— 把「AI-native 到底有没有用」变成三个数，而不是形容词。
 *
 * 判据（缺一个都不能下结论）：
 *   1. 轮次到正确 rounds-to-correct：从 agent 的第一版代码到 lint 全绿，要几轮。
 *   2. 先验残留 priorHits：它凭记忆写了多少个「不是契约的词」（DS007/DS014 + 未登记组件 DS013）。
 *   3. 每元素决策数 decisionsPerElement：平均每个 JSX 元素要做几次选择（组件/变体/尺寸）。
 *
 * 用法：
 *   node scripts/measure.mjs <file...> [--json] [--round <n>]
 * --round 标记这是第几轮（第 0 轮 = agent 未看契约的初稿），多次运行会追加到 docs/measure-log.jsonl
 */
import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const roundArg = args.includes('--round') ? Number(args[args.indexOf('--round') + 1]) : null;
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--round');
if (!files.length) {
  console.error('用法：node scripts/measure.mjs <file...> [--json] [--round n]');
  process.exit(2);
}

const LINT = join(ROOT, 'scripts/lint-ast.mjs');
const run = (file) => {
  try {
    const out = execFileSync(process.execPath, [LINT, file, '--json'], { stdio: 'pipe' }).toString();
    return { ok: true, out };
  } catch (e) {
    // lint 发现 error 时退出码非 0，这是正常路径：JSON 仍在 stdout
    return { ok: false, out: e.stdout?.toString() ?? '' };
  }
};

const results = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const { out } = run(file);
  // 拿不到可解析的 JSON 就停机：把「没测到」当成「0 个问题」是最坏的一种绿色。
  if (!out.trim()) {
    console.error(`✗ ${file}：lint 没有返回 JSON（检查 scripts/lint-ast.mjs 是否存在、参数是否支持 --json）`);
    process.exit(1);
  }
  let findings;
  try {
    findings = JSON.parse(out).findings || [];
  } catch (e) {
    console.error(`✗ ${file}：lint 输出不是 JSON —— ${String(e.message).slice(0, 80)}`);
    process.exit(1);
  }
  const errors = findings.filter((f) => f.severity === 'error');

  // JSX 元素统计：只数组件（大写开头）+ 原生标签，用于「每元素决策数」的分母
  const elements = [...text.matchAll(/<([A-Za-z][A-Za-z0-9]*)\b/g)].map((m) => m[1]);
  const compElements = elements.filter((t) => /^[A-Z]/.test(t));

  const byCode = {};
  for (const f of errors) byCode[f.code] = (byCode[f.code] || 0) + 1;

  // 先验残留 = 它用了底座的词，而不是契约的词
  const priorHits = (byCode.DS014 || 0) + (byCode.DS007 || 0) + (byCode.DS013 || 0);
  // 每元素决策数 = 每个组件元素上作者写下的 prop 数（用哪个 + 每加一个 prop 都是一次决策）。
  // 这是「作者负担」，不是「正确性」；正确性看 error 与先验残留。
  let attrTotal = 0;
  for (const m of text.matchAll(/<([A-Z][A-Za-z0-9]*)\b([^>]*)>/g)) {
    attrTotal += [...(m[2] || '').matchAll(/\s([a-zA-Z][a-zA-Z0-9-]*)=/g)].length;
  }
  const decisionsPerElement = compElements.length ? Number((attrTotal / compElements.length).toFixed(2)) : 0;

  results.push({
    file: relative(ROOT, file),
    round: roundArg,
    elements: elements.length,
    componentElements: compElements.length,
    errors: errors.length,
    warnings: findings.length - errors.length,
    byCode,
    priorHits,
    priorHitRate: compElements.length ? Number((priorHits / compElements.length).toFixed(2)) : 0,
    decisionsPerElement,
    clean: errors.length === 0,
  });
}

const summary = {
  files: results.length,
  clean: results.filter((r) => r.clean).length,
  errors: results.reduce((a, r) => a + r.errors, 0),
  priorHits: results.reduce((a, r) => a + r.priorHits, 0),
};

// 记进日志，供多轮对比（第 0 轮 vs 看了契约之后）
if (roundArg !== null) {
  const dir = join(ROOT, 'docs');
  if (!existsSync(dir)) mkdirSync(dir);
  const log = join(dir, 'measure-log.jsonl');
  for (const r of results) appendFileSync(log, JSON.stringify({ ts: new Date().toISOString(), ...r }) + '\n');
}

if (jsonOut) {
  console.log(JSON.stringify({ summary, results }, null, 2));
} else {
  for (const r of results) {
    console.log(`\n${r.file}${r.round !== null ? `  (第 ${r.round} 轮)` : ''}`);
    console.log(`  组件元素 ${r.componentElements} / 全部元素 ${r.elements}`);
    console.log(`  error ${r.errors}  warn ${r.warnings}  → ${r.clean ? '✅ 通过' : '❌ 未通过'}`);
    console.log(`  先验残留 ${r.priorHits}（DS007/DS013/DS014），残留率 ${(r.priorHitRate * 100).toFixed(0)}%`);
    console.log(`  每元素决策数 ${r.decisionsPerElement}`);
    const codes = Object.entries(r.byCode).sort((a, b) => b[1] - a[1]);
    if (codes.length) console.log(`  命中：${codes.map(([c, n]) => `${c}×${n}`).join('  ')}`);
  }
  console.log(`\n合计：${summary.files} 个文件，${summary.clean} 个全绿，${summary.errors} 个 error，先验残留 ${summary.priorHits}`);
}
process.exit(summary.errors ? 1 : 0);
