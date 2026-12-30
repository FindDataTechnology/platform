// objects/lib/schema.mjs
// 零依赖 JSON Schema 子集校验器：object/array/string/number/integer/boolean/null，
// required / properties / additionalProperties / items / enum / const /
// minLength / maxLength / pattern / minItems / maxItems / minimum / maximum。

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function typeMatches(expected, value) {
  switch (expected) {
    case "object": return isPlainObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return true;
  }
}

export function validateSchema(schema, value, path = "$") {
  const errors = [];
  if (!isPlainObject(schema)) return errors;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, value))) {
      errors.push({ path, message: `期望类型 ${types.join(" | ")}，实际为 ${Array.isArray(value) ? "array" : value === null ? "null" : typeof value}` });
      return errors;
    }
  }

  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    errors.push({ path, message: `必须等于常量 ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push({ path, message: `必须属于 ${JSON.stringify(schema.enum)}` });
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({ path, message: `字符串长度小于 ${schema.minLength}` });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push({ path, message: `字符串长度超过 ${schema.maxLength}` });
    }
    if (schema.pattern !== undefined) {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) errors.push({ path, message: `不匹配模式 ${schema.pattern}` });
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push({ path, message: `小于最小值 ${schema.minimum}` });
    if (schema.maximum !== undefined && value > schema.maximum) errors.push({ path, message: `大于最大值 ${schema.maximum}` });
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({ path, message: `数组元素少于 ${schema.minItems}` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push({ path, message: `数组元素多于 ${schema.maxItems}` });
    }
    if (schema.items && isPlainObject(schema.items)) {
      value.forEach((item, i) => { errors.push(...validateSchema(schema.items, item, `${path}[${i}]`)); });
    }
  }

  if (isPlainObject(value)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (!(key in value)) errors.push({ path: `${path}.${key}`, message: "缺少必填字段" });
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    for (const [key, item] of Object.entries(value)) {
      if (props[key]) errors.push(...validateSchema(props[key], item, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push({ path: `${path}.${key}`, message: "不允许的字段" });
      else if (isPlainObject(schema.additionalProperties)) errors.push(...validateSchema(schema.additionalProperties, item, `${path}.${key}`));
    }
  }

  return errors;
}

export function validateSchemaDefinition(schema) {
  const errors = [];
  const allowed = new Set([
    "$schema", "$id", "title", "description", "type", "required", "properties",
    "additionalProperties", "items", "enum", "const", "minLength", "maxLength",
    "pattern", "minItems", "maxItems", "minimum", "maximum", "default", "examples"
  ]);
  const walk = (node, path) => {
    if (!isPlainObject(node)) {
      errors.push({ path, message: "schema 节点必须是对象" });
      return;
    }
    for (const key of Object.keys(node)) {
      if (!allowed.has(key)) errors.push({ path: `${path}.${key}`, message: "不支持的 schema 关键字" });
    }
    if (node.type !== undefined) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      const valid = ["object", "array", "string", "number", "integer", "boolean", "null"];
      for (const t of types) if (!valid.includes(t)) errors.push({ path: `${path}.type`, message: `未知类型 ${t}` });
    }
    if (node.required !== undefined && (!Array.isArray(node.required) || node.required.some((k) => typeof k !== "string"))) {
      errors.push({ path: `${path}.required`, message: "required 必须是字符串数组" });
    }
    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties)) errors.push({ path: `${path}.properties`, message: "properties 必须是对象" });
      else for (const [k, v] of Object.entries(node.properties)) walk(v, `${path}.properties.${k}`);
    }
    if (isPlainObject(node.items)) walk(node.items, `${path}.items`);
    if (isPlainObject(node.additionalProperties)) walk(node.additionalProperties, `${path}.additionalProperties`);
  };
  walk(schema, "$");
  return errors;
}