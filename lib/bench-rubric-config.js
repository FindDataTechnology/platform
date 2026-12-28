// ── 按域管理评测配置（product-blueprints/bench.yaml: us-bench-rubric-config）──
//
// 评测基准维护者在法 / 政 / 本体三域分别配置 rubric、prompt、temperature，
// 并能跑一次自愈流水线；每域配置独立存放、独立更新——改一域不误伤另一域。
//
// 验收场景：
//   acc-bench-rubric-1  在某域创建 prompt → 跑 self_heal_pipeline_run →
//                       返回 run_id、score、n_passed、n_criteria
//   acc-bench-rubric-2  两个域（如 legal 与 ontology）配置不同 rubric_name →
//                       对各域跑 pipeline_list → 批次列表 rubric_name 与该域
//                       配置一致，域间不串配置
//
// 诚实边界（以 2026-12-28 实读 zhiyantai MCP tools/list 为准）：
//   • 上游 self_heal_pipeline_run 只接收 contract_type / tags / stance / rubric /
//     task_desc / fill_mode / temperature / max_iterations / custom_clause_ids，
//     没有 domain 或 prompt 参数。本层在跑前用 prompt_get 校验该域配置的 prompt
//     （缺失且配置带正文时用 prompt_create 补齐），把 prompt_name 带进回执；
//     上游评判实际按 rubric + temperature 执行。
//   • 上游 pipeline_list 行没有 domain 字段（2026-12-27/28 回执均如此），也不
//     接收 domain 过滤。域归属由本层按该域配置的 rubric_name 匹配；行自带显式
//     domain 时以显式 domain 为准，显式属于本域但 rubric_name 不一致的批次进
//     mismatched，绝不静默混入；其它域的行不进本域批次列表。
//   • 两域配置同一个 rubric_name 时无法凭 rubric_name 区分归属：视图如实标
//     shared_rubric_with 且 isolation_ok=false，不把共享 rubric 伪装成独占。
//   • 配置未配齐（缺 rubric_name / prompt_name / temperature / contract_type）时
//     拒绝运行，不自动猜测默认值。

import {
  DOMAIN_LABELS,
  canonicalDomain,
  normalizeBatchRow,
  sortBatchesNewestFirst,
} from "./bench-batch-list.js";

export const DOMAIN_CONFIG_SCHEMA = "bench-domain-config/v1";
export const DOMAIN_CONFIG_STORE_SCHEMA = "bench-domain-config-store/v1";
export const DOMAIN_SELF_HEAL_SCHEMA = "bench-domain-self-heal/v1";
export const DOMAIN_PIPELINE_LIST_SCHEMA = "bench-domain-pipeline-list/v1";

/** Live zhiyantai domain key for each canonical evaluation domain. */
export const DOMAIN_LIVE_KEYS = Object.freeze({
  legal: "legal",
  gov: "gov",
  ontology: "data-ontology",
});

/** Fixed field set of one stored domain config (also the view's `fields`). */
export const DOMAIN_CONFIG_FIELDS = Object.freeze([
  "domain",
  "domain_key",
  "rubric_name",
  "prompt_name",
  "prompt_content",
  "prompt_contract_type",
  "prompt_purpose",
  "prompt_description",
  "prompt_type",
  "temperature",
  "contract_type",
  "updated_at",
]);

/** Fields a domain config MUST carry before a self-heal pipeline run. */
export const DOMAIN_CONFIG_RUN_REQUIRED = Object.freeze([
  "rubric_name",
  "prompt_name",
  "temperature",
  "contract_type",
]);

export const MIN_TEMPERATURE = 0;
export const MAX_TEMPERATURE = 2;

function hasOwn(obj, key) {
  return Object.hasOwn(obj, key);
}

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function booleanOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return null;
}

/** Validate/normalise one of the three evaluation domains (data-ontology alias ok). */
export function normalizeConfigDomain(domain) {
  const canonical = canonicalDomain(domain);
  if (!canonical) {
    throw new RangeError(
      `unknown bench domain: ${JSON.stringify(String(domain ?? ""))} ` +
        `(expected one of legal / gov / ontology)`,
    );
  }
  return canonical;
}

function validateTemperature(value) {
  if (value === null || value === undefined || value === "") {
    throw new RangeError("temperature must be a finite number");
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < MIN_TEMPERATURE || n > MAX_TEMPERATURE) {
    throw new RangeError(
      `temperature must be a finite number between ${MIN_TEMPERATURE} and ${MAX_TEMPERATURE}, got ${value}`,
    );
  }
  return n;
}

/** Empty (unconfigured) slot for one domain. */
export function emptyDomainConfig(domain) {
  const canonical = normalizeConfigDomain(domain);
  return {
    domain: canonical,
    domain_key: DOMAIN_LIVE_KEYS[canonical],
    rubric_name: null,
    prompt_name: null,
    prompt_content: null,
    prompt_contract_type: null,
    prompt_purpose: null,
    prompt_description: null,
    prompt_type: null,
    temperature: null,
    contract_type: null,
    updated_at: null,
  };
}

function normalizePromptObject(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("prompt must be a prompt name string or a prompt object");
  }
  const name = textOrNull(raw.name ?? raw.prompt_name);
  if (!name) throw new RangeError("prompt.name must be a non-empty string");
  return {
    prompt_name: name,
    prompt_content: textOrNull(raw.content),
    prompt_contract_type: textOrNull(raw.contract_type ?? raw.contractType),
    prompt_purpose: textOrNull(raw.purpose),
    prompt_description: textOrNull(raw.description),
    prompt_type: textOrNull(raw.prompt_type ?? raw.promptType),
  };
}

/**
 * Normalise a config input/update into a patch carrying only provided fields.
 * Unknown domain or invalid field values throw before any storage/network call.
 */
export function normalizeDomainConfigInput(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("domain eval config input must be an object");
  }
  const domain = normalizeConfigDomain(input.domain ?? input.domain_key);
  const patch = { domain };
  let provided = false;

  if (hasOwn(input, "rubric_name")) {
    const rubric = textOrNull(input.rubric_name);
    if (!rubric) throw new RangeError("rubric_name must be a non-empty string");
    patch.rubric_name = rubric;
    provided = true;
  }
  if (hasOwn(input, "temperature")) {
    patch.temperature = validateTemperature(input.temperature);
    provided = true;
  }
  if (hasOwn(input, "contract_type")) {
    const contractType = textOrNull(input.contract_type);
    if (!contractType) throw new RangeError("contract_type must be a non-empty string");
    patch.contract_type = contractType;
    provided = true;
  }

  if (hasOwn(input, "prompt") && input.prompt !== undefined && input.prompt !== null) {
    if (typeof input.prompt === "string") {
      const name = textOrNull(input.prompt);
      if (!name) throw new RangeError("prompt name must be a non-empty string");
      patch.prompt_name = name;
    } else {
      Object.assign(patch, normalizePromptObject(input.prompt));
    }
    provided = true;
  } else if (hasOwn(input, "prompt_name")) {
    const name = textOrNull(input.prompt_name);
    if (!name) throw new RangeError("prompt_name must be a non-empty string");
    patch.prompt_name = name;
    provided = true;
  }

  // Flat prompt metadata fields (useful when the MCP tool receives them directly).
  const flatPromptFields = [
    "prompt_content",
    "prompt_contract_type",
    "prompt_purpose",
    "prompt_description",
    "prompt_type",
  ];
  for (const field of flatPromptFields) {
    if (!hasOwn(input, field)) continue;
    patch[field] = textOrNull(input[field]);
    provided = true;
  }

  if (!provided) {
    throw new RangeError(
      "domain eval config requires at least one of rubric_name / prompt / prompt_name / " +
        "temperature / contract_type",
    );
  }
  if (
    patch.prompt_name !== undefined &&
    patch.contract_type === undefined &&
    patch.prompt_contract_type
  ) {
    patch.contract_type = patch.prompt_contract_type;
  }
  return patch;
}

/** Normalise one stored slot (all fields optional; validates types/domain). */
export function normalizeStoredDomainConfig(raw, domainHint = null) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("stored domain config must be an object");
  }
  const domain = normalizeConfigDomain(raw.domain ?? raw.domain_key ?? domainHint);
  const temperature =
    raw.temperature === null || raw.temperature === undefined
      ? null
      : validateTemperature(raw.temperature);
  return {
    domain,
    domain_key: DOMAIN_LIVE_KEYS[domain],
    rubric_name: textOrNull(raw.rubric_name),
    prompt_name: textOrNull(raw.prompt_name),
    prompt_content: textOrNull(raw.prompt_content),
    prompt_contract_type: textOrNull(raw.prompt_contract_type),
    prompt_purpose: textOrNull(raw.prompt_purpose),
    prompt_description: textOrNull(raw.prompt_description),
    prompt_type: textOrNull(raw.prompt_type),
    temperature,
    contract_type: textOrNull(raw.contract_type),
    updated_at: textOrNull(raw.updated_at),
  };
}

/**
 * Normalise a whole store document. Missing document → empty store.
 * A domain slot under an unknown key or with a mismatched `domain` throws
 * (fail closed — a corrupt slot must not silently read as "unconfigured").
 */
export function normalizeDomainConfigStoreDoc(doc) {
  if (doc === null || doc === undefined) {
    return { schema: DOMAIN_CONFIG_STORE_SCHEMA, domains: {} };
  }
  if (typeof doc !== "object" || Array.isArray(doc)) {
    throw new TypeError("bench domain config store must be an object");
  }
  if (doc.schema !== undefined && doc.schema !== DOMAIN_CONFIG_STORE_SCHEMA) {
    throw new RangeError(
      `unsupported bench domain config schema: ${JSON.stringify(doc.schema)}`,
    );
  }
  const rawDomains = doc.domains ?? {};
  if (typeof rawDomains !== "object" || Array.isArray(rawDomains)) {
    throw new TypeError("bench domain config store `domains` must be an object");
  }
  const domains = {};
  for (const [key, value] of Object.entries(rawDomains)) {
    const canonical = normalizeConfigDomain(key);
    const normalized = normalizeStoredDomainConfig(value, canonical);
    if (!normalized) continue;
    if (normalized.domain !== canonical) {
      throw new RangeError(
        `domain config slot ${canonical} carries mismatched domain ${normalized.domain}`,
      );
    }
    if (domains[canonical]) {
      throw new RangeError(`duplicate domain config slot for ${canonical}`);
    }
    domains[canonical] = normalized;
  }
  return { schema: DOMAIN_CONFIG_STORE_SCHEMA, domains };
}

/**
 * Merge a patch into an existing domain slot. Only the patched fields change;
 * the other domains are never part of this object.
 */
export function mergeDomainEvalConfig(existing, patch) {
  const domain = normalizeConfigDomain(patch?.domain ?? existing?.domain);
  if (existing && normalizeConfigDomain(existing.domain) !== domain) {
    throw new RangeError("cannot merge a domain config into another domain");
  }
  const base = existing
    ? normalizeStoredDomainConfig(existing, domain)
    : emptyDomainConfig(domain);
  const next = { ...base };
  for (const field of DOMAIN_CONFIG_FIELDS) {
    if (field === "domain" || field === "domain_key" || field === "updated_at") continue;
    if (hasOwn(patch, field)) next[field] = patch[field];
  }
  if (hasOwn(patch, "updated_at")) next.updated_at = textOrNull(patch.updated_at);
  return next;
}

/** Missing fields that keep a domain config from running the self-heal pipeline. */
export function missingDomainConfigFields(config) {
  const missing = [];
  if (!config) return [...DOMAIN_CONFIG_RUN_REQUIRED];
  for (const field of DOMAIN_CONFIG_RUN_REQUIRED) {
    const value = config[field];
    if (field === "temperature") {
      if (typeof value !== "number" || !Number.isFinite(value)) missing.push(field);
      continue;
    }
    if (value === null || value === undefined || String(value).trim() === "") {
      missing.push(field);
    }
  }
  return missing;
}

/**
 * Read-face of one domain config: fixed field set + `configured` flag + named
 * missing fields + `shared_rubric_with` when another domain uses the same rubric.
 */
export function domainConfigView(config, { allConfigs = [] } = {}) {
  const domain = normalizeConfigDomain(config?.domain ?? "legal");
  const normalized = config
    ? normalizeStoredDomainConfig(config, domain)
    : emptyDomainConfig(domain);
  const missing = missingDomainConfigFields(normalized);
  const sharedRubricWith =
    normalized.rubric_name
      ? allConfigs
          .filter(
            (other) =>
              other &&
              other.domain !== normalized.domain &&
              textOrNull(other.rubric_name) === normalized.rubric_name,
          )
          .map((other) => other.domain)
          .sort()
      : [];
  return {
    schema: DOMAIN_CONFIG_SCHEMA,
    fields: [...DOMAIN_CONFIG_FIELDS],
    ...normalized,
    label: DOMAIN_LABELS[normalized.domain],
    prompt: {
      name: normalized.prompt_name,
      content: normalized.prompt_content,
      contract_type: normalized.prompt_contract_type,
      purpose: normalized.prompt_purpose,
      description: normalized.prompt_description,
      prompt_type: normalized.prompt_type,
    },
    configured: missing.length === 0,
    missing_fields: missing,
    shared_rubric_with: sharedRubricWith,
  };
}

/**
 * Build the exact `self_heal_pipeline_run` arguments for one domain.
 * Domain config is authoritative: caller-supplied rubric / temperature /
 * contract_type that disagree are refused instead of silently overriding.
 */
export function buildSelfHealRunArgs(config, overrides = {}) {
  const domain = normalizeConfigDomain(config?.domain);
  const missing = missingDomainConfigFields(config);
  if (missing.length) {
    throw new RangeError(
      `domain ${domain} eval config incomplete: missing ${missing.join(", ")}`,
    );
  }
  const suppliedRubric =
    overrides.rubric ?? overrides.rubric_name ?? undefined;
  if (suppliedRubric !== undefined && String(suppliedRubric).trim() !== config.rubric_name) {
    throw new RangeError(
      `domain ${domain} rubric is fixed by config (${config.rubric_name}); ` +
        `refusing override ${JSON.stringify(String(suppliedRubric))}`,
    );
  }
  if (overrides.temperature !== undefined) {
    const temp = validateTemperature(overrides.temperature);
    if (temp !== config.temperature) {
      throw new RangeError(
        `domain ${domain} temperature is fixed by config (${config.temperature}); ` +
          `refusing override ${temp}`,
      );
    }
  }
  const suppliedContractType = overrides.contract_type ?? overrides.contractType;
  if (
    suppliedContractType !== undefined &&
    String(suppliedContractType).trim() !== config.contract_type
  ) {
    throw new RangeError(
      `domain ${domain} contract_type is fixed by config (${config.contract_type}); ` +
        `refusing override ${JSON.stringify(String(suppliedContractType))}`,
    );
  }
  const args = {
    contract_type: config.contract_type,
    rubric: config.rubric_name,
    temperature: config.temperature,
  };
  if (overrides.tags !== undefined && overrides.tags !== null) args.tags = overrides.tags;
  if (overrides.stance !== undefined && overrides.stance !== null) args.stance = overrides.stance;
  if (overrides.task_desc !== undefined && overrides.task_desc !== null) {
    args.task_desc = overrides.task_desc;
  }
  if (overrides.fill_mode !== undefined && overrides.fill_mode !== null) {
    args.fill_mode = overrides.fill_mode;
  }
  if (overrides.max_iterations !== undefined && overrides.max_iterations !== null) {
    const n = Number(overrides.max_iterations);
    if (!Number.isInteger(n) || n < 1) {
      throw new RangeError(`max_iterations must be a positive integer, got ${overrides.max_iterations}`);
    }
    args.max_iterations = n;
  }
  if (overrides.custom_clause_ids !== undefined && overrides.custom_clause_ids !== null) {
    if (!Array.isArray(overrides.custom_clause_ids)) {
      throw new RangeError("custom_clause_ids must be an array of integers");
    }
    args.custom_clause_ids = overrides.custom_clause_ids.map((id) => {
      const n = Number(id);
      if (!Number.isInteger(n)) {
        throw new RangeError(`custom_clause_ids must contain integers, got ${id}`);
      }
      return n;
    });
  }
  return args;
}

function unwrapResultObject(raw) {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    throw new TypeError("expected a result object, got an array");
  }
  if (typeof raw !== "object") throw new TypeError("expected a result object");
  if (raw.result && typeof raw.result === "object" && !Array.isArray(raw.result)) {
    return raw.result;
  }
  return raw;
}

/**
 * Normalise the upstream `self_heal_pipeline_run` answer to the acceptance
 * shape: `run_id` (upstream calls it `pipeline_run_id`), `score`, `n_passed`,
 * `n_criteria`, plus `max_score`, `all_pass`, `iteration`, `eval_run_id` and
 * the domain's rubric / prompt / temperature identity.
 */
export function normalizeDomainSelfHealReceipt(raw, { domain, config } = {}) {
  const canonical = normalizeConfigDomain(domain ?? config?.domain);
  const record = unwrapResultObject(raw);
  if (!record) {
    throw new RangeError("self_heal_pipeline_run returned no result object");
  }
  const runId = record.pipeline_run_id ?? record.run_id ?? record.pipelineRunId;
  if (runId === null || runId === undefined || runId === "") {
    throw new RangeError(
      "self_heal_pipeline_run result missing run_id (pipeline_run_id)",
    );
  }
  const fillTemperature = numberOrNull(
    record.fill_temperature ?? record.fillTemperature ?? record.temperature,
  );
  return {
    schema: DOMAIN_SELF_HEAL_SCHEMA,
    domain: canonical,
    run_id: runId,
    pipeline_run_id: runId,
    eval_run_id: numberOrNull(record.eval_run_id ?? record.evalRunId),
    rubric_name: textOrNull(record.rubric_name) ?? textOrNull(config?.rubric_name),
    prompt_name: textOrNull(record.prompt_name) ?? textOrNull(config?.prompt_name),
    temperature: fillTemperature ?? numberOrNull(config?.temperature),
    score: numberOrNull(record.score),
    max_score: numberOrNull(record.max_score ?? record.maxScore),
    n_passed: numberOrNull(record.n_passed ?? record.nPassed),
    n_criteria: numberOrNull(record.n_criteria ?? record.nCriteria),
    all_pass: booleanOrNull(record.all_pass ?? record.allPass),
    iteration: numberOrNull(record.iteration),
    summary: typeof record.summary === "string" ? record.summary : null,
    actions_taken: Array.isArray(record.actions_taken) ? record.actions_taken : [],
    recommendations: Array.isArray(record.recommendations) ? record.recommendations : [],
  };
}

function normalizeDomainBatchRow(raw) {
  const base = normalizeBatchRow(raw);
  return {
    ...base,
    stance: textOrNull(raw.stance),
    iteration: numberOrNull(raw.iteration),
    eval_run_id: numberOrNull(raw.eval_run_id ?? raw.evalRunId),
    all_pass: booleanOrNull(raw.all_pass ?? raw.allPass),
    fill_temperature: numberOrNull(raw.fill_temperature ?? raw.fillTemperature),
  };
}

/**
 * Filter `pipeline_list` rows to one domain's configured rubric (acc-bench-rubric-2).
 *
 * Attribution rules:
 *   • row carries an explicit domain → that wins; other domains' rows never enter
 *     this domain's list even if their rubric_name happens to match;
 *   • row has no domain field (today's live shape) → matches only when its
 *     rubric_name equals this domain's configured rubric_name;
 *   • explicit this-domain row with a different rubric_name → `mismatched`
 *     (counted, never silently mixed into `batches`);
 *   • another domain configured with the same rubric_name → listed in
 *     `shared_rubric_with` and `isolation_ok=false` (attribution is ambiguous).
 */
export function buildDomainPipelineListView(rawRows, config, { siblingConfigs = [] } = {}) {
  if (!Array.isArray(rawRows)) {
    throw new TypeError("buildDomainPipelineListView expects an array of batch rows");
  }
  const domain = normalizeConfigDomain(config?.domain);
  const rubricName = textOrNull(config?.rubric_name);
  if (!rubricName) {
    throw new RangeError(
      `domain ${domain} has no rubric_name configured; refusing to filter pipeline_list`,
    );
  }
  const sharedRubricWith = siblingConfigs
    .filter(
      (other) =>
        other &&
        normalizeConfigDomain(other.domain) !== domain &&
        textOrNull(other.rubric_name) === rubricName,
    )
    .map((other) => normalizeConfigDomain(other.domain))
    .sort();

  const selected = [];
  const mismatched = [];
  let excludedOtherDomain = 0;
  let excludedOtherRubric = 0;

  for (const raw of rawRows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const normalized = normalizeDomainBatchRow(raw);
    const explicitDomain = canonicalDomain(
      raw.domain ?? raw.domain_key ?? raw.domainKey ?? raw.ruling_domain_path,
    );
    if (explicitDomain !== null && explicitDomain !== domain) {
      excludedOtherDomain += 1;
      continue;
    }
    if (explicitDomain === domain) {
      if (normalized.rubric_name === rubricName) selected.push(normalized);
      else {
        mismatched.push({
          ...normalized,
          domain,
          expected_rubric_name: rubricName,
          mismatch: "rubric_name_mismatch",
        });
      }
      continue;
    }
    // No explicit domain: today's live pipeline_list rows land here.
    if (normalized.rubric_name === rubricName) {
      selected.push({ ...normalized, domain });
    } else {
      excludedOtherRubric += 1;
    }
  }

  const batches = sortBatchesNewestFirst(selected);
  // isolation_ok is about cross-domain separation: batches never mix another
  // domain's rows, and no sibling domain shares this rubric_name. Same-domain
  // rubric mismatches are reported separately via mismatched_count.
  const isolationOk = sharedRubricWith.length === 0;
  const noteParts = [];
  if (isolationOk) {
    noteParts.push("批次按该域配置的 rubric_name 归属，未混入其它域批次");
  } else {
    noteParts.push(
      `rubric_name ${rubricName} 同时配置在 ${sharedRubricWith.join(" / ")}：无法凭 rubric_name 区分域归属`,
    );
  }
  if (mismatched.length) {
    noteParts.push(
      `${mismatched.length} 条显式属于本域的批次 rubric_name 与配置不一致（已列 mismatched，未混入 batches）`,
    );
  }
  return {
    schema: DOMAIN_PIPELINE_LIST_SCHEMA,
    domain,
    domain_key: DOMAIN_LIVE_KEYS[domain],
    label: DOMAIN_LABELS[domain],
    configured_rubric_name: rubricName,
    rubric_name: rubricName,
    count: batches.length,
    batches,
    mismatched,
    mismatched_count: mismatched.length,
    excluded_other_domain_count: excludedOtherDomain,
    excluded_other_rubric_count: excludedOtherRubric,
    shared_rubric_with: sharedRubricWith,
    isolation_ok: isolationOk,
    note: noteParts.join("；"),
  };
}