// ── 按领域查看领域单元与指标覆盖（product-blueprints/bench.yaml: us-bench-domain-units）──
//
// 评测与研究者要在法 / 政 / 本体三域中选一个，查看该域的实体声明与指标覆盖，
// 以便配置新 rubric 时知道该域已有哪些单元可复用、哪些还缺口。
//
// 验收场景：
//   acc-bench-units-1  domain_list 返回可用域清单（含 legal / gov / ontology）→
//                      调 domain_units(domain=legal) → 返回该域的声明列表，每条
//                      至少含 external_key、kind、tier、keys、display_columns
//   acc-bench-units-2  未登录或凭据失效 → 按网关鉴权拒绝，不返回评测数据
//
// 诚实边界（以 2026-12-28 实读知验台 MCP 为准）：
//   • domain_list 的活键是 legal / gov / data-ontology（另含 erp / finance 等非
//     评测域）；`data-ontology` canonicalise 到故事词表的 `ontology`，对外同时
//     给出 `domain_key`（上游要求传入的活键），两个口径不混。
//   • 活 domain_units 行只有 external_key / kind / tier / preview / updated_at；
//     `keys` / `display_columns` 是声明里的必需字段：
//       – 上游行若显式给出则原样归一化（数组或逗号串）；
//       – data-ontology 的实体声明（kind=entity）把「主键 (...)；显示列 ...」
//         写在 preview 文本里时，从声明原文解析，不臆造；
//       – 上游未声明时保持 null，并在 coverage / gaps 里如实计数（缺口可见）。
//   • domain_units 单页上限 500；domain_context 的 unit_total / unit_counts_by_kind
//     给出全域计数（可选并入 coverage.domain_total / domain_by_kind，并标出
//     truncated 与 scope），不把单页样本冒充全域。
//   • 未知域在发请求前拒绝（RangeError），不返回假空表。

import { BENCH_DOMAINS, DOMAIN_LABELS, canonicalDomain } from "./bench-batch-list.js";

export const DOMAIN_LIST_SCHEMA = "bench-domain-list/v1";
export const DOMAIN_UNITS_SCHEMA = "bench-domain-units/v1";

/** Fields every domain_list entry carries after normalisation. */
export const DOMAIN_FIELDS = Object.freeze([
  "key",
  "name",
  "path",
  "parent_key",
  "canonical",
  "is_eval",
  "label",
]);

/** Acceptance fields (acc-bench-units-1) come first, in order. */
export const UNIT_FIELDS = Object.freeze([
  "external_key",
  "kind",
  "tier",
  "keys",
  "display_columns",
  "preview",
  "updated_at",
  "domain",
]);

/** Fields every unit row MUST carry (acc-bench-units-1). */
export const REQUIRED_UNIT_FIELDS = Object.freeze([
  "external_key",
  "kind",
  "tier",
  "keys",
  "display_columns",
]);

export const DEFAULT_UNITS_LIMIT = 50;
export const MAX_UNITS_LIMIT = 500;

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/**
 * Validate the domain selector for the three evaluation domains.
 * Accepts the live key `data-ontology` as an alias of `ontology`.
 * Throws RangeError (never returns a silent empty list).
 */
export function normalizeUnitDomain(domain) {
  const raw = String(domain ?? "").trim().toLowerCase();
  const canonical = canonicalDomain(raw);
  if (!canonical) {
    throw new RangeError(
      `unknown bench domain: ${JSON.stringify(String(domain ?? ""))} ` +
        `(expected one of ${BENCH_DOMAINS.join(" / ")})`,
    );
  }
  return canonical;
}

/** Normalise a domain_list row. Non-evaluation domains keep canonical=null. */
export function normalizeDomainEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("normalizeDomainEntry expects a domain object");
  }
  const key = textOrNull(raw.key ?? raw.domain ?? raw.id);
  const canonical = canonicalDomain(key);
  const name = textOrNull(raw.name);
  return {
    key,
    name,
    path: textOrNull(raw.path),
    parent_key: textOrNull(raw.parent_key ?? raw.parentKey),
    canonical,
    is_eval: canonical !== null,
    label: canonical ? DOMAIN_LABELS[canonical] : name,
  };
}

/**
 * Build the domain list view over raw `domain_list` rows.
 * Always exposes the three evaluation domains (legal / gov / ontology) with
 * their live key (e.g. ontology → data-ontology) and availability.
 */
export function buildDomainListView(rawList) {
  if (!Array.isArray(rawList)) {
    throw new TypeError("buildDomainListView expects an array of domain rows");
  }
  const domains = rawList.map(normalizeDomainEntry);
  const byCanonical = new Map();
  for (const entry of domains) {
    if (entry.canonical && !byCanonical.has(entry.canonical)) {
      byCanonical.set(entry.canonical, entry);
    }
  }
  const evalDomains = BENCH_DOMAINS.map((domain) => {
    const entry = byCanonical.get(domain) ?? null;
    return {
      domain,
      label: DOMAIN_LABELS[domain],
      domain_key: entry?.key ?? null,
      name: entry?.name ?? null,
      path: entry?.path ?? null,
      available: entry !== null,
    };
  });
  const availableDomains = evalDomains
    .filter((entry) => entry.available)
    .map((entry) => entry.domain);
  const missingDomains = evalDomains
    .filter((entry) => !entry.available)
    .map((entry) => entry.domain);
  return {
    schema: DOMAIN_LIST_SCHEMA,
    fields: [...DOMAIN_FIELDS],
    domains,
    count: domains.length,
    eval_domains: evalDomains,
    available_domains: availableDomains,
    missing_domains: missingDomains,
    covered_count: availableDomains.length,
    total_domains: BENCH_DOMAINS.length,
  };
}

/**
 * Resolve one canonical evaluation domain against raw/normalised domain_list
 * rows; returns the matching entry or null (callers must refuse, not guess).
 */
export function resolveDomainEntry(rawList, domainOrAlias) {
  if (!Array.isArray(rawList)) {
    throw new TypeError("resolveDomainEntry expects an array of domain rows");
  }
  const canonical = canonicalDomain(domainOrAlias);
  if (!canonical) return null;
  for (const raw of rawList) {
    const entry = normalizeDomainEntry(raw);
    if (entry.canonical === canonical) return entry;
  }
  return null;
}

function normalizeStringList(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item ?? "").trim()).filter(Boolean);
    return items.length ? items : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const items = text
    .split(/[,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

/**
 * Parse `keys` / `display_columns` out of an entity declaration preview.
 * Only explicit declarations ("主键 (...)" / "显示列 ...") are parsed; text
 * without those markers yields nulls — nothing is guessed.
 */
export function parseDeclarationKeysFromPreview(preview) {
  const text = String(preview ?? "");
  if (!text) return { keys: null, display_columns: null };
  let keys = null;
  const keyMatch = text.match(/主键\s*[（(]([^（）()]+)[）)]/);
  if (keyMatch) keys = normalizeStringList(keyMatch[1]);
  let displayColumns = null;
  const displayMatch = text.match(/显示列\s*[:：]?\s*([^；;。]+)/);
  if (displayMatch) {
    const cleaned = displayMatch[1].replace(/[（(].*$/, "").trim();
    displayColumns = normalizeStringList(cleaned);
  }
  return { keys, display_columns: displayColumns };
}

/**
 * Normalise one domain_units row to the fixed UNIT_FIELDS set.
 * `keys` / `display_columns` come from the row when present, else from an
 * explicit declaration in `preview`, else stay null.
 */
export function normalizeDomainUnit(raw, { domain = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("normalizeDomainUnit expects a unit object");
  }
  const preview = textOrNull(raw.preview ?? raw.summary);
  const derived = parseDeclarationKeysFromPreview(preview);
  const keys =
    normalizeStringList(raw.keys ?? raw.primary_keys ?? raw.primaryKeys) ?? derived.keys;
  const displayColumns =
    normalizeStringList(raw.display_columns ?? raw.displayColumns) ??
    derived.display_columns;
  return {
    external_key: textOrNull(raw.external_key ?? raw.externalKey ?? raw.key),
    kind: textOrNull(raw.kind),
    tier: textOrNull(raw.tier),
    keys,
    display_columns: displayColumns,
    preview,
    updated_at: textOrNull(raw.updated_at ?? raw.updatedAt),
    domain: domain ? canonicalDomain(domain) : null,
  };
}

function countBy(units, field) {
  const counts = {};
  for (const unit of units) {
    const key = unit[field] ?? "(unknown)";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
  );
}

/**
 * Build the per-domain unit/coverage view from raw `domain_units` rows.
 *
 * Options:
 *   domain       canonical evaluation domain (legal / gov / ontology|data-ontology)
 *   domainKey    live key passed upstream (e.g. data-ontology)
 *   kind/query   local filters matching the upstream arguments (optional)
 *   context      raw domain_context answer (unit_total / unit_counts_by_kind /
 *                next_actions / pending_proposals) — merged into coverage only;
 *                never fabricated when absent
 */
export function buildDomainUnitsView(rawUnits, options = {}) {
  if (!Array.isArray(rawUnits)) {
    throw new TypeError("buildDomainUnitsView expects an array of unit rows");
  }
  const canonical = normalizeUnitDomain(options.domain ?? options.domainKey);
  const domainKey = textOrNull(options.domainKey) ?? canonical;
  const kindFilter =
    options.kind === null || options.kind === undefined
      ? null
      : textOrNull(options.kind);
  const queryFilter =
    options.query === null || options.query === undefined
      ? null
      : textOrNull(options.query);

  let units = rawUnits.map((raw) => normalizeDomainUnit(raw, { domain: canonical }));
  if (kindFilter) units = units.filter((unit) => unit.kind === kindFilter);
  if (queryFilter) {
    const needle = queryFilter.toLowerCase();
    units = units.filter(
      (unit) =>
        (unit.external_key ?? "").toLowerCase().includes(needle) ||
        (unit.preview ?? "").toLowerCase().includes(needle),
    );
  }

  const byKind = countBy(units, "kind");
  const byTier = countBy(units, "tier");
  const missing = {};
  const gaps = [];
  for (const field of REQUIRED_UNIT_FIELDS) {
    const missingKeys = units
      .filter((unit) => {
        const value = unit[field];
        if (value === null || value === undefined) return true;
        if (Array.isArray(value)) return value.length === 0;
        return String(value).trim() === "";
      })
      .map((unit) => unit.external_key ?? null);
    missing[field] = missingKeys.length;
    if (missingKeys.length) {
      gaps.push({
        field,
        count: missingKeys.length,
        sample: missingKeys.slice(0, 10),
      });
    }
  }

  const context =
    options.context && typeof options.context === "object" && !Array.isArray(options.context)
      ? options.context
      : null;
  const domainByKind =
    context && context.unit_counts_by_kind && typeof context.unit_counts_by_kind === "object"
      ? { ...context.unit_counts_by_kind }
      : null;
  const domainTotalRaw = context ? Number(context.unit_total) : NaN;
  const domainTotal = Number.isFinite(domainTotalRaw) ? domainTotalRaw : null;
  const truncated = domainTotal !== null ? units.length < domainTotal : null;

  const coverage = {
    returned: units.length,
    by_kind: byKind,
    by_tier: byTier,
    entity_count: units.filter((unit) => unit.kind === "entity").length,
    with_keys: units.length - missing.keys,
    with_display_columns: units.length - missing.display_columns,
    missing_keys: missing.keys,
    missing_display_columns: missing.display_columns,
    missing_required: { ...missing },
    domain_total: domainTotal,
    domain_by_kind: domainByKind,
    truncated,
    scope: domainTotal !== null && truncated === false ? "domain" : "returned_page",
    pending_proposals:
      context && Number.isFinite(Number(context.pending_proposals))
        ? Number(context.pending_proposals)
        : null,
  };

  return {
    schema: DOMAIN_UNITS_SCHEMA,
    domain: canonical,
    domain_key: domainKey,
    label: DOMAIN_LABELS[canonical],
    fields: [...UNIT_FIELDS],
    required_fields: [...REQUIRED_UNIT_FIELDS],
    filters: { kind: kindFilter, query: queryFilter },
    units,
    count: units.length,
    coverage,
    gaps,
    context: context
      ? {
          domain: textOrNull(context.domain),
          name: textOrNull(context.name),
          unit_total: domainTotal,
          unit_counts_by_kind: domainByKind,
          pending_proposals: coverage.pending_proposals,
          next_actions: Array.isArray(context.next_actions) ? context.next_actions : [],
        }
      : null,
  };
}