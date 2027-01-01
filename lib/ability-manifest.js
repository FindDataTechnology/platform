// 验证脚手架 · ability manifest 契约（D2）
// ability = manifest + content：manifest 只描述要求与契约，不含实现。
// 绑定缺失时只降级（degraded + binding_missing），不整体阻断。

export const MANIFEST_SLOTS = Object.freeze([
  "requires",
  "grades",
  "contract",
  "ontology_ext",
  "paradigm",
  "provider_prefs",
]);

export const FORBIDDEN_IMPLEMENTATION_FIELDS = Object.freeze([
  "implementation",
  "memory_config",
  "rbac_policy",
  "code",
  "entry",
  "handler",
]);

const GRADE_ORDER = ["L0", "L1", "L2", "L3"];

function gradeIndex(g) {
  const i = GRADE_ORDER.indexOf(String(g ?? ""));
  return i < 0 ? -1 : i;
}

const has = (obj, key) => obj != null && Object.hasOwn(obj, key);

/**
 * 校验 manifest：先拒实现字段，再查六槽。
 * @returns {{ok: true, id, version, slots}} | {{ok: false, code, path}}
 */
export function validate(manifest) {
  const m = manifest ?? {};
  for (const field of FORBIDDEN_IMPLEMENTATION_FIELDS) {
    if (has(m, field)) {
      return { ok: false, code: "MANIFEST_IMPLEMENTATION_FORBIDDEN", path: field };
    }
  }
  for (const slot of MANIFEST_SLOTS) {
    if (!has(m, slot)) return { ok: false, code: "MANIFEST_SLOT_MISSING", path: slot };
  }
  return {
    ok: true,
    id: m.id ?? null,
    version: m.version ?? null,
    slots: {
      requires: m.requires,
      grades: m.grades,
      contract: m.contract,
      ontology_ext: m.ontology_ext,
      paradigm: m.paradigm,
      provider_prefs: m.provider_prefs,
    },
  };
}

function providerPresent(registry, id) {
  if (!registry) return false;
  if (typeof registry.has === "function") return Boolean(registry.has(id));
  if (Array.isArray(registry)) return registry.includes(id);
  if (typeof registry === "object") return Boolean(registry[id]);
  return false;
}

/**
 * 解析可执行计划：provider 全命中 → ok；有缺失 → degraded（effectiveGrades 取不高于 L1 的最高声明等级）。
 * 不抛错、不返回 blocked。
 */
export function resolve(manifest, registry) {
  const need = Array.isArray(manifest?.requires?.providers) ? manifest.requires.providers.map(String) : [];
  const grades = Array.isArray(manifest?.grades) ? manifest.grades.map(String) : [];
  const missing = need.filter((p) => !providerPresent(registry, p));

  if (!missing.length) {
    return { state: "ok", binding_missing: [], downgraded: [], effectiveGrades: [...new Set(grades)] };
  }

  const allowed = grades.filter((g) => gradeIndex(g) >= 0 && gradeIndex(g) <= gradeIndex("L1"));
  const highest = allowed.reduce((best, g) => (gradeIndex(g) > gradeIndex(best) ? g : best), allowed[0] ?? null);
  return {
    state: "degraded",
    binding_missing: missing,
    downgraded: missing.map((provider) => ({ provider, to: "L1" })),
    effectiveGrades: highest ? [highest] : [],
  };
}
