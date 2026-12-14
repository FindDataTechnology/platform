// lib/room-decision.js
//
// 房间决策原语（openspec: unify-room-decisions D1/D2）。
//
// 为什么存在：房间里「人做决定」原本有三套各写各的（approval_pending /
// route_decision / office 提案卡），都是同一个「提议 → 人决定 → 继续」。
// 这里把它收成一个原语 + 三个答案形状，形状由提议方**声明**、由服务端**校验**。
//
// 形状只支持三种，且只支持受限子集（不引 JSON Schema 库）：
//   approve: { kind:"approve", approve:[同意标签, 拒绝标签] }
//   choice : { kind:"choice", options:[...], multiple?:bool, min?, max? }
//   text   : { kind:"text", minLength?, maxLength? }
//
// 纪律：未知形状一律拒绝（不猜、不降级），因为猜错会让人答了一个系统不认的东西。

export const DECISION_KINDS = Object.freeze(["approve", "choice", "text"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (msg) => Object.assign(new Error(msg), { code: "BAD_DECISION" });
const badAnswer = (msg) => Object.assign(new Error(msg), { code: "BAD_ANSWER" });

const DEFAULT_MAX_TEXT = 2000;

// ── 校验一个「提议」时声明的回答形状 ───────────────────────────────────────
export function validateSchema(schema) {
  if (!isObj(schema)) throw bad("schema 必须是对象");
  const kind = schema.kind;
  if (!DECISION_KINDS.includes(kind)) throw bad(`未知的决策形状: ${kind}`);

  if (kind === "approve") {
    const labels = schema.approve;
    if (!Array.isArray(labels) || labels.length !== 2) {
      throw bad("approve 形状需要恰好两个标签 [同意, 拒绝]");
    }
    // 「第一个标签 = 同意」是隐式约定，靠猜顺序迟早出错。允许提议方显式声明，
    // 未声明时保持既有约定（第一个=同意），不破坏已落库的老决策。
    const affirmative = Array.isArray(schema.affirmative) ? schema.affirmative : null;
    if (!labels.every((l) => typeof l === "string" && l.trim())) {
      throw bad("approve 标签必须是非空字符串");
    }
    const trimmed = labels.map((l) => l.trim());
    if (affirmative) {
      const yes = trimmed.find((l) => affirmative.includes(l));
      if (yes === undefined) throw bad("affirmative 必须是两个标签之一");
      return { kind, approve: trimmed, affirmative: yes };
    }
    return { kind, approve: trimmed, affirmative: trimmed[0] };
  }

  if (kind === "choice") {
    const options = schema.options;
    if (!Array.isArray(options) || options.length < 2) throw bad("choice 形状至少需要两个选项");
    const opts = options.map((o) => (typeof o === "string" ? o.trim() : o));
    if (!opts.every((o) => typeof o === "string" ? o.length > 0 : isObj(o))) {
      throw bad("choice 选项必须是非空字符串或对象");
    }
    const multiple = schema.multiple === true;
    const min = multiple ? (Number.isInteger(schema.min) ? schema.min : 1) : 1;
    const max = multiple ? (Number.isInteger(schema.max) ? schema.max : opts.length) : 1;
    if (min < 1 || max < min || max > opts.length) throw bad("choice 的 min/max 不合法");
    return { kind, options: opts, multiple, min, max };
  }

  // text
  const minLength = Number.isInteger(schema.minLength) ? schema.minLength : 0;
  const maxLength = Number.isInteger(schema.maxLength) ? schema.maxLength : DEFAULT_MAX_TEXT;
  if (minLength < 0 || maxLength < minLength) throw bad("text 的 minLength/maxLength 不合法");
  return { kind, minLength, maxLength };
}

// ── 校验一个「回答」是否符合声明的形状 ─────────────────────────────────────
export function validateAnswer(schema, answer) {
  const s = validateSchema(schema);
  if (answer === undefined || answer === null) throw badAnswer("缺少答案");

  if (s.kind === "approve") {
    const accepted = s.approve;
    const val = isObj(answer) ? answer.value : answer;
    if (!accepted.includes(val)) {
      throw badAnswer(`答案必须是 ${accepted.map((x) => `「${x}」`).join(" 或 ")}`);
    }
    return { kind: "approve", value: val };
  }

  if (s.kind === "choice") {
    const picks = Array.isArray(answer) ? answer : isObj(answer) && Array.isArray(answer.values) ? answer.values : [answer];
    const normalized = picks.map((p) => {
      const label = typeof p === "string" ? p : isObj(p) ? p.value ?? p.label : undefined;
      const hit = s.options.find((o) => (typeof o === "string" ? o === label : o.value === label || o.label === label));
      if (hit === undefined) throw badAnswer(`选项不在范围内: ${String(label)}`);
      return typeof hit === "string" ? hit : hit.value ?? hit.label;
    });
    const uniq = [...new Set(normalized)];
    if (!s.multiple && uniq.length !== 1) throw badAnswer("该决策只能选一个");
    if (uniq.length < s.min) throw badAnswer(`至少选 ${s.min} 个`);
    if (uniq.length > s.max) throw badAnswer(`最多选 ${s.max} 个`);
    return { kind: "choice", values: uniq };
  }

  // text
  const val = isObj(answer) ? answer.text : answer;
  if (typeof val !== "string") throw badAnswer("答案是文本");
  const trimmed = val.trim();
  if (trimmed.length < s.minLength) throw badAnswer(`至少 ${s.minLength} 个字`);
  if (trimmed.length > s.maxLength) throw badAnswer(`最多 ${s.maxLength} 个字`);
  return { kind: "text", text: trimmed };
}

/** 从 AG-UI 的 interrupt 推出决策形状。缺 responseSchema 时退化为 approve（现有行为等价）。 */
export function schemaFromInterrupt(interrupt) {
  if (!isObj(interrupt)) throw bad("interrupt 必须是对象");
  const declared = interrupt.responseSchema ?? interrupt.response_schema;
  if (declared === undefined || declared === null) {
    // 兼容：现有 interrupt 只有一个布尔，视为 approve
    return { kind: "approve", approve: ["批准", "拒绝"] };
  }
  return validateSchema(declared);
}

/** 把答案整理成 resume 时可回放的形状（与既有 resume[{interruptId,status}] 对齐）。 */
export function answerToResume(interruptId, schema, answer) {
  const a = validateAnswer(schema, answer);
  // schema 可能已是 validateSchema 的产物（affirmative 是字符串而非数组），
  // 再校验一次会把 affirmative 丢掉 → 判反。是产物就复用。
  const s = typeof schema?.affirmative === "string" ? schema : validateSchema(schema);
  if (s.kind === "approve") {
    return { interruptId, status: a.value === s.affirmative ? "approved" : "rejected", answer: a };
  }
  return { interruptId, status: "answered", answer: a };
}

/** 一个决策是否已关闭（有了答案）。 */
export function isAnswered(decision) {
  return isObj(decision) && decision.answer !== undefined && decision.answer !== null;
}