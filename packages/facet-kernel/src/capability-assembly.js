// ── Capability assembly (capability-set/1) ─────────────────────────────────
//
// 能力集装配：从「能力原子清单」按目标 + 角色 + 权限 + 预算装配出一个最小充分
// 集，并固化成带摘要的快照。纯函数、零 IO、零缓存——与 capability.js /
// pack-pillars.js 同一条纪律：宿主侧负责读包（filesystem / DB），本模块只认
// manifest 形状与 catalog 数组。
//
// 为什么要有这一层（2026-12-25 用户定调）：
//   · 过去团队靠「一套写死的 skills + MCP」预编译，能力供给与组织编制绑死：
//     新目标只能新开团队，上下文整包塞入，也攒不出「这套能力对这类目标管不
//     管用」的数据；
//   · 目标模型是三层解耦：资源库（能力原子：skill / mcp / knowledge / tool）
//     → 能力集（按目标编译、会话级）→ 团队（角色 + 治理 + 验收）。
//
// 本模块就是中间那层的最小机制，只做四件事：
//   1. 清单化：校验 pack manifest 的 `capabilities[]` 声明（validate…）；
//   2. 派生：没声明的存量 skills / mcpServers 也派生为原子（origin=derived），
//      让旧包不用改 manifest 就能进装配池；
//   3. 装配：resolveCapabilitySet —— 必要项（显式 required + 角色声明 + 依赖
//      闭包）必选；可选按命中分 / 历史效用 / 成本排序，在预算与可选上限内贪心
//      纳入；未入选的留一行目录指针（deferred），权限拒绝单列（excluded）。
//      权限默认不授予（fail-closed）：声明了 permissions 的原子缺授权就选不进来；
//   4. 快照：带 sha256 摘要的 capability-set/1 快照；同一份输入装配结果稳定，
//      摘要可校验（verifyCapabilitySetSnapshot），work 卡可携带它落记录，
//      供后续「装配集 ↔ 结果」统计。
//
// 边界（v0，诚实声明）：
//   · cost 是声明的上下文占用估值（宿主可从 skill 文件大小估，见
//     lib/capability-catalog.js），不是实测 token；有实测数据后再替换；
//   · stats 只是可选的排序输入，本模块不读库、不写库；
//   · 本模块不做 RBAC 裁决——permissions 是调用方（宿主）裁定后传进来的
//     「已授权动作名」，or "*"。

import { createHash } from "node:crypto";

export const CAPABILITY_SET_SCHEMA = "capability-set/1";
export const CAPABILITY_KINDS = Object.freeze(["skill", "mcp", "knowledge", "tool", "api", "rbac"]);
export const CAPABILITY_DECL_ID_RE = /^[a-z0-9][a-z0-9:._-]{0,79}$/;
export const CAPABILITY_DECL_KEYS = Object.freeze([
  "id",
  "kind",
  "ref",
  "summary",
  "provides",
  "triggers",
  "requires",
  "cost",
  "permissions",
  "verifiers",
  "roles",
  "binding",
  "ledgerId",
]);
export const CAPABILITY_LEDGER_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;
export const CAPABILITY_LIMITS = Object.freeze({
  maxDeclarations: 64,
  maxTermsPerList: 16,
  maxTermChars: 80,
  maxSummaryChars: 200,
  maxRefChars: 128,
  maxCostTokens: 200_000,
});
// 2026-12-31 recalibration 8000 → 12000: tide-guide core closure (tide-explore 1926 +
// tide-goal 1732 + tide-flow 4699 = 8357) outgrew the old default and deferred tide-flow.
export const DEFAULT_TOKEN_BUDGET = 12000;
export const DEFAULT_ATOM_COST_TOKENS = 600;
export const DEFAULT_MAX_OPTIONAL = 8;
export const DEFERRED_REASONS = Object.freeze(["no_match", "budget", "max_optional"]);
export const EXCLUDED_REASONS = Object.freeze(["permission"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function assemblyError(code, message, details = {}) {
  const err = new Error(message);
  err.code = code;
  err.details = details;
  return err;
}

function pushError(errors, error, entry, code) {
  errors.push({ error, ...(entry ? { entry } : {}), ...(code ? { code } : {}) });
}

function normalizeTerms(raw, { field, entry, errors, max = CAPABILITY_LIMITS.maxTermsPerList }) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    pushError(errors, `${entry}.${field} must be an array of strings`, `${entry}.${field}`, "capability_field_invalid");
    return [];
  }
  if (raw.length > max) {
    pushError(errors, `${entry}.${field} has ${raw.length} entries (at most ${max})`, `${entry}.${field}`, "capability_field_invalid");
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && i < max; i += 1) {
    const item = raw[i];
    if (typeof item !== "string" || !item.trim() || item.trim().length > CAPABILITY_LIMITS.maxTermChars) {
      pushError(errors, `${entry}.${field}[${i}] must be a non-empty string of at most ${CAPABILITY_LIMITS.maxTermChars} chars`, `${entry}.${field}[${i}]`, "capability_field_invalid");
      continue;
    }
    const term = item.trim();
    if (seen.has(term)) continue;
    seen.add(term);
    out.push(term);
  }
  return out;
}

function manifestSkillNames(manifest) {
  const skills = Array.isArray(manifest?.skills) ? manifest.skills : [];
  return skills
    .map((s) => (typeof s === "string" ? s : s?.name))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
}

function manifestMcpNames(manifest) {
  const servers = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [];
  return servers
    .map((s) => (typeof s === "string" ? s : s?.registryName))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
}

/**
 * Validate a manifest's `capabilities[]` section. Returns error objects in the
 * same `{error, entry?, code}` shape as lib/pack-manifest.js so both gates can
 * push them straight into their own error arrays — one definition, two gates.
 *
 * `manifest` is optional: when present, a `kind: "skill"` declaration must name
 * an actually declared skill and `kind: "mcp"` an actually declared mcpServer
 * (a declaration may only describe resources the pack really ships).
 */
export function validateCapabilityDeclarations(list, { manifest = null } = {}) {
  const errors = [];
  if (!Array.isArray(list)) {
    pushError(errors, "capabilities must be an array", "capabilities", "capability_section_invalid");
    return errors;
  }
  if (list.length > CAPABILITY_LIMITS.maxDeclarations) {
    pushError(errors, `capabilities has ${list.length} entries (at most ${CAPABILITY_LIMITS.maxDeclarations})`, "capabilities", "capability_section_invalid");
  }
  const skills = manifest ? new Set(manifestSkillNames(manifest)) : null;
  const mcps = manifest ? new Set(manifestMcpNames(manifest)) : null;
  const ids = new Set();
  const requiresRefs = [];
  for (let i = 0; i < list.length; i += 1) {
    const entry = `capabilities[${i}]`;
    const decl = list[i];
    if (!isPlainObject(decl)) {
      pushError(errors, `${entry} must be an object`, entry, "capability_decl_invalid");
      continue;
    }
    for (const key of Object.keys(decl)) {
      if (!CAPABILITY_DECL_KEYS.includes(key)) {
        pushError(errors, `${entry} has unknown key '${key}' (allowed: ${CAPABILITY_DECL_KEYS.join(", ")})`, `${entry}.${key}`, "capability_decl_unknown_key");
      }
    }
    if (typeof decl.id !== "string" || !CAPABILITY_DECL_ID_RE.test(decl.id)) {
      pushError(errors, `${entry}.id must match ${CAPABILITY_DECL_ID_RE}`, `${entry}.id`, "capability_id_invalid");
    } else if (ids.has(decl.id)) {
      pushError(errors, `${entry}.id '${decl.id}' is declared twice`, `${entry}.id`, "capability_id_duplicate");
    } else {
      ids.add(decl.id);
    }
    if (!CAPABILITY_KINDS.includes(decl.kind)) {
      pushError(errors, `${entry}.kind must be one of ${CAPABILITY_KINDS.join(" / ")}`, `${entry}.kind`, "capability_kind_invalid");
    }
    if (typeof decl.ref !== "string" || !decl.ref.trim() || decl.ref.trim().length > CAPABILITY_LIMITS.maxRefChars) {
      pushError(errors, `${entry}.ref must be a non-empty string of at most ${CAPABILITY_LIMITS.maxRefChars} chars`, `${entry}.ref`, "capability_ref_invalid");
    } else if (decl.kind === "skill" && skills && !skills.has(decl.ref.trim())) {
      pushError(errors, `${entry}.ref '${decl.ref}' is not a skill declared in manifest.skills`, `${entry}.ref`, "capability_ref_unresolved");
    } else if (decl.kind === "mcp" && mcps && !mcps.has(decl.ref.trim())) {
      pushError(errors, `${entry}.ref '${decl.ref}' is not an mcpServer declared in manifest.mcpServers`, `${entry}.ref`, "capability_ref_unresolved");
    }
    if (decl.summary !== undefined && (typeof decl.summary !== "string" || !decl.summary.trim() || decl.summary.length > CAPABILITY_LIMITS.maxSummaryChars)) {
      pushError(errors, `${entry}.summary must be a non-empty string of at most ${CAPABILITY_LIMITS.maxSummaryChars} chars`, `${entry}.summary`, "capability_summary_invalid");
    }
    normalizeTerms(decl.provides, { field: "provides", entry, errors });
    normalizeTerms(decl.triggers, { field: "triggers", entry, errors });
    normalizeTerms(decl.permissions, { field: "permissions", entry, errors });
    normalizeTerms(decl.verifiers, { field: "verifiers", entry, errors });
    normalizeTerms(decl.roles, { field: "roles", entry, errors });
    if (decl.binding !== undefined) {
      if (!isPlainObject(decl.binding) || Object.keys(decl.binding).length > 16) {
        pushError(errors, `${entry}.binding must be an object with at most 16 keys (api endpoint / rbac resource descriptor)`, `${entry}.binding`, "capability_binding_invalid");
      }
    }
    if (decl.ledgerId !== undefined) {
      if (typeof decl.ledgerId !== "string" || !CAPABILITY_LEDGER_REF_RE.test(decl.ledgerId.trim())) {
        pushError(errors, `${entry}.ledgerId must be a capability-ledger id (2-80 chars: letters digits . _ : -)`, `${entry}.ledgerId`, "capability_ledger_id_invalid");
      }
    }
    const requires = normalizeTerms(decl.requires, { field: "requires", entry, errors });
    for (const req of requires) {
      if (typeof decl.id === "string" && req === decl.id) {
        pushError(errors, `${entry}.requires references itself`, `${entry}.requires`, "capability_requires_invalid");
        continue;
      }
      requiresRefs.push({ entry: `${entry}.requires`, req });
    }
    if (decl.cost !== undefined) {
      if (!Number.isInteger(decl.cost) || decl.cost <= 0 || decl.cost > CAPABILITY_LIMITS.maxCostTokens) {
        pushError(errors, `${entry}.cost must be a positive integer <= ${CAPABILITY_LIMITS.maxCostTokens}`, `${entry}.cost`, "capability_cost_invalid");
      }
    }
  }
  for (const { entry, req } of requiresRefs) {
    if (!ids.has(req)) {
      pushError(errors, `${entry} references unknown capability '${req}' (must be declared in the same capabilities[])`, entry, "capability_requires_unresolved");
    }
  }
  return errors;
}

/**
 * Expand a pack manifest into capability atoms.
 *
 * Declared atoms (manifest.capabilities[]) come first and are authoritative:
 * `origin: "declared"`. Then every remaining declared skill / mcpServer becomes
 * a minimal atom (`origin: "derived"`) so existing packs join the pool without
 * editing their manifest. Atoms not declared carry no triggers / permissions /
 * roles / cost — they can still be matched by name and provide a fallback
 * pointer; they will not outrank a declared atom.
 *
 * `requires` are normalized to full atom ids (`<packId>:<localId>`).
 */
export function capabilityAtomsFromManifest(manifest, { packId = null } = {}) {
  const pack = String(packId ?? manifest?.id ?? "").trim() || "pack";
  const atoms = [];
  const usedLocalIds = new Set();
  const declaredById = new Map();
  const declaredRefs = new Set();

  const declared = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  for (const decl of declared) {
    if (!isPlainObject(decl) || typeof decl.id !== "string" || !CAPABILITY_DECL_ID_RE.test(decl.id)) continue;
    if (!CAPABILITY_KINDS.includes(decl.kind)) continue;
    declaredById.set(decl.id, decl);
  }
  for (const [localId, decl] of declaredById) {
    const ref = String(decl.ref ?? localId).trim();
    const summary = typeof decl.summary === "string" && decl.summary.trim() ? decl.summary.trim() : `${decl.kind}: ${ref}`;
    const requires = (Array.isArray(decl.requires) ? decl.requires : [])
      .filter((r) => typeof r === "string" && r.trim() && r.trim() !== localId)
      .map((r) => (r.includes(":") ? r : `${pack}:${r.trim()}`));
    atoms.push({
      id: `${pack}:${localId}`,
      pack,
      localId,
      kind: decl.kind,
      ref,
      summary,
      provides: Array.isArray(decl.provides) ? decl.provides.map((s) => String(s).trim()).filter(Boolean) : [],
      triggers: Array.isArray(decl.triggers) ? decl.triggers.map((s) => String(s).trim()).filter(Boolean) : [],
      requires: [...new Set(requires)],
      cost: Number.isInteger(decl.cost) && decl.cost > 0 ? decl.cost : null,
      permissions: Array.isArray(decl.permissions) ? decl.permissions.map((s) => String(s).trim()).filter(Boolean) : [],
      verifiers: Array.isArray(decl.verifiers) ? decl.verifiers.map((s) => String(s).trim()).filter(Boolean) : [],
      roles: Array.isArray(decl.roles) ? decl.roles.map((s) => String(s).trim()).filter(Boolean) : [],
      binding: isPlainObject(decl.binding) ? decl.binding : null,
      ...(typeof decl.ledgerId === "string" && decl.ledgerId.trim() ? { ledgerId: decl.ledgerId.trim() } : {}),
      origin: "declared",
    });
    usedLocalIds.add(localId);
    if (decl.kind === "skill") declaredRefs.add(`skill:${ref}`);
    if (decl.kind === "mcp") declaredRefs.add(`mcp:${ref}`);
  }

  const uniqueLocalId = (candidate, fallbackPrefix) => {
    let local = candidate;
    if (!CAPABILITY_DECL_ID_RE.test(local)) {
      local = `${fallbackPrefix}-${local.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "item"}`.slice(0, 78);
    }
    if (!usedLocalIds.has(local)) {
      usedLocalIds.add(local);
      return local;
    }
    let n = 2;
    while (usedLocalIds.has(`${local}-${n}`)) n += 1;
    const next = `${local}-${n}`;
    usedLocalIds.add(next);
    return next;
  };

  const skills = Array.isArray(manifest?.skills) ? manifest.skills : [];
  for (const skill of skills) {
    const name = typeof skill === "string" ? skill : skill?.name;
    if (typeof name !== "string" || !name.trim()) continue;
    const ref = name.trim();
    if (declaredRefs.has(`skill:${ref}`)) continue;
    const description = typeof skill === "object" && typeof skill?.description === "string" ? skill.description.trim() : "";
    const localId = uniqueLocalId(ref, "skill");
    atoms.push({
      id: `${pack}:${localId}`,
      pack,
      localId,
      kind: "skill",
      ref,
      summary: description ? description.slice(0, CAPABILITY_LIMITS.maxSummaryChars) : `skill: ${ref}`,
      provides: [ref],
      triggers: [],
      requires: [],
      cost: null,
      permissions: [],
      verifiers: [],
      roles: [],
      origin: "derived",
    });
  }

  const servers = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [];
  for (const server of servers) {
    const registryName = typeof server === "string" ? server : server?.registryName;
    if (typeof registryName !== "string" || !registryName.trim()) continue;
    const ref = registryName.trim();
    if (declaredRefs.has(`mcp:${ref}`)) continue;
    const localId = uniqueLocalId(`mcp.${ref}`, "mcp");
    atoms.push({
      id: `${pack}:${localId}`,
      pack,
      localId,
      kind: "mcp",
      ref,
      summary: `MCP: ${ref}`,
      provides: [ref],
      triggers: [],
      requires: [],
      cost: null,
      permissions: [],
      verifiers: [],
      roles: [],
      origin: "derived",
    });
  }

  return atoms;
}

// ── Matching & scoring ─────────────────────────────────────────────────────

function termHits(goalLower, term) {
  const t = String(term ?? "").trim().toLowerCase();
  if (!t) return false;
  // Latin/digit terms match on word boundaries so `goal` never hits `goalkeeper`.
  if (/^[a-z0-9._:-]+$/.test(t)) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(goalLower);
  }
  return goalLower.includes(t);
}

/** Integer match score of one atom against the goal text (0 = no match). */
export function scoreCapabilityAtom(goal, atom) {
  const goalLower = String(goal ?? "").toLowerCase();
  let score = 0;
  for (const t of Array.isArray(atom?.triggers) ? atom.triggers : []) if (termHits(goalLower, t)) score += 3;
  for (const t of Array.isArray(atom?.provides) ? atom.provides : []) if (termHits(goalLower, t)) score += 2;
  if (atom?.localId && termHits(goalLower, atom.localId)) score += 1;
  if (atom?.id && termHits(goalLower, atom.id)) score += 1;
  return score;
}

export function atomCost(atom) {
  return Number.isFinite(atom?.cost) && atom.cost > 0 ? Math.floor(atom.cost) : DEFAULT_ATOM_COST_TOKENS;
}

/** Laplace-smoothed success rate: (passes + 1) / (attempts + 2); no data ⇒ 0.5. */
function utilityOf(atom, stats) {
  const row = stats && typeof stats === "object" ? stats[atom.id] : null;
  const attempts = Number(row?.attempts);
  const passes = Number(row?.passes);
  if (!Number.isFinite(attempts) || !Number.isFinite(passes) || attempts <= 0) return 0.5;
  return (Math.max(0, Math.min(passes, attempts)) + 1) / (attempts + 2);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

/**
 * Stable digest of a capability set: schema + goal + role + budget cap +
 * catalog digest + every field of the selected atoms (in selection order).
 * Hashing the full selected entry (including why/score/summary/pack) means
 * tampering ANY field of a selected entry — not only its cost or identity — is
 * caught by verifyCapabilitySetSnapshot. Two assemblies with the same inputs
 * hash the same; a changed shortlist, catalog, budget or goal does not.
 */
export function capabilitySetDigest(set) {
  const core = {
    schema: set?.schema ?? CAPABILITY_SET_SCHEMA,
    goal: String(set?.goal ?? ""),
    role: set?.role ?? null,
    budget: { maxTokens: set?.budget?.maxTokens ?? null },
    catalogDigest: set?.catalogDigest ?? null,
    selected: (Array.isArray(set?.selected) ? set.selected : []).map((s) => ({
      id: s?.id ?? null,
      pack: s?.pack ?? null,
      kind: s?.kind ?? null,
      ref: s?.ref ?? null,
      summary: s?.summary ?? null,
      cost: s?.cost ?? null,
      why: s?.why ?? null,
      score: s?.score ?? null,
      ...(typeof s?.ledgerId === "string" && s.ledgerId ? { ledgerId: s.ledgerId } : {}),
    })),
  };
  return sha256(canonicalJson(core));
}

export function catalogDigestOf(atoms) {
  const lines = atoms
    .map((a) => `${a.id}@${atomCost(a)}`)
    .sort();
  return sha256(lines.join("\n"));
}

export const REGISTRY_VERSION_SCHEMA = "registry-version/1";

function sortedStrings(raw) {
  return [...new Set((Array.isArray(raw) ? raw : []).map(String))].sort();
}

/**
 * Canonical registry-atom projection used by registryDigestOf and the ADM
 * registry diff: same fields, same sorted arrays, sorted by id. Pure.
 */
export function normalizeRegistryAtoms(atoms) {
  const list = (Array.isArray(atoms) ? atoms : []).map((raw) => {
    const a = raw && typeof raw === "object" ? raw : {};
    return {
      id: String(a.id ?? ""),
      pack: a.pack ?? null,
      localId: a.localId ?? null,
      kind: a.kind ?? null,
      ref: a.ref ?? null,
      summary: a.summary ?? null,
      provides: sortedStrings(a.provides),
      triggers: sortedStrings(a.triggers),
      requires: sortedStrings(a.requires),
      roles: sortedStrings(a.roles),
      permissions: sortedStrings(a.permissions),
      verifiers: sortedStrings(a.verifiers),
      cost: atomCost(a),
      origin: a.origin ?? null,
    };
  });
  list.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return list;
}

/**
 * Full-field capability registry version (registry-version/1).
 * catalogDigest only hashes `id@cost` so snapshot selection stays stable when a
 * trigger or summary is edited; this digest is the opposite contract — it
 * changes whenever ANY declared field of ANY atom changes (summary, triggers,
 * provides, requires, roles, permissions, verifiers, origin, cost), so a
 * decision dataset or trained adapter can be bound to the exact ability
 * registry it was built from. Pure: no IO, deterministic ordering.
 */
export function registryDigestOf(atoms) {
  const list = normalizeRegistryAtoms(atoms);
  return {
    schema: REGISTRY_VERSION_SCHEMA,
    digest: sha256(canonicalJson({ schema: REGISTRY_VERSION_SCHEMA, atoms: list })),
    atomCount: list.length,
  };
}

/**
 * Verify a capability-set snapshot carried on a work card / stored in a record:
 * shape + digest integrity. Never trusts the stored digest blindly.
 */
export function verifyCapabilitySetSnapshot(snapshot) {
  const errors = [];
  if (!isPlainObject(snapshot)) return { ok: false, errors: ["capabilitySet must be an object"] };
  if (snapshot.schema !== CAPABILITY_SET_SCHEMA) errors.push(`capabilitySet.schema must be '${CAPABILITY_SET_SCHEMA}'`);
  if (typeof snapshot.goal !== "string" || !snapshot.goal.trim()) errors.push("capabilitySet.goal must be a non-empty string");
  if (snapshot.role !== null && snapshot.role !== undefined && typeof snapshot.role !== "string") errors.push("capabilitySet.role must be a string or null");
  if (!Array.isArray(snapshot.selected)) errors.push("capabilitySet.selected must be an array");
  else {
    snapshot.selected.forEach((s, i) => {
      if (!isPlainObject(s)) {
        errors.push(`capabilitySet.selected[${i}] must be an object`);
        return;
      }
      if (typeof s.id !== "string" || !s.id) errors.push(`capabilitySet.selected[${i}].id must be a non-empty string`);
      if (!CAPABILITY_KINDS.includes(s.kind)) errors.push(`capabilitySet.selected[${i}].kind must be one of ${CAPABILITY_KINDS.join(" / ")}`);
      if (typeof s.ref !== "string" || !s.ref) errors.push(`capabilitySet.selected[${i}].ref must be a non-empty string`);
      if (!Number.isInteger(s.cost) || s.cost < 0) errors.push(`capabilitySet.selected[${i}].cost must be a non-negative integer`);
      if (s.ledgerId !== undefined && (typeof s.ledgerId !== "string" || !CAPABILITY_LEDGER_REF_RE.test(s.ledgerId))) {
        errors.push(`capabilitySet.selected[${i}].ledgerId must be a valid capability-ledger id`);
      }
    });
  }
  if (!isPlainObject(snapshot.budget) || !Number.isFinite(snapshot.budget.maxTokens) || snapshot.budget.maxTokens <= 0) {
    errors.push("capabilitySet.budget.maxTokens must be a positive number");
  }
  if (typeof snapshot.digest !== "string" || !snapshot.digest.startsWith("sha256:")) {
    errors.push("capabilitySet.digest must be a sha256: string");
  }
  if (errors.length === 0) {
    const expected = capabilitySetDigest(snapshot);
    if (expected !== snapshot.digest) {
      errors.push("capabilitySet.digest does not match its contents (digest mismatch)");
    }
  }
  return { ok: errors.length === 0, errors };
}

// ── Resolver ───────────────────────────────────────────────────────────────

export function normalizeCatalogAtoms(catalog) {
  if (!Array.isArray(catalog)) throw assemblyError("INVALID_CATALOG", "catalog must be an array of capability atoms");
  const atoms = [];
  const seen = new Set();
  for (let i = 0; i < catalog.length; i += 1) {
    const raw = catalog[i];
    if (!isPlainObject(raw) || typeof raw.id !== "string" || !raw.id) {
      throw assemblyError("INVALID_CATALOG", `catalog[${i}] must be an atom with a non-empty string id`);
    }
    if (seen.has(raw.id)) throw assemblyError("INVALID_CATALOG", `catalog declares '${raw.id}' twice`);
    if (!CAPABILITY_KINDS.includes(raw.kind)) {
      throw assemblyError("INVALID_CATALOG", `catalog[${i}].kind must be one of ${CAPABILITY_KINDS.join(" / ")}`);
    }
    seen.add(raw.id);
    atoms.push({
      id: raw.id,
      pack: typeof raw.pack === "string" ? raw.pack : raw.id.split(":")[0] || "",
      localId: typeof raw.localId === "string" && raw.localId ? raw.localId : raw.id.slice(raw.id.indexOf(":") + 1) || raw.id,
      kind: raw.kind,
      ref: typeof raw.ref === "string" && raw.ref ? raw.ref : raw.id,
      summary: typeof raw.summary === "string" ? raw.summary : "",
      provides: Array.isArray(raw.provides) ? raw.provides.map(String) : [],
      triggers: Array.isArray(raw.triggers) ? raw.triggers.map(String) : [],
      requires: Array.isArray(raw.requires) ? raw.requires.map(String) : [],
      cost: Number.isInteger(raw.cost) && raw.cost > 0 ? raw.cost : null,
      permissions: Array.isArray(raw.permissions) ? raw.permissions.map(String) : [],
      verifiers: Array.isArray(raw.verifiers) ? raw.verifiers.map(String) : [],
      roles: Array.isArray(raw.roles) ? raw.roles.map(String) : [],
      binding: isPlainObject(raw.binding) ? raw.binding : null,
      ...(typeof raw.ledgerId === "string" && CAPABILITY_LEDGER_REF_RE.test(raw.ledgerId.trim()) ? { ledgerId: raw.ledgerId.trim() } : {}),
      origin: raw.origin === "derived" ? "derived" : "declared",
    });
  }
  return atoms;
}

/**
 * Assemble a capability set for one goal.
 *
 * Inputs
 *   goal         non-empty string — what the session is asked to do
 *   role         optional string — atoms whose `roles` include it are required
 *   catalog      atoms[] (from capabilityAtomsFromManifest / a host catalog)
 *   permissions  granted permission action names; `"*"` grants everything.
 *                default [] — an atom declaring permissions needs a grant.
 *   budget       { maxTokens?: number }  (default DEFAULT_TOKEN_BUDGET)
 *   required     extra atom ids (full `<pack>:<localId>`, or an unambiguous
 *                localId) that must be selected
 *   optional     extra atom ids the caller explicitly prefers as OPTIONAL
 *                capabilities (e.g. a role profile's `optional[]`). They are
 *                candidates even when the goal's lexical triggers do not match
 *                (why:"optional"), rank ahead of ordinary matched candidates,
 *                but stay non-required: missing permission → excluded, and
 *                exceeding budget / maxOptional → deferred, never an error.
 *                An id not in the catalog is UNKNOWN_CAPABILITY (fail-closed).
 *   stats        optional { [atomId]: { attempts, passes } } — historical
 *                utility used as a tie-breaker between equal-score candidates
 *   maxOptional  optional cap on matched optional atoms (default DEFAULT_MAX_OPTIONAL)
 *
 * Rules (deterministic; ties broken by utility → cost asc → id asc)
 *   · required = explicit required ∪ role atoms ∪ transitive `requires` closure.
 *     An unresolved required id / dangling dependency / permission denial on a
 *     required atom / required cost over budget are errors (fail-closed), never
 *     silently dropped.
 *   · optional candidates must be permitted and score > 0; they are added
 *     greedily while they fit the remaining budget and the optional cap.
 *   · every non-selected atom ends up in `deferred` (eligible but not chosen:
 *     no_match / budget / max_optional) or `excluded` (permission) — nothing
 *     silently disappears from the snapshot.
 */
export function resolveCapabilitySet({
  goal,
  role = null,
  catalog,
  permissions = [],
  budget = {},
  required = [],
  optional = [],
  stats = null,
  maxOptional = DEFAULT_MAX_OPTIONAL,
} = {}) {
  const goalText = typeof goal === "string" ? goal.trim() : "";
  if (!goalText) throw assemblyError("INVALID_GOAL", "goal must be a non-empty string");
  const roleName = typeof role === "string" && role.trim() ? role.trim() : null;
  const atoms = normalizeCatalogAtoms(catalog);
  const byId = new Map(atoms.map((a) => [a.id, a]));

  const resolveRef = (ref) => {
    const key = String(ref ?? "").trim();
    if (!key) return null;
    if (byId.has(key)) return byId.get(key);
    const local = atoms.filter((a) => a.localId === key);
    if (local.length === 1) return local[0];
    if (local.length > 1) throw assemblyError("AMBIGUOUS_CAPABILITY", `capability '${key}' matches ${local.length} atoms; use the full id`, { id: key, matches: local.map((a) => a.id) });
    return null;
  };

  const granted = new Set((Array.isArray(permissions) ? permissions : []).map(String));
  const grantAll = granted.has("*");
  const missingPermissions = (atom) => (grantAll ? [] : atom.permissions.filter((p) => !granted.has(p)));

  const maxTokensRaw = Number(budget?.maxTokens);
  const maxTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : DEFAULT_TOKEN_BUDGET;
  const optionalCap = Number.isInteger(maxOptional) && maxOptional >= 0 ? maxOptional : DEFAULT_MAX_OPTIONAL;

  // 1. required set: explicit + role, then dependency closure.
  const requiredIds = new Set();
  const whyById = new Map();
  const addRequired = (atom, why) => {
    if (requiredIds.has(atom.id)) return false;
    requiredIds.add(atom.id);
    whyById.set(atom.id, why);
    return true;
  };
  for (const ref of Array.isArray(required) ? required : []) {
    const atom = resolveRef(ref);
    if (!atom) throw assemblyError("UNKNOWN_CAPABILITY", `required capability '${ref}' is not in the catalog`, { id: String(ref) });
    addRequired(atom, "required");
  }
  if (roleName) {
    for (const atom of atoms) if (atom.roles.includes(roleName)) addRequired(atom, "role");
  }
  const queue = [...requiredIds];
  while (queue.length > 0) {
    const current = byId.get(queue.shift());
    for (const dep of current.requires) {
      const depAtom = resolveRef(dep);
      if (!depAtom) throw assemblyError("MISSING_DEPENDENCY", `capability '${current.id}' requires '${dep}', which is not in the catalog`, { id: current.id, requires: dep });
      if (addRequired(depAtom, "dependency")) queue.push(depAtom.id);
    }
  }

  // 1b. explicit optional preferences (non-required; unknown ids fail closed).
  const explicitOptionalIds = new Set();
  for (const ref of Array.isArray(optional) ? optional : []) {
    const atom = resolveRef(ref);
    if (!atom) throw assemblyError("UNKNOWN_CAPABILITY", `optional capability '${ref}' is not in the catalog`, { id: String(ref) });
    if (!requiredIds.has(atom.id)) explicitOptionalIds.add(atom.id);
  }

  // 2. permission gate on the required set (fail-closed).
  for (const id of requiredIds) {
    const missing = missingPermissions(byId.get(id));
    if (missing.length > 0) {
      throw assemblyError("PERMISSION_DENIED", `required capability '${id}' needs permission(s): ${missing.join(", ")}`, { id, missing });
    }
  }

  // 3. required cost vs budget.
  const requiredAtoms = [...requiredIds].map((id) => byId.get(id)).sort((a, b) => a.id.localeCompare(b.id));
  let usedTokens = requiredAtoms.reduce((sum, a) => sum + atomCost(a), 0);
  if (usedTokens > maxTokens) {
    throw assemblyError("CAPABILITY_BUDGET_EXCEEDED", `required capabilities need ${usedTokens} tokens, budget is ${maxTokens}`, {
      usedTokens,
      maxTokens,
      required: requiredAtoms.map((a) => a.id),
    });
  }

  // 4. optional candidates: permitted, matched, ranked.
  const excluded = [];
  const deferred = [];
  const candidates = [];
  for (const atom of atoms) {
    if (requiredIds.has(atom.id)) continue;
    const missing = missingPermissions(atom);
    if (missing.length > 0) {
      excluded.push({ id: atom.id, kind: atom.kind, summary: atom.summary, reason: "permission", missing });
      continue;
    }
    const explicit = explicitOptionalIds.has(atom.id);
    const score = scoreCapabilityAtom(goalText, atom);
    if (!explicit && score <= 0) {
      deferred.push({ id: atom.id, kind: atom.kind, summary: atom.summary, cost: atomCost(atom), reason: "no_match", origin: atom.origin });
      continue;
    }
    candidates.push({ atom, score, explicit, utility: utilityOf(atom, stats) });
  }
  candidates.sort(
    (a, b) =>
      Number(b.explicit) - Number(a.explicit) ||
      b.score - a.score ||
      b.utility - a.utility ||
      atomCost(a.atom) - atomCost(b.atom) ||
      a.atom.id.localeCompare(b.atom.id),
  );

  const selectedOptional = [];
  let optionalCount = 0;
  for (const cand of candidates) {
    const cost = atomCost(cand.atom);
    if (optionalCount >= optionalCap) {
      deferred.push({ id: cand.atom.id, kind: cand.atom.kind, summary: cand.atom.summary, cost, reason: "max_optional", origin: cand.atom.origin });
      continue;
    }
    if (usedTokens + cost > maxTokens) {
      deferred.push({ id: cand.atom.id, kind: cand.atom.kind, summary: cand.atom.summary, cost, reason: "budget", origin: cand.atom.origin });
      continue;
    }
    usedTokens += cost;
    optionalCount += 1;
    selectedOptional.push(cand);
  }

  // Selected order: required (id asc) then optional (rank order), so the digest
  // is stable but still tells a reader what was load-bearing vs. matched.
  const selected = [
    ...requiredAtoms.map((atom) => ({
      id: atom.id,
      pack: atom.pack,
      kind: atom.kind,
      ref: atom.ref,
      summary: atom.summary,
      cost: atomCost(atom),
      why: whyById.get(atom.id),
      score: 0,
      ...(atom.ledgerId ? { ledgerId: atom.ledgerId } : {}),
    })),
    ...selectedOptional.map(({ atom, score, explicit }) => ({
      id: atom.id,
      pack: atom.pack,
      kind: atom.kind,
      ref: atom.ref,
      summary: atom.summary,
      cost: atomCost(atom),
      why: explicit ? "optional" : "match",
      score,
      ...(atom.ledgerId ? { ledgerId: atom.ledgerId } : {}),
    })),
  ];

  const snapshot = {
    schema: CAPABILITY_SET_SCHEMA,
    goal: goalText,
    role: roleName,
    selected,
    deferred,
    excluded,
    budget: { maxTokens, usedTokens, remainingTokens: maxTokens - usedTokens },
    catalogDigest: catalogDigestOf(atoms),
  };
  snapshot.digest = capabilitySetDigest(snapshot);
  return snapshot;
}