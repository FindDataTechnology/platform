// ── Unified supply catalog (add-supply-catalog-unification, W1) ─────────────
//
// The facet catalog API family is the single catalog read path for the five
// material species (openspec: supply-catalog). Packs ride the market listing
// (marketplace-json), skills/MCP ride the registry bridge (mcp-catalog) —
// both unchanged. THIS module adds the two species that had no source of
// truth before:
//
//   · facade  — the serving plane's own public face: the 万星 catalog
//     GET {WANXING_FACADE_URL}/api/wanxing/v1/agents admits exactly the
//     publicly shared agents (private agents are absent there by that
//     service's own rule — this surface never restates admission). Entries
//     join facet's own deployment bookkeeping (registry.allDeployments()) by
//     the public route slug for provenance; live status is not reported by
//     the public face, so it renders an explicit "unknown", never invented.
//   · data-anchor — the DAAS catalog export
//     GET {DAAS_CATALOG_URL} (catalog_export.py, v1 scope: entities +
//     indicators + sources). Provenance names the DAAS catalog and as-of.
//
// Annotation posture (spec: "Annotation shape spans all species"): neither
// source carries the supply-annotation layer yet, so every entry synthesizes
// the production shape with its zh source text in all five locale slots and
// honest provenance — never machine-translated, never omitted. When an
// annotation pass lands upstream, entries carry `annotation` natively and the
// synthesis step defers to it.
//
// Both sources ride the registry-bridge conventions: module state + TTL
// refresh (MARKET_REGISTRY_TTL_SECS semantics, default 300), last-good on
// failure with a warning, absent config degrades to an honest empty face
// (source_absent: true) — never a boot failure, never a fabricated row.

import { resolveLocale } from "../lib/pack-locale.js";
// Curation evidence (add-curation-evidence-gate 2.2): the outward projection is
// owned by lib/curation-evidence.js — this file never picks evidence fields by
// hand, so a new internal field cannot leak here by being added upstream.
import { evidenceSummary } from "../lib/curation-evidence.js";

const FIVE_LOCALES = ["zh", "en", "ja", "es", "fr"];

// The species enumeration (supply-catalog spec): a new species extends this
// with a version bump, never by overloading an existing value.
// v2 (unify-material-market): dsh plugins join the catalogue as their own
// species — a plugin is a material a deployment may supply, distinct from the
// pack that happens to carry one. The operator's curated plugin catalogue and
// the 申请供应 request flow both key off this value.
// v4 (platform-blueprint-catalog): the platform's own blueprint joins as three
// more species — `component` (facet-components' capability index), `domain`
// (the business-solution catalog) and `capability` (the platform capability
// axes). They answer "what does this platform already give me to build with",
// which the material species above do not.
export const SUPPLY_SPECIES = ["pack", "skill", "mcp", "facade", "data-anchor", "bench-asset", "plugin", "component", "domain", "capability"];
export const SUPPLY_SPECIES_VERSION = 4;

// Species the cross-species search fans out to. `plugin` has no catalog
// endpoint yet (see catalog-model's SPECIES_SPECS), so it is not listed —
// claiming a species we cannot search would be the "unavailable" lie inverted.
// The three blueprint species are listed so the fan-out reaches them; a species
// whose searcher is not wired degrades to the honest `unavailable:
// "not_searchable"` group (see searchAcrossSpecies) instead of vanishing.
export const SEARCH_SPECIES = ["pack", "skill", "mcp", "facade", "data-anchor", "component", "domain", "capability"];

// 详情短 TTL 缓存（60s）：降低上游 pressure，不跨登录态复用正文（键=域|kind，
// 只缓存已鉴权取回的形状；匿名请求根本到不了这里）。
const _benchDetailCache = new Map();
function _benchDetailCacheSet(key, value) {
  if (_benchDetailCache.size > 200) _benchDetailCache.clear();
  _benchDetailCache.set(key, value);
}

// 本体分布清单缓存（逐域，TTL 300s，最多 4 域）。legal 清单约 3.6MB，缓存在进程内
// 供实例分页/搜索；绝不整包下发浏览器。
const _benchManifestCache = new Map();
const _BENCH_MANIFEST_TTL_MS = 300_000;
function _benchManifestGet(domain) {
  const hit = _benchManifestCache.get(domain);
  if (hit && Date.now() - hit.at < _BENCH_MANIFEST_TTL_MS) return hit.payload;
  return null;
}
function _benchManifestSet(domain, payload) {
  if (_benchManifestCache.size >= 4 && !_benchManifestCache.has(domain)) {
    // 淘汰最旧的一域，限制内存上界。
    let oldestKey = null;
    let oldestAt = Infinity;
    for (const [k, v] of _benchManifestCache) {
      if (v.at < oldestAt) {
        oldestAt = v.at;
        oldestKey = k;
      }
    }
    if (oldestKey) _benchManifestCache.delete(oldestKey);
  }
  _benchManifestCache.set(domain, { at: Date.now(), payload });
}

// The public route slug of a deployed agent — pinned by
// the vendored `facet/contract/agent-identity.fixture.json` (owner:
// fd-wanxing/contracts/, all 12 cases; see scripts/test-agent-runner-identity.mjs)
// so facet can join its deployment
// bookkeeping to the public catalog. It is the route identity contract between
// the two services, not an admission predicate.
export function slugFor(agentPath) {
  return String(agentPath || "").replace(/^\/+/, "").replace(/[^A-Za-z0-9._-]+/g, "-").toLowerCase();
}

// ── Facade projection: shape-checked, counted, never coerced ─────────────────
//
// supply-catalog spec (retire-wanxing-twin-face 3.2/3.3): the serving plane's
// public face is a BORROWED upstream consumed as a published contract. Its
// entries are shape-checked, not trusted:
//   · a missing/blank `slug` has no identity to join on → the row is dropped
//     and counted, never projected under a fabricated id;
//   · a `status` of an unexpected type (a boolean, a number) is a contract
//     violation → dropped, because coercing it would hide the divergence;
//   · `status` values that ARE reported pass through byte-for-byte. This module
//     never invents `serving`; absence renders `unknown`.
//   · `name`/`description` fall back to the slug / empty string and are counted
//     as coerced — visible degradation, not a silent one.
//
// Pure on purpose: the counts are the observable half of the check, and they
// must be assertable without standing up a route.
export const FACADE_STATUS_UNKNOWN = "unknown";
/** Deployment state for an agent nothing is serving. */
export const UNDEPLOYED = "undeployed";

/** 策展轨查找（`market-annotations.json` 的 `facades` 键，按 slug 索引且大小写
 *  不敏感 —— 两个来源给的 slug 大小写不同）。没有轨或没配时不产出，调用方
 *  退回 zh 兜底。 */
function lookupAnnotation(annotationFn, slug) {
  if (typeof annotationFn !== "function" || !slug) return undefined;
  return annotationFn(String(slug)) ?? undefined;
}

export function projectFacadeEntries(
  agents,
  { bySlug = new Map(), asOf = null, attach = null, registrations = [], annotationFn = null } = {},
) {
  const out = { facades: [], dropped: 0, coerced: 0 };
  if (!Array.isArray(agents)) return out;

  for (const a of agents) {
    if (!a || typeof a !== "object") { out.dropped += 1; continue; }
    const slug = typeof a.slug === "string" ? a.slug.trim() : "";
    if (!slug) { out.dropped += 1; continue; }
    // null/undefined = not reported (the honest-unknown case); any other
    // non-string = the contract was violated, so drop rather than coerce.
    const reported = a.status !== undefined && a.status !== null;
    if (reported && typeof a.status !== "string") { out.dropped += 1; continue; }

    if (typeof a.name !== "string" || a.name.trim() === "") out.coerced += 1;
    if (typeof a.description !== "string") out.coerced += 1;

    // slug 的大小写不承载语义（见下方去重注释），账本键按 lowercase 归一，
    // 两个来源给的同一支 agent 才能 join 到同一条部署记录。
    const joined = bySlug.get(slug.toLowerCase()) ?? bySlug.get(slug) ?? null; // deployment provenance join; null = no bookkeeping
    // unify-supply-spine-lineage D5: an agent that exists only as a registry
    // AgentCard (registered, never deployed) is still a material a consumer
    // must be able to find — so it appears here rather than being dropped for
    // having no serving record. Two fields say the difference, and neither
    // invents a status: `runnable` names HOW it is consumed, `deployment.state`
    // says whether anything is actually serving it.
    // State precedence: our own deployment bookkeeping > what the serving
    // plane reported > "undeployed". The serving plane DOES report a status for
    // an agent on its public face (idle/serving), and it is the authority on
    // whether anything is running — reading only the bookkeeping join made a
    // deployed agent render as undeployed whenever bookkeeping had no row.
    const state =
      joined?.state ??
      (a.deploymentState ?? null) ??
      (reported && a.status ? a.status : UNDEPLOYED);
    const deployment =
      joined ?? {
        state,
        provenance: "registry-agentcard",
        // no live status is reported by the registry face — the unknown is
        // explicit, never defaulted to "serving"
        asOf,
      };
    const row = {
      id: slug,
      name: typeof a.name === "string" && a.name.trim() !== "" ? a.name : slug,
      description: typeof a.description === "string" ? a.description : "",
      version: a.version ?? null,
      tags: Array.isArray(a.tags) ? a.tags : [],
      status: reported ? a.status : FACADE_STATUS_UNKNOWN,
      // 报告了就原样透传，缺失则不写——消费方靠它区分刚确认的 idle 与冻结的 unknown。
      ...(a.status_as_of !== undefined && a.status_as_of !== null ? { status_as_of: a.status_as_of } : {}),
      chatable: a.chatable === true,
      // `installable` = obtained as a pack and run locally; `reachable` = a
      // service called at an endpoint. A facade is always the latter.
      runnable: a.runnable === "installable" ? "installable" : "reachable",
      deployment: joined ? { ...joined, state } : deployment,
    };
    // 策展轨优先（facade 的注释此前完全没有轨道，zhFallbackAnnotation 把中文
    // 灌进五个语言槽 —— 英文界面下 56 支 agent 全显示中文）。查找键是
    // `facade:<slug>`：与 MCP entry 共用一个文件但不同命名空间，避免撞名。
    row.annotation =
      a.annotation ??
      lookupAnnotation(annotationFn, row.id) ??
      zhFallbackAnnotation({
        name: row.name,
        summary: row.description,
        whenToUse: Array.isArray(a.skills) && a.skills.length ? `skills: ${a.skills.map((sk) => sk?.id ?? sk).filter(Boolean).join(", ")}` : null,
        source: "wanxing-facade",
        updatedAt: asOf,
      });
    // 证据摘要由调用方注入（`species: "facade"` 的挂载点）。
    // 为什么要一个钩子而不是在这里直接调 attachEvidenceSummary：
    // projectFacadeEntries 是**纯函数**（有断言守着"不修改入参"），而证据摘要
    // 需要 route 侧的 `today`/物种口径；把副作用留在 route，函数仍可在测试里
    // 单独断言 dropped/coerced。2026-11-13 并 C3 时发现：C3 侧的分支点早于
    // attachEvidenceSummary 落地，若整段取 theirs 会把该能力连同两个调用点一起删掉。
    if (typeof attach === "function") attach(row, a, { species: "facade", today: asOf });
    out.facades.push(row);
  }

  // unify-supply-spine-lineage 5.2: registry AgentCards are a SECOND source for
  // the same species. Deployed facades (the serving plane's face) win; a card
  // adds an entry only when nothing is serving that slug. One agent, one row —
  // a duplicate here would make the catalog's facade count disagree with every
  // reconciliation gate that compares it to the serving plane.
  // 去重按**大小写归一**比较（2026-11-24 实测修）：两个来源给同一支 agent 的 slug
  // 大小写不同（-serving 面 `packs-ut_bjmuw5kxad83kimpmlg-reception`，registry
  // AgentCard `packs-Ut_bJMuW5KxAD83KImPmlg-reception`），精确比较漏掉它们 ——
  // 于是同一支 agent 被列两遍：一条说 serving、一条说 undeployed，目录 facade
  // 计数 56 而真实只有 32。这正是上面注释里点名的「重复会让目录计数与每个对账闸
  // 不一致」，只是它栽在一个更浅的地方。slug 的大小写不承载语义（它们是
  // pack id 的派生），所以归一是安全的。
  const seen = new Set(out.facades.map((r) => r.id.toLowerCase()));
  for (const card of Array.isArray(registrations) ? registrations : []) {
    if (!card || typeof card !== "object") continue;
    const slug = typeof card.slug === "string" ? card.slug.trim() : "";
    if (!slug || seen.has(slug.toLowerCase())) continue;
    seen.add(slug.toLowerCase());
    // 兜底路径同样 join 部署账本：只有「账本也无记录」才是真的从未部署。
    // registry 面不报活状态，账本命中时如实写 unknown（或账本态），绝不把
    // 「账本有行」说成 undeployed。无账本行时：deploymentState==="undeployed"
    // 才写 undeployed（同第一循环同律），否则 unknown —— 绝不臆造 undeployed。
    const joined = bySlug.get(slug.toLowerCase()) ?? bySlug.get(slug) ?? null;
    const state =
      joined?.state ??
      (card.deploymentState === UNDEPLOYED ? UNDEPLOYED : FACADE_STATUS_UNKNOWN);
    const deployment = joined
      ? { ...joined, state, provenance: "deployment-ledger+registry-agentcard", asOf }
      : { state, provenance: "registry-agentcard", asOf };
    const row = {
      id: slug,
      name: typeof card.name === "string" && card.name.trim() !== "" ? card.name : slug,
      description: typeof card.description === "string" ? card.description : "",
      version: null,
      tags: Array.isArray(card.tags) ? card.tags : [],
      status: FACADE_STATUS_UNKNOWN,
      chatable: false,
      runnable: "reachable",
      deployment,
    };
    row.annotation =
      card.annotation ??
      lookupAnnotation(annotationFn, row.id) ??
      zhFallbackAnnotation({
        name: row.name,
        summary: row.description,
        whenToUse: null,
        source: "registry-agentcard",
        updatedAt: asOf,
      });
    if (typeof attach === "function") attach(row, card, { species: "facade", today: asOf });
    out.facades.push(row);
  }
  return out;
}

/**
 * 数据锚目录的投影：与 `projectFacadeEntries` 同形，理由也相同。
 *
 * 这里原本是 route 里一段内联的 `.filter(...).map(...)`——形状漂移时它只会
 * **悄悄变短**：缺 `id` 的条目被丢掉、计数为零、日志里什么都没有。同族缺陷在
 * facade 那条已经修过一次（dropped/coerced 随响应回给调用方），data-anchor 是
 * 同一个形状的第二处，所以一并抽成纯函数。
 *
 * 刻意**不改行形状**：`name`/`kind` 仍是原样透传（不是字符串就照样透传，
 * 只把它记进 `coerced`）。换掉取值会改变对外字节，而这个面还没有契约登记，
 * 没有东西能告诉你谁依赖了旧形状。
 */
export function projectAnchorEntries(anchors, { asOf = null, attach = null } = {}) {
  const out = { anchors: [], dropped: 0, coerced: 0 };
  if (!Array.isArray(anchors)) return out;

  for (const a of anchors) {
    if (!a || typeof a !== "object") { out.dropped += 1; continue; }
    const id = typeof a.id === "string" ? a.id.trim() : "";
    if (!id) { out.dropped += 1; continue; }

    if (typeof a.name !== "string" || a.name.trim() === "") out.coerced += 1;
    if (typeof a.kind !== "string") out.coerced += 1;
    if (typeof a.summary !== "string") out.coerced += 1;

    const row = {
      id,
      name: a.name,
      kind: a.kind,
      summary: a.summary || "",
      source: a.source ?? null,
    };
    // 与内联版同序：证据摘要在前、annotation 在后，字段顺序不变。
    if (typeof attach === "function") attach(row, a, { species: "data-anchor", today: asOf });

    row.annotation = a.annotation ?? zhFallbackAnnotation({
      name: row.name,
      summary: row.summary,
      whenToUse: null,
      source: "daas-catalog",
      updatedAt: asOf,
    });
    out.anchors.push(row);
  }
  return out;
}

// 已发布资产投影（bench-asset-listing）：把 bench 匿名概览的 assets[] 映射成
// 目录行。只读身份投影，源里没有的字段就是 null，绝不补默认值；status
// 为 missing 的行保留原因（篡改/缺发布记录在投影端已判），不冒充正常条目。
export function projectBenchEntries(assets, { asOf = null } = {}) {
  const out = { assets: [], dropped: 0, coerced: 0 };
  if (!Array.isArray(assets)) return out;

  for (const a of assets) {
    if (!a || typeof a !== "object") { out.dropped += 1; continue; }
    const domain = typeof a.domain_key === "string" ? a.domain_key.trim() : "";
    const kind = typeof a.kind === "string" ? a.kind.trim() : "";
    // 没有 domain+kind 就没有稳定键，无法安全展示 —— 丢弃并计数（可见降级）。
    if (!domain || !kind) { out.dropped += 1; continue; }

    const version = Number.isFinite(a.version) ? a.version : null;
    if (version == null) out.coerced += 1;
    const digest = typeof a.digest === "string" && a.digest ? a.digest : null;
    if (digest == null) out.coerced += 1;
    const entryCount = Number.isFinite(a.entry_count) ? a.entry_count : null;
    const missing = a.status === "missing";
    const label = typeof a.label === "string" && a.label.trim() ? a.label.trim() : kind;

    out.assets.push({
      id: `${domain}:${kind}`,
      label,
      kind,
      domain_key: domain,
      version,
      digest,
      published_at: a.published_at ?? null,
      entry_count: entryCount,
      status: missing ? "missing" : "ok",
      reason: missing ? (typeof a.reason === "string" ? a.reason : "missing") : null,
      source: "bench-overview",
      as_of: asOf,
    });
  }
  return out;
}

// 已发布资产详情形状（bench-asset-detail）：把 law-bench 机器面
// rubric 的 summary 是「分类词 + 多行 key：问题」。解析成结构化判据；首行非
// key：question 的孤立分类词记为 group。解析失败回退原文（调用方保留 entries）。
function _parseCriteria(entries) {
  const text = entries.length ? String(entries[0]?.summary ?? "") : "";
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const criteria = [];
  let group = null;
  for (const line of lines) {
    const m = line.match(/^([A-Za-z][\w.-]*)\s*[：:]\s*(.+)$/);
    if (m) criteria.push({ key: m[1], question: m[2].trim() });
    else if (group === null) group = line;
  }
  return { criteria, group };
}

// gold 的 summary 形如 `date · sentiment · sentiment2 · hash · tier`。解析成列；
// 段数不足则整条回退 raw（parsed=false），绝不猜。
function _parseGold(entries) {
  const items = [];
  let parsedAll = true;
  for (const e of entries) {
    const s = e && typeof e.summary === "string" ? e.summary : null;
    const parts = s ? s.split(/\s*·\s*/).map((x) => x.trim()).filter(Boolean) : [];
    if (parts.length >= 4) {
      items.push({
        key: e.asset_key ?? null,
        name: e.name ?? null,
        date: parts[0],
        sentiment: parts[1],
        hash: parts[parts.length - 2],
        tier: parts[parts.length - 1],
        parsed: true,
      });
    } else {
      items.push({ key: e?.asset_key ?? null, name: e?.name ?? null, raw: s, parsed: false });
      parsedAll = false;
    }
  }
  return { items, parsedAll };
}

// /api/v1/distribution/{domain}/{kind} 的载荷压成谦面详情面板要的紧凑结构。
// - ontology：按实体类型/关系种类计数成词表（不逐条吐 5000+ 实体）；
// - ruler/fact 等：条目截断到 cap 条（fact 有 100+ 条，不能整包回）。
// 源里没有的字段就是 null，绝不补默认值；截断如实标 truncated。
// ── 深度内容整形（bench-asset-deep-content）─────────────────────────────────
// 摘要分布（distribution）缺真实内容；export 信封才是全量。下面是纯函数，
// 供 detail 与 instances 路由复用，也便于单测。

export function tallyKinds(items) {
  const m = new Map();
  for (const x of Array.isArray(items) ? items : []) {
    const k = x && typeof x.kind === "string" ? x.kind : "—";
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([type, count]) => ({ type, count }));
}

export function shapeOntologySchema(expPayload) {
  const p = expPayload && typeof expPayload === "object" ? expPayload : {};
  return {
    layer: p.layer ?? null,
    authority: p.authority ?? null,
    entity_types: Array.isArray(p.entity_types) ? p.entity_types : [],
    relationship_kinds: Array.isArray(p.relationship_kinds) ? p.relationship_kinds : [],
    tier_vocabulary: Array.isArray(p.tier_vocabulary) ? p.tier_vocabulary : [],
    sensitivity_vocabulary: Array.isArray(p.sensitivity_vocabulary) ? p.sensitivity_vocabulary : [],
    rubric_refs: Array.isArray(p.rubric_refs) ? p.rubric_refs : [],
    corpus: p.corpus_declaration ?? null,
  };
}

export function shapeRubricExport(expPayload, { cap = 50 } = {}) {
  const rubrics = expPayload && expPayload.payload && Array.isArray(expPayload.payload.rubrics) ? expPayload.payload.rubrics : [];
  return rubrics.slice(0, cap).map((r) => ({
    name: r && r.name != null ? r.name : null,
    context: r && r.context != null ? r.context : null,
    description: r && r.description != null ? r.description : null,
    criteria: (Array.isArray(r && r.criteria) ? r.criteria : []).map((c) => ({
      name: c && c.name != null ? c.name : null,
      description: c && c.description != null ? c.description : null,
      guidance: c && c.guidance != null ? c.guidance : null,
      ordinal: c && Number.isFinite(c.ordinal) ? c.ordinal : null,
    })),
  }));
}

export function shapeGoldExport(expPayload, { cap = 100 } = {}) {
  const units = expPayload && expPayload.payload && Array.isArray(expPayload.payload.units) ? expPayload.payload.units : [];
  return units.slice(0, cap).map((u) => ({
    key: u && u.external_key != null ? u.external_key : null,
    kind: u && u.kind != null ? u.kind : null,
    body: u && u.body != null ? u.body : null,
    tags: u && u.tags != null ? u.tags : null,
    attrs: u && u.attrs != null ? u.attrs : null,
    tier: u && u.tier != null ? u.tier : null,
    provenance: u && u.provenance != null ? u.provenance : null,
  }));
}

/** 按类型过滤 + 关键字子串搜索（键/正文/别名）+ 分页。纯函数。 */
/** 从本体清单聚合关系图：只含参与关系的子图；节点去重，边按 (from,to,kind) 计数。纯函数。 */
export function buildGraph(payload, { maxEdges = 400, maxNodes = 400 } = {}) {
  const ents = Array.isArray(payload && payload.entities) ? payload.entities : [];
  const rels = Array.isArray(payload && payload.relationships) ? payload.relationships : [];
  const idx = new Map();
  for (const e of ents) {
    const k = e && e.external_key != null ? String(e.external_key) : null;
    if (k != null) idx.set(k, e);
  }
  const nodeMap = new Map();
  const edgeMap = new Map();
  let truncated = false;
  // A qualified cross-domain ref ("<domain>/<key>") is external. Such nodes and
  // their edges are kept even past the caps — they are rare and exactly what the
  // reader should see; the plain edge cap otherwise hid every cross-domain node
  // in a large domain (finance carries 6000+ edges, cap is 400).
  const isQualifiedKey = (s) => typeof s === "string" && s.indexOf("/") > 0;
  for (const r of rels) {
    const from = r && r.from_key != null ? String(r.from_key) : null;
    const to = r && r.to_key != null ? String(r.to_key) : null;
    if (from == null || to == null) continue;
    const kind = r && r.kind != null ? String(r.kind) : "—";
    const ek = `${from}\u0000${to}\u0000${kind}`;
    const cur = edgeMap.get(ek);
    if (cur) {
      cur.count += 1;
      continue;
    }
    const edgeExternal = isQualifiedKey(from) || isQualifiedKey(to);
    if (edgeMap.size >= maxEdges && !edgeExternal) {
      truncated = true;
      continue;
    }
    edgeMap.set(ek, { from, to, kind, count: 1 });
    for (const key of [from, to]) {
      if (nodeMap.has(key)) continue;
      const keyExternal = isQualifiedKey(key);
      // Keep both endpoints of an external edge past the node cap so the edge renders.
      if (nodeMap.size >= maxNodes && !(keyExternal || edgeExternal)) continue;
      const e = idx.get(key);
      // Qualified cross-domain refs ("<domain>/<key>", change cross-domain-links)
      // deliberately have no local entity: mark them external, not a ghost.
      const slash = key.indexOf("/");
      const external = slash > 0;
      const scope = external ? key.slice(0, slash) : null;
      nodeMap.set(key, {
        key,
        external,
        scope,
        kind: e && e.kind != null ? e.kind : external ? "external" : null,
        tier: e && e.tier != null ? e.tier : null,
        body: e && e.body != null ? e.body : external ? key.slice(slash + 1) : null,
        attrs: e && e.attrs != null ? e.attrs : null,
      });
    }
  }
  return { nodes: [...nodeMap.values()], edges: [...edgeMap.values()], truncated };
}

export function filterInstances(items, { type = "", q = "", tier = "", sensitivity = "", offset = 0, limit = 20 } = {}) {
  const typeWant = typeof type === "string" ? type.trim() : "";
  const qWant = typeof q === "string" ? q.trim().toLowerCase() : "";
  const list = Array.isArray(items) ? items : [];
  const filtered = list.filter((x) => {
    if (!x || typeof x !== "object") return false;
    if (typeWant && x.kind !== typeWant) return false;
    if (tier && x.tier !== tier) return false;
    if (sensitivity && x.sensitivity !== sensitivity) return false;
    if (!qWant) return true;
    const hay = `${x.external_key ?? ""} ${x.body ?? ""} ${JSON.stringify(x.attrs ?? {})}`.toLowerCase();
    return hay.includes(qWant);
  });
  const off = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  const lim = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 50) : 20;
  return {
    total: filtered.length,
    offset: off,
    limit: lim,
    items: filtered.slice(off, off + lim).map((x) => ({
      key: x.external_key ?? null,
      kind: x.kind ?? null,
      tier: x.tier ?? null,
      sensitivity: x.sensitivity ?? null,
      body: x.body ?? null,
      attrs: x.attrs ?? null,
      from_key: x.from_key ?? null,
      to_key: x.to_key ?? null,
    })),
  };
}

/** 导出用：同一谓词返回全部命中行（无分页）。 */
export function filterAllInstances(items, { type = "", q = "", tier = "", sensitivity = "" } = {}) {
  const typeWant = typeof type === "string" ? type.trim() : "";
  const qWant = typeof q === "string" ? q.trim().toLowerCase() : "";
  const tierWant = typeof tier === "string" ? tier : "";
  const sensWant = typeof sensitivity === "string" ? sensitivity : "";
  const list = Array.isArray(items) ? items : [];
  return list
    .filter((x) => {
      if (!x || typeof x !== "object") return false;
      if (typeWant && x.kind !== typeWant) return false;
      if (tierWant && x.tier !== tierWant) return false;
      if (sensWant && x.sensitivity !== sensWant) return false;
      if (!qWant) return true;
      const hay = `${x.external_key ?? ""} ${x.body ?? ""} ${JSON.stringify(x.attrs ?? {})}`.toLowerCase();
      return hay.includes(qWant);
    })
    .map((x) => ({
      key: x.external_key ?? null,
      kind: x.kind ?? null,
      tier: x.tier ?? null,
      sensitivity: x.sensitivity ?? null,
      body: x.body ?? null,
      attrs: x.attrs ?? null,
      from_key: x.from_key ?? null,
      to_key: x.to_key ?? null,
    }));
}

/** 行数组转 CSV（首见键序表头；逗号/引号/换行转义）。 */
export function toCSV(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return "";
  const keys = [];
  for (const r of rows) for (const k of Object.keys(r || {})) if (!keys.includes(k)) keys.push(k);
  const esc = (v) => {
    if (v == null) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [keys.join(",")]
    .concat(rows.map((r) => keys.map((k) => esc(r[k])).join(",")))
    .join("\n");
}

async function _benchFetchJson(base, token, path, timeoutMs = 15_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${base}${path}`, {
      signal: ctrl.signal,
      headers: { "X-Consumer-Token": token, accept: "application/json" },
    });
    const body = r.ok ? await r.json().catch(() => null) : null;
    return { ok: r.ok, status: r.status, json: body };
  } finally {
    clearTimeout(timer);
  }
}

export function shapeBenchDetail(kind, upstream, { cap = 50 } = {}) {
  if (!upstream || typeof upstream !== "object") return null;
  if (kind === "ontology") {
    const ents = Array.isArray(upstream.entities) ? upstream.entities : [];
    const rels = Array.isArray(upstream.relationships) ? upstream.relationships : [];
    const tally = (arr) => {
      const m = new Map();
      for (const x of arr) {
        const k = x && typeof x.kind === "string" ? x.kind : "—";
        m.set(k, (m.get(k) || 0) + 1);
      }
      return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([type, count]) => ({ type, count }));
    };
    return {
      available: true,
      kind,
      domain: upstream.domain ?? null,
      template_name: upstream.template_name ?? null,
      template_version: upstream.template_version ?? null,
      version: upstream.publication_version ?? null,
      digest: upstream.digest ?? null,
      entity_types: tally(ents),
      relationship_kinds: tally(rels),
      total_entities: ents.length,
      total_relationships: rels.length,
      // Public-standard alignment + coverage projection (redesign-facet-bench-
      // resources): passed through from the law-bench machine face; absent ->
      // empty/null so the UI shows "未取得" rather than inventing numbers.
      standards: Array.isArray(upstream.standards) ? upstream.standards : [],
      coverage: upstream.coverage && typeof upstream.coverage === "object" ? upstream.coverage : null,
    };
  }
  const entries = Array.isArray(upstream.entries) ? upstream.entries : [];
  const n = Number.isFinite(cap) ? cap : 50;
  const base = {
    available: true,
    kind,
    domain: upstream.domain ?? null,
    version: upstream.publication_version ?? null,
    digest: upstream.digest ?? null,
    label_key: upstream.label_key ?? null,
    entry_count: entries.length,
    truncated: entries.length > n,
  };
  const rawEntries = entries.slice(0, n).map((e) => ({
    key: e && e.asset_key != null ? e.asset_key : null,
    name: e && e.name != null ? e.name : null,
    summary: e && e.summary != null ? e.summary : null,
  }));
  const kl = String(kind || "").toLowerCase();
  if (kl === "rubric" || kl === "ruler") {
    const { criteria, group } = _parseCriteria(entries);
    if (criteria.length > 0) return { ...base, group, criteria };
    return { ...base, entries: rawEntries, parsed: false };
  }
  if (kl === "fact" || kl === "gold") {
    const { items, parsedAll } = _parseGold(entries.slice(0, n));
    if (parsedAll && items.length > 0) return { ...base, items };
    return { ...base, items, entries: rawEntries, parsed: false };
  }
  return { ...base, entries: rawEntries };
}

// Synthesize the production annotation shape from raw text (zh in all five
// slots, honest provenance) — the honest-fallback posture the spec names for
// species not yet covered by an annotation pass.
export function zhFallbackAnnotation({ name, summary, whenToUse: rawWhenToUse = null, source, updatedAt }) {
  // 兜底函数**不能**产出空的 whenToUse：plaza 的 G2 门要求每个物种每条都有它，
  // 而这里正是「还没有注释覆盖时的诚实兜底」——返回 null 会让整轮导出被判红
  // （2026-11-21 实撞：facade 27 条全 miss，导出失败，机器面停在上一代）。
  // 兜底值用 summary 的第一句（它的类型措辞本来就是给人读的）；summary 也空时
  // 退到 name —— 仍然是可读的、不编造新事实。
  const whenToUse = rawWhenToUse && String(rawWhenToUse).trim()
    ? String(rawWhenToUse).trim()
    : (summary && String(summary).trim() ? String(summary).trim().split(/[。.!?\n]/)[0] : name);
  const track = { name, summary, whenToUse };
  const human = {};
  for (const locale of FIVE_LOCALES) human[locale] = track;
  return {
    canonical: { brief: summary || name },
    human,
    whenToUse,
    provenance: { source, updatedAt },
  };
}

/**
 * Attach the outward evidence summary to a catalogue row (task 2.2). Absent
 * evidence leaves the row untouched — the market face keeps rendering, and the
 * absence is visible as `state: "missing"` at the cell's supply face rather than
 * as a hole here.
 *
 * Reviewer identity never crosses this line (design D5).
 */
export function attachEvidenceSummary(row, raw, { species = "pack", today = new Date() } = {}) {
  if (!raw || raw.evidence === undefined || raw.evidence === null) return row;
  row.evidence = evidenceSummary({ evidence: raw.evidence, species: raw.species ?? species }, { today });
  return row;
}

// ── Blueprint species projection (platform-blueprint-catalog 1.x) ───────────
//
// Three knowledge layers had no machine face inside the catalog:
//
//   · component  — facet-components' capability index (6 components + 3 hooks)
//     plus the agent guide that says WHEN to reach for each one;
//   · domain     — the business-solution catalog (16 domains, 1 internal);
//   · capability — the platform's 12 capability axes (already read by the
//     exporter for llms.txt, but never projected as catalog entries).
//
// Same posture as projectFacadeEntries / projectAnchorEntries — pure, shape
// checked, counted, never a fabricated id:
//
//   · a row with no usable identity, no brief source or no whenToUse source is
//     DROPPED and named in `droppedRows`; a dropped row reds the export's count
//     reconciliation (that is the point — a silently shorter catalog is the
//     failure this posture exists to prevent);
//   · a required field that had to be synthesized from the id is COERCED and
//     counted (visible degradation, not a silent one);
//   · `fallbackLocales` counts locale slots that carry the source's own
//     fallback text — the guides are English-only and the domain/capability
//     payloads repeat zh in es/fr/ja. That is honest degradation, so it is
//     reported separately and MUST NOT red the projection-loss gate;
//   · an absent source (null/undefined — CI's public snapshot has no
//     facet-components package, design D4) degrades to
//     `{ entries: [], source: "unavailable" }` — an honest empty face, never a
//     throw, never a boot/export failure, never an invented row.

export const COMPONENT_SOURCE = "facet-components";
export const DOMAIN_SOURCE = "domain-catalog";
export const CAPABILITY_SOURCE = "capability-domains";

// The catalog's five locale slots. `zh-CN` is the main track every entry must
// carry (G2 checks human[locale].name for all five).
const BLUEPRINT_LOCALES = ["zh-CN", "en", "es", "fr", "ja"];
const BLUEPRINT_FALLBACK_LOCALES = ["zh-CN", "es", "fr", "ja"];

function blueprintEmpty(source) {
  return { entries: [], dropped: 0, coerced: 0, droppedRows: [], fallbackLocales: {}, source };
}

/** Species-namespaced stable address. Deliberately byte-parallel to
 *  plaza-export's `speciesSlug` (pinned by a drift test): the catalogue key must
 *  not change just because the row was produced on one side or the other. */
export function blueprintSlug(species, id) {
  const s = String(id ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${species}-${s}`;
}

/** First whole sentence, collapsed and capped. Never ends on a clause
 *  connector — G2 reads a trailing `，/、/；/：` as a mid-clause truncation. */
export function blueprintSentence(value, cap = 200) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const m = text.match(/^.*?(?:[。！？!?…]|\.(?=\s|$))/);
  const sentence = (m ? m[0] : text).trim();
  if (sentence.length <= cap) return sentence;
  const head = sentence.slice(0, cap);
  const at = Math.max(head.lastIndexOf("。"), head.lastIndexOf(". "), head.lastIndexOf("；"), head.lastIndexOf("; "));
  if (at > 0) return head.slice(0, at + 1).trim();
  return `${head.replace(/[,，、;；:：\s]+$/, "")}…`;
}

/** The first bullet of a guide's `## When to use` section, as one sentence.
 *  Returns null when the section is absent or empty — the caller drops the row
 *  rather than inventing a use case (task 1.1: 缺段 → dropped, written down). */
export function guideWhenToUse(guideText) {
  if (typeof guideText !== "string" || !guideText.trim()) return null;
  const head = /^##[ \t]+When to use[ \t]*$/im.exec(guideText);
  if (!head) return null;
  const rest = guideText.slice(head.index + head[0].length);
  const next = /^##[ \t]+/m.exec(rest);
  const section = (next ? rest.slice(0, next.index) : rest).trim();
  if (!section) return null;
  // Bullet list → first bullet. A section that is prose (no bullets) is read
  // whole, so a guide written either way projects the same contract.
  const firstBullet = section.split(/^[ \t]*[-*][ \t]+/m).map((s) => s.trim()).find(Boolean);
  return blueprintSentence(firstBullet ?? section) || null;
}

/** Guide text lookup: a Map or a plain object keyed by the index's guidePath. */
function guideTextFor(guides, guidePath) {
  if (!guidePath) return undefined;
  if (guides instanceof Map) return guides.get(guidePath);
  return guides[guidePath];
}

/**
 * component species ← capability-index (`{ version, components[] }`) + guides.
 *
 * `whenToUse` comes from the guide named by each entry's own `guidePath` — the
 * guide is where "when to reach for it / when not to" is written for agents, so
 * reading it is what keeps the catalog from drifting into hand-written copy.
 * Two entries may share a guide (kpi-row → dashboard-grid.md,
 * tanstack-query-adapter → data-hooks.md); the row is still keyed by its own id.
 */
export function projectComponentEntries(index, guides, { updatedAt = null } = {}) {
  if (index === null || index === undefined) return blueprintEmpty("unavailable");
  if (guides === null || guides === undefined) return blueprintEmpty("unavailable");
  if (typeof index !== "object" || !Array.isArray(index.components)) {
    return { ...blueprintEmpty(COMPONENT_SOURCE), malformed: "components[] missing" };
  }
  const pkgVersion = typeof index.version === "string" && index.version.trim() ? index.version.trim() : "unknown";
  const out = blueprintEmpty(COMPONENT_SOURCE);

  for (const c of index.components) {
    if (!c || typeof c !== "object") {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "not an object" });
      continue;
    }
    const rawId = typeof c.id === "string" ? c.id.trim() : "";
    if (!rawId) {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "missing id" });
      continue;
    }
    const description = typeof c.description === "string" ? c.description.trim() : "";
    if (!description) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "missing description (canonical.brief source)" });
      continue;
    }
    const guidePath = typeof c.guidePath === "string" ? c.guidePath : null;
    const whenToUse = guideWhenToUse(guideTextFor(guides, guidePath));
    if (!whenToUse) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: `guide ${guidePath ?? "(none)"} has no usable "When to use" section` });
      continue;
    }
    const named = typeof c.name === "string" && c.name.trim() ? c.name.trim() : "";
    if (!named) out.coerced += 1;
    const name = named || rawId;
    const human = {};
    for (const l of BLUEPRINT_LOCALES) human[l] = { name, summary: description };
    for (const l of BLUEPRINT_FALLBACK_LOCALES) out.fallbackLocales[l] = (out.fallbackLocales[l] ?? 0) + 1;

    out.entries.push({
      id: `component:${rawId}`,
      slug: blueprintSlug("component", rawId),
      category: "component",
      marketCategory: null,
      tags: [],
      canonical: { brief: description.slice(0, 300) },
      human,
      whenToUse,
      badges: { official: false, facade: false },
      // The guides are English-only: the package version IS this entry's as-of
      // (a new release can change the guide), so provenance carries it instead
      // of a date this projection has no way to know.
      provenance: { source: COMPONENT_SOURCE, updatedAt: updatedAt ?? pkgVersion },
      schemaPath: typeof c.schemaPath === "string" && c.schemaPath ? c.schemaPath : null,
      guidePath,
      packageVersion: pkgVersion,
    });
  }
  return out;
}

/**
 * domain species ← the domain catalog (`{ domains[] }`).
 *
 * Admission is the payload's own `visibility`: an `internal` domain is excluded
 * from the public catalog and counted (`excludedInternal`) so the exclusion is
 * visible, not silent. Locale slots mirror the payload's own posture — it
 * carries `label`/`label_en` and repeats zh in es/fr/ja, never a translation
 * this projection would have to invent.
 *
 * `provenance.updatedAt` is the domain's `evidence.checked_at`: an old evidence
 * timestamp is carried as-is (a reader can judge freshness) and a missing one
 * is the explicit string "unknown", never a fabricated date.
 */
export function projectDomainEntries(payload, { updatedAt = null } = {}) {
  if (payload === null || payload === undefined) return blueprintEmpty("unavailable");
  const list = Array.isArray(payload) ? payload : Array.isArray(payload.domains) ? payload.domains : null;
  if (!list) return { ...blueprintEmpty(DOMAIN_SOURCE), malformed: "domains[] missing" };
  const out = blueprintEmpty(DOMAIN_SOURCE);
  out.excludedInternal = 0;

  for (const d of list) {
    if (!d || typeof d !== "object") {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "not an object" });
      continue;
    }
    const rawId = typeof d.id === "string" ? d.id.trim() : "";
    if (!rawId) {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "missing id" });
      continue;
    }
    if (d.visibility === "internal") {
      out.excludedInternal += 1;
      continue;
    }
    const label = typeof d.label === "string" ? d.label.trim() : "";
    const labelEn = typeof d.label_en === "string" && d.label_en.trim() ? d.label_en.trim() : "";
    if (!label && !labelEn) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "no label in any locale" });
      continue;
    }
    if (!label) out.coerced += 1; // en-only domain: zh main track synthesized from en
    const nameZh = label || labelEn;
    const nameEn = labelEn || label;

    const dossier = d.dossier && typeof d.dossier === "object" ? d.dossier : {};
    const brief = String(dossier.problem_en || dossier.problem || "").trim();
    if (!brief) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "no dossier.problem (canonical.brief source)" });
      continue;
    }
    const tagline = typeof d.tagline === "string" ? d.tagline.trim() : "";
    const taglineEn = typeof d.tagline_en === "string" && d.tagline_en.trim() ? d.tagline_en.trim() : "";
    const access = typeof d.access === "string" && d.access.trim() ? d.access.trim() : "unknown";
    const tag = taglineEn || tagline;
    if (!tag) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "no tagline (whenToUse source)" });
      continue;
    }
    const whenToUse = `${tag.replace(/[.。!！?？]+$/, "")}. Access: ${access}.`;

    const human = {
      "zh-CN": { name: nameZh, summary: tagline || tag },
      en: { name: nameEn, summary: taglineEn || tagline || tag },
      es: { name: nameZh, summary: tagline || tag },
      fr: { name: nameZh, summary: tagline || tag },
      ja: { name: nameZh, summary: tagline || tag },
    };
    for (const l of ["es", "fr", "ja"]) out.fallbackLocales[l] = (out.fallbackLocales[l] ?? 0) + 1;
    if (!label) out.fallbackLocales["zh-CN"] = (out.fallbackLocales["zh-CN"] ?? 0) + 1;

    const checkedAt = d.evidence && typeof d.evidence.checked_at === "string" && d.evidence.checked_at.trim()
      ? d.evidence.checked_at.trim()
      : "unknown";

    out.entries.push({
      id: `domain:${rawId}`,
      slug: blueprintSlug("domain", rawId),
      category: "domain",
      marketCategory: null,
      tags: [],
      canonical: { brief: brief.slice(0, 300) },
      human,
      whenToUse,
      badges: { official: false, facade: false },
      provenance: { source: DOMAIN_SOURCE, updatedAt: updatedAt ?? checkedAt },
      domainAccess: access,
      domainEntry: d.entry && typeof d.entry === "object" && typeof d.entry.url === "string" ? d.entry.url : null,
    });
  }
  return out;
}

/**
 * capability species ← the platform capability axes (`{ generatedAt, domains[] }`).
 *
 * These are the platform's own narrative axes (overall solutions), orthogonal
 * to the material subject axis. `entry.kind === "internal"` is KEPT — an
 * internal capability is still part of how the platform describes itself — but
 * the kind is carried on the entry so a consumer can tell "there is a surface"
 * from "there is no public entry point".
 */
export function projectCapabilityEntries(payload, { updatedAt = null } = {}) {
  if (payload === null || payload === undefined) return blueprintEmpty("unavailable");
  const list = Array.isArray(payload) ? payload : Array.isArray(payload.domains) ? payload.domains : null;
  if (!list) return { ...blueprintEmpty(CAPABILITY_SOURCE), malformed: "domains[] missing" };
  const stamp = updatedAt ?? (typeof payload.generatedAt === "string" && payload.generatedAt.trim() ? payload.generatedAt.trim() : "unknown");
  const out = blueprintEmpty(CAPABILITY_SOURCE);

  for (const d of list) {
    if (!d || typeof d !== "object") {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "not an object" });
      continue;
    }
    const rawId = typeof d.slug === "string" ? d.slug.trim() : "";
    if (!rawId) {
      out.dropped += 1;
      out.droppedRows.push({ id: null, reason: "missing slug" });
      continue;
    }
    const labels = d.labels && typeof d.labels === "object" ? d.labels : {};
    const summary = d.summary && typeof d.summary === "object" ? d.summary : {};
    const boundary = d.boundary && typeof d.boundary === "object" ? d.boundary : {};
    const brief = String(summary.en || summary["zh-CN"] || "").trim();
    if (!brief) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "no summary.en (canonical.brief source)" });
      continue;
    }
    const whenToUse = blueprintSentence(boundary.en || boundary["zh-CN"]);
    if (!whenToUse) {
      out.dropped += 1;
      out.droppedRows.push({ id: rawId, reason: "no boundary (whenToUse source)" });
      continue;
    }
    const nameZh = String(labels["zh-CN"] || labels.en || "").trim();
    const nameEn = String(labels.en || labels["zh-CN"] || "").trim();
    if (!nameZh && !nameEn) out.coerced += 1; // labels absent: the slug is the only identity
    const name = nameZh || nameEn || rawId;

    const human = {
      "zh-CN": { name, summary: String(summary["zh-CN"] || brief) },
      en: { name: nameEn || name, summary: brief },
      es: { name: String(labels.es || name), summary: String(summary.es || summary["zh-CN"] || brief) },
      fr: { name: String(labels.fr || name), summary: String(summary.fr || summary["zh-CN"] || brief) },
      ja: { name: String(labels.ja || name), summary: String(summary.ja || summary["zh-CN"] || brief) },
    };
    // The payload repeats zh in es/fr/ja (its own stated posture); count it so a
    // future real translation shows up as the count dropping, not as silence.
    for (const l of ["es", "fr", "ja"]) {
      if (String(labels[l] ?? "") === String(labels["zh-CN"] ?? "") && String(labels[l] ?? "")) {
        out.fallbackLocales[l] = (out.fallbackLocales[l] ?? 0) + 1;
      }
    }

    out.entries.push({
      id: `capability:${rawId}`,
      slug: blueprintSlug("capability", rawId),
      category: "capability",
      marketCategory: null,
      tags: [],
      canonical: { brief: brief.slice(0, 300) },
      human,
      whenToUse,
      badges: { official: false, facade: false },
      provenance: { source: CAPABILITY_SOURCE, updatedAt: stamp },
      entryKind: d.entry && typeof d.entry.kind === "string" ? d.entry.kind : null,
      capabilityCluster: typeof d.cluster === "string" ? d.cluster : null,
    });
  }
  return out;
}

// ── TTL-fed source state (registry-bridge pattern, one adapter per source) ───

// Exported for tests: pin the boot-race retry contract (start() keeps polling
// on a short backoff until the first snapshot lands).
export function createSource(opts) {
  return createSourceInner(opts);
}

// Cheap change signature: the count of the species array. Catches the
// boot-race 0→N transition (the bug) without stringifying a large payload every
// TTL. shortcut: same-count content edits wait for the daily export; expand to
// a full hash if that lag ever matters.
function defaultSignature(body) {
  if (!body || typeof body !== "object") return String(body);
  const arr = Array.isArray(body) ? body : (body.agents ?? body.anchors ?? body.assets ?? null);
  return Array.isArray(arr) ? `n=${arr.length}` : JSON.stringify(body);
}

function createSourceInner({ url, token, label, fetchImpl = globalThis.fetch, timeoutMs = 10_000, onChange = null, signature = defaultSignature }) {
  let snapshot = null; // last-good parsed payload
  let fetchedAt = 0;
  let lastSig = null;
  let inflight = null;
  let timer = null;
  let bootTimer = null;

  const configured = () => Boolean(url);

  async function pull() {
    if (!configured()) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        signal: ctrl.signal,
        headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      snapshot = body;
      fetchedAt = Date.now();
      // 源落地/变化 → 通知订阅者（导出触发）。机器面在源就绪前导出的 0 不会
      // 自愈：周期是 86400s，期间机器读者只看到错报的 0。首次落地与任何变化
      // 都触发；同内容（同签名）的 TTL 刷新不触发，避免每 TTL 白跑一次导出。
      try {
        const sig = signature(body);
        if (sig !== lastSig) {
          lastSig = sig;
          onChange?.();
        }
      } catch (err) {
        console.warn(`[supply-catalog] ${label} signature/onChange failed: ${err?.message ?? err}`);
      }
    } catch (err) {
      // Last-good posture: keep serving the previous snapshot, say why.
      console.warn(`[supply-catalog] ${label} refresh failed (${err.message}); serving last-good`);
    } finally {
      clearTimeout(t);
      inflight = null;
    }
  }

  function ensureFresh() {
    if (!configured()) return Promise.resolve();
    if (inflight) return inflight;
    const ttlMs = Number(process.env.MARKET_REGISTRY_TTL_SECS || 300) * 1000;
    if (Date.now() - fetchedAt > ttlMs) inflight = pull();
    return inflight ?? Promise.resolve();
  }

  function start() {
    if (!configured()) return;
    pull().catch(() => {});
    const ttlMs = Number(process.env.MARKET_REGISTRY_TTL_SECS || 300) * 1000;
    timer = setInterval(() => pull().catch(() => {}), ttlMs);
    timer.unref?.();
    // Boot race quick retry: the upstream (sidecar/svc) often isn't listening
    // in the first seconds after a rollout — a failed boot pull must not pin
    // the face to source_absent for a full TTL. While no snapshot has ever
    // landed, retry on a short backoff (15s steps, 20 tries ≈ 5 min) instead.
    let bootRetries = 0;
    bootTimer = setInterval(() => {
      if (snapshot || bootRetries++ >= 20) {
        clearInterval(bootTimer);
        bootTimer = null;
        return;
      }
      pull().catch(() => {});
    }, 15_000);
    bootTimer.unref?.();
  }

  return {
    configured,
    get snapshot() { return snapshot; },
    get asOf() { return fetchedAt ? new Date(fetchedAt).toISOString() : null; },
    ensureFresh,
    start,
    stop() {
      if (timer) clearInterval(timer);
      if (bootTimer) clearInterval(bootTimer);
    },
    pull, // exposed for tests / forced refresh
  };
}

// ── Route registration (injection seams for tests) ──────────────────────────

/**
 * Cross-species search (add-cross-species-catalog-search). One query fans out
 * to every species' own search face and comes back grouped, so the "all" tab
 * answers one request instead of N serial ones from the browser.
 *
 * Honest boundary: a species whose searcher is missing or throws is reported
 * `unavailable: true` with the reason — never folded into an empty list. An
 * empty list means "searched, found nothing"; unavailable means "could not
 * look", and the two must not read the same (supply-catalog's own posture).
 *
 * Searchers throw or return an array; anything else is treated as a contract
 * violation and reported as unavailable, not coerced to [].
 */
export function searchAcrossSpecies({ q, locale = "zh", searchers = {}, species = SEARCH_SPECIES } = {}) {
  const needle = String(q ?? "").trim();
  if (!needle) return { q: "", groups: [] };
  const groups = species.map((sp) => {
    const fn = searchers[sp];
    if (typeof fn !== "function") {
      return { species: sp, total: 0, items: [], unavailable: true, reason: "not_searchable" };
    }
    try {
      const out = fn(needle, locale);
      if (!Array.isArray(out)) {
        return { species: sp, total: 0, items: [], unavailable: true, reason: "bad_shape" };
      }
      return { species: sp, total: out.length, items: out, unavailable: false };
    } catch (err) {
      return { species: sp, total: 0, items: [], unavailable: true, reason: String(err?.message ?? err) };
    }
  });
  return { q: needle, groups };
}

/** The annotation's request-locale text as one haystack (search only; the
 *  rendered card keeps using projectAnnotation's own slot pick). */
function humanText(annotation, locale) {
  const human = annotation?.human;
  if (!human || typeof human !== "object") return "";
  const tag = String(locale ?? "zh").toLowerCase();
  const pick = (t) => (human[t] && typeof human[t] === "object" ? human[t] : null);
  const track = pick(tag) ?? pick(tag.split("-")[0]) ?? pick("zh");
  if (!track) return "";
  return [track.name, track.summary, track.whenToUse].filter((v) => typeof v === "string").join("\n");
}

export function registerSupplyCatalogRoutes(app, {
  resolveUser,
  deploymentsFn = () => [], // facet's own deployment bookkeeping (join source)
  facadeSource, // createSource over the 万星 public catalog
  anchorSource, // createSource over the DAAS export
  benchSource, // createSource over the bench anonymous overview (assets[])
  refreshFn = null, // optional forced refresh before serving (tests inject noop)
  // Registry AgentCards (unify-supply-spine-lineage 5.2): a second source for
  // the facade species. `() => []` when the registry leg is not wired.
  registrationsFn = () => [],
  // Curated annotation track (facade:<slug>). Absent = every row falls back to
  // zhFallbackAnnotation, i.e. the pre-annotation behaviour.
  facadeAnnotationFn = null,
  // Cross-species search (add-cross-species-catalog-search): per-species
  // searcher injection. Absent seam ⇒ that species reports unavailable.
  searchSearchers = {},
}) {
  const _requestLocale = (req) =>
    resolveLocale({ locale: req.query.locale, acceptLanguage: req.headers["accept-language"] });

  // Deployment provenance index: slug → {packId, agentId, deployedAt}.
  const deploymentBySlug = () => {
    const bySlug = new Map();
    for (const d of deploymentsFn()) {
      const slug = slugFor(d.agentPath);
      // 键按 lowercase 归一：两个来源的 slug 大小写不同（见 projectFacadeEntries 去重注释）。
      const key = slug ? slug.toLowerCase() : "";
      if (key && !bySlug.has(key)) bySlug.set(key, { packId: d.packId, agentId: d.agentId, deployedAt: d.deployedAt });
    }
    return bySlug;
  };

  app.get("/api/supply-catalog/species", (_req, res) => {
    res.json({ species: SUPPLY_SPECIES, version: SUPPLY_SPECIES_VERSION });
  });

  // One query, every species, grouped (add-cross-species-catalog-search 1.1).
  // The searchers read the same in-process projections the per-species routes
  // do; this endpoint fans out, it does not re-derive.
  app.get("/api/supply-catalog/search", async (req, res) => {
    if (typeof refreshFn === "function") await refreshFn().catch(() => {});
    const locale = _requestLocale(req);
    const viewer = resolveUser(req);
    const matched = (rows, fields) => {
      const needle = String(req.query.q ?? "").trim().toLowerCase();
      return rows.filter((r) => fields(r).join("\n").toLowerCase().includes(needle));
    };
    // The facade and anchor species have no server-side search face of their
    // own; their snapshots are already in-process, so the match runs over the
    // same projected rows their tabs render (annotation slot by request locale).
    const bound = {
      ...Object.fromEntries(
        SEARCH_SPECIES.filter((sp) => typeof searchSearchers[sp] === "function").map((sp) => [
          sp,
          searchSearchers[sp]({ req, viewer, locale }),
        ]),
      ),
      facade: () => {
        const payload = facadeSource?.snapshot;
        if (!facadeSource?.configured() || !payload) return [];
        const { facades } = projectFacadeEntries(payload.agents, {
          bySlug: deploymentBySlug(),
          asOf: facadeSource.asOf ?? new Date().toISOString(),
          attach: (row, raw, opts) => attachEvidenceSummary(row, raw, opts),
          registrations: registrationsFn(),
          annotationFn: facadeAnnotationFn,
        });
        return matched(facades, (r) => [r.id, r.name, r.description, humanText(r.annotation, locale)]);
      },
      "data-anchor": () => {
        const payload = anchorSource?.snapshot;
        if (!anchorSource?.configured() || !payload) return [];
        const { anchors } = projectAnchorEntries(payload.anchors, {
          asOf: payload.as_of ?? anchorSource.asOf ?? null,
          attach: (row, raw, opts) => attachEvidenceSummary(row, raw, opts),
        });
        return matched(anchors, (r) => [r.id, String(r.name ?? ""), String(r.kind ?? ""), r.summary, humanText(r.annotation, locale)]);
      },
    };
    res.json(searchAcrossSpecies({ q: req.query.q, locale, searchers: bound }));
  });

  app.get("/api/facades-catalog", async (req, res) => {
    if (typeof refreshFn === "function") await refreshFn().catch(() => {});
    else await facadeSource?.ensureFresh().catch(() => {});
    const viewer = resolveUser(req); // reserved: the public face admits by the serving plane's own rule
    const payload = facadeSource?.snapshot;
    if (!facadeSource?.configured() || !payload) {
      return res.json({ facades: [], source_absent: true });
    }
    const bySlug = deploymentBySlug();
    const asOf = facadeSource.asOf ?? new Date().toISOString();
    // 契约消费 + 可见降级（C3 的本意）：投影交给纯函数，dropped/coerced 随响应
    // 回给调用方，上游形状漂移不再是"目录悄悄变短"。
    // 证据摘要（本线后加的 attachEvidenceSummary）用钩子挂回去——C3 分支点更早，
    // 它那侧整段没有这段能力，直接取 theirs 会静默删掉 facade 与 data-anchor 两处
    // 挂载（同一文件 221/252 行那份实现里还留着）。所以这里两边都要：
    // 用 projectFacadeEntries，但把 attach 传进去。
    const { facades, dropped, coerced } = projectFacadeEntries(payload.agents, {
      bySlug,
      asOf,
      attach: (row, raw, opts) => attachEvidenceSummary(row, raw, opts),
      registrations: registrationsFn(),
      annotationFn: facadeAnnotationFn,
    });
    if (dropped || coerced) {
      // Visible degradation: the counts ride the response so a silent upstream
      // shape change is observable instead of quietly shrinking the catalog.
      console.warn(`[supply-catalog] facade projection: dropped=${dropped} coerced=${coerced} of ${Array.isArray(payload.agents) ? payload.agents.length : 0}`);
    }
    res.json({ facades, dropped, coerced, viewer: viewer ? "identified" : "anonymous" });
  });

  app.get("/api/data-anchors-catalog", async (_req, res) => {
    if (typeof refreshFn === "function") await refreshFn().catch(() => {});
    else await anchorSource?.ensureFresh().catch(() => {});
    const payload = anchorSource?.snapshot;
    if (!anchorSource?.configured() || !payload) {
      return res.json({ anchors: [], source_absent: true });
    }
    const asOf = payload.as_of ?? anchorSource.asOf ?? new Date().toISOString();
    // 与 facade 面同形：投影交给纯函数，dropped/coerced 随响应回给调用方，
    // 上游形状漂移不再表现为"锚目录悄悄变短"（见 projectAnchorEntries 注释）。
    const { anchors, dropped, coerced } = projectAnchorEntries(payload.anchors, {
      asOf,
      attach: (row, raw, opts) => attachEvidenceSummary(row, raw, opts),
    });
    if (dropped || coerced) {
      console.warn(`[supply-catalog] anchor projection: dropped=${dropped} coerced=${coerced} of ${Array.isArray(payload.anchors) ? payload.anchors.length : 0}`);
    }
    res.json({ anchors, dropped, coerced, as_of: asOf });
  });


  // 已发布资产（bench 资产 + 本体版本）：源缺席如实空集；上游资产段报错时
  // 回空资产 + upstream_error，绝不回退旧清单或摆拍条目。
  app.get("/api/bench-assets-catalog", async (_req, res) => {
    if (typeof refreshFn === "function") await refreshFn().catch(() => {});
    else await benchSource?.ensureFresh().catch(() => {});
    const payload = benchSource?.snapshot;
    if (!benchSource?.configured() || !payload) {
      return res.json({ assets: [], source_absent: true });
    }
    const asOf = payload.as_of ?? benchSource.asOf ?? null;
    if (payload.assets_error) {
      return res.json({ assets: [], as_of: asOf, upstream_error: String(payload.assets_error) });
    }
    // 「bench 和 ontology 都要有」：ontology_versions 在概览里是单独一段，这里把
    // 它与 assets[] 合成同一条资产清单——本体版本以 kind:"ontology" 参与，
    // entry_count 取实体+关系数；缺 label 由 catalog-model 本地化。
    const ontology = Array.isArray(payload.ontology_versions)
      ? payload.ontology_versions.map((v) => {
          const counts = v && typeof v.counts === "object" ? v.counts : {};
          const ent = Number.isFinite(counts.entities) ? counts.entities : 0;
          const rel = Number.isFinite(counts.relations) ? counts.relations : 0;
          return {
            domain_key: v && v.domain_key,
            kind: "ontology",
            version: v && v.version,
            digest: v && v.digest,
            published_at: v && v.published_at,
            entry_count: ent + rel,
            status: "ok",
          };
        })
      : [];
    const combined = [...ontology, ...(Array.isArray(payload.assets) ? payload.assets : [])];
    const { assets, dropped, coerced } = projectBenchEntries(combined, { asOf });
    if (dropped || coerced) {
      console.warn(`[supply-catalog] bench-asset projection: dropped=${dropped} coerced=${coerced} of ${combined.length}`);
    }
    res.json({ assets, dropped, coerced, as_of: asOf });
  });

  // 登录门内资产详情（bench-asset-detail）：服务端持域绑定的 consumer token 调
  // law-bench origin 的机器面 /api/v1/distribution/{domain}/{kind}，把内容压成
  // 紧凑形状回前端。匿名一律 401（正文不出公开面）；token 永不下发浏览器。
  app.get("/api/bench-asset-detail", async (req, res) => {
    const viewer = resolveUser(req);
    if (!viewer) return res.status(401).json({ available: false, reason: "login_required" });
    const domain = typeof req.query.domain === "string" ? req.query.domain.trim() : "";
    const kind = typeof req.query.kind === "string" ? req.query.kind.trim() : "";
    if (!domain || !kind) return res.status(400).json({ available: false, reason: "domain_and_kind_required" });
    const base = (process.env.BENCH_ASSET_API_URL || "").trim().replace(/\/+$/, "");
    const token = (process.env.BENCH_ASSET_TOKEN || "").trim();
    if (!base || !token) return res.json({ available: false, reason: "credential_missing" });
    const cacheKey = `${domain}|${kind}`;
    const hit = _benchDetailCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 60_000) return res.json(hit.value);
    const kl = kind.toLowerCase();
    const distPath = `/api/v1/distribution/${encodeURIComponent(domain)}/${encodeURIComponent(kind)}`;
    try {
      const dist = await _benchFetchJson(base, token, distPath, 20_000);
      if (dist.status === 401) return res.json({ available: false, reason: "unauthorized" });
      if (dist.status === 403) return res.json({ available: false, reason: "forbidden_domain" });
      if (!dist.ok || !dist.json) return res.json({ available: false, reason: "upstream_error", status: dist.status });
      const dp = dist.json;
      let shaped;
      if (kl === "ontology") {
        const tmpl = dp.template_name;
        const exp = tmpl
          ? await _benchFetchJson(base, token, `/api/v1/assets/ontology/export?name=${encodeURIComponent(tmpl)}`, 15_000).catch(() => null)
          : null;
        // Standards alignment + coverage ride a separate additive endpoint (the
        // /ontology pull payload is a frozen contract); absent -> empty/null.
        const std = await _benchFetchJson(base, token, `/api/v1/distribution/${encodeURIComponent(domain)}/standards`, 15_000).catch(() => null);
        const stdJson = std && std.ok && std.json && typeof std.json === "object" ? std.json : null;
        shaped = {
          available: true,
          kind,
          domain,
          version: dp.publication_version ?? null,
          digest: dp.digest ?? null,
          template_name: dp.template_name ?? null,
          template_version: dp.template_version ?? null,
          entity_types: tallyKinds(dp.entities),
          relationship_kinds: tallyKinds(dp.relationships),
          total_entities: Array.isArray(dp.entities) ? dp.entities.length : 0,
          total_relationships: Array.isArray(dp.relationships) ? dp.relationships.length : 0,
          schema: exp && exp.ok && exp.json ? shapeOntologySchema(exp.json.payload) : null,
          standards: stdJson && Array.isArray(stdJson.standards) ? stdJson.standards : [],
          coverage: stdJson && stdJson.coverage && typeof stdJson.coverage === "object"
            ? { ...stdJson.coverage, as_of: stdJson.as_of ?? null }
            : null,
        };
        if (exp && !exp.ok) shaped.schema_error = exp.status === 403 ? "export_forbidden" : "export_error";
      } else if (kl === "rubric" || kl === "ruler") {
        const exp = await _benchFetchJson(
          base,
          token,
          `/api/v1/assets/ruler/export?name=${encodeURIComponent(domain)}&domain_key=${encodeURIComponent(domain)}`,
          20_000,
        ).catch(() => null);
        shaped = {
          available: true,
          kind,
          domain,
          version: dp.publication_version ?? null,
          digest: dp.digest ?? null,
          entry_count: Array.isArray(dp.entries) ? dp.entries.length : 0,
        };
        if (exp && exp.ok && exp.json) shaped.rubrics = shapeRubricExport(exp.json);
        else {
          shaped.export_error = !exp ? "export_unreachable" : exp.status === 403 ? "export_forbidden" : "export_error";
          Object.assign(shaped, shapeBenchDetail(kind, dp));
        }
      } else if (kl === "fact" || kl === "gold") {
        const exp = await _benchFetchJson(
          base,
          token,
          `/api/v1/assets/gold/export?name=${encodeURIComponent(domain)}&domain_key=${encodeURIComponent(domain)}`,
          20_000,
        ).catch(() => null);
        shaped = {
          available: true,
          kind,
          domain,
          version: dp.publication_version ?? null,
          digest: dp.digest ?? null,
          entry_count: Array.isArray(dp.entries) ? dp.entries.length : 0,
        };
        if (exp && exp.ok && exp.json) shaped.units = shapeGoldExport(exp.json);
        else {
          shaped.export_error = !exp ? "export_unreachable" : exp.status === 403 ? "export_forbidden" : "export_error";
          Object.assign(shaped, shapeBenchDetail(kind, dp));
        }
      } else {
        shaped = shapeBenchDetail(kind, dp) ?? { available: false, reason: "empty" };
      }
      if (shaped.available) _benchDetailCacheSet(cacheKey, { at: Date.now(), value: shaped });
      return res.json(shaped);
    } catch {
      return res.json({ available: false, reason: "upstream_unreachable" });
    }
  });

  // 本体实例浏览（bench-asset-deep-content）：登录门内、按类型过滤 + 关键字搜索 +
  // 分页。服务端缓存 distribution 清单（逐域 3.6MB 级），只下发当前页。
  app.get("/api/bench-asset-instances", async (req, res) => {
    const viewer = resolveUser(req);
    if (!viewer) return res.status(401).json({ available: false, reason: "login_required" });
    const domain = typeof req.query.domain === "string" ? req.query.domain.trim() : "";
    if (!domain) return res.status(400).json({ available: false, reason: "domain_required" });
    const base = (process.env.BENCH_ASSET_API_URL || "").trim().replace(/\/+$/, "");
    const token = (process.env.BENCH_ASSET_TOKEN || "").trim();
    if (!base || !token) return res.json({ available: false, reason: "credential_missing" });
    const which = req.query.which === "relationships" ? "relationships" : "entities";
    const type = typeof req.query.type === "string" ? req.query.type : "";
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const tier = typeof req.query.tier === "string" ? req.query.tier : "";
    const sensitivity = typeof req.query.sensitivity === "string" ? req.query.sensitivity : "";
    const offset = Number.parseInt(String(req.query.offset ?? "0"), 10);
    const limit = Number.parseInt(String(req.query.limit ?? "20"), 10);
    let payload = _benchManifestGet(domain);
    if (!payload) {
      try {
        const r = await _benchFetchJson(base, token, `/api/v1/distribution/${encodeURIComponent(domain)}/ontology`, 25_000);
        if (r.status === 401) return res.json({ available: false, reason: "unauthorized" });
        if (r.status === 403) return res.json({ available: false, reason: "forbidden_domain" });
        if (!r.ok || !r.json) return res.json({ available: false, reason: "upstream_error", status: r.status });
        payload = r.json;
        _benchManifestSet(domain, payload);
      } catch {
        return res.json({ available: false, reason: "upstream_unreachable" });
      }
    }
    const items = Array.isArray(payload[which]) ? payload[which] : [];
    const out = filterInstances(items, { type, q, tier, sensitivity, offset, limit });
    return res.json({ available: true, which, ...out, publication_version: payload.publication_version ?? null });
  });

  // 本体关系图（bench-asset-graph）：登录门内，从缓存的清单聚合「只含参与关系的子图」。
  app.get("/api/bench-asset-graph", async (req, res) => {
    const viewer = resolveUser(req);
    if (!viewer) return res.status(401).json({ available: false, reason: "login_required" });
    const domain = typeof req.query.domain === "string" ? req.query.domain.trim() : "";
    if (!domain) return res.status(400).json({ available: false, reason: "domain_required" });
    const base = (process.env.BENCH_ASSET_API_URL || "").trim().replace(/\/+$/, "");
    const token = (process.env.BENCH_ASSET_TOKEN || "").trim();
    if (!base || !token) return res.json({ available: false, reason: "credential_missing" });
    let payload = _benchManifestGet(domain);
    if (!payload) {
      try {
        const r = await _benchFetchJson(base, token, `/api/v1/distribution/${encodeURIComponent(domain)}/ontology`, 25_000);
        if (r.status === 401) return res.json({ available: false, reason: "unauthorized" });
        if (r.status === 403) return res.json({ available: false, reason: "forbidden_domain" });
        if (!r.ok || !r.json) return res.json({ available: false, reason: "upstream_error", status: r.status });
        payload = r.json;
        _benchManifestSet(domain, payload);
      } catch {
        return res.json({ available: false, reason: "upstream_unreachable" });
      }
    }
    const graph = buildGraph(payload, { domain });
    return res.json({ available: true, ...graph, publication_version: payload.publication_version ?? null });
  });


  // 服务端全量导出（登录门内）：按当前过滤一次性生成 CSV/JSON，头标注计数与截断。
  app.get("/api/bench-asset-export", async (req, res) => {
    const viewer = resolveUser(req);
    if (!viewer) return res.status(401).json({ error: "login_required" });
    const domain = typeof req.query.domain === "string" ? req.query.domain.trim() : "";
    if (!domain) return res.status(400).json({ error: "domain_required" });
    const base = (process.env.BENCH_ASSET_API_URL || "").trim().replace(/\/+$/, "");
    const token = (process.env.BENCH_ASSET_TOKEN || "").trim();
    if (!base || !token) return res.status(503).json({ error: "credential_missing" });
    const which = req.query.which === "relationships" ? "relationships" : "entities";
    const type = typeof req.query.type === "string" ? req.query.type : "";
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const tier = typeof req.query.tier === "string" ? req.query.tier : "";
    const sensitivity = typeof req.query.sensitivity === "string" ? req.query.sensitivity : "";
    const format = req.query.format === "json" ? "json" : "csv";
    let payload = _benchManifestGet(domain);
    if (!payload) {
      try {
        const r = await _benchFetchJson(base, token, `/api/v1/distribution/${encodeURIComponent(domain)}/ontology`, 25_000);
        if (!r.ok || !r.json) return res.status(502).json({ error: "upstream_error", status: r.status });
        payload = r.json;
        _benchManifestSet(domain, payload);
      } catch {
        return res.status(502).json({ error: "upstream_unreachable" });
      }
    }
    const filtered = filterAllInstances(Array.isArray(payload[which]) ? payload[which] : [], { type, q, tier, sensitivity });
    const cap = 50_000;
    const truncated = filtered.length > cap;
    const rows = truncated ? filtered.slice(0, cap) : filtered;
    res.setHeader("X-Total-Count", String(filtered.length));
    res.setHeader("X-Row-Count", String(rows.length));
    res.setHeader("X-Truncated", truncated ? "1" : "0");
    res.setHeader("Content-Disposition", `attachment; filename="bench-${domain}-${which}.${format}"`);
    if (format === "json") {
      res.setHeader("Content-Type", "application/json");
      return res.send(JSON.stringify({ domain, which, count: rows.length, total: filtered.length, truncated, items: rows }, null, 2));
    }
    res.setHeader("Content-Type", "text/csv");
    return res.send(toCSV(rows));
  });

  return { deploymentBySlug };
}

// Boot wiring: start the two TTL sources against their env-configured faces
// and hand their snapshots to the routes. Absent config degrades honestly
// (empty + source_absent) — the facet service never fails to boot over a
// missing feed (same posture as the registry bridge).
export function initSupplyCatalog(app, { resolveUser, registry, facadeAnnotationFn = null, onChange = null, searchSearchers = {} }) {
  const facadeBase = (process.env.WANXING_FACADE_URL || "").trim().replace(/\/+$/, "");
  const facadeSource = createSource({
    url: facadeBase ? `${facadeBase}/api/wanxing/v1/agents` : "",
    token: (process.env.WANXING_FACADE_TOKEN || "").trim(),
    label: "wanxing-facade",
    onChange,
  });
  const anchorSource = createSource({
    url: (process.env.DAAS_CATALOG_URL || "").trim(),
    token: (process.env.DAAS_CATALOG_TOKEN || "").trim(),
    label: "daas-catalog",
    onChange,
  });
  // bench 匿名概览（同一条 /api/public/overview）：assets[] 为已发布资产的身份投影。
  // 不经导出（export 只收 pack/skill/mcp/facade/anchor），故不接 onChange——
  // bench 变化不该触发一次无用的导出重跑。
  const benchSource = createSource({
    url: (process.env.BENCH_OVERVIEW_URL || "").trim(),
    token: (process.env.BENCH_OVERVIEW_TOKEN || "").trim(),
    label: "bench-overview",
  });
  facadeSource.start();
  anchorSource.start();
  benchSource.start();
  return registerSupplyCatalogRoutes(app, {
    resolveUser,
    deploymentsFn: () => registry?.allDeployments?.() ?? [],
    facadeSource,
    anchorSource,
    benchSource,
    facadeAnnotationFn,
    // The registry's agent leg lives in the bridge (getAgentEntries), not on
    // the pack registry object. Mapped here to the card shape the projector
    // reads (slug/name/description); everything else it needs it derives.
    registrationsFn: () => registry?.agentEntries?.() ?? [],
    searchSearchers,
  });
}
