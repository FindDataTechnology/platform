import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOSSIER_SCHEMA,
  askWhatWouldOverturn,
  evaluateOverturnCondition,
  findActionAdvice,
  readEntityDossier,
} from "./entity-dossier.js";

const FIXTURE_DOC = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/zhengxin-entity-dossier.json", import.meta.url), "utf8"),
);
const FIXTURE = FIXTURE_DOC.payload;
const clone = (value) => JSON.parse(JSON.stringify(value));

function withJudgment(patch) {
  const payload = clone(FIXTURE);
  payload.judgment = { ...payload.judgment, ...patch };
  return payload;
}

test("fixture is explicitly a synthetic contract fixture, not a live receipt", () => {
  assert.equal(FIXTURE_DOC._fixture?.kind, "synthetic-contract-shape");
  assert.equal(FIXTURE_DOC._fixture?.not_a_receipt, true);
  assert.ok(FIXTURE_DOC._fixture?.note);
});

test("reads the full entity dossier: identity, provenance, genealogy edges and complete envelope", () => {
  const out = readEntityDossier(FIXTURE);
  assert.equal(out.schema, DOSSIER_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);

  assert.deepEqual(out.entity, {
    ref: "seed:sample/thinker/sample-person",
    label: "示例人物",
    kind: "thinker",
    school: "示例学派",
    years: "1901–1970",
    era: "示例时代",
  });
  assert.equal(out.resolution.status, "found");
  assert.equal(out.coverage.status, "available");
  assert.equal(out.coverage.known, true);

  assert.equal(out.provenance.source, "china-seed");
  assert.equal(out.provenance.stable_id, "seed:sample/thinker/sample-person");
  assert.equal(out.provenance.as_of, "2026-12-28");
  assert.equal(out.provenance.as_of_valid, true);
  assert.ok(out.provenance.attribution);
  assert.equal(out.provenance.snapshot_version, "china-seed@sample#000000000000");
  assert.deepEqual(out.provenance.missing, []);

  assert.equal(out.genealogy.count, 3);
  assert.equal(out.genealogy.declared_count, 3);
  assert.equal(out.genealogy.count_matches, true);
  assert.equal(out.genealogy.out.length, 2);
  assert.equal(out.genealogy.in.length, 1);
  for (const edge of [...out.genealogy.out, ...out.genealogy.in]) {
    assert.ok(edge.ref, `edge ${edge.id} must carry a ref`);
    assert.ok(edge.ref.startsWith("china-seed:relation:"));
    assert.equal(edge.provenance_missing, false);
    assert.ok(edge.kind);
    assert.notEqual(edge.polarity, null);
  }
  assert.equal(out.genealogy.out[1].other, "示例学派乙");
  assert.equal(out.genealogy.in[0].other, "示例人物乙");

  // event records ride the same payload and are expanded by the shared timeline rules
  assert.ok(out.timeline);
  assert.equal(out.timeline.count, 2);
  assert.equal(out.timeline.count_matches, true);
  assert.deepEqual(
    out.timeline.events.map((event) => event.id),
    ["ev-1930-01-01", "ev-1955-06-15"],
  );
  assert.ok(out.timeline.events.every((event) => event.source?.id));

  assert.equal(out.envelopes.length, 1);
  const envelope = out.envelope;
  assert.equal(out.envelope_complete, true);
  assert.equal(envelope.complete, true);
  assert.deepEqual(envelope.gaps, []);
  assert.match(envelope.conclusion, /示例人物/);
  assert.equal(envelope.confidence, "medium");
  assert.equal(envelope.confidence_valid, true);
  assert.match(envelope.may_be_wrong, /学派归属/);
  assert.match(envelope.would_overturn, /provenance\.snapshot_version/);
  assert.equal(envelope.layer, "means");
  assert.equal(envelope.evidence.length, 2);
  for (const ev of envelope.evidence) {
    assert.ok(ev.ref);
    assert.equal(ev.provenance_missing, false);
  }
  assert.equal(envelope.overturn_conditions.length, 2);
  assert.ok(envelope.overturn_conditions.every((condition) => condition.testable));
  assert.equal(envelope.overturn_testable, true);

  assert.deepEqual(out.no_action_advice, { ok: true, matches: [] });
});

test("askWhatWouldOverturn answers from the envelope with explicit testable conditions only", () => {
  const normalized = readEntityDossier(FIXTURE);
  const fromNormalized = askWhatWouldOverturn(normalized);
  assert.equal(fromNormalized.ok, true);
  assert.equal(fromNormalized.question, "什么会推翻这条判断");
  assert.equal(fromNormalized.condition_count, 2);
  assert.equal(fromNormalized.source, "envelope.would_overturn");
  assert.equal(fromNormalized.conditions.every((condition) => condition.testable), true);
  assert.match(fromNormalized.answer, /snapshot_version/);
  assert.match(fromNormalized.answer, /公告或档案记录/);

  const fromRaw = askWhatWouldOverturn(FIXTURE);
  assert.equal(fromRaw.ok, true);
  assert.equal(fromRaw.answer, fromNormalized.answer);

  const fromEnvelope = askWhatWouldOverturn(normalized.envelope);
  assert.equal(fromEnvelope.ok, true);
  assert.equal(fromEnvelope.answer, fromNormalized.answer);
});

test("envelope validation is fail-closed: missing or invalid fields are gaps, not defaults", () => {
  const missingWrong = clone(FIXTURE);
  delete missingWrong.judgment.may_be_wrong;
  const outMissing = readEntityDossier(missingWrong);
  assert.equal(outMissing.ok, false);
  assert.equal(outMissing.envelope_complete, false);
  assert.equal(outMissing.envelope.complete, false);
  assert.equal(outMissing.envelope.may_be_wrong, null);
  assert.ok(
    outMissing.envelope.gaps.some((gap) => gap.field === "may_be_wrong" && gap.reason === "missing"),
  );
  assert.ok(
    outMissing.gaps.some((gap) => gap.stage === "envelope" && gap.field === "may_be_wrong"),
  );

  const invalidConfidence = withJudgment({ confidence: "0.8" });
  const outConfidence = readEntityDossier(invalidConfidence);
  assert.equal(outConfidence.envelope.complete, false);
  assert.equal(outConfidence.envelope.confidence_valid, false);
  assert.ok(
    outConfidence.envelope.gaps.some((gap) => gap.field === "confidence" && gap.reason === "invalid"),
  );

  const refMissing = withJudgment({ evidence: [{ note: "没有可复核引用的转述" }] });
  const outRef = readEntityDossier(refMissing);
  assert.equal(outRef.envelope.complete, false);
  assert.equal(outRef.envelope.evidence[0].ref, null);
  assert.equal(outRef.envelope.evidence[0].provenance_missing, true);
  assert.ok(
    outRef.envelope.gaps.some((gap) => gap.field === "evidence[0].ref" && gap.reason === "missing"),
  );

  const emptyEvidence = withJudgment({ evidence: [] });
  const outEvidence = readEntityDossier(emptyEvidence);
  assert.equal(outEvidence.envelope.complete, false);
  assert.ok(
    outEvidence.envelope.gaps.some((gap) => gap.field === "evidence" && gap.reason === "missing"),
  );

  const badLayer = withJudgment({ layer: "unknown" });
  const outLayer = readEntityDossier(badLayer);
  assert.equal(outLayer.envelope.complete, false);
  assert.ok(outLayer.envelope.gaps.some((gap) => gap.field === "layer" && gap.reason === "invalid"));

  const emptyConclusion = withJudgment({ conclusion: "   " });
  const outConclusion = readEntityDossier(emptyConclusion);
  assert.equal(outConclusion.envelope.conclusion, null);
  assert.ok(
    outConclusion.envelope.gaps.some((gap) => gap.field === "conclusion" && gap.reason === "missing"),
  );
});

test("overturn conditions must be testable; vague conditions fail closed and are never replaced", () => {
  assert.equal(evaluateOverturnCondition("我可能错了").testable, false);
  assert.equal(evaluateOverturnCondition("我可能错了").reason, "no_condition_trigger");
  assert.equal(evaluateOverturnCondition("如果有新证据").testable, false);
  assert.equal(evaluateOverturnCondition("如果有新证据").reason, "no_observable_predicate");
  assert.equal(evaluateOverturnCondition("若出现新的解释框架").testable, false);
  assert.equal(evaluateOverturnCondition("若出现新的解释框架").reason, "no_concrete_anchor");
  assert.equal(evaluateOverturnCondition("").reason, "empty");
  assert.equal(
    evaluateOverturnCondition("若下一快照 snapshot_version 显示该关系边被删除").testable,
    true,
  );

  const vague = withJudgment({ would_overturn: "如果有新证据" });
  const outVague = readEntityDossier(vague);
  assert.equal(outVague.envelope.complete, false);
  assert.equal(outVague.envelope.overturn_testable, false);
  assert.equal(outVague.envelope.overturn_conditions.length, 1);
  assert.equal(outVague.envelope.overturn_conditions[0].testable, false);
  assert.ok(
    outVague.envelope.gaps.some(
      (gap) => gap.field === "would_overturn[0]" && gap.reason === "no_observable_predicate",
    ),
  );

  const answerVague = askWhatWouldOverturn(outVague);
  assert.equal(answerVague.ok, false);
  assert.equal(answerVague.reason, "overturn_not_testable");
  assert.equal(answerVague.conditions.length, 1);
  assert.equal(answerVague.conditions[0].text, "如果有新证据");
  assert.equal(answerVague.conditions[0].testable, false);
  assert.deepEqual(answerVague.testable_conditions, []);
  assert.equal(answerVague.answer, undefined);

  const missing = withJudgment({ would_overturn: "" });
  const outMissing = readEntityDossier(missing);
  assert.equal(outMissing.envelope.complete, false);
  assert.equal(outMissing.envelope.would_overturn, null);
  assert.ok(outMissing.envelope.gaps.some((gap) => gap.field === "would_overturn"));
  const answerMissing = askWhatWouldOverturn(missing);
  assert.equal(answerMissing.ok, false);
  assert.equal(answerMissing.reason, "would_overturn_missing");
  assert.deepEqual(answerMissing.conditions, []);
  assert.equal(answerMissing.answer, undefined);

  const noEnvelope = clone(FIXTURE);
  delete noEnvelope.judgment;
  const outNone = readEntityDossier(noEnvelope);
  assert.equal(outNone.envelope, null);
  assert.equal(outNone.envelope_complete, false);
  assert.ok(outNone.gaps.some((gap) => gap.stage === "envelope" && gap.reason === "missing"));
  const answerNone = askWhatWouldOverturn(noEnvelope);
  assert.equal(answerNone.ok, false);
  assert.equal(answerNone.reason, "envelope_missing");
  assert.deepEqual(answerNone.conditions, []);
  assert.equal(answerNone.answer, undefined);
});

test("action advice is forbidden: recommendation wording is detected and fails the verdict", () => {
  assert.deepEqual(findActionAdvice("示例人物归入示例学派。"), []);
  assert.ok(findActionAdvice("建议你支持该候选人。").length > 0);
  assert.ok(findActionAdvice("You should vote for the bill.").length > 0);
  assert.ok(findActionAdvice("我们应当共同抵制。").length > 0);

  const advised = withJudgment({ conclusion: "建议你支持该候选人。" });
  const out = readEntityDossier(advised);
  assert.equal(out.no_action_advice.ok, false);
  assert.ok(out.no_action_advice.matches.length > 0);
  assert.equal(out.ok, false);
  assert.ok(
    out.gaps.some((gap) => gap.stage === "guard" && gap.reason === "action_advice_detected"),
  );

  const adviceField = clone(FIXTURE);
  adviceField.recommendations = ["支持该候选人"];
  const outField = readEntityDossier(adviceField);
  assert.equal(outField.no_action_advice.ok, false);
  assert.ok(outField.no_action_advice.matches.includes("field:recommendations"));
  assert.equal(outField.ok, false);

  // clean fixture carries no advice
  assert.equal(readEntityDossier(FIXTURE).no_action_advice.ok, true);
});

test("genealogy keeps edges without ref but surfaces the missing provenance", () => {
  const payload = clone(FIXTURE);
  delete payload.relations.out[0].ref;
  payload.relations.out[0].id = "edge-no-ref";
  const out = readEntityDossier(payload);
  assert.equal(out.genealogy.count, 3);
  assert.equal(out.genealogy.count_matches, true);
  const edge = out.genealogy.out.find((item) => item.id === "edge-no-ref");
  assert.ok(edge, "edge without ref must stay in the genealogy");
  assert.equal(edge.ref, null);
  assert.equal(edge.provenance_missing, true);
  assert.ok(
    out.gaps.some((gap) => gap.stage === "genealogy" && gap.reason === "edge_missing_ref"),
  );
  assert.equal(out.ok, false);
});

test("provenance, count mismatch, coverage and resolution gaps are surfaced without invention", () => {
  const noProvenance = clone(FIXTURE);
  delete noProvenance.provenance;
  const outNoProv = readEntityDossier(noProvenance);
  assert.equal(outNoProv.provenance.present, false);
  assert.equal(outNoProv.provenance.source, null);
  assert.equal(outNoProv.ok, false);
  assert.ok(outNoProv.gaps.some((gap) => gap.stage === "provenance" && gap.reason === "missing"));

  const badDate = clone(FIXTURE);
  badDate.provenance.as_of = "not-a-date";
  const outBadDate = readEntityDossier(badDate);
  assert.equal(outBadDate.provenance.as_of_valid, false);
  assert.ok(outBadDate.provenance.missing.includes("as_of_unparseable"));
  assert.ok(
    outBadDate.gaps.some((gap) => gap.reason === "missing_as_of_unparseable"),
  );

  const mismatch = clone(FIXTURE);
  mismatch.relation_count = 9;
  const outMismatch = readEntityDossier(mismatch);
  assert.equal(outMismatch.genealogy.count, 3);
  assert.equal(outMismatch.genealogy.declared_count, 9);
  assert.equal(outMismatch.genealogy.count_matches, false);
  assert.ok(
    outMismatch.gaps.some((gap) => gap.stage === "genealogy" && gap.reason === "count_mismatch"),
  );
  assert.equal(outMismatch.genealogy.out.length + outMismatch.genealogy.in.length, 3);

  const notFound = {
    results: [],
    reason: "not_ingested",
    hint: "未命中任何实体面",
    resolution: { status: "not_found", reason: "no_match" },
    coverage: { status: "not_ingested", detail: "无可解析的实体面" },
  };
  const outNotFound = readEntityDossier(notFound);
  assert.equal(outNotFound.ok, false);
  assert.equal(outNotFound.coverage.status, "not_ingested");
  assert.equal(outNotFound.genealogy.count, 0);
  assert.equal(outNotFound.envelope, null);
  assert.ok(outNotFound.gaps.some((gap) => gap.stage === "resolution" && gap.reason === "not_found"));
  assert.equal(outNotFound.gaps.find((gap) => gap.stage === "resolution").detail, "not_ingested");
  assert.ok(outNotFound.gaps.some((gap) => gap.stage === "coverage" && gap.reason === "not_ingested"));
});

test("accepts MCP transport wrappers and zhengxin judgment.layers shape", () => {
  const direct = readEntityDossier(FIXTURE);
  const viaContent = readEntityDossier({
    content: [{ type: "text", text: JSON.stringify(FIXTURE) }],
  });
  assert.deepEqual(viaContent.entity, direct.entity);
  assert.deepEqual(viaContent.envelope, direct.envelope);
  assert.equal(viaContent.ok, true);

  const viaStructured = readEntityDossier({ structuredContent: FIXTURE });
  assert.equal(viaStructured.ok, true);

  const viaNested = readEntityDossier({ result: { data: FIXTURE } });
  assert.equal(viaNested.ok, true);

  const layered = clone(FIXTURE);
  const item = layered.judgment;
  delete item.layer;
  layered.judgment = {
    enabled: true,
    layers: {
      statistical: { status: "unavailable", items: [] },
      means: { status: "ok", items: [item] },
    },
  };
  const outLayered = readEntityDossier(layered);
  assert.equal(outLayered.envelopes.length, 1);
  assert.equal(outLayered.envelope.layer, "means");
  assert.equal(outLayered.envelope.complete, true);
  assert.equal(outLayered.ok, true);

  const empty = readEntityDossier("not json");
  assert.equal(empty.ok, false);
  assert.equal(empty.entity.ref, null);
  assert.ok(empty.gaps.length > 0);
});

test("events-only upstream dossier (existing fixture) still fails the envelope/provenance contract", () => {
  const existing = JSON.parse(
    readFileSync(new URL("../test/fixtures/gov/entity-dossier.json", import.meta.url), "utf8"),
  );
  const out = readEntityDossier(existing);
  assert.equal(out.ok, false);
  assert.equal(out.envelope, null);
  assert.equal(out.timeline.count, 6);
  assert.equal(out.timeline.count_matches, true);
  for (const stage of ["resolution", "coverage", "provenance", "envelope"]) {
    assert.ok(
      out.gaps.some((gap) => gap.stage === stage),
      `missing ${stage} must surface as a gap`,
    );
  }
});