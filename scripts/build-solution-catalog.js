// Generate the single source-of-truth solution catalog (solution-catalog/1)
// from the canonical domains.json + solution-families.json.
//
// Usage: node scripts/build-solution-catalog.js
// Output: facet/web/public/solution-catalog.json
//
// This file is intentionally deterministic and grounded ONLY in already
// published domain data (dossiers, faces, evidence, families). It never invents
// numbers or claims; evidence summaries copy the existing domain dossiers.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOMAINS_PATH = resolve(ROOT, 'facet/web/public/domains.json');
const FAMILIES_PATH = resolve(ROOT, 'facet/web/public/solution-families.json');
const OUT_PATH = resolve(ROOT, 'facet/web/public/solution-catalog.json');
const PROBES_PATH = resolve(ROOT, 'facet/web/public/solution-probes.json');

// Curated public code repositories tied to each solution. Names are verified
// against the public FindDataTechnology GitHub repository list; omitted repos
// are deliberately not claimed as deliverable code for that solution.
const SOLUTION_REPOS = {
  'serious-text': ['fd-lex', 'fd-shilun', 'fd-legal-search-mcp', 'fd-law-data'],
  'law-workbench': ['zhiyantai-internal', 'fd-legal-search-mcp', 'fd-text-core'],
  'data-ontology': ['fd-ontology-kernel', 'fd-text-core', 'fd-legal-kg'],
  'serious-social': ['fd-bot', 'fd-conversation-kit', 'fd-bot-web'],
  'bench': ['zhiyantai-internal', 'fd-bench-web', 'fd-zhengxin-reference'],
  'investment-research': ['fd-daas-mcp', 'fd-cn-report', 'fd-open-data-mcp', 'fd-open-data-protocol'],
  'securities-trading': ['fd-paper-trading', 'fd-quant', 'fd-cn-report'],
  'gov-politics': ['fd-zhengxin', 'fd-zhengxin-reference', 'fd-info', 'fd-cn-gov'],
  'marketing': ['fd-caas', 'fd-proxy-service', 'fd-source-probe', 'fd-industry-data'],
  'education': ['fd-qicai-web', 'fd-knowledge'],
  'facet': ['facet', 'facet-tide', 'facet-ops-mcp', 'facet-marketplace'],
  'commitment-market': ['fd-commitment-registry', 'fd-recruitment-bridge', 'fd-recruitment-mcp'],
  'video-creation': ['fd-juchuang', 'fd-caas'],
  'wanxing': ['fd-wanxing', 'sub2api', 'wanxing-ops-mcp', 'fd-vertical-packs'],
  'yizuo-platform': ['platform', 'fd-bot', 'fd-agent-run', 'fd-file-service', 'fd-knowledge', 'fd-workspace-mcp'],
  'erp': ['fd-erp', 'fd-erp-ledger-mcp', 'fd-erp-vertical-templates', 'fd-erp-vertical-api'],
  'ecommerce': ['fd-erp', 'fd-erp-ledger-mcp', 'fd-erp-vertical-api', 'fd-shop-directory'],
};

const domainsPayload = JSON.parse(readFileSync(DOMAINS_PATH, 'utf8'));
const familiesPayload = JSON.parse(readFileSync(FAMILIES_PATH, 'utf8'));
let probesPayload = null;
try { probesPayload = JSON.parse(readFileSync(PROBES_PATH, 'utf8')); } catch { probesPayload = null; }
const generatedAt = domainsPayload.generatedAt ?? new Date().toISOString();

const familyByDomain = new Map();
for (const group of familiesPayload.groups ?? []) {
  for (const id of group.domainIds ?? []) familyByDomain.set(id, group.id);
}

function loc(zh, en) {
  const out = { zh: String(zh ?? '').trim() };
  if (en && String(en).trim()) out.en = String(en).trim();
  return out;
}

function locPair(pair, fallbackZh, fallbackEn) {
  if (pair && typeof pair === 'object' && !Array.isArray(pair)) return loc(pair.zh ?? fallbackZh, pair.en ?? fallbackEn);
  return loc(fallbackZh, fallbackEn);
}

const ACCESS_NOTE = {
  public: loc('公开可访问', 'Publicly accessible'),
  web: loc('网页可直接访问', 'Available on the web'),
  login: loc('需要登录使用', 'Sign-in required'),
  auth: loc('需要登录使用', 'Sign-in required'),
  tool: loc('通过 MCP 工具面调用', 'Available via MCP tool surface'),
  none: loc('当前仅目录展示', 'Catalog listing only'),
};

function statusOf(d) {
  if (d.visibility !== 'public') return 'internal';
  const kind = d.status?.kind;
  if (kind === 'internal') return 'internal';
  return 'available';
}

function entryKindOf(kind) {
  switch (kind) {
    case 'gateway_mcp':
      return 'api';
    case 'facet_pack':
    case 'workspace':
      return 'facet';
    case 'product':
    case 'web':
      return 'official';
    case 'internal':
      return 'internal';
    default:
      return 'demo';
  }
}

function collectEntries(d, status) {
  const entries = [];
  const seen = new Set();
  const push = (entry) => {
    if (!entry.url || seen.has(entry.url)) return;
    seen.add(entry.url);
    entries.push(entry);
  };

  if (d.entry?.url) {
    push({
      kind: entryKindOf(d.entry.kind),
      url: d.entry.url,
      label: loc(d.entry.name ?? d.label, d.entry.name_en ?? d.label_en),
    });
  }
  for (const face of d.faces ?? []) {
    if (!face?.url) continue;
    push({
      kind: entryKindOf(face.kind),
      url: face.url,
      label: face.kind === 'gateway_mcp' ? loc('MCP 工具面', 'MCP tool surface') : undefined,
    });
  }
  if (d.demo?.entry?.url) {
    push({
      kind: 'demo',
      url: d.demo.entry.url,
      label: loc(d.demo.entry.label ?? '演示入口', d.demo.entry.label_en ?? 'Demo entry'),
    });
  }
  if (status !== 'internal') {
    push({
      kind: 'official',
      url: `https://www.finddatatech.cloud/domains/${d.id}`,
      label: loc('官网方案页', 'Official solution page'),
    });
    push({
      kind: 'facet',
      url: `https://facet.finddatatech.cloud/#/domains/${d.id}`,
      label: loc('在千面打开', 'Open in FACET'),
    });
  }
  if (!entries.length) {
    entries.push({ kind: 'internal', url: `internal://${d.id}`, label: loc('内部方案', 'Internal solution') });
  }
  return entries;
}

function collectEvidence(d) {
  const evidence = [];
  const ev = d.evidence;
  if (ev) {
    const when = ev.checked_at || generatedAt;
    const parts = [
      `public_ok=${ev.public_ok}`,
      ev.click_ok === null || ev.click_ok === undefined ? null : `click_ok=${ev.click_ok}`,
      ev.fresh === undefined ? null : `fresh=${ev.fresh}`,
    ].filter(Boolean);
    if (ev.present) {
      evidence.push({
        kind: 'probe',
        summary: loc(`官网就绪探针：${parts.join('，')}（${String(when).slice(0, 10)}）`, `Official readiness probe: ${parts.join(', ')} (${String(when).slice(0, 10)})`),
        asOf: when,
        source: 'domains.json evidence',
        scope: 'public readiness probe',
      });
    }
  }
  const probe = probesPayload?.results?.find((r) => r.id === d.id);
  if (probe) {
    const note = probe.status >= 200 && probe.status < 400
      ? `HTTP ${probe.status}`
      : probe.status === 401 || probe.status === 403
        ? `HTTP ${probe.status}（鉴权门正常，需登录或鉴权）`
        : `HTTP ${probe.status}${probe.error ? `（${probe.error}）` : ''}`;
    evidence.unshift({
      kind: 'probe',
      summary: loc(
        `公网入口实测：${probe.url} → ${note}，耗时 ${probe.elapsedMs}ms（${String(probesPayload.checkedAt).slice(0, 10)}）`,
        `Public endpoint probe: ${probe.url} → ${note}, ${probe.elapsedMs}ms (${String(probesPayload.checkedAt).slice(0, 10)})`,
      ),
      asOf: probesPayload.checkedAt,
      source: 'scripts/probe-solution-endpoints.mjs',
      url: probe.url,
      scope: 'live public endpoint reachability',
    });
  }
  for (const solve of (d.solves ?? []).slice(0, 3)) {
    if (!solve?.evidence_zh && !solve?.evidence_en) continue;
    const problemZh = solve.problem_zh ?? '';
    const problemEn = solve.problem_en ?? '';
    const evZh = solve.evidence_zh ?? '';
    const evEn = solve.evidence_en ?? '';
    evidence.push({
      kind: 'source',
      summary: loc([problemZh, evZh].filter(Boolean).join(' — '), [problemEn, evEn].filter(Boolean).join(' — ')),
      asOf: d.status?.last_verified || ev?.checked_at || generatedAt,
      source: 'domains.json solves',
      scope: 'domain dossier evidence entry',
    });
  }
  return evidence;
}

function buildSolution(d) {
  const dz = d.dossier ?? {};
  const status = statusOf(d);
  const family = familyByDomain.get(d.id) ?? familiesPayload.groups?.at(-1)?.id ?? 'other';
  const summary = loc(
    dz.distinct || dz.distinct_en || d.distinct?.zh || d.intro,
    dz.distinct_en || d.distinct?.en || d.intro_en,
  );
  const keyMechanisms = (dz.how_it_works ?? []).map((step) => locPair(step));
  const audienceFit = (dz.audience?.fit ?? [])
    .map((a) => locPair(a))
    .filter((a) => a.zh);
  if (!audienceFit.length) audienceFit.push(loc('需要该领域能力的个人与组织', 'Individuals and organizations needing this domain capability'));
  const boundaries = (dz.boundaries ?? []).map((b) => locPair(b)).filter((b) => b.zh);
  if (!boundaries.length) boundaries.push(loc('能力边界以实际返回与凭据为准', 'The actual return and credentials define the boundary'));

  const packs = (d.backing?.packBindings ?? [])
    .map((b) => b.packId)
    .filter(Boolean);
  const abilities = (d.abilities ?? []).map((a) => a.id).filter(Boolean);
  const related = {};
  if (packs.length) related.packs = packs;
  if (abilities.length) related.abilities = abilities;
  const repos = SOLUTION_REPOS[d.id] ?? [];
  if (repos.length) related.repos = repos;
  const siblings = (domainsPayload.domains ?? [])
    .filter((x) => x.id !== d.id && familyByDomain.get(x.id) === family)
    .map((x) => x.id);
  if (siblings.length) related.solutions = siblings;

  return {
    id: d.id,
    slug: d.id,
    names: loc(d.label ?? d.id, d.label_en),
    family,
    oneLiner: loc(d.tagline ?? dz.problem ?? d.intro, d.tagline_en ?? dz.problem_en ?? d.intro_en),
    problem: loc(dz.problem ?? d.intro, dz.problem_en ?? d.intro_en),
    audience: audienceFit,
    ourApproach: keyMechanisms.length ? { summary, keyMechanisms } : summary,
    status,
    statusNote: ACCESS_NOTE[d.access] ?? ACCESS_NOTE.none,
    boundaries,
    entries: collectEntries(d, status),
    evidence: collectEvidence(d),
    related: Object.keys(related).length ? related : undefined,
    updatedAt: generatedAt,
    owner: 'finddata',
  };
}

// Keep the object shape stable: drop undefined related cleanly.
function normalize(solution) {
  if (solution.related === undefined) delete solution.related;
  return solution;
}

const catalog = {
  schema: 'solution-catalog/1',
  generatedAt,
  families: (familiesPayload.groups ?? []).map((g) => ({ id: g.id, name: locPair(g.name) })),
  solutions: domainsPayload.domains.map((d) => normalize(buildSolution(d))),
};

writeFileSync(OUT_PATH, `${JSON.stringify(catalog, null, 2)}\n`);
console.log(`[solution-catalog] wrote ${catalog.solutions.length} solutions to ${OUT_PATH}`);