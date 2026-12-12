// 1.1 决策原语单测（本机 node --test 可跑）
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateSchema, validateAnswer, schemaFromInterrupt, answerToResume, isAnswered,
  DECISION_KINDS,
} from "../lib/room-decision.js";

test("三种形状都被接受", () => {
  assert.deepEqual(validateSchema({ kind: "approve", approve: ["批准", "拒绝"] }).kind, "approve");
  assert.equal(validateSchema({ kind: "choice", options: ["A", "B"] }).kind, "choice");
  assert.equal(validateSchema({ kind: "text" }).kind, "text");
  assert.deepEqual([...DECISION_KINDS], ["approve", "choice", "text"]);
});

test("未知形状被拒（不猜、不降级）", () => {
  for (const k of ["multi", "boolean", "", undefined]) {
    assert.throws(() => validateSchema({ kind: k }), (e) => e.code === "BAD_DECISION");
  }
  assert.throws(() => validateSchema(null), (e) => e.code === "BAD_DECISION");
});

test("approve：标签必须恰好两个且非空", () => {
  assert.throws(() => validateSchema({ kind: "approve", approve: ["only"] }), /恰好两个/);
  assert.throws(() => validateSchema({ kind: "approve", approve: ["a", "  "] }), /非空/);
});

test("choice：至少两选项，min/max 合法", () => {
  assert.throws(() => validateSchema({ kind: "choice", options: ["A"] }), /至少需要两个/);
  assert.throws(() => validateSchema({ kind: "choice", options: ["A", "B"], multiple: true, min: 0 }), /min\/max/);
  const multi = validateSchema({ kind: "choice", options: ["A", "B", "C"], multiple: true, min: 2, max: 3 });
  assert.deepEqual({ min: multi.min, max: multi.max, multiple: multi.multiple }, { min: 2, max: 3, multiple: true });
});

test("approve 答案：只接受声明的两个标签", () => {
  const s = { kind: "approve", approve: ["批准", "拒绝"] };
  assert.deepEqual(validateAnswer(s, "批准"), { kind: "approve", value: "批准" });
  assert.deepEqual(validateAnswer(s, { value: "拒绝" }), { kind: "approve", value: "拒绝" });
  assert.throws(() => validateAnswer(s, "maybe"), (e) => e.code === "BAD_ANSWER");
});

test("choice 答案：越界拒绝、单选取多拒绝、多选边界", () => {
  const single = { kind: "choice", options: ["A", "B"] };
  assert.deepEqual(validateAnswer(single, "A"), { kind: "choice", values: ["A"] });
  assert.throws(() => validateAnswer(single, "Z"), /不在范围/);
  assert.throws(() => validateAnswer(single, ["A", "B"]), /只能选一个/);

  const multi = { kind: "choice", options: ["A", "B", "C"], multiple: true, min: 2, max: 2 };
  assert.deepEqual(validateAnswer(multi, ["A", "B"]).values, ["A", "B"]);
  assert.throws(() => validateAnswer(multi, ["A"]), /至少选 2/);
  assert.throws(() => validateAnswer(multi, ["A", "B", "C"]), /最多选 2/);
});

test("text 答案：长度边界", () => {
  const s = { kind: "text", minLength: 2, maxLength: 5 };
  assert.deepEqual(validateAnswer(s, "  ok  "), { kind: "text", text: "ok" });
  assert.throws(() => validateAnswer(s, "a"), /至少 2/);
  assert.throws(() => validateAnswer(s, "abcdefgh"), /最多 5/);
  assert.throws(() => validateAnswer(s, 123), /是文本/);
});

test("缺答案被拒", () => {
  const s = { kind: "approve", approve: ["y", "n"] };
  assert.throws(() => validateAnswer(s, undefined), (e) => e.code === "BAD_ANSWER");
  assert.throws(() => validateAnswer(s, null), (e) => e.code === "BAD_ANSWER");
});

test("schemaFromInterrupt：无 responseSchema 退化为 approve（等价现状）", () => {
  assert.deepEqual(schemaFromInterrupt({ id: "i", reason: "r" }),
    { kind: "approve", approve: ["批准", "拒绝"] });
  assert.equal(schemaFromInterrupt({ id: "i", responseSchema: { kind: "text" } }).kind, "text");
  // 下划线写法也认
  assert.equal(schemaFromInterrupt({ id: "i", response_schema: { kind: "choice", options: ["A", "B"] } }).kind, "choice");
});

test("answerToResume：approve 映射到 approved/rejected，其余为 answered", () => {
  const ap = { kind: "approve", approve: ["批准", "拒绝"] };
  assert.deepEqual(answerToResume("i1", ap, "批准").status, "approved");
  assert.deepEqual(answerToResume("i1", ap, "拒绝").status, "rejected");
  const ch = { kind: "choice", options: ["A", "B"] };
  assert.deepEqual(answerToResume("i2", ch, "A"), {
    interruptId: "i2", status: "answered", answer: { kind: "choice", values: ["A"] },
  });
});

test("isAnswered", () => {
  assert.equal(isAnswered({ answer: { kind: "approve" } }), true);
  assert.equal(isAnswered({}), false);
  assert.equal(isAnswered(null), false);
});
// ── 3.x：从落库的 meta 恢复 schema 并校验答案（路由层用的同一套）────────────
import { schemaFromInterrupt as _sfi } from "../lib/room-decision.js";

test("3.x 从 approval_pending.meta.decision.schema 恢复形状", () => {
  const meta = { decision: { schema: { kind: "choice", options: ["A", "B"], multiple: false } } };
  const s = _sfi({ id: "i", responseSchema: meta.decision?.schema });
  assert.equal(s.kind, "choice");
  assert.deepEqual(s.options, ["A", "B"]);
});

test("3.x 未声明 schema 的旧行退化为 approve（兼容已存在的房间消息）", () => {
  const meta = { memberId: "m", ref: "r" }; // 老数据没有 decision
  const s = _sfi({ id: "i", responseSchema: meta.decision?.schema });
  assert.deepEqual(s, { kind: "approve", approve: ["批准", "拒绝"] });
});

test("3.x 不合形状的答案被拒，决策不关闭（answerToResume 不产 status）", () => {
  const s = { kind: "choice", options: ["A", "B"] };
  assert.throws(() => validateAnswer(s, "Z"), (e) => e.code === "BAD_ANSWER");
});

// ── 显式 affirmative：不靠标签顺序猜「哪个是同意」────────────────────────────
test("默认 affirmative = 第一个标签（兼容已落库的老决策）", () => {
  const s = validateSchema({ kind: "approve", approve: ["批准", "拒绝"] });
  assert.equal(s.affirmative, "批准");
  assert.equal(answerToResume("i", s, "拒绝").status, "rejected");
});

test("标签顺序反了也不会判错（显式声明 affirmative）", () => {
  const s = validateSchema({ kind: "approve", approve: ["拒绝", "批准"], affirmative: ["批准"] });
  assert.equal(s.affirmative, "批准", "不靠位置猜");
  assert.equal(answerToResume("i", s, "批准").status, "approved");
  assert.equal(answerToResume("i", s, "拒绝").status, "rejected");
});

test("affirmative 不在标签里就拒绝（不静默取第一个）", () => {
  assert.throws(() => validateSchema({ kind: "approve", approve: ["A", "B"], affirmative: ["C"] }), /affirmative/);
});
