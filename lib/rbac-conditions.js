// ── RBAC 条件表达式求值器（统一权限内核 v1）────────────────────────────────
//
// 策略从「主体 × 动作 × 资源」升级为「主体 × 动作 × 资源 × 条件」。
// 这里只负责条件表达式的校验与求值，不碰 DB / HTTP / 进程环境；所有执行面
// （HTTP 中间件、/api/rbac/authorize、MCP adapter、ACP fsGate）把各自的调用
// 上下文装成统一形状后交给同一个求值器。
//
// 条件上下文固定五个根，避免策略只能靠调用方临时约定：
//   args       调用参数（HTTP body / MCP arguments / ACP 请求参数）
//   resource   资源实例（如 { path, server, tool }）
//   principal  已识别的主体（kind / id / teamId / roleId / groups）
//   env        部署/请求环境（tenant、origin、ip 等，由入口按白名单装入）
//   meta       执行面元信息（channel、phase、requestId、sessionId）
//
// 表达式节点（最多嵌套 5 层、64 个节点）：
//   { all: [node...] } / { any: [node...] } / { not: node }
//   { field: "args.amount", op: "lte", value: 1000 }
// 运算符：eq / ne / in / nin / gt / gte / lt / lte / starts_with / ends_with /
//         contains / exists
//
// 失败语义：条件求值失败有两种，调用方必须区分：
//   - 合法条件求值为 false：只是未命中，不抛错。
//   - 条件非法或缺少上下文：evaluateConditions 返回 ok:false；统一裁决点对
//     allow 策略按未命中处理、对 deny 策略按命中处理（fail-closed），并写入
//     reason 供审计。

export const CONDITION_ROOTS = Object.freeze(["args", "resource", "principal", "env", "meta"]);
export const CONDITION_OPERATORS = Object.freeze([
  "eq",
  "ne",
  "in",
  "nin",
  "gt",
  "gte",
  "lt",
  "lte",
  "starts_with",
  "ends_with",
  "contains",
  "exists",
]);

const MAX_DEPTH = 5;
const MAX_NODES = 64;
const MAX_BRANCHES = 32;
const MAX_FIELD_LENGTH = 128;
const MAX_STRING_VALUE = 512;
const MAX_ARRAY_VALUE = 64;
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function isPrimitive(v) {
  return v === null || ["string", "number", "boolean"].includes(typeof v);
}

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function validateField(field, where, errors) {
  if (typeof field !== "string" || !field) {
    errors.push(`${where}.field 必须是非空字符串`);
    return;
  }
  if (field.length > MAX_FIELD_LENGTH) {
    errors.push(`${where}.field 过长（最多 ${MAX_FIELD_LENGTH} 字符）`);
    return;
  }
  if (!FIELD_RE.test(field)) {
    errors.push(`${where}.field 非法：${field}`);
    return;
  }
  const segments = field.split(".");
  if (segments.some((s) => FORBIDDEN_SEGMENTS.has(s))) {
    errors.push(`${where}.field 含保留段：${field}`);
    return;
  }
  if (!CONDITION_ROOTS.includes(segments[0])) {
    errors.push(`${where}.field 根必须是 ${CONDITION_ROOTS.join("/")} 之一：${field}`);
  }
}

function validateLeaf(node, where, errors) {
  const keys = Object.keys(node);
  const unknown = keys.filter((k) => !["field", "op", "value"].includes(k));
  if (unknown.length) errors.push(`${where} 含未知字段：${unknown.join(",")}`);
  if (!keys.includes("op")) {
    errors.push(`${where}.op 缺失`);
    return;
  }
  const { field, op, value } = node;
  validateField(field, where, errors);
  if (typeof op !== "string" || !CONDITION_OPERATORS.includes(op)) {
    errors.push(`${where}.op 非法：${String(op)}`);
    return;
  }
  if (!keys.includes("value")) {
    errors.push(`${where}.value 缺失`);
    return;
  }
  switch (op) {
    case "exists":
      if (typeof value !== "boolean") errors.push(`${where}.value 在 exists 下必须是 boolean`);
      break;
    case "in":
    case "nin":
      if (!Array.isArray(value)) {
        errors.push(`${where}.value 在 ${op} 下必须是数组`);
      } else if (value.length > MAX_ARRAY_VALUE) {
        errors.push(`${where}.value 数组最多 ${MAX_ARRAY_VALUE} 项`);
      } else if (!value.every(isPrimitive)) {
        errors.push(`${where}.value 数组元素只能是 string/number/boolean/null`);
      }
      break;
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      if (!isFiniteNumber(value)) errors.push(`${where}.value 在 ${op} 下必须是有限数字`);
      break;
    case "starts_with":
    case "ends_with":
    case "contains":
      if (typeof value !== "string") errors.push(`${where}.value 在 ${op} 下必须是字符串`);
      else if (value.length > MAX_STRING_VALUE) errors.push(`${where}.value 过长（最多 ${MAX_STRING_VALUE} 字符）`);
      break;
    default:
      // eq / ne
      if (!isPrimitive(value)) {
        errors.push(`${where}.value 在 ${op} 下只能是 string/number/boolean/null`);
      } else if (typeof value === "string" && value.length > MAX_STRING_VALUE) {
        errors.push(`${where}.value 过长（最多 ${MAX_STRING_VALUE} 字符）`);
      }
  }
}

function walkCondition(node, depth, counter, where, errors) {
  counter.nodes += 1;
  if (counter.nodes > MAX_NODES) {
    errors.push("conditions 节点数超过上限（最多 64）");
    return;
  }
  if (depth > MAX_DEPTH) {
    errors.push(`conditions 嵌套超过上限（最多 ${MAX_DEPTH} 层）`);
    return;
  }
  if (!isPlainObject(node)) {
    errors.push(`${where} 必须是对象`);
    return;
  }
  const keys = Object.keys(node);
  if (keys.length === 1 && (keys[0] === "all" || keys[0] === "any")) {
    const list = node[keys[0]];
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${where}.${keys[0]} 必须是非空数组`);
      return;
    }
    if (list.length > MAX_BRANCHES) {
      errors.push(`${where}.${keys[0]} 最多 ${MAX_BRANCHES} 项`);
      return;
    }
    for (let i = 0; i < list.length; i += 1) {
      walkCondition(list[i], depth + 1, counter, `${where}.${keys[0]}[${i}]`, errors);
    }
    return;
  }
  if (keys.length === 1 && keys[0] === "not") {
    walkCondition(node.not, depth + 1, counter, `${where}.not`, errors);
    return;
  }
  if ("all" in node || "any" in node || "not" in node) {
    errors.push(`${where} 不能把 all/any/not 与其它字段混用`);
    return;
  }
  validateLeaf(node, where, errors);
}

/**
 * 校验策略的 conditions 字段。
 * conditions 可以是单个节点、节点的数组（隐式 all）、null/undefined（无条件）。
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateConditions(conditions) {
  const errors = [];
  if (conditions === undefined || conditions === null) return { ok: true, errors: [] };
  let node = conditions;
  if (Array.isArray(node)) {
    if (node.length === 0) {
      return { ok: false, errors: ["conditions 数组不能为空；无条件请省略该字段"] };
    }
    node = { all: node };
  }
  walkCondition(node, 1, { nodes: 0 }, "conditions", errors);
  return { ok: errors.length === 0, errors };
}

function readField(context, field) {
  const segments = field.split(".");
  let cur = context;
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (FORBIDDEN_SEGMENTS.has(seg)) return undefined;
    if (!Object.hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function evaluateLeaf(node, context) {
  const actual = readField(context, node.field);
  const expected = node.value;
  switch (node.op) {
    case "exists":
      return expected ? actual !== undefined : actual === undefined;
    case "eq":
      return actual !== undefined && actual === expected;
    case "ne":
      return actual === undefined || actual !== expected;
    case "in":
      return actual !== undefined && Array.isArray(expected) && expected.some((v) => v === actual);
    case "nin":
      return actual === undefined || (Array.isArray(expected) && !expected.some((v) => v === actual));
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (!isFiniteNumber(actual) || !isFiniteNumber(expected)) return false;
      if (node.op === "gt") return actual > expected;
      if (node.op === "gte") return actual >= expected;
      if (node.op === "lt") return actual < expected;
      return actual <= expected;
    }
    case "starts_with":
      return typeof actual === "string" && typeof expected === "string" && actual.startsWith(expected);
    case "ends_with":
      return typeof actual === "string" && typeof expected === "string" && actual.endsWith(expected);
    case "contains":
      if (typeof actual === "string" && typeof expected === "string") return actual.includes(expected);
      if (Array.isArray(actual) && isPrimitive(expected)) return actual.includes(expected);
      return false;
    default:
      throw new Error(`未知条件运算符：${node.op}`);
  }
}

function evalNode(node, context) {
  if (Object.hasOwn(node, "all")) {
    return node.all.every((child) => evalNode(child, context));
  }
  if (Object.hasOwn(node, "any")) {
    return node.any.some((child) => evalNode(child, context));
  }
  if (Object.hasOwn(node, "not")) {
    return !evalNode(node.not, context);
  }
  return evaluateLeaf(node, context);
}

/**
 * 求值条件表达式。
 * @returns {{ok: boolean, matched: boolean, error: string|null}}
 *   ok=true 表示表达式求值成功；matched 是条件的布尔结果，仅在 ok=true 时有意义。
 */
export function evaluateConditions(conditions, context) {
  if (conditions === undefined || conditions === null) return { ok: true, matched: true, error: null };
  if (context === null || context === undefined || typeof context !== "object" || Array.isArray(context)) {
    return { ok: false, matched: false, error: "缺少裁决上下文（含条件的策略必须提供 context）" };
  }
  const checked = validateConditions(conditions);
  if (!checked.ok) {
    return { ok: false, matched: false, error: `条件非法：${checked.errors[0]}` };
  }
  let node = conditions;
  if (Array.isArray(node)) node = { all: node };
  try {
    return { ok: true, matched: Boolean(evalNode(node, context)), error: null };
  } catch (err) {
    return { ok: false, matched: false, error: `条件求值失败：${err?.message || err}` };
  }
}