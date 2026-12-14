// Domain `access` controlled vocabulary gate (openspec gate-domain-access-vocabulary 1.1).
// Any access value outside VALID_ACCESS is red and named by file + entry id.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VALID_ACCESS = new Set(['public', 'login', 'auth', 'tool', 'internal', 'none', 'web']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['web/public/domains.json', 'facet/web/public/domains.json'];

export function validateData(data, file) {
  const violations = [];
  const domains = Array.isArray(data?.domains) ? data.domains : null;
  if (!domains) return [{ file, entry: '(root)', problem: 'missing domains[] array' }];
  for (const [i, d] of domains.entries()) {
    const id = d?.id ?? `[${i}]`;
    if (!('access' in (d ?? {}))) {
      violations.push({ file, entry: id, problem: 'missing access' });
    } else if (!VALID_ACCESS.has(d.access)) {
      violations.push({ file, entry: id, problem: `access="${d.access}" not in vocabulary` });
    }
  }
  return violations;
}

export function parseAndValidate(text, file) {
  try {
    const data = JSON.parse(text);
    return {
      violations: validateData(data, file),
      error: null,
      count: Array.isArray(data?.domains) ? data.domains.length : 0,
    };
  } catch (e) {
    return { violations: [], error: `${file}: ${e.message}`, count: 0 };
  }
}

function selfTest() {
  const all = [...VALID_ACCESS].map((access, i) => ({ id: `d${i}`, access }));
  const legal = parseAndValidate(JSON.stringify({ domains: all }), 'legal');
  const illegal = parseAndValidate(
    JSON.stringify({ domains: [{ id: 'ecommerce', access: 'web' }, { id: 'bad', access: 'bogus' }] }),
    'illegal',
  );
  const parseFail = parseAndValidate('{not json', 'parse-fail');
  const checks = [
    ['legal seven values -> 0 violations', legal.violations.length === 0 && !legal.error],
    ['web is legal (no violation)', !illegal.violations.some((v) => v.entry === 'ecommerce')],
    ['bogus is red and named', illegal.violations.some((v) => v.entry === 'bad' && /bogus/.test(v.problem))],
    ['unparseable json -> error', !!parseFail.error],
  ];
  let ok = true;
  for (const [name, pass] of checks) {
    console.log(`${pass ? 'ok' : 'FAIL'} - ${name}`);
    ok &&= pass;
  }
  return ok;
}

function main() {
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1);
  }
  let bad = 0;
  let scanned = 0; // domain entries actually inspected — rc=0 with 0 is "can't judge"
  for (const rel of FILES) {
    const abs = join(ROOT, rel);
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch (e) {
      console.error(`ERROR ${rel}: ${e.message}`);
      bad = 2;
      continue;
    }
    const { violations, error, count } = parseAndValidate(text, rel);
    if (error) {
      console.error(`ERROR ${error}`);
      bad = 2;
      continue;
    }
    scanned += count;
    for (const v of violations) console.error(`RED ${v.file} ${v.entry}: ${v.problem}`);
    bad ||= violations.length ? 1 : 0;
  }
  console.log(`[scan] domain-access: ${scanned} domain entries across ${FILES.length} files`);
  if (scanned === 0 && !bad) {
    console.error("domain access vocabulary: 0 entries scanned — cannot judge (rc=2)");
    bad = 2;
  }
  if (!bad) console.log(`domain access vocabulary OK (${FILES.length} files)`);
  process.exit(bad);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
