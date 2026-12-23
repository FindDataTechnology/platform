// ── 知验台本体事件层契约（openspec: add-bench-ontology-event-awareness）────────
//
// 单一真源的机器可读契约。人读版本是 `docs/bench-ontology-guide.md`，两者由
// `scripts/test-bench-ontology-guide.mjs` 钉住一致，避免“文档说了、代码没校验”。
//
// 三个边界不是普通形状检查：
//
//   · 事件是知识单元的一种，不是日志。`event_kind = "event"` 让事件与实体同域
//     被检索、被引用；`event_types` 的取值来自域模板的闭集词表，声明里只能挑
//     本域已有的类型，不能自造（这里只查形状，成员资格由写闸在域模板上判定）。
//   · 写闸 `validate_event` 是事件进入本体的唯一入口。四条规则缺一条，事件就
//     能与实体/关系漂移成两套时间语义。
//   · 参与者用有向关系边表达：`actor_of`（entity → event）、`affects`
//     （event → entity）。缺任一方向，“谁做的事”与“事影响了谁”就有半边丢失。
//
// 没有声明 `ontology` 子块的 bench 块调用本模块得到空错误列表：向后兼容是
// `lib/pack-bench.js::validateBench` 的职责，由它决定何时进来。

/** 错误码：本体说明缺事件层。闭合取值，调用方与测试可直接 switch。 */
export const BENCH_ONTOLOGY_EVENT_LAYER_MISSING = "bench_ontology_event_layer_missing";
/** 错误码：`ontology` 子块出现契约外的键。 */
export const BENCH_ONTOLOGY_KEY_UNKNOWN = "bench_ontology_key_unknown";

/** 事件单元的 `kind` 取值；与 law-bench-internal 的 `kind=event` 同一口径。 */
export const BENCH_EVENT_KIND = "event";

/** 事件写闸的名字；写闸跑在域模板上，规则见 `BENCH_EVENT_CONTRACT.write_gate`。 */
export const BENCH_EVENT_WRITE_GATE = "validate_event";

/** 参与者关系 kinds：两个方向都在，事件才与实体双向连通。 */
export const BENCH_EVENT_RELATION_KINDS = Object.freeze(["actor_of", "affects"]);

/** `ontology` 子块允许的键：三个事件契约字段 + 既有实体/关系层字段。 */
export const BENCH_ONTOLOGY_KEYS = Object.freeze([
  "event_types",
  "write_gate",
  "participant_relation_kinds",
  "entity_types",
  "relation_kinds",
]);

/** 默认 path 根：与 `validateBench` 的 `bench.ontology.<字段>` 同一口径。 */
export const BENCH_ONTOLOGY_PATH = "bench.ontology";

/**
 * 机读契约四要素。冻结：读者拿到的是契约，不是一个可被就地改写的对象。
 *
 * `event_types` 不是词表本体——每个域的取值由该域的域模板给出，这里只写明
 * “闭集、非空、来自域模板”这条形状规则。
 */
export const BENCH_EVENT_CONTRACT = Object.freeze({
  guide_path: "docs/bench-ontology-guide.md",
  event_kind: BENCH_EVENT_KIND,
  event_types: Object.freeze({
    closed: true,
    source: "domain-template",
    min_items: 1,
    item: "non-empty-string",
  }),
  write_gate: Object.freeze({
    name: BENCH_EVENT_WRITE_GATE,
    rules: Object.freeze([
      Object.freeze({
        field: "event_type",
        rule: "member-of-event_types",
        statement: "event_type 必须属于 event_types 闭集词表（值来自域模板）",
      }),
      Object.freeze({
        field: "occurred_at",
        rule: "required-iso-8601",
        statement: "occurred_at 必填，且为 ISO-8601 时间戳",
      }),
      Object.freeze({
        field: "ends_at",
        rule: "optional-gte-occurred_at",
        statement: "ends_at 可选；有值时不得早于 occurred_at",
      }),
      Object.freeze({
        field: "external_key",
        rule: "prefix",
        prefix: "event:<event_type>:",
        statement: "external_key 必须以 event:<event_type>: 为前缀",
      }),
    ]),
  }),
  participant_relation_kinds: BENCH_EVENT_RELATION_KINDS,
});

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;

const fail = (errors, path, field, detail) => {
  errors.push({
    code: BENCH_ONTOLOGY_EVENT_LAYER_MISSING,
    path,
    message: `本体说明缺事件层：${field} ${detail}`,
  });
};

/**
 * 校验 bench 声明块的 `ontology` 子块是否写明事件层契约。
 *
 * 纯函数：只读参数、只返回错误列表。每条错误 `{ code, path, message }`，path 已含
 * `bench.ontology.` 前缀。`lib/pack-bench.js::validateBench` 用它的
 * `fail(errors, message, path, code)` 把每条转成既有错误形状 `{ error, path, code }`
 * ——不要另造第四种形状。
 *
 * 未声明（`undefined` / `null`）→ 空列表：只有真声明了本体子块才要求事件层。
 *
 * @param {object|null|undefined} block `bench.ontology` 子块
 * @param {{ base_path?: string }} [options] path 根，默认 `bench.ontology`
 * @returns {Array<{code: string, path: string, message: string}>}
 */
export function validateOntologyEventContract(block, options = {}) {
  const at = nonEmptyString(options?.base_path) ? options.base_path : BENCH_ONTOLOGY_PATH;
  const errors = [];

  if (block === undefined || block === null) return errors;

  if (!isPlainObject(block)) {
    fail(errors, at, "ontology", "必须是对象（含 event_types、write_gate、participant_relation_kinds）");
    return errors;
  }

  for (const key of Object.keys(block)) {
    if (!BENCH_ONTOLOGY_KEYS.includes(key)) {
      errors.push({
        code: BENCH_ONTOLOGY_KEY_UNKNOWN,
        path: `${at}.${key}`,
        message: `ontology 有契约外的键 '${key}'（只接受 ${BENCH_ONTOLOGY_KEYS.join(", ")}）`,
      });
    }
  }

  const eventTypes = block.event_types;
  const value = (v) => JSON.stringify(v) ?? String(v);
  if (!Array.isArray(eventTypes) || eventTypes.length < BENCH_EVENT_CONTRACT.event_types.min_items
    || eventTypes.some((t) => !nonEmptyString(t))) {
    fail(
      errors,
      `${at}.event_types`,
      "event_types",
      `必须是非空字符串数组（闭集词表，值来自域模板），收到 ${value(eventTypes)}`,
    );
  }

  if (!nonEmptyString(block.write_gate)) {
    fail(
      errors,
      `${at}.write_gate`,
      "write_gate",
      `必须是非空字符串，写明 ${BENCH_EVENT_WRITE_GATE} 规则，收到 ${value(block.write_gate)}`,
    );
  }

  const kinds = block.participant_relation_kinds;
  if (!Array.isArray(kinds)) {
    fail(
      errors,
      `${at}.participant_relation_kinds`,
      "participant_relation_kinds",
      `必须是数组且含 ${BENCH_EVENT_RELATION_KINDS.join(" 与 ")}，收到 ${value(kinds)}`,
    );
  } else {
    for (const kind of BENCH_EVENT_RELATION_KINDS) {
      if (!kinds.includes(kind)) {
        fail(
          errors,
          `${at}.participant_relation_kinds`,
          "participant_relation_kinds",
          `缺 ${kind}（需同时含 ${BENCH_EVENT_RELATION_KINDS.join(" 与 ")}）`,
        );
      }
    }
  }

  return errors;
}
