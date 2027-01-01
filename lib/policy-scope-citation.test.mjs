import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  POLICY_SCOPE_SCHEMA,
  askPolicyScope,
  detectQuestionTopics,
  normalizeClauseAnchor,
  normalizePolicyTopic,
  readPolicyScope,
  unwrapPolicyPayload,
} from "./policy-scope-citation.js";

const FIXTURE_DOC = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/zhengxin-policy-scope.json", import.meta.url), "utf8"),
);
const FIXTURE = FIXTURE_DOC.payload;
const clone = (value) => JSON.parse(JSON.stringify(value));

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE_DOC._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE_DOC._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE_DOC._fixture?.note);
});

test("reads the policy scope payload: clause anchors, quotes, interpretations, conflict group and envelope", () => {
  const out = readPolicyScope(FIXTURE);
  assert.equal(out.schema, POLICY_SCOPE_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);

  assert.equal(out.document.id, "policy:sample/2026/example-01");
  assert.match(out.document.title, /示例政策文件/);
  assert.equal(out.question, "这份政策的作用对象与生效期限是什么？");

  assert.equal(out.provenance.source, "govcn");
  assert.equal(out.provenance.stable_id, "policy:sample/2026/example-01");
  assert.equal(out.provenance.as_of, "2026-12-28");
  assert.equal(out.provenance.as_of_valid, true);
  assert.ok(out.provenance.attribution);
  assert.deepEqual(out.provenance.missing, []);

  assert.equal(out.readings.length, 3);
  const scope = out.readings.find((reading) => reading.id === "r-scope-1");
  assert.equal(scope.topic, "scope");
  assert.deepEqual(scope.anchor, {
    article: "第一条",
    paragraph: "第一款",
    segment: "第一段",
    label: "第一条第一款第一段",
    clause_level: true,
    complete: true,
  });
  assert.match(scope.quote, /企业事业单位/);
  assert.match(scope.interpretation, /作用对象/);
  assert.equal(scope.ref, "policy:sample/2026/example-01#art-1-p1-s1");
  assert.equal(scope.citation_complete, true);

  for (const reading of out.readings) {
    assert.ok(reading.anchor.label);
    assert.match(reading.anchor.label, /[条款段]/);
    assert.ok(reading.quote);
    assert.ok(reading.interpretation);
    assert.ok(reading.ref);
    assert.equal(reading.citation_complete, true);
    assert.equal(reading.quote_missing, false);
    assert.equal(reading.anchor_missing, false);
  }

  // conflicting clauses stay side by side in conflicts[] and in flat readings[]
  assert.equal(out.conflicts.length, 1);
  const conflict = out.conflicts[0];
  assert.equal(conflict.id, "cg-term");
  assert.equal(conflict.topic, "effective_period");
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.resolved, false);
  assert.equal(conflict.silent_choice, false);
  assert.ok(conflict.reason);
  assert.equal(conflict.readings.length, 2);
  const sideQuotes = new Set(conflict.readings.map((side) => side.quote));
  const sideReadings = new Set(conflict.readings.map((side) => side.interpretation));
  assert.equal(sideQuotes.size, 2);
  assert.equal(sideReadings.size, 2);
  for (const side of conflict.readings) {
    assert.ok(side.anchor?.label);
    assert.ok(side.quote);
    assert.ok(side.interpretation);
    assert.ok(side.ref);
    assert.equal(side.citation_complete, true);
    const flat = out.readings.find((reading) => reading.id === side.id);
    assert.ok(flat, `conflict side ${side.id} must remain in flat readings`);
    assert.equal(flat.quote, side.quote);
    assert.equal(flat.interpretation, side.interpretation);
    assert.ok(flat.conflict_ids.includes("cg-term"));
  }

  assert.equal(out.envelopes.length, 1);
  assert.equal(out.envelope_complete, true);
  const envelope = out.envelope;
  assert.equal(envelope.complete, true);
  assert.deepEqual(envelope.gaps, []);
  assert.match(envelope.conclusion, /作用对象/);
  assert.equal(envelope.confidence, "medium");
  assert.equal(envelope.confidence_valid, true);
  assert.match(envelope.may_be_wrong, /适用例外/);
  assert.match(envelope.would_overturn, /stable_id/);
  assert.equal(envelope.evidence.length, 3);
  for (const ev of envelope.evidence) {
    assert.ok(ev.ref);
    assert.equal(ev.provenance_missing, false);
  }
  assert.equal(envelope.overturn_conditions.length, 2);
  assert.ok(envelope.overturn_conditions.every((condition) => condition.testable));
  assert.equal(envelope.overturn_testable, true);

  assert.deepEqual(out.no_action_advice, { ok: true, matches: [] });
});

test("askPolicyScope answers 作用对象与生效期限 with clause anchors and side-by-side conflicts", () => {
  const out = askPolicyScope(FIXTURE, { question: "这份政策的作用对象与生效期限是什么？" });
  assert.equal(out.ok, true);
  assert.deepEqual(out.topics, ["scope", "effective_period"]);
  assert.equal(out.answers.length, 2);
  assert.equal(out.envelope_complete, true);
  assert.equal(out.no_action_advice.ok, true);

  const scopeAnswer = out.answers.find((answer) => answer.topic === "scope");
  assert.equal(scopeAnswer.ok, true);
  assert.equal(scopeAnswer.readings.length, 1);
  assert.equal(scopeAnswer.readings[0].anchor.label, "第一条第一款第一段");
  assert.equal(scopeAnswer.readings[0].quote, "本政策适用于在示例行政区域内登记的企业事业单位。");
  assert.equal(scopeAnswer.conflicts.length, 0);

  const periodAnswer = out.answers.find((answer) => answer.topic === "effective_period");
  assert.equal(periodAnswer.ok, true);
  assert.equal(periodAnswer.readings.length, 2);
  assert.equal(periodAnswer.conflicts.length, 1);
  const periodConflict = periodAnswer.conflicts[0];
  assert.equal(periodConflict.status, "conflict");
  assert.equal(periodConflict.readings.length, 2);
  for (const side of periodConflict.readings) {
    assert.ok(side.anchor.label);
    assert.ok(side.quote);
    assert.ok(side.interpretation);
  }
  assert.notEqual(periodConflict.readings[0].quote, periodConflict.readings[1].quote);

  // normalized output can be asked again, and payload question is reused when none supplied
  const fromNormalized = askPolicyScope(readPolicyScope(FIXTURE));
  assert.equal(fromNormalized.ok, true);
  assert.deepEqual(fromNormalized.topics, ["scope", "effective_period"]);
  assert.deepEqual(
    fromNormalized.answers.map((answer) => answer.topic),
    ["scope", "effective_period"],
  );
});

test("question topics are detected and unknown topics return an explicit gap without fabricating readings", () => {
  assert.deepEqual(detectQuestionTopics("作用对象是谁？"), ["scope"]);
  assert.deepEqual(detectQuestionTopics("什么时候生效？"), ["effective_period"]);
  assert.deepEqual(detectQuestionTopics("作用对象与生效期限"), ["scope", "effective_period"]);
  assert.deepEqual(detectQuestionTopics("今天天气如何？"), []);

  const unknown = askPolicyScope(FIXTURE, { question: "今天天气如何？" });
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.topics, []);
  assert.deepEqual(unknown.answers, []);
  assert.ok(unknown.gaps.some((gap) => gap.stage === "answer" && gap.reason === "question_topic_unrecognized"));

  const missingTopicPayload = clone(FIXTURE);
  missingTopicPayload.readings = missingTopicPayload.readings.filter((reading) => reading.id !== "r-scope-1");
  const partial = askPolicyScope(missingTopicPayload, { question: "作用对象与生效期限是什么？" });
  assert.equal(partial.ok, false);
  const scopeAnswer = partial.answers.find((answer) => answer.topic === "scope");
  assert.equal(scopeAnswer.ok, false);
  assert.deepEqual(scopeAnswer.readings, []);
  assert.ok(scopeAnswer.gaps.some((gap) => gap.reason === "no_reading_for_topic" && gap.topic === "scope"));
  const periodAnswer = partial.answers.find((answer) => answer.topic === "effective_period");
  assert.equal(periodAnswer.readings.length, 2);
});

test("anchor normalization parses 条/款/段 from strings, flat fields and structured objects", () => {
  assert.deepEqual(normalizeClauseAnchor({ anchor: "第三条第二款第一段" }), {
    article: "第三条",
    paragraph: "第二款",
    segment: "第一段",
    label: "第三条第二款第一段",
    clause_level: true,
    complete: true,
  });
  assert.deepEqual(normalizeClauseAnchor({ article: "第四条", paragraph: "第二款" }), {
    article: "第四条",
    paragraph: "第二款",
    segment: null,
    label: "第四条第二款",
    clause_level: true,
    complete: true,
  });
  assert.deepEqual(normalizeClauseAnchor({ anchor: { clause: "第 5 条 第 2 款" } }), {
    article: "第5条",
    paragraph: "第2款",
    segment: null,
    label: "第 5 条 第 2 款",
    clause_level: true,
    complete: true,
  });
  assert.deepEqual(normalizeClauseAnchor({ anchor: "附件说明" }), {
    article: null,
    paragraph: null,
    segment: null,
    label: "附件说明",
    clause_level: false,
    complete: false,
  });
  assert.deepEqual(normalizeClauseAnchor({}), {
    article: null,
    paragraph: null,
    segment: null,
    label: null,
    clause_level: false,
    complete: false,
  });

  assert.equal(normalizePolicyTopic("作用对象"), "scope");
  assert.equal(normalizePolicyTopic("适用范围"), "scope");
  assert.equal(normalizePolicyTopic("生效期限"), "effective_period");
  assert.equal(normalizePolicyTopic("有效期"), "effective_period");
  assert.equal(normalizePolicyTopic("scope"), "scope");
  assert.equal(normalizePolicyTopic("effective_period"), "effective_period");
});

test("missing original text or anchor returns an explicit gap with reason and never fabricates a citation", () => {
  const noQuotePayload = clone(FIXTURE);
  const quoteVictim = noQuotePayload.readings.find((reading) => reading.id === "r-term-2");
  delete quoteVictim.quote;
  const noQuote = readPolicyScope(noQuotePayload);
  assert.equal(noQuote.ok, false);
  const quoteGap = noQuote.gaps.find((gap) => gap.stage === "citation" && gap.reason === "quote_missing");
  assert.equal(quoteGap?.item, "r-term-2");
  const quoteReading = noQuote.readings.find((reading) => reading.id === "r-term-2");
  assert.equal(quoteReading.quote, null);
  assert.equal(quoteReading.quote_missing, true);
  assert.equal(quoteReading.citation_complete, false);
  const quoteConflict = noQuote.conflicts.find((conflict) => conflict.id === "cg-term");
  assert.equal(quoteConflict.status, "incomplete");
  assert.equal(quoteConflict.readings.length, 2);
  const missingSide = quoteConflict.readings.find((side) => side.id === "r-term-2");
  assert.equal(missingSide.quote, null);
  assert.ok(
    noQuote.gaps.some(
      (gap) => gap.stage === "conflict" && gap.reason === "side_citation_missing" && gap.item === "r-term-2",
    ),
  );

  const noAnchorPayload = clone(FIXTURE);
  const anchorVictim = noAnchorPayload.readings.find((reading) => reading.id === "r-scope-1");
  delete anchorVictim.anchor;
  delete anchorVictim.quote;
  delete anchorVictim.ref;
  const noAnchor = readPolicyScope(noAnchorPayload);
  assert.equal(noAnchor.ok, false);
  const anchorReasons = noAnchor.gaps.filter((gap) => gap.stage === "citation").map((gap) => gap.reason);
  assert.ok(anchorReasons.includes("anchor_missing"));
  assert.ok(anchorReasons.includes("quote_missing"));
  assert.ok(anchorReasons.includes("ref_missing"));
  const anchorReading = noAnchor.readings.find((reading) => reading.id === "r-scope-1");
  assert.deepEqual(anchorReading.anchor, {
    article: null,
    paragraph: null,
    segment: null,
    label: null,
    clause_level: false,
    complete: false,
  });
  assert.equal(anchorReading.quote, null);
  assert.equal(anchorReading.ref, null);
  assert.equal(anchorReading.ref_derived, false);

  const badAnchorPayload = clone(FIXTURE);
  badAnchorPayload.readings[0].anchor = "附件说明";
  const badAnchor = readPolicyScope(badAnchorPayload);
  assert.equal(badAnchor.ok, false);
  const badAnchorReading = badAnchor.readings.find((reading) => reading.id === "r-scope-1");
  assert.equal(badAnchorReading.anchor.complete, false);
  assert.ok(
    badAnchor.gaps.some(
      (gap) => gap.stage === "citation" && gap.reason === "anchor_not_clause_level" && gap.item === "r-scope-1",
    ),
  );
});

test("no original text at all surfaces upstream gaps and reason instead of inventing a clause", () => {
  const payload = {
    document: clone(FIXTURE.document),
    readings: [],
    reason: "原文未入库，无法引用条款",
    gaps: [{ stage: "citation", reason: "original_text_unavailable", detail: "政策原文 PDF 未抽取" }],
    judgment: clone(FIXTURE.judgment),
  };
  const out = readPolicyScope(payload);
  assert.equal(out.ok, false);
  assert.equal(out.readings.length, 0);
  assert.equal(out.conflicts.length, 0);
  const missing = out.gaps.find((gap) => gap.stage === "readings" && gap.reason === "missing");
  assert.equal(missing?.detail, "原文未入库，无法引用条款");
  assert.ok(
    out.gaps.some(
      (gap) =>
        gap.stage === "citation" &&
        gap.reason === "original_text_unavailable" &&
        gap.detail === "政策原文 PDF 未抽取",
    ),
  );
});

test("conflict groups keep every side; single-sided or missing sides are explicit gaps", () => {
  const implicitPayload = clone(FIXTURE);
  delete implicitPayload.conflicts;
  const implicit = readPolicyScope(implicitPayload);
  assert.equal(implicit.ok, true);
  assert.equal(implicit.conflicts.length, 1);
  assert.equal(implicit.conflicts[0].id, "cg-term");
  assert.equal(implicit.conflicts[0].status, "conflict");
  assert.equal(implicit.conflicts[0].readings.length, 2);

  const pairPayload = clone(FIXTURE);
  delete pairPayload.conflicts;
  for (const reading of pairPayload.readings) delete reading.conflict_group;
  pairPayload.readings.find((reading) => reading.id === "r-term-2").conflict_with = ["r-term-1"];
  const pair = readPolicyScope(pairPayload);
  assert.equal(pair.ok, true);
  assert.equal(pair.conflicts.length, 1);
  assert.equal(pair.conflicts[0].status, "conflict");
  assert.equal(pair.conflicts[0].readings.length, 2);
  assert.ok(pair.readings.find((reading) => reading.id === "r-term-1").conflict_ids.length === 1);
  assert.ok(pair.readings.find((reading) => reading.id === "r-term-2").conflict_ids.length === 1);

  const singlePayload = clone(FIXTURE);
  singlePayload.conflicts[0].refs = ["r-term-1"];
  delete singlePayload.readings.find((reading) => reading.id === "r-term-2").conflict_group;
  const single = readPolicyScope(singlePayload);
  assert.equal(single.ok, false);
  assert.equal(single.conflicts[0].status, "incomplete");
  assert.equal(single.conflicts[0].readings.length, 1);
  assert.ok(single.gaps.some((gap) => gap.stage === "conflict" && gap.reason === "conflict_single_sided"));

  const missingSidePayload = clone(FIXTURE);
  missingSidePayload.conflicts[0].refs = ["r-term-1", "r-does-not-exist"];
  for (const reading of missingSidePayload.readings) delete reading.conflict_group;
  const missingSide = readPolicyScope(missingSidePayload);
  assert.equal(missingSide.ok, false);
  assert.ok(
    missingSide.gaps.some(
      (gap) =>
        gap.stage === "conflict" && gap.reason === "side_reading_missing" && gap.ref === "r-does-not-exist",
    ),
  );
  const conflict = missingSide.conflicts[0];
  assert.equal(conflict.status, "incomplete");
  assert.equal(conflict.readings.length, 2);
  const placeholder = conflict.readings.find((side) => side.id === "r-does-not-exist");
  assert.equal(placeholder.quote, null);
  assert.equal(placeholder.missing, true);
});

test("judgment envelope is fail-closed: missing/vague fields are gaps, not defaults", () => {
  const missingWrong = clone(FIXTURE);
  delete missingWrong.judgment.may_be_wrong;
  const outWrong = readPolicyScope(missingWrong);
  assert.equal(outWrong.ok, false);
  assert.equal(outWrong.envelope_complete, false);
  assert.equal(outWrong.envelope.may_be_wrong, null);
  assert.ok(
    outWrong.envelope.gaps.some((gap) => gap.field === "may_be_wrong" && gap.reason === "missing"),
  );
  assert.ok(outWrong.gaps.some((gap) => gap.stage === "envelope" && gap.field === "may_be_wrong"));

  const badConfidence = clone(FIXTURE);
  badConfidence.judgment.confidence = "0.8";
  const outConfidence = readPolicyScope(badConfidence);
  assert.equal(outConfidence.envelope_complete, false);
  assert.equal(outConfidence.envelope.confidence_valid, false);
  assert.ok(
    outConfidence.envelope.gaps.some((gap) => gap.field === "confidence" && gap.reason === "invalid"),
  );

  const badEvidence = clone(FIXTURE);
  badEvidence.judgment.evidence = [{ note: "没有可复核引用的转述" }];
  const outEvidence = readPolicyScope(badEvidence);
  assert.equal(outEvidence.envelope_complete, false);
  assert.equal(outEvidence.envelope.evidence[0].ref, null);
  assert.equal(outEvidence.envelope.evidence[0].provenance_missing, true);
  assert.ok(
    outEvidence.envelope.gaps.some((gap) => gap.field === "evidence[0].ref" && gap.reason === "missing"),
  );

  const vague = clone(FIXTURE);
  vague.judgment.would_overturn = "如果有新证据";
  const outVague = readPolicyScope(vague);
  assert.equal(outVague.ok, false);
  assert.equal(outVague.envelope_complete, false);
  assert.equal(outVague.envelope.overturn_testable, false);
  assert.equal(outVague.envelope.overturn_conditions.length, 1);
  assert.equal(outVague.envelope.overturn_conditions[0].text, "如果有新证据");
  assert.equal(outVague.envelope.overturn_conditions[0].testable, false);
  assert.equal(outVague.envelope.overturn_conditions[0].reason, "no_observable_predicate");
  assert.ok(
    outVague.envelope.gaps.some(
      (gap) => gap.field === "would_overturn[0]" && gap.reason === "no_observable_predicate",
    ),
  );

  const noEnvelope = clone(FIXTURE);
  delete noEnvelope.judgment;
  const outNoEnvelope = readPolicyScope(noEnvelope);
  assert.equal(outNoEnvelope.ok, false);
  assert.equal(outNoEnvelope.envelope, null);
  assert.equal(outNoEnvelope.envelope_complete, false);
  assert.ok(outNoEnvelope.gaps.some((gap) => gap.stage === "envelope" && gap.reason === "missing"));
});

test("action advice is rejected by contract in text fields and advice-named fields", () => {
  const adviceText = clone(FIXTURE);
  adviceText.judgment.may_be_wrong = "建议读者支持该政策并投票参与。";
  const outText = readPolicyScope(adviceText);
  assert.equal(outText.ok, false);
  assert.equal(outText.no_action_advice.ok, false);
  assert.ok(outText.no_action_advice.matches.length > 0);
  assert.ok(outText.gaps.some((gap) => gap.stage === "guard" && gap.reason === "action_advice_detected"));

  const adviceField = clone(FIXTURE);
  adviceField.recommendations = ["支持该政策"];
  const outField = readPolicyScope(adviceField);
  assert.equal(outField.ok, false);
  assert.equal(outField.no_action_advice.ok, false);
  assert.ok(outField.no_action_advice.matches.includes("field:recommendations"));
});

test("ref is derived deterministically from stable_id + anchor only when quote and anchor exist", () => {
  const derivedPayload = clone(FIXTURE);
  const reading = derivedPayload.readings.find((item) => item.id === "r-scope-1");
  delete reading.ref;
  const derived = readPolicyScope(derivedPayload);
  assert.equal(derived.ok, true);
  const derivedReading = derived.readings.find((item) => item.id === "r-scope-1");
  assert.equal(derivedReading.ref, "policy:sample/2026/example-01#第一条第一款第一段");
  assert.equal(derivedReading.ref_derived, true);
  assert.equal(derivedReading.citation_complete, true);

  const noQuote = clone(derivedPayload);
  delete noQuote.readings.find((item) => item.id === "r-scope-1").quote;
  const noQuoteOut = readPolicyScope(noQuote);
  const noQuoteReading = noQuoteOut.readings.find((item) => item.id === "r-scope-1");
  assert.equal(noQuoteReading.ref, null);
  assert.equal(noQuoteReading.ref_derived, false);
  assert.ok(
    noQuoteOut.gaps.some(
      (gap) => gap.stage === "citation" && gap.reason === "ref_missing" && gap.item === "r-scope-1",
    ),
  );
});

test("MCP transport wrappers and string payloads unwrap to the same normalized result", () => {
  const wrappedContent = {
    content: [{ type: "text", text: JSON.stringify(FIXTURE) }],
  };
  const wrappedStructured = {
    structuredContent: { result: FIXTURE },
  };
  assert.deepEqual(unwrapPolicyPayload(wrappedContent), FIXTURE);
  assert.deepEqual(unwrapPolicyPayload(wrappedStructured), FIXTURE);
  assert.deepEqual(unwrapPolicyPayload(JSON.stringify(FIXTURE)), FIXTURE);

  const direct = readPolicyScope(FIXTURE);
  const fromContent = readPolicyScope(wrappedContent);
  const fromStructured = readPolicyScope(wrappedStructured);
  assert.equal(fromContent.ok, true);
  assert.equal(fromStructured.ok, true);
  assert.equal(fromContent.readings.length, direct.readings.length);
  assert.equal(fromStructured.conflicts[0].status, "conflict");
  assert.equal(fromStructured.envelope_complete, true);
});