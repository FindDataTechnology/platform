// ── 三域评测批次列表（product-blueprints/bench.yaml: us-bench-batch-list）──────
//
// 评测与研究者要在一处看到最近的评测批次，按法律 / 政务 / 数据本体三域分组，
// 每批给出 id、contract_type、rubric_name、score、max_score、n_passed、
// n_criteria 与 domain 标识，不必在多个控制台之间拼表。
//
// Pure: no IO, no clock. Rows come from the bench MCP `pipeline_list` (or any
// other batch feed); the acceptance shape is:
//
//   acc-bench-batch-1  批次按时间倒序，每条含 id / contract_type / rubric_name /
//                      score / max_score / n_passed / n_criteria / domain
//   acc-bench-batch-2  按 domain=legal / gov / ontology 筛选，三域各自分组可见，
//                      字段口径一致
//
// Two honest properties matter more than convenience:
//   • A row whose domain is missing is NOT guessed into the first group. Today's
//     live pipeline_list (2026-12-27) returns rows with no `domain` field — they
//     land in `unassigned` (still visible, with every field intact) unless the
//     caller explicitly supplies `defaultDomain` because it knows the source.
//   • `data-ontology` is the live domain key (`domain_list`), while the story's
//     filter vocabulary says `ontology`; both canonicalise to `ontology`.
//
// Every batch object carries the SAME field set (`BATCH_FIELDS`) in every
// group, so "字段口径一致" is a structural property, not a formatting hope.
//
// Provenance (us-bench-batch-provenance): each row also carries
// `model_version` and `prompt_fingerprint` from the batch metadata. Missing
// values stay null (never guessed) — see `lib/bench-batch-provenance.js`.

import { normalizeBatchProvenance } from "./bench-batch-provenance.js";

export const BATCH_LIST_SCHEMA = "bench-batch-list/v1";

/** The three evaluation domains, in display order. */
export const BENCH_DOMAINS = Object.freeze(["legal", "gov", "ontology"]);

export const DOMAIN_LABELS = Object.freeze({
  legal: "法律",
  gov: "政务",
  ontology: "数据本体",
});

/** Acceptance fields (acc-bench-batch-1) plus the sort timestamp. */
export const BATCH_FIELDS = Object.freeze([
  "id",
  "contract_type",
  "rubric_name",
  "score",
  "max_score",
  "n_passed",
  "n_criteria",
  "domain",
  "created_at",
  "model_version",
  "prompt_fingerprint",
]);

/** Fields every row MUST carry (the story's contract; `created_at` is extra). */
export const REQUIRED_BATCH_FIELDS = Object.freeze(BATCH_FIELDS.slice(0, 8));

const DOMAIN_ALIASES = Object.freeze({
  legal: "legal",
  gov: "gov",
  ontology: "ontology",
  "data-ontology": "ontology",
  data_ontology: "ontology",
  dataontology: "ontology",
});

/** Canonicalise a domain key/alias; returns null for anything not in the three. */
export function canonicalDomain(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return null;
  return DOMAIN_ALIASES[raw] ?? null;
}

/**
 * Validate/normalise the `domain` filter argument.
 * null / undefined / "" / "all" mean "no filter"; anything else must resolve to
 * one of BENCH_DOMAINS or it throws (a silent empty list would look like "该域
 * 没有批次" — a different and false statement).
 */
export function normalizeDomainFilter(domain) {
  if (domain === null || domain === undefined) return null;
  const raw = String(domain).trim().toLowerCase();
  if (!raw || raw === "all") return null;
  const canonical = canonicalDomain(raw);
  if (!canonical) {
    throw new RangeError(
      `unknown bench domain filter: ${JSON.stringify(String(domain))} ` +
        `(expected one of ${BENCH_DOMAINS.join(" / ")})`,
    );
  }
  return canonical;
}

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalise one batch row to the fixed field set.
 *
 * `defaultDomain` is only an explicit attribution from the caller (e.g. a
 * single-domain feed); it never overrides a domain the row already carries.
 */
export function normalizeBatchRow(raw, { defaultDomain = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("normalizeBatchRow expects a batch object");
  }
  const explicitDomain = canonicalDomain(
    raw.domain ?? raw.domain_key ?? raw.domainKey ?? raw.ruling_domain_path,
  );
  const fallbackDomain = canonicalDomain(defaultDomain);
  const provenance = normalizeBatchProvenance(raw);
  return {
    id: raw.id ?? raw.run_id ?? raw.batch_id ?? null,
    contract_type: textOrNull(raw.contract_type ?? raw.contractType),
    rubric_name: textOrNull(raw.rubric_name ?? raw.rubricName ?? raw.ruler_key),
    score: numberOrNull(raw.score),
    max_score: numberOrNull(raw.max_score ?? raw.maxScore),
    n_passed: numberOrNull(raw.n_passed ?? raw.nPassed),
    n_criteria: numberOrNull(raw.n_criteria ?? raw.nCriteria),
    domain: explicitDomain ?? fallbackDomain ?? null,
    created_at: textOrNull(
      raw.created_at ?? raw.createdAt ?? raw.scored_at ?? raw.completed_at ?? raw.at,
    ),
    model_version: provenance.model_version,
    prompt_fingerprint: provenance.prompt_fingerprint,
  };
}

function timestampOf(row) {
  const raw = row?.created_at;
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

function numericIdOf(row) {
  const n = Number(row?.id);
  return Number.isFinite(n) ? n : null;
}

/**
 * Newest first: parsed timestamp descending; undated rows after dated ones;
 * ties (and undated rows) by numeric id descending, then original order.
 * Non-mutating.
 */
export function sortBatchesNewestFirst(rows) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const ta = timestampOf(a.row);
      const tb = timestampOf(b.row);
      if (ta !== null && tb !== null && ta !== tb) return tb - ta;
      if (ta !== null && tb === null) return -1;
      if (ta === null && tb !== null) return 1;
      const ia = numericIdOf(a.row);
      const ib = numericIdOf(b.row);
      if (ia !== null && ib !== null && ia !== ib) return ib - ia;
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}

/**
 * Build the three-domain grouped view from raw pipeline_list rows.
 *
 * Returns:
 *   {
 *     schema, fields, domain_filter, total,
 *     batches:   [...],                  // flat, newest first, filtered
 *     groups:    [ { domain, label, covered, count, latest_at, latest_id,
 *                    fields, batches } × 3 ],  // always legal / gov / ontology
 *     unassigned: [...],                 // rows with no (known) domain
 *     coverage:  { total, assigned, unassigned, by_domain: { legal, gov, ontology } }
 *   }
 */
export function listBatchGroups(rawRows, { domain = null, defaultDomain = null } = {}) {
  if (!Array.isArray(rawRows)) {
    throw new TypeError("listBatchGroups expects an array of batch rows");
  }
  const filter = normalizeDomainFilter(domain);
  const normalized = rawRows.map((raw) => normalizeBatchRow(raw, { defaultDomain }));
  const ordered = sortBatchesNewestFirst(normalized);
  const matchesFilter = (batch) => filter === null || batch.domain === filter;
  const matched = ordered.filter((b) => b.domain !== null && matchesFilter(b));

  const groups = BENCH_DOMAINS.map((key) => {
    const batches = matched.filter((b) => b.domain === key);
    return {
      domain: key,
      label: DOMAIN_LABELS[key],
      covered: batches.length > 0,
      count: batches.length,
      latest_at: batches[0]?.created_at ?? null,
      latest_id: batches[0]?.id ?? null,
      fields: [...BATCH_FIELDS],
      batches,
    };
  });

  const unassigned = filter === null ? ordered.filter((b) => b.domain === null) : [];
  const byDomain = Object.fromEntries(groups.map((g) => [g.domain, g.count]));

  return {
    schema: BATCH_LIST_SCHEMA,
    fields: [...BATCH_FIELDS],
    domain_filter: filter,
    total: matched.length,
    batches: matched,
    groups,
    unassigned,
    coverage: {
      total: filter === null ? ordered.length : matched.length,
      assigned: matched.length,
      unassigned: unassigned.length,
      by_domain: byDomain,
    },
  };
}

/** Flat filtered list for one domain (acc-bench-batch-2 convenience). */
export function filterBatchesByDomain(rawRows, domain, opts = {}) {
  const filter = normalizeDomainFilter(domain);
  if (filter === null) {
    throw new RangeError("filterBatchesByDomain requires one of legal / gov / ontology");
  }
  return listBatchGroups(rawRows, { ...opts, domain: filter }).batches;
}