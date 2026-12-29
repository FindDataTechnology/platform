// Live public-endpoint probe for the unified solution catalog.
// Records actual HTTP reachability for one public entry per external solution.
// Usage: node scripts/probe-solution-endpoints.mjs
// Output: facet/web/public/solution-probes.json
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const domains = JSON.parse(readFileSync(resolve(ROOT, 'facet/web/public/domains.json'), 'utf8'));

function pickUrl(d) {
  const candidates = [];
  if (d.entry?.url?.startsWith('http')) candidates.push({ kind: d.entry.kind || 'entry', url: d.entry.url });
  for (const f of d.faces ?? []) {
    if (f?.url?.startsWith('http') && !f.url.includes('login?')) candidates.push({ kind: f.kind || 'face', url: f.url });
  }
  if (d.demo?.entry?.url?.startsWith('http') && !d.demo.entry.url.includes('login?')) {
    candidates.push({ kind: 'demo', url: d.demo.entry.url });
  }
  return candidates[0] ?? null;
}

const targets = domains.domains
  .filter((d) => d.visibility === 'public')
  .map((d) => ({ id: d.id, target: pickUrl(d) }))
  .filter((x) => x.target);

const results = await Promise.all(targets.map(async ({ id, target }) => {
  const started = Date.now();
  try {
    const res = await fetch(target.url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
      headers: { 'User-Agent': 'FindData-Solution-Probe/1.0' },
    });
    return {
      id,
      url: target.url,
      kind: target.kind,
      status: res.status,
      finalUrl: res.url,
      ok: res.ok,
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    return {
      id,
      url: target.url,
      kind: target.kind,
      status: 0,
      finalUrl: null,
      ok: false,
      elapsedMs: Date.now() - started,
      error: String(err?.name || err?.message || err),
    };
  }
}));

const snapshot = {
  checkedAt: new Date().toISOString(),
  scope: 'one public HTTP entry per external solution (GET, redirects followed, 12s timeout)',
  results,
};
writeFileSync(resolve(ROOT, 'facet/web/public/solution-probes.json'), `${JSON.stringify(snapshot, null, 2)}\n`);
for (const r of results) {
  console.log(`${r.ok ? 'OK' : '--'} ${r.id.padEnd(20)} ${String(r.status).padEnd(4)} ${r.elapsedMs}ms ${r.url}`);
}
console.log(`[solution-probes] checked ${results.length} public solutions at ${snapshot.checkedAt}`);
