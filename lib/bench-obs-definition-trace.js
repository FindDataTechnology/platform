/**
 * FACET/Tide thin definition-caliber layer for kernel-owned observation catalogs.
 *
 * Story `us-bench-obs-ontology-metric-defs` requires a domain owner's
 * MetricDefinition to define caliber once — unit, population, numerator /
 * denominator, exclusions, null policy, dimensions, owner and version — and
 * for every consumer to explain a snapshot with the same published catalog
 * release: exclusions, denominator composition and definition_version must
 * travel together with the number, and a legacy id alias must resolve to the
 * single canonical definition instead of creating a second caliber.
 *
 * The kernel owns definitions and catalog releases (`obs_catalog_releases`);
 * this module never touches the database and never computes a formula. It
 * validates the kernel definition payloads strictly, resolves aliases against
 * the published catalog and fails closed with named gaps when a snapshot lacks
 * an explainable definition (a bare number is not treated as complete).
 *
 * Contract: zhiyantai-internal:docs/bench-observation-contract.md
 * (MetricDefinition / catalog release / obs.snapshot/v1).
 */

import { explainSnapshot } from "./bench-obs-snapshot-trace.js";

export const DEFINITION_TRACE_SCHEMA = "facet-obs-definition-trace/v1";

export const DEFINITION_KINDS = Object.freeze(["metric", "check"]);
export const DEFINITION_STATUSES = Object.freeze(["draft", "active", "deprecated"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

function definitionGap(code, field, detail) {
  return { code, field: field || null, detail };
}

/** Accept both raw catalog `version` and read-face `definition_version`. */
export function definitionVersionOf(definition) {
  if (!isObject(definition)) return null;
  const raw = definition.version ?? definition.definition_version;
  return isPositiveInteger(raw) ? raw : null;
}

/**
 * Validate one MetricDefinition's caliber fields and project them for a read
 * face. Never throws on contract problems: returns `explainable=false` with
 * named gaps so consumers show unavailable/gap instead of guessing a formula.
 */
export function explainDefinition(definition, { catalogDigest = null } = {}) {
  const gaps = [];
  if (!isObject(definition)) {
    gaps.push(definitionGap("invalid_definition", null, "definition must be an object"));
    return {
      schema: DEFINITION_TRACE_SCHEMA,
      explainable: false,
      definition: null,
      caliber: null,
      gaps,
    };
  }

  const version = definitionVersionOf(definition);
  if (!isNonEmptyString(definition.id)) {
    gaps.push(definitionGap("missing_definition_field", "id", "definition id must be a non-empty string"));
  }
  if (version === null) {
    gaps.push(definitionGap("missing_definition_field", "version", "definition version must be a positive integer"));
  }
  if (!isNonEmptyString(definition.unit)) {
    gaps.push(definitionGap("missing_definition_field", "unit", "definition unit must be a non-empty string"));
  }
  if (!isNonEmptyString(definition.population)) {
    gaps.push(definitionGap("missing_definition_field", "population", "definition population must be a non-empty string"));
  }
  if (!isNonEmptyString(definition.numerator)) {
    gaps.push(definitionGap("missing_definition_field", "numerator", "definition numerator must be a non-empty string"));
  }
  const kind = definition.kind;
  if (kind !== undefined && kind !== null && !DEFINITION_KINDS.includes(kind)) {
    gaps.push(
      definitionGap("invalid_definition_field", "kind", `definition kind must be one of ${DEFINITION_KINDS.join("|")}`),
    );
  }
  const status = definition.status;
  if (status !== undefined && status !== null && !DEFINITION_STATUSES.includes(status)) {
    gaps.push(
      definitionGap(
        "invalid_definition_field",
        "status",
        `definition status must be one of ${DEFINITION_STATUSES.join("|")}`,
      ),
    );
  }

  // Denominator composition: ratio metrics must declare how the denominator is
  // built (kernel contract validate_definition); when present it is projected
  // verbatim alongside the snapshot numerator/denominator.
  const denominator = definition.denominator;
  const hasDenominator = isObject(denominator) && isNonEmptyString(denominator.description);
  if (kind === "metric" && !hasDenominator) {
    gaps.push(
      definitionGap(
        "missing_definition_field",
        "denominator.description",
        "ratio metric must define denominator.description (denominator composition)",
      ),
    );
  } else if (denominator !== undefined && denominator !== null && !isObject(denominator)) {
    gaps.push(definitionGap("invalid_definition_field", "denominator", "denominator must be an object when present"));
  }

  const exclusions = [];
  if (!Array.isArray(definition.exclusions) || definition.exclusions.length === 0) {
    gaps.push(
      definitionGap(
        "missing_definition_field",
        "exclusions",
        "exclusions must be a non-empty list of {code, reason}",
      ),
    );
  } else {
    definition.exclusions.forEach((item, index) => {
      if (!isObject(item) || !isNonEmptyString(item.code) || !isNonEmptyString(item.reason)) {
        gaps.push(
          definitionGap(
            "invalid_definition_field",
            `exclusions[${index}]`,
            "each exclusion needs a non-empty code and reason",
          ),
        );
        return;
      }
      exclusions.push({ code: item.code, reason: item.reason });
    });
  }

  const nullPolicy = definition.null_policy;
  const hasNullPolicy =
    isObject(nullPolicy) && isNonEmptyString(nullPolicy.when) && isNonEmptyString(nullPolicy.result);
  if (!hasNullPolicy) {
    gaps.push(
      definitionGap("missing_definition_field", "null_policy", "null_policy must define when and result"),
    );
  }

  const dimensions = [];
  if (
    !Array.isArray(definition.dimensions) ||
    definition.dimensions.length === 0 ||
    definition.dimensions.some((dim) => !isNonEmptyString(dim))
  ) {
    gaps.push(
      definitionGap("missing_definition_field", "dimensions", "dimensions must be a non-empty list of strings"),
    );
  } else {
    dimensions.push(...definition.dimensions);
  }

  const owner = definition.owner;
  const ownerOk =
    (isObject(owner) && Object.values(owner).some((value) => isNonEmptyString(value))) || isNonEmptyString(owner);
  if (!ownerOk) {
    gaps.push(
      definitionGap("missing_definition_field", "owner", "owner must name the responsible owner/domain"),
    );
  }

  const aliases = [];
  if (definition.aliases !== undefined && definition.aliases !== null) {
    if (!Array.isArray(definition.aliases) || definition.aliases.some((alias) => !isNonEmptyString(alias))) {
      gaps.push(
        definitionGap("invalid_definition_field", "aliases", "aliases must be a list of non-empty strings"),
      );
    } else {
      aliases.push(...definition.aliases);
    }
  }

  const digest = isNonEmptyString(definition.catalog_digest)
    ? definition.catalog_digest
    : isNonEmptyString(catalogDigest)
      ? catalogDigest
      : null;
  const explainable = gaps.length === 0;
  return {
    schema: DEFINITION_TRACE_SCHEMA,
    explainable,
    definition: {
      id: isNonEmptyString(definition.id) ? definition.id : null,
      version,
      title: isNonEmptyString(definition.title) ? definition.title : null,
      kind: kind ?? null,
      status: status ?? null,
      unit: isNonEmptyString(definition.unit) ? definition.unit : null,
      owner: owner ?? null,
      catalog_digest: digest,
    },
    caliber: {
      population: isNonEmptyString(definition.population) ? definition.population : null,
      numerator: isNonEmptyString(definition.numerator) ? definition.numerator : null,
      denominator: hasDenominator ? { ...denominator } : null,
      exclusions,
      null_policy: hasNullPolicy ? { ...nullPolicy } : null,
      dimensions,
      aliases,
    },
    gaps,
  };
}

/**
 * Index a published catalog's definitions by canonical id and alias. Duplicate
 * canonical ids and aliases claimed by more than one definition (or shadowing
 * another definition's canonical id) are recorded as named conflicts so a
 * legacy alias can never silently produce two calibers.
 */
export function buildDefinitionIndex(definitions = []) {
  const gaps = [];
  const byId = {};
  const aliasClaims = {};
  if (!Array.isArray(definitions)) {
    gaps.push(definitionGap("invalid_definitions_payload", "definitions", "definitions must be an array"));
    return {
      schema: DEFINITION_TRACE_SCHEMA,
      ok: false,
      by_id: {},
      aliases: {},
      alias_claims: {},
      definition_count: 0,
      gaps,
    };
  }
  for (const def of definitions) {
    if (!isObject(def) || !isNonEmptyString(def.id)) {
      gaps.push(
        definitionGap("invalid_definition_entry", "definitions", "definition entry must carry a non-empty id"),
      );
      continue;
    }
    if (byId[def.id]) {
      gaps.push(
        definitionGap(
          "duplicate_definition_id",
          "id",
          `definition id ${def.id} is published more than once in the catalog`,
        ),
      );
      continue;
    }
    byId[def.id] = def;
    if (!Array.isArray(def.aliases)) continue;
    for (const alias of def.aliases) {
      if (!isNonEmptyString(alias)) continue;
      if (!aliasClaims[alias]) aliasClaims[alias] = [];
      if (!aliasClaims[alias].includes(def.id)) aliasClaims[alias].push(def.id);
    }
  }
  const aliases = {};
  for (const [alias, owners] of Object.entries(aliasClaims)) {
    if (owners.length > 1) {
      gaps.push(
        definitionGap(
          "ambiguous_definition_alias",
          "aliases",
          `alias ${alias} is claimed by multiple definitions: ${owners.join(", ")}`,
        ),
      );
      continue;
    }
    const ownerId = owners[0];
    if (alias === ownerId) continue;
    if (byId[alias]) {
      gaps.push(
        definitionGap(
          "alias_shadows_canonical_id",
          "aliases",
          `alias ${alias} of ${ownerId} collides with canonical definition ${alias}`,
        ),
      );
      continue;
    }
    aliases[alias] = ownerId;
  }
  return {
    schema: DEFINITION_TRACE_SCHEMA,
    ok: gaps.length === 0,
    by_id: byId,
    aliases,
    alias_claims: aliasClaims,
    definition_count: Object.keys(byId).length,
    gaps,
  };
}

/**
 * Resolve a canonical definition id or a legacy id alias to the single
 * canonical definition in the published catalog. Ambiguous aliases and unknown
 * refs fail closed with named gaps; by default the resolved definition must
 * also carry an explainable caliber.
 */
export function resolveDefinitionRef(index, ref, { requireCaliber = true } = {}) {
  const result = {
    schema: DEFINITION_TRACE_SCHEMA,
    ok: false,
    resolved: false,
    ref: isNonEmptyString(ref) ? ref : null,
    matched_by: null,
    definition_id: null,
    definition_version: null,
    definition: null,
    caliber: null,
    gaps: [],
  };
  if (!index || typeof index !== "object" || !isObject(index.by_id)) {
    result.gaps.push(
      definitionGap("invalid_definition_index", "index", "definition index is missing; build it from the published catalog first"),
    );
    return result;
  }
  if (!isNonEmptyString(ref)) {
    result.gaps.push(definitionGap("missing_definition_ref", "ref", "definition id or alias must be a non-empty string"));
    return result;
  }
  let definition = index.by_id[ref] ?? null;
  let matchedBy = definition ? "id" : null;
  let resolvedId = definition ? ref : null;
  if (!definition) {
    const claims = isObject(index.alias_claims) ? index.alias_claims[ref] : null;
    if (Array.isArray(claims) && claims.length > 1) {
      result.gaps.push(
        definitionGap(
          "ambiguous_definition_alias",
          "ref",
          `alias ${ref} resolves to more than one canonical definition: ${claims.join(", ")}`,
        ),
      );
      return result;
    }
    const target = isObject(index.aliases) ? index.aliases[ref] : null;
    if (isNonEmptyString(target) && isObject(index.by_id[target])) {
      definition = index.by_id[target];
      matchedBy = "alias";
      resolvedId = target;
    }
  }
  if (!definition) {
    result.gaps.push(
      definitionGap("unknown_definition_ref", "ref", `definition id or alias not found in the published catalog: ${ref}`),
    );
    return result;
  }
  const explained = explainDefinition(definition);
  result.resolved = true;
  result.matched_by = matchedBy;
  result.definition_id = resolvedId;
  result.definition_version = explained.definition?.version ?? null;
  result.definition = explained.definition;
  result.caliber = explained.caliber;
  if (requireCaliber && !explained.explainable) {
    result.gaps.push(...explained.gaps);
    return result;
  }
  result.ok = true;
  return result;
}

/**
 * Explain one kernel snapshot through its published MetricDefinition. The
 * result is `explainable=true` only when both the snapshot is traceable and
 * the definition carries the full caliber (exclusions, denominator
 * composition, null policy, dimensions, owner, version) and their identity
 * fields agree (definition_id / definition_version / catalog_digest).
 */
export function explainSnapshotWithDefinition(snapshot, definition, { catalogDigest = null } = {}) {
  const gaps = [];
  const snap = explainSnapshot(snapshot);
  if (!snap.traceable) {
    for (const gap of snap.gaps ?? []) gaps.push(definitionGap(gap.code, gap.field, gap.detail));
  }
  if (!isObject(definition)) {
    gaps.push(
      definitionGap(
        "definition_unpublished",
        "definition",
        `snapshot ${snap.snapshot_id ?? "?"} cannot be explained without its MetricDefinition`,
      ),
    );
  }
  const explained = isObject(definition) ? explainDefinition(definition, { catalogDigest }) : null;
  if (explained && !explained.explainable) {
    for (const gap of explained.gaps) {
      gaps.push(definitionGap(gap.code, gap.field, `definition ${explained.definition?.id ?? "?"}: ${gap.detail}`));
    }
  }
  const snapshotDefinitionId = isNonEmptyString(snapshot?.definition_id) ? snapshot.definition_id : null;
  const definitionId = explained?.definition?.id ?? null;
  if (snapshotDefinitionId && definitionId && snapshotDefinitionId !== definitionId) {
    gaps.push(
      definitionGap(
        "definition_id_mismatch",
        "definition_id",
        `snapshot definition_id=${snapshotDefinitionId} but resolved definition is ${definitionId}`,
      ),
    );
  }
  const snapshotVersion = isPositiveInteger(snapshot?.definition_version) ? snapshot.definition_version : null;
  const definitionVersion = explained?.definition?.version ?? null;
  if (snapshotVersion !== null && definitionVersion !== null && snapshotVersion !== definitionVersion) {
    gaps.push(
      definitionGap(
        "definition_version_mismatch",
        "definition_version",
        `snapshot definition_version=${snapshotVersion} but published definition version=${definitionVersion}`,
      ),
    );
  }
  const snapshotDigest = isNonEmptyString(snapshot?.catalog_digest) ? snapshot.catalog_digest : null;
  const expectedDigest = isNonEmptyString(catalogDigest)
    ? catalogDigest
    : (explained?.definition?.catalog_digest ?? null);
  if (snapshotDigest && expectedDigest && snapshotDigest !== expectedDigest) {
    gaps.push(
      definitionGap(
        "catalog_digest_mismatch",
        "catalog_digest",
        `snapshot catalog_digest=${snapshotDigest} but published catalog release digest=${expectedDigest}`,
      ),
    );
  }
  const explainable = Boolean(snap.traceable && explained?.explainable && gaps.length === 0);
  return {
    schema: DEFINITION_TRACE_SCHEMA,
    explainable,
    snapshot_id: snap.snapshot_id ?? null,
    revision: snap.revision ?? null,
    bucket: isNonEmptyString(snapshot?.bucket) ? snapshot.bucket : null,
    definition_id: snapshotDefinitionId,
    definition_version: snapshotVersion,
    catalog_digest: snapshotDigest,
    window: snapshot?.window ?? null,
    value: snapshot?.value ?? null,
    quality: snap.quality ?? { status: "unavailable", gaps },
    definition: explained?.definition ?? null,
    exclusions: explained?.caliber?.exclusions ?? [],
    denominator_composition: {
      description: explained?.caliber?.denominator?.description ?? null,
      population: explained?.caliber?.population ?? null,
      numerator_rule: explained?.caliber?.numerator ?? null,
      snapshot_numerator: snapshot?.numerator ?? null,
      snapshot_denominator: snapshot?.denominator ?? null,
      sample_count: Number.isInteger(snapshot?.sample_count) ? snapshot.sample_count : null,
    },
    null_policy: explained?.caliber?.null_policy ?? null,
    owner: explained?.definition?.owner ?? null,
    unit: explained?.definition?.unit ?? null,
    source: snap.source ?? null,
    gaps,
  };
}