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
      data,
    };
  } catch (e) {
    return { violations: [], error: `${file}: ${e.message}`, count: 0, data: null };
  }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

// The FACET SPA copy and the official-site copy must stay semantically identical.
// 2026-12-16 serious-social rewrite landed only in web/public/domains.json and
// left the FACET page showing the old sentiment-scoring copy for 10 days.
export function findParityDrift(dataA, fileA, dataB, fileB) {
  if (canonical(dataA) === canonical(dataB)) return [];
  const byId = (data) => new Map((Array.isArray(data?.domains) ? data.domains : []).map((d) => [d?.id ?? '?', d]));
  const a = byId(dataA);
  const b = byId(dataB);
  const ids = [...new Set([...a.keys(), ...b.keys()])];
  const drifted = ids.filter((id) => canonical(a.get(id)) !== canonical(b.get(id)));
  if (drifted.length) {
    return drifted.map((id) => ({ file: fileA, entry: id, problem: `copies diverge from ${fileB}` }));
  }
  return [{ file: fileA, entry: '(root)', problem: `copies diverge from ${fileB}` }];
}

function selfTest() {
  const all = [...VALID_ACCESS].map((access, i) => ({ id: `d${i}`, access }));
  const legal = parseAndValidate(JSON.stringify({ domains: all }), 'legal');
  const illegal = parseAndValidate(
    JSON.stringify({ domains: [{ id: 'ecommerce', access: 'web' }, { id: 'bad', access: 'bogus' }] }),
    'illegal',
  );
  const parseFail = parseAndValidate('{not json', 'parse-fail');
  const paritySame = findParityDrift(
    { domains: [{ id: 'serious-social', tagline: 'new' }], capabilities: [] },
    'facet',
    { capabilities: [], domains: [{ tagline: 'new', id: 'serious-social' }] },
    'web',
  );
  const parityDrift = findParityDrift(
    { domains: [{ id: 'serious-social', tagline: 'new' }] },
    'facet',
    { domains: [{ id: 'serious-social', tagline: 'old' }] },
    'web',
  );
  const checks = [
    ['legal seven values -> 0 violations', legal.violations.length === 0 && !legal.error],
    ['web is legal (no violation)', !illegal.violations.some((v) => v.entry === 'ecommerce')],
    ['bogus is red and named', illegal.violations.some((v) => v.entry === 'bad' && /bogus/.test(v.problem))],
    ['unparseable json -> error', !!parseFail.error],
    ['identical copies -> 0 parity drift', paritySame.length === 0],
    ['diverged copies -> named entry', parityDrift.some((v) => v.entry === 'serious-social')],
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
  const loaded = [];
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
    const { violations, error, count, data } = parseAndValidate(text, rel);
    if (error) {
      console.error(`ERROR ${error}`);
      bad = 2;
      continue;
    }
    loaded.push({ rel, data });
    scanned += count;
    for (const v of violations) console.error(`RED ${v.file} ${v.entry}: ${v.problem}`);
    bad ||= violations.length ? 1 : 0;
  }
  if (loaded.length === FILES.length) {
    const drift = findParityDrift(loaded[0].data, loaded[0].rel, loaded[1].data, loaded[1].rel);
    for (const v of drift) console.error(`RED ${v.file} ${v.entry}: ${v.problem}`);
    bad ||= drift.length ? 1 : 0;
  }
  console.log(`[scan] domain-access: ${scanned} domain entries across ${FILES.length} files`);
  if (scanned === 0 && !bad) {
    console.error("domain access vocabulary: 0 entries scanned — cannot judge (rc=2)");
    bad = 2;
  }
  if (!bad) console.log(`domain access vocabulary + copy parity OK (${FILES.length} files)`);
  process.exit(bad);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
