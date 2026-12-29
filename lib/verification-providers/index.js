// 验证脚手架 · provider 注册表（D3）：接口固定、实现可换。
// 未实现的能力必须显式返回 undetermined / not_implemented，绝不 fail-open 成 pass。

const REGISTRY = new Map();

function kindMap(kind) {
  const key = String(kind ?? "");
  if (!REGISTRY.has(key)) REGISTRY.set(key, new Map());
  return REGISTRY.get(key);
}

/**
 * @returns {{ok:true, kind, id}} | {{ok:false, code}}
 */
export function register(kind, id, impl, { replace = false } = {}) {
  if (!kind || !id || !impl) return { ok: false, code: "PROVIDER_INVALID" };
  const map = kindMap(kind);
  if (map.has(id) && !replace) return { ok: false, code: "PROVIDER_DUPLICATE" };
  map.set(id, impl);
  return { ok: true, kind: String(kind), id: String(id) };
}

/**
 * @returns {{ok:true, impl}} | {{ok:false, code}}
 */
export function get(kind, id) {
  const map = REGISTRY.get(String(kind ?? ""));
  if (!map || !map.has(id)) return { ok: false, code: "PROVIDER_NOT_FOUND" };
  return { ok: true, impl: map.get(id) };
}

export function list(kind) {
  const map = REGISTRY.get(String(kind ?? ""));
  return map ? [...map.keys()] : [];
}

export function clear() {
  REGISTRY.clear();
}

/** 注册五类内置实现，返回注册结果列表。 */
export async function registerBuiltins() {
  const [{ createLocalJsonMemory }, { createAllowAllRbac }, { createL0NumericVerifier }, { createStaticMapOntology }, { createPassthroughRunner }] =
    await Promise.all([
      import("./memory.js"),
      import("./rbac.js"),
      import("./verifier.js"),
      import("./ontology.js"),
      import("./paradigm-runner.js"),
    ]);
  const builtins = [
    createLocalJsonMemory(),
    createAllowAllRbac(),
    createL0NumericVerifier(),
    createStaticMapOntology(),
    createPassthroughRunner(),
  ];
  return builtins.map((b) => register(b.kind, b.id, b));
}
