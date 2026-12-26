// ── Spec-Driven Harness contract (harness-contract/1) ───────────────────────
//
// A story's `harness_contract` declares the infrastructure the spec expects
// BEFORE implementation starts: required capabilities, architecture boundaries,
// legacy touchpoints that need an adapter + characterization test, invariants
// and non-goals. A change claiming that story must ship a matching
// `harness-contract.yaml` that resolves every capability (reuse a ready ledger
// entry, or declare a new tested capability), adapts every legacy touchpoint
// and names how each invariant is verified.
//
// Pure functions only: disk loading lives in scripts/lib/harness-contract-repo.js
// and the open-change gate calls evaluateHarnessContract() from
// scripts/check-product-blueprint.mjs.

export const HARNESS_CONTRACT_SCHEMA = "harness-contract/1";
export const HARNESS_CONTRACT_AUDIT_SCHEMA = "harness-contract-audit/1";
export const HARNESS_CONTRACT_FILE = "harness-contract.yaml";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(list)) {
    const s = text(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function normalizeCapabilityNeed(raw, index = 0) {
  if (typeof raw === "string") return { id: text(raw), mode: null, ref: "", tests: [] };
  if (!raw || typeof raw !== "object") return { id: "", mode: null, ref: "", tests: [], invalid: true };
  return {
    id: text(raw.id ?? raw.capability ?? raw.capability_id),
    mode: text(raw.mode ?? raw.resolution) || null,
    ref: text(raw.ref ?? raw.source),
    tests: uniqueStrings(raw.tests),
    index,
  };
}

function normalizeLegacyTouchpoint(raw, index = 0) {
  if (typeof raw === "string") return { id: text(raw), path: "", risk: "", index };
  if (!raw || typeof raw !== "object") return { id: "", path: "", risk: "", index, invalid: true };
  return {
    id: text(raw.id ?? raw.touchpoint),
    path: text(raw.path ?? raw.file),
    risk: text(raw.risk ?? raw.reason),
    adapter: text(raw.adapter ?? raw.adapter_ref ?? raw.adapterRef),
    characterization: text(raw.characterization ?? raw.characterization_test ?? raw.characterizationTest),
    index,
  };
}

function normalizeInvariant(raw, index = 0) {
  if (typeof raw === "string") return { text: text(raw), verifiedBy: "", index };
  if (!raw || typeof raw !== "object") return { text: "", verifiedBy: "", index, invalid: true };
  const value = text(raw.text ?? raw.invariant ?? raw.id ?? raw.statement);
  return {
    id: text(raw.id),
    text: value,
    verifiedBy: text(raw.verified_by ?? raw.verifiedBy ?? raw.evidence ?? raw.test),
    index,
  };
}

/** Normalize a story's `harness_contract` block. */
export function normalizeStoryContract(raw) {
  const doc = raw && typeof raw === "object" ? raw : {};
  return {
    requiredCapabilities: asArray(doc.required_capabilities ?? doc.requiredCapabilities)
      .map((c, i) => normalizeCapabilityNeed(c, i))
      .filter((c) => c.id || c.invalid),
    boundaries: uniqueStrings(doc.boundaries),
    legacyTouchpoints: asArray(doc.legacy_touchpoints ?? doc.legacyTouchpoints)
      .map((l, i) => normalizeLegacyTouchpoint(l, i))
      .filter((l) => l.id || l.path || l.invalid),
    invariants: asArray(doc.invariants).map((v, i) => normalizeInvariant(v, i)).filter((v) => v.text || v.invalid),
    nonGoals: uniqueStrings(doc.non_goals ?? doc.nonGoals),
    declared: Boolean(
      Object.keys(doc).length > 0 &&
        (asArray(doc.required_capabilities ?? doc.requiredCapabilities).length > 0 ||
          asArray(doc.boundaries).length > 0 ||
          asArray(doc.legacy_touchpoints ?? doc.legacyTouchpoints).length > 0 ||
          asArray(doc.invariants).length > 0 ||
          asArray(doc.non_goals ?? doc.nonGoals).length > 0),
    ),
  };
}

/** Normalize a change's `harness-contract.yaml`. Missing => null. */
export function normalizeChangeContract(raw) {
  if (!raw || typeof raw !== "object") return null;
  const caps = asArray(raw.capabilities ?? raw.required_capabilities ?? raw.requiredCapabilities)
    .map((c, i) => normalizeCapabilityNeed(c, i))
    .filter((c) => c.id || c.invalid);
  const legacy = asArray(raw.legacy ?? raw.legacy_touchpoints ?? raw.legacyTouchpoints)
    .map((l, i) => normalizeLegacyTouchpoint(l, i))
    .filter((l) => l.id || l.path || l.invalid);
  const inv = asArray(raw.invariants).map((v, i) => normalizeInvariant(v, i)).filter((v) => v.text || v.invalid);
  return {
    schema: text(raw.schema) || HARNESS_CONTRACT_SCHEMA,
    stories: uniqueStrings(raw.stories),
    capabilities: caps,
    legacy,
    boundariesAcknowledged: raw.boundaries_acknowledged === true || raw.boundariesAcknowledged === true,
    boundaries: uniqueStrings(raw.boundaries),
    invariants: inv,
    nonGoalsAcknowledged: raw.non_goals_acknowledged === true || raw.nonGoalsAcknowledged === true,
  };
}

export function validateChangeContractFile(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: [{ code: "HARNESS_CONTRACT_INVALID", path: HARNESS_CONTRACT_FILE, message: "文件必须是 YAML 对象" }] };
  }
  const schema = text(raw.schema);
  if (schema && schema !== HARNESS_CONTRACT_SCHEMA) {
    errors.push({ code: "HARNESS_CONTRACT_SCHEMA", path: "schema", message: `schema 必须是 ${HARNESS_CONTRACT_SCHEMA}（实际 ${schema}）` });
  }
  const normalized = normalizeChangeContract(raw);
  for (const [i, cap] of normalized.capabilities.entries()) {
    if (!ID_RE.test(cap.id)) {
      errors.push({ code: "HARNESS_CONTRACT_CAPABILITY_ID", path: `capabilities[${i}].id`, message: `能力 id「${cap.id}」不合法` });
    }
    if (cap.mode && !["reuse", "new"].includes(cap.mode)) {
      errors.push({ code: "HARNESS_CONTRACT_CAPABILITY_MODE", path: `capabilities[${i}].mode`, message: `mode 只能是 reuse 或 new（实际 ${cap.mode}）` });
    }
  }
  for (const [i, lg] of normalized.legacy.entries()) {
    if (!lg.id && !lg.path) {
      errors.push({ code: "HARNESS_CONTRACT_LEGACY_ID", path: `legacy[${i}]`, message: "legacy 条目至少要有 id 或 path" });
    }
  }
  return { ok: errors.length === 0, errors, contract: normalized };
}

/**
 * Evaluate one change against the harness_contract blocks of the stories it
 * claims. Returns ok=true with coverage=0 when none of the stories declares a
 * contract (legacy stories stay untouched).
 */
export function evaluateHarnessContract({
  changeId = "",
  archived = false,
  proposalStories = [],
  storyNone = false,
  changeContract = null,
  blueprints = [],
  capabilities = null,
} = {}) {
  const out = {
    ok: true,
    errors: [],
    warnings: [],
    required: false,
    coverage: {
      stories: 0,
      requiredCapabilities: 0,
      declaredCapabilities: 0,
      reusedCapabilities: 0,
      newCapabilities: 0,
      legacyTouchpoints: 0,
      legacyAdapted: 0,
      invariants: 0,
      invariantsVerified: 0,
    },
  };
  if (storyNone) return out;
  const wanted = uniqueStrings(proposalStories);
  if (wanted.length === 0) return out;

  const storyById = new Map();
  for (const bp of asArray(blueprints)) {
    const doc = bp?.doc && typeof bp.doc === "object" ? bp.doc : bp;
    for (const story of asArray(doc?.user_stories)) {
      const id = text(story?.id);
      if (id) storyById.set(id, story);
    }
  }

  const contracts = [];
  for (const storyId of wanted) {
    const story = storyById.get(storyId);
    if (!story) continue;
    const normalized = normalizeStoryContract(story.harness_contract);
    if (normalized.declared) contracts.push({ storyId, ...normalized });
  }
  if (contracts.length === 0) return out;
  out.required = true;
  out.coverage.stories = contracts.length;

  const cc = normalizeChangeContract(changeContract);
  const err = (code, message, details = null) =>
    out.errors.push({ code, changeId, message, ...(details ? { details } : {}) });

  if (!cc) {
    err("HARNESS_CONTRACT_MISSING", `change ${changeId} 声明了带 harness_contract 的故事，但缺少 ${HARNESS_CONTRACT_FILE}`);
    return { ...out, ok: false };
  }
  if (cc.schema && cc.schema !== HARNESS_CONTRACT_SCHEMA) {
    err("HARNESS_CONTRACT_SCHEMA", `${HARNESS_CONTRACT_FILE} schema 必须是 ${HARNESS_CONTRACT_SCHEMA}（实际 ${cc.schema}）`);
  }

  const capById = new Map();
  if (Array.isArray(capabilities)) {
    for (const cap of capabilities) {
      const id = text(cap?.id ?? cap?.capabilityId);
      if (id) capById.set(id, cap);
    }
  }
  const changeCap = new Map();
  for (const cap of cc.capabilities) {
    if (cap.invalid || !cap.id) {
      err("HARNESS_CONTRACT_CAPABILITY_INVALID", "capabilities 中存在缺少 id 或非法的条目");
      continue;
    }
    changeCap.set(cap.id, cap);
  }

  const requiredCaps = new Map();
  const legacyRequired = new Map();
  const invariantsRequired = new Map();
  let boundaries = [];
  let nonGoals = [];
  for (const c of contracts) {
    for (const need of c.requiredCapabilities) {
      if (need.id) requiredCaps.set(need.id, true);
    }
    for (const lg of c.legacyTouchpoints) {
      const key = lg.id || lg.path;
      if (key) legacyRequired.set(key, { ...lg, storyId: c.storyId });
    }
    for (const inv of c.invariants) {
      if (inv.text) invariantsRequired.set(inv.text, { ...inv, storyId: c.storyId });
    }
    boundaries.push(...c.boundaries);
    nonGoals.push(...c.nonGoals);
  }
  out.coverage.requiredCapabilities = requiredCaps.size;
  out.coverage.legacyTouchpoints = legacyRequired.size;
  out.coverage.invariants = invariantsRequired.size;

  for (const id of requiredCaps.keys()) {
    const decl = changeCap.get(id);
    if (!decl) {
      err("CAPABILITY_NOT_DECLARED", `故事需要的能力「${id}」未在 ${HARNESS_CONTRACT_FILE} 的 capabilities 中声明`, { capabilityId: id });
      continue;
    }
    out.coverage.declaredCapabilities += 1;
    if (decl.mode === "reuse") {
      if (!decl.ref) {
        err("CAPABILITY_REUSE_REF_MISSING", `能力「${id}」声明为 reuse，必须给出 ref 指向能力账本/真实产物`, { capabilityId: id });
      }
      if (Array.isArray(capabilities)) {
        const existing = capById.get(id);
        if (!existing) {
          err("CAPABILITY_NOT_READY", `能力「${id}」声明为 reuse，但能力账本里没有记录`, { capabilityId: id });
        } else if (text(existing.status) !== "ready") {
          err("CAPABILITY_NOT_READY", `能力「${id}」声明为 reuse，但账本状态是 ${text(existing.status) || "unknown"}（需要 ready）`, { capabilityId: id });
        } else {
          out.coverage.reusedCapabilities += 1;
        }
      } else {
        out.coverage.reusedCapabilities += 1;
      }
    } else if (decl.mode === "new") {
      out.coverage.newCapabilities += 1;
      if (!decl.ref || decl.tests.length === 0) {
        err("NEW_CAPABILITY_UNVERIFIED", `新能力「${id}」必须给出 ref 与至少一条 tests 证据`, { capabilityId: id });
      }
    } else {
      err("CAPABILITY_MODE_INVALID", `能力「${id}」必须声明 mode: reuse 或 mode: new`, { capabilityId: id });
    }
  }

  const changeLegacy = new Map();
  for (const lg of cc.legacy) {
    const key = lg.id || lg.path;
    if (key) changeLegacy.set(key, lg);
    if (lg.path) changeLegacy.set(lg.path, lg);
  }
  for (const [key, req] of legacyRequired.entries()) {
    const decl = changeLegacy.get(key) ?? (req.path ? changeLegacy.get(req.path) : null);
    if (!decl) {
      err("LEGACY_ADAPTER_MISSING", `遗留设施触点「${key}」(${req.path || "未声明 path"}) 缺少适配/特征化处置`, { touchpoint: key });
      continue;
    }
    let ok = true;
    if (!decl.adapter) {
      err("LEGACY_ADAPTER_MISSING", `遗留设施触点「${key}」缺少 adapter 说明`, { touchpoint: key });
      ok = false;
    }
    if (!decl.characterization) {
      err("LEGACY_CHARACTERIZATION_MISSING", `遗留设施触点「${key}」缺少 characterization 测试证据`, { touchpoint: key });
      ok = false;
    }
    if (ok) out.coverage.legacyAdapted += 1;
  }

  if (uniqueStrings(boundaries).length > 0 && !cc.boundariesAcknowledged) {
    err("BOUNDARIES_NOT_ACKNOWLEDGED", `${HARNESS_CONTRACT_FILE} 必须设置 boundaries_acknowledged: true 以确认遵守架构边界`);
  }

  const changeInv = new Map();
  for (const inv of cc.invariants) {
    if (inv.invalid || !inv.text) continue;
    changeInv.set(inv.text, inv);
    if (inv.id) changeInv.set(inv.id, inv);
  }
  for (const [invText, req] of invariantsRequired.entries()) {
    const decl = changeInv.get(invText) ?? (req.id ? changeInv.get(req.id) : null);
    if (!decl) {
      err("INVARIANT_NOT_VERIFIED", `不变量未在 ${HARNESS_CONTRACT_FILE} 的 invariants 中声明验证：${invText}`, { invariant: invText });
      continue;
    }
    if (!decl.verifiedBy) {
      err("INVARIANT_NOT_VERIFIED", `不变量「${invText}」缺少 verified_by 证据`, { invariant: invText });
      continue;
    }
    out.coverage.invariantsVerified += 1;
  }

  if (nonGoals.length > 0 && !cc.nonGoalsAcknowledged) {
    out.warnings.push({ code: "NON_GOALS_NOT_ACKNOWLEDGED", changeId, message: `${HARNESS_CONTRACT_FILE} 未确认 non_goals（建议设置 non_goals_acknowledged: true）` });
  }
  if (archived && out.errors.length > 0) {
    // Archived history is frozen debt: keep warnings/coverage, never turn an
    // old change into a new red. The caller decides how to display it.
    out.warnings.push(...out.errors.map((e) => ({ ...e, archivedDebt: true })));
  }
  out.ok = out.errors.length === 0;
  return out;
}

/** Whole-repo audit over blueprints + change declarations. */
export function buildContractAudit({ blueprints = [], changes = [], capabilities = null } = {}) {
  const storyContracts = [];
  const byBlueprintMap = new Map();
  let storyCount = 0;
  for (const bp of asArray(blueprints)) {
    const doc = bp?.doc && typeof bp.doc === "object" ? bp.doc : bp;
    const bpId = text(bp?.id ?? bp?.product ?? doc?.product) || "unknown";
    const file = bp?.file ?? bp?.rel ?? null;
    let contractStories = 0;
    let legacy = 0;
    let invariants = 0;
    for (const story of asArray(doc?.user_stories)) {
      storyCount += 1;
      const c = normalizeStoryContract(story?.harness_contract);
      if (!c.declared) continue;
      contractStories += 1;
      legacy += c.legacyTouchpoints.length;
      invariants += c.invariants.length;
      storyContracts.push({
        storyId: text(story?.id),
        blueprintId: bpId,
        requiredCapabilities: c.requiredCapabilities.map((x) => x.id).filter(Boolean),
        legacyTouchpoints: c.legacyTouchpoints.map((x) => x.id || x.path).filter(Boolean),
        invariants: c.invariants.map((x) => x.text).filter(Boolean),
        boundaries: c.boundaries.length,
      });
    }
    byBlueprintMap.set(bpId, { blueprintId: bpId, file, stories: asArray(doc?.user_stories).length, contractStories, legacyTouchpoints: legacy, invariants });
  }

  let openChanges = 0;
  let openGateFailures = 0;
  let changesWithContract = 0;
  let archivedDebt = 0;
  const openFailures = [];
  for (const row of asArray(changes)) {
    const changeId = text(row?.changeId ?? row?.id);
    const archived = row?.archived === true;
    const storyNone = row?.storyNone === true;
    const stories = asArray(row?.proposalStories ?? row?.stories).map(String);
    if (row?.contract) changesWithContract += 1;
    const gate = evaluateHarnessContract({
      changeId,
      archived,
      proposalStories: stories,
      storyNone,
      changeContract: row?.contract ?? null,
      blueprints,
      capabilities,
    });
    if (!gate.required) continue;
    if (archived) {
      if (!gate.ok) archivedDebt += 1;
      continue;
    }
    openChanges += 1;
    if (!gate.ok) {
      openGateFailures += 1;
      openFailures.push({ changeId, errors: gate.errors });
    }
  }
  const distinctCaps = new Set();
  for (const sc of storyContracts) for (const id of sc.requiredCapabilities) distinctCaps.add(id);
  return {
    schema: HARNESS_CONTRACT_AUDIT_SCHEMA,
    summary: {
      blueprints: byBlueprintMap.size,
      stories: storyCount,
      contractStories: storyContracts.length,
      requiredCapabilitiesDistinct: distinctCaps.size,
      legacyTouchpoints: storyContracts.reduce((n, s) => n + s.legacyTouchpoints.length, 0),
      invariants: storyContracts.reduce((n, s) => n + s.invariants.length, 0),
      changes: asArray(changes).length,
      changesWithContract,
      openChanges,
      openGateFailures,
      archivedDebt,
    },
    byBlueprint: [...byBlueprintMap.values()].sort((a, b) => b.contractStories - a.contractStories || a.blueprintId.localeCompare(b.blueprintId)),
    storyContracts,
    openFailures,
  };
}

export function summarizeBoardContract(audit) {
  if (!audit || audit.schema !== HARNESS_CONTRACT_AUDIT_SCHEMA) return { available: false, reason: "contract_audit_unavailable" };
  const s = audit.summary;
  return {
    available: true,
    ...s,
    gateOk: s.openGateFailures === 0,
  };
}