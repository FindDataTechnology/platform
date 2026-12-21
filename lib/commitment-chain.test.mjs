// lib/commitment-chain.test.mjs —— tide-commitment-chain-v0 1.1 纯函数验收。
// 验收单元：commitment-chain-pure-lint（node --test lib/commitment-chain.test.mjs）。
// 覆盖 A1–A12 每条断言的红/绿用例 + 稳定性（幂等、内容寻址、反查）。
// 负例（必须红）：删掉 A5 覆盖检查 → 用例「证据不覆盖不得 approve」红；
//                把 undetermined 折成 pass → 用例「undetermined 不得折算 pass」红。
import test from "node:test";
import assert from "node:assert/strict";

import {
  SCHEMA,
  ID_PATTERNS,
  OBSERVED_VALUES,
  REASON_CODES,
  VC_KINDS,
  VERDICT_VALUES,
  citationsOf,
  isChangeId,
  isDecisionId,
  isEvidenceId,
  isSpecId,
  isVcId,
  lintChain,
  makeEvidenceId,
  missingLinks,
} from "./commitment-chain.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const OLD_SHA = "aaaaaaaabbbbbbbbccccccccddddddddeeeeeeee";
const NOW = "2026-12-21T12:00:00.000+08:00";

const EV_CONTENT = {
  vc: "vc:commitment-chain/unit",
  commit: HEAD,
  run_id: "run-1",
  observed: "pass",
  reproduce: "node --test lib/commitment-chain.test.mjs",
  harness: "doubao",
  at: "2026-12-21T08:00:00.000Z",
};

function makeEv(over = {}) {
  const content = { ...EV_CONTENT, ...over };
  return { id: makeEvidenceId(content), ...content };
}

function baseDoc() {
  const ev = makeEv();
  const vc = {
    id: "vc:commitment-chain/unit",
    kind: "command",
    target: "node --test lib/commitment-chain.test.mjs",
    expect: "exit-0",
    bound_to: "spec:commitment-chain",
    state: "active",
    statement: "纯函数测试全绿",
  };
  const dec = {
    id: "dec:tide-commitment-chain-v0/1",
    issuer: "r-steward",
    verdict: "approve",
    cites: [ev.id],
    rationale: "证据齐全",
    issued_at: "2026-12-21T08:05:00.000Z",
    state: "active",
  };
  return {
    schema: SCHEMA,
    change: {
      id: "change:tide-commitment-chain-v0",
      specs: ["spec:commitment-chain"],
      head: HEAD,
      state: "landed",
    },
    verifyConditions: [vc],
    evidence: [ev],
    decisions: [dec],
  };
}

const codes = (res) => res.violations.map((x) => x.code);
const hasCode = (res, code) => codes(res).includes(code);

test("词表与 ID 形态：SCHEMA / 闭集 / 五实体正则 / 内容寻址幂等", () => {
  assert.equal(SCHEMA, "tide-commitment/v0");
  assert.deepEqual(Object.keys(ID_PATTERNS), ["spec", "change", "vc", "evidence", "decision"]);
  assert.deepEqual([...OBSERVED_VALUES], ["pass", "fail", "undetermined"]);
  assert.deepEqual([...VERDICT_VALUES], ["approve", "reject", "defer", "escalate", "revoke"]);
  assert.deepEqual([...REASON_CODES], [
    "implementation-defect",
    "verify-defect",
    "env-flake",
    "spec-gap",
  ]);
  assert.deepEqual([...VC_KINDS], ["command", "probe", "http", "artifact", "browser"]);

  assert.ok(isSpecId("spec:commitment-chain"));
  assert.ok(isChangeId("change:tide-commitment-chain-v0"));
  assert.ok(isVcId("vc:commitment-chain/unit"));
  assert.ok(isVcId("vc:commitment-chain/unit@2"));
  assert.ok(isEvidenceId("ev:sha256:0123456789ab"));
  assert.ok(isDecisionId("dec:tide-commitment-chain-v0/1"));
  assert.equal(isSpecId("spec:"), false);
  assert.equal(isSpecId("change:x"), false);
  assert.equal(isVcId("vc:no-slash"), false);
  assert.equal(isEvidenceId("ev:sha256:XYZ"), false);
  assert.equal(isDecisionId("dec:x/abc"), false);

  const a = makeEvidenceId({ b: 2, a: 1, id: "ev:sha256:ignored" });
  const b = makeEvidenceId({ a: 1, b: 2 });
  assert.match(a, /^ev:sha256:[0-9a-f]{12}$/);
  assert.equal(a, b, "对象键序无关、剔除 id 字段 → 同内容同 ID（幂等）");
  assert.equal(makeEvidenceId("same"), makeEvidenceId("same"));
  assert.notEqual(makeEvidenceId("same"), makeEvidenceId("other"));
});

test("基线：完整链 ok=true、missing=[]、violations=[]", () => {
  const res = lintChain(baseDoc(), { now: NOW });
  assert.deepEqual(res.violations, []);
  assert.deepEqual(res.missing, []);
  assert.equal(res.ok, true);
});

test("A1：Change 不引用 Spec / 引用非法 spec → violation A1", () => {
  const none = baseDoc();
  none.change.specs = [];
  const r1 = lintChain(none, { now: NOW });
  assert.ok(hasCode(r1, "A1"), `应报 A1，实际 ${codes(r1)}`);
  assert.ok(r1.missing.some((m) => m.ring === "spec"));
  assert.equal(r1.ok, false);

  const bad = baseDoc();
  bad.change.specs = ["not-a-spec"];
  const r2 = lintChain(bad, { now: NOW });
  assert.ok(hasCode(r2, "A1"));
});

test("A2：VerifyCondition 必须可执行（kind/target/expect/bound_to 缺一不可）", () => {
  const noTarget = baseDoc();
  delete noTarget.verifyConditions[0].target;
  const r1 = lintChain(noTarget, { now: NOW });
  assert.ok(hasCode(r1, "A2"), `缺 target 应报 A2，实际 ${codes(r1)}`);

  const proseOnly = baseDoc();
  proseOnly.verifyConditions[0] = {
    id: "vc:commitment-chain/unit",
    statement: "我觉得应该通过",
    state: "active",
  };
  const r2 = lintChain(proseOnly, { now: NOW });
  assert.ok(hasCode(r2, "A2"));

  const retired = baseDoc();
  retired.verifyConditions[0].state = "retired";
  const r3 = lintChain(retired, { now: NOW });
  assert.ok(hasCode(r3, "A2"), "解析后没有 active 必需条件应报 A2");

  const badKind = baseDoc();
  badKind.verifyConditions[0].kind = "vibes";
  assert.ok(hasCode(lintChain(badKind, { now: NOW }), "A2"));
});

test("A3：Evidence 单点绑定 + commit/run_id/reproduce 必填", () => {
  const doc = baseDoc();
  doc.evidence[0].vc = "vc:nonexistent/one";
  doc.evidence[0].id = makeEvidenceId(doc.evidence[0]);
  doc.decisions[0].cites = [doc.evidence[0].id];
  const r1 = lintChain(doc, { now: NOW });
  assert.ok(hasCode(r1, "A3"), `绑定不存在的 vc 应报 A3，实际 ${codes(r1)}`);

  const doc2 = baseDoc();
  delete doc2.evidence[0].run_id;
  doc2.evidence[0].id = makeEvidenceId(doc2.evidence[0]);
  doc2.decisions[0].cites = [doc2.evidence[0].id];
  const r2 = lintChain(doc2, { now: NOW });
  assert.ok(hasCode(r2, "A3"));
});

test("A4：内容寻址——改内容不改 id → A4；同内容重复写入幂等", () => {
  const doc = baseDoc();
  doc.evidence[0].observed = "fail"; // 内容改了，id 还是旧内容算出来的
  const res = lintChain(doc, { now: NOW });
  assert.ok(hasCode(res, "A4"), `同 ID 不同内容应报 A4，实际 ${codes(res)}`);

  const content = { ...EV_CONTENT };
  const ev1 = makeEv(content);
  const ev2 = { ...ev1 }; // 同内容重复写入
  assert.equal(ev1.id, ev2.id, "同内容重复写入返回同一 ev:sha256 ID");

  const dupDoc = baseDoc();
  dupDoc.evidence.push({ ...dupDoc.evidence[0] });
  const rDup = lintChain(dupDoc, { now: NOW });
  assert.equal(hasCode(rDup, "A4"), false, "重复同内容证据不视为违规");
});

test("A5：证据不覆盖全部必需 VerifyCondition 不得 approve", () => {
  const doc = baseDoc();
  const ev2 = makeEv({ vc: "vc:commitment-chain/other", run_id: "run-2" });
  const vc2 = {
    ...doc.verifyConditions[0],
    id: "vc:commitment-chain/other",
    target: "node --test other.mjs",
  };
  doc.verifyConditions.push(vc2);
  doc.evidence.push(ev2);
  // 有 2 条必需 vc，但 approve 只引用 1 条 pass Evidence
  const res = lintChain(doc, { now: NOW });
  assert.ok(hasCode(res, "A5"), `缺覆盖应报 A5，实际 ${codes(res)}`);
  assert.equal(res.ok, false);

  // 补齐第 2 条 → 不再 A5
  doc.decisions[0].cites = [doc.evidence[0].id, ev2.id];
  const res2 = lintChain(doc, { now: NOW });
  assert.equal(hasCode(res2, "A5"), false, `补齐覆盖后不应报 A5，实际 ${codes(res2)}`);
  assert.equal(res2.ok, true);
});

test("A6：Evidence.commit 不是当前交付 commit 且不可追溯 → A6", () => {
  const doc = baseDoc();
  doc.evidence[0] = makeEv({ commit: OLD_SHA });
  doc.decisions[0].cites = [doc.evidence[0].id];
  const r1 = lintChain(doc, { now: NOW });
  assert.ok(hasCode(r1, "A6"), `旧 commit 应报 A6，实际 ${codes(r1)}`);

  // 声明旧 commit 是祖先 → 可追溯，A6 消失
  doc.change.ancestors = [OLD_SHA];
  const r2 = lintChain(doc, { now: NOW });
  assert.equal(hasCode(r2, "A6"), false, `加入 ancestors 后不应报 A6，实际 ${codes(r2)}`);
});

test("A7/A8：无有效 approve 不得 landed；revoke 追加事件使 approve 失效且不删史", () => {
  const doc = baseDoc();
  doc.decisions = [];
  const r1 = lintChain(doc, { now: NOW });
  assert.ok(hasCode(r1, "A7"), `landed 无 decision 应报 A7，实际 ${codes(r1)}`);
  assert.ok(r1.missing.some((m) => m.ring === "decision"));

  // 非 landed 的 change 缺 decision 不报 A7（但 ok 仍为 false）
  const inProgress = baseDoc();
  inProgress.change.state = "verifying";
  inProgress.decisions = [];
  const rIp = lintChain(inProgress, { now: NOW });
  assert.equal(hasCode(rIp, "A7"), false);
  assert.equal(rIp.ok, false);

  // 追加 revoke 指向原 approve → approve 失效 → landed 报 A7；原记录仍在、无 A8
  const revoked = baseDoc();
  revoked.decisions.push({
    id: "dec:tide-commitment-chain-v0/2",
    issuer: "r-steward",
    verdict: "revoke",
    revokes: "dec:tide-commitment-chain-v0/1",
    cites: [],
    rationale: "发现证据过期",
    issued_at: "2026-12-21T09:00:00.000Z",
    state: "active",
  });
  const r2 = lintChain(revoked, { now: NOW });
  assert.ok(hasCode(r2, "A7"), `revoke 后 landed 应报 A7，实际 ${codes(r2)}`);
  assert.equal(hasCode(r2, "A8"), false);
  assert.equal(revoked.decisions.length, 2, "撤销不删原 Decision");

  // revoke 指向不存在的 Decision → A8（疑似删史）
  const ghost = baseDoc();
  ghost.decisions.push({
    id: "dec:tide-commitment-chain-v0/3",
    issuer: "r-steward",
    verdict: "revoke",
    revokes: "dec:tide-commitment-chain-v0/99",
    cites: [],
    rationale: "指向不存在的裁决",
    issued_at: "2026-12-21T09:10:00.000Z",
    state: "active",
  });
  const r3 = lintChain(ghost, { now: NOW });
  assert.ok(hasCode(r3, "A8"));
});

test("A9：同一条 Evidence 被两个 Decision 引用，反查得到两个引用者且不报冲突", () => {
  const doc = baseDoc();
  doc.decisions.push({
    id: "dec:tide-commitment-chain-v0/2",
    issuer: "r-reviewer",
    verdict: "approve",
    cites: [doc.evidence[0].id],
    rationale: "复核同一证据",
    issued_at: "2026-12-21T08:30:00.000Z",
    state: "active",
  });
  const res = lintChain(doc, { now: NOW });
  assert.equal(res.ok, true, `共享证据不应报 violation，实际 ${JSON.stringify(res.violations)}`);
  assert.deepEqual(citationsOf(doc, doc.evidence[0].id).sort(), [
    "dec:tide-commitment-chain-v0/1",
    "dec:tide-commitment-chain-v0/2",
  ]);
});

test("A10：observed 三值闭集；undetermined 不得折算为 pass", () => {
  const bad = baseDoc();
  bad.evidence[0].observed = "maybe";
  bad.evidence[0].id = makeEvidenceId(bad.evidence[0]);
  bad.decisions[0].cites = [bad.evidence[0].id];
  const r1 = lintChain(bad, { now: NOW });
  assert.ok(hasCode(r1, "A10"), `非法 observed 应报 A10，实际 ${codes(r1)}`);

  const undetermined = baseDoc();
  undetermined.evidence[0] = makeEv({ observed: "undetermined" });
  undetermined.decisions[0].cites = [undetermined.evidence[0].id];
  const r2 = lintChain(undetermined, { now: NOW });
  assert.ok(hasCode(r2, "A5"), "undetermined 证据不能支撑 approve（A5）");
  assert.ok(hasCode(r2, "A7"), "undetermined 折算不了 pass → landed 无有效 approve（A7）");
  assert.equal(r2.ok, false);
});

test("A11：reject 必须带合法 reason_code", () => {
  const missing = baseDoc();
  missing.decisions.push({
    id: "dec:tide-commitment-chain-v0/2",
    issuer: "r-verifier",
    verdict: "reject",
    cites: [missing.evidence[0].id],
    rationale: "验收探针未过",
    issued_at: "2026-12-21T08:10:00.000Z",
    state: "active",
  });
  assert.ok(hasCode(lintChain(missing, { now: NOW }), "A11"));

  const invalid = baseDoc();
  invalid.decisions.push({
    id: "dec:tide-commitment-chain-v0/2",
    issuer: "r-verifier",
    verdict: "reject",
    reason_code: "whatever",
    cites: [invalid.evidence[0].id],
    rationale: "验收探针未过",
    issued_at: "2026-12-21T08:10:00.000Z",
    state: "active",
  });
  assert.ok(hasCode(lintChain(invalid, { now: NOW }), "A11"));

  const okReject = baseDoc();
  okReject.decisions.push({
    id: "dec:tide-commitment-chain-v0/3",
    issuer: "r-verifier",
    verdict: "reject",
    reason_code: "implementation-defect",
    cites: [okReject.evidence[0].id],
    rationale: "实现缺陷",
    issued_at: "2026-12-21T08:20:00.000Z",
    state: "active",
  });
  const r = lintChain(okReject, { now: NOW });
  assert.equal(hasCode(r, "A11"), false);
  assert.equal(r.ok, true);
});

test("A12：legacy——有旧 notes 无 ev: 证据 → legacy-missing，不补造", () => {
  const doc = {
    schema: SCHEMA,
    change: {
      id: "change:tide-legacy-change",
      specs: ["spec:commitment-chain"],
      state: "verifying",
    },
    verifyConditions: baseDoc().verifyConditions,
    evidence: [],
    decisions: [],
    legacyNotes: ["notes/verify-1797803410850.md"],
  };
  const res = lintChain(doc, { now: NOW });
  assert.ok(hasCode(res, "A12"));
  assert.deepEqual(
    res.missing.filter((m) => m.ring === "evidence"),
    [{ ring: "evidence", reason: "legacy-missing" }],
  );
  assert.equal(res.ok, false);
  assert.equal(doc.evidence.length, 0, "不得补造 Evidence");
  assert.equal(doc.decisions.length, 0, "不得补造 Decision");
});

test("missingLinks：只有 change 对象时列出三段缺环；过期 approve 失效", () => {
  const bare = {
    schema: SCHEMA,
    change: {
      id: "change:tide-commitment-chain-v0",
      specs: ["spec:commitment-chain"],
      state: "in_progress",
    },
  };
  const rings = missingLinks(bare).map((m) => m.ring);
  assert.deepEqual(rings, ["verify-condition", "evidence", "decision"]);

  const exp = baseDoc();
  exp.decisions[0].expires_at = "2026-12-21T03:00:00.000Z"; // = 11:00+08:00
  const r = lintChain(exp, { now: "2026-12-21T12:00:00.000+08:00" });
  assert.ok(hasCode(r, "A7"), `过期 approve 应失去效力（A7），实际 ${codes(r)}`);
  const rFresh = lintChain(exp, { now: "2026-12-21T08:30:00.000+08:00" });
  assert.equal(hasCode(rFresh, "A7"), false, "未过期时 approve 有效");
});