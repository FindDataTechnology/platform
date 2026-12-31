// ── 数据本体声明基准对照（diff / 校准）──
//
// 下游建图消费新版本前，需要拿一份基准版本做对照：新增了哪些实体、
// 删除了哪些实体、哪些实体的 keys/display_columns 发生了变化；两版一致时
// 明确返回「无差异」，不产出噪声条目；缺 external_key/keys/display_columns
// 的声明直接以 ONTOLOGY_DECLARATION_INVALID 拒绝，不进入对照。

export class OntologyDeclarationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "OntologyDeclarationError";
    this.code = code;
    Object.assign(this, extra);
  }
}

export const DIFF_SCHEMA = "ontology-declaration-diff/v1";
const FIELD_KEYS = ["keys", "display_columns", "kind", "tier", "name"];

const normEntities = (input) => {
  const list = Array.isArray(input) ? input : Array.isArray(input?.entities) ? input.entities : null;
  if (!list) {
    throw new OntologyDeclarationError("ONTOLOGY_DECLARATION_INVALID", "声明必须是实体数组或 {entities: []}");
  }
  const out = new Map();
  for (const raw of list) {
    validateOntologyDeclaration(raw);
    out.set(String(raw.external_key), raw);
  }
  return out;
};

export function validateOntologyDeclaration(entity) {
  if (!entity || typeof entity !== "object" || Array.isArray(entity)) {
    throw new OntologyDeclarationError("ONTOLOGY_DECLARATION_INVALID", "实体声明必须是对象");
  }
  if (typeof entity.external_key !== "string" || !entity.external_key.trim()) {
    throw new OntologyDeclarationError("ONTOLOGY_DECLARATION_INVALID", "实体声明缺 external_key", { field: "external_key" });
  }
  if (!Array.isArray(entity.keys) || entity.keys.length === 0) {
    throw new OntologyDeclarationError("ONTOLOGY_DECLARATION_INVALID", `实体 ${entity.external_key} 缺主键 keys`, {
      external_key: entity.external_key,
      field: "keys",
    });
  }
  if (!Array.isArray(entity.display_columns) || entity.display_columns.length === 0) {
    throw new OntologyDeclarationError("ONTOLOGY_DECLARATION_INVALID", `实体 ${entity.external_key} 缺显示列 display_columns`, {
      external_key: entity.external_key,
      field: "display_columns",
    });
  }
  return true;
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 基准版本 vs 当前版本：返回新增/删除/字段变更三类清单与是否一致。 */
export function diffOntologyDeclarations(baseline, current) {
  const base = normEntities(baseline);
  const next = normEntities(current);
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of next.keys()) {
    if (!base.has(key)) added.push(key);
  }
  for (const key of base.keys()) {
    if (!next.has(key)) removed.push(key);
  }
  for (const [key, baseEntity] of base.entries()) {
    if (!next.has(key)) continue;
    const nextEntity = next.get(key);
    const fields = [];
    for (const field of FIELD_KEYS) {
      if (!sameValue(baseEntity[field], nextEntity[field])) {
        fields.push({ field, baseline: baseEntity[field] ?? null, current: nextEntity[field] ?? null });
      }
    }
    if (fields.length > 0) changed.push({ external_key: key, fields });
  }
  added.sort();
  removed.sort();
  changed.sort((a, b) => a.external_key.localeCompare(b.external_key));
  const identical = added.length === 0 && removed.length === 0 && changed.length === 0;
  return {
    schema: DIFF_SCHEMA,
    identical,
    message: identical ? "无差异" : `新增 ${added.length} 个、删除 ${removed.length} 个、字段变更 ${changed.length} 个`,
    checked: { baseline: base.size, current: next.size },
    added,
    removed,
    changed,
  };
}
