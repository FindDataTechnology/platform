// ── Verify abilities registry (the ability layer for verification) ─────────
//
// Verification is not a pile of special cases in the gate. Each objective
// evidence source is an ABILITY with a stable id, an evidence contract and a
// deterministic evaluator:
//
//   ci-evidence      verify-evidence-bundle/1 (+ import-receipt provenance)
//   ui-evidence      UI change requires customer-visible screenshot/video
//   metric-assertion verify-metric-evidence/1 (recorded metric + raw snapshot)
//
// Acceptance items of kind `metric-assertion` go through this registry (see
// server/tide-acceptance-probe.js); `facet`/scripts can list and invoke the
// same descriptors instead of re-implementing checks. All evaluators are pure
// or local-file deterministic — no LLM call.

import { buildCustomerView, evaluateVerifyEvidenceGate, VERIFY_EVIDENCE_BUNDLE_SCHEMA, VERIFY_EVIDENCE_GATE_CHECK_ID } from "./verify-evidence-bundle.js";
import { touchesUiFace } from "./verify-evidence.js";
import {
  METRIC_ASSERTION_KIND,
  VERIFY_METRIC_EVIDENCE_SCHEMA,
  evaluateMetricAssertionForGate,
} from "./verify-metric-evidence.js";

export const VERIFY_ABILITY_SCHEMA = "verify-ability/1";

const ABILITIES = Object.freeze([
  Object.freeze({
    id: "ci-evidence",
    title: "CI / verify evidence bundle",
    summary: "Gated verify-evidence-bundle/1 with commit pinning, provenance, customer-safe projection and optional scenario.acceptance coverage.",
    evidenceSchema: VERIFY_EVIDENCE_BUNDLE_SCHEMA,
    gateCheckId: VERIFY_EVIDENCE_GATE_CHECK_ID,
    acceptanceKind: null,
    inputs: ["workspace", "changeId", "headSha", "changedFiles", "bundlePath"],
  }),
  Object.freeze({
    id: "ui-evidence",
    title: "UI customer-visible visual evidence",
    summary: "UI-touching changes require customerView.visible=true with at least one customer-visible screenshot/video artifact; non-UI changes are not_applicable.",
    evidenceSchema: VERIFY_EVIDENCE_BUNDLE_SCHEMA,
    gateCheckId: VERIFY_EVIDENCE_GATE_CHECK_ID,
    acceptanceKind: null,
    inputs: ["bundle", "changedFiles"],
  }),
  Object.freeze({
    id: METRIC_ASSERTION_KIND,
    title: "Metric assertion evidence",
    summary: "Recorded verify-metric-evidence/1 checked against a raw facet-metrics snapshot (sha256), declared op/threshold and maxAgeSec freshness.",
    evidenceSchema: VERIFY_METRIC_EVIDENCE_SCHEMA,
    gateCheckId: "acceptance",
    acceptanceKind: METRIC_ASSERTION_KIND,
    inputs: ["workspace", "changeId", "assertion", "now"],
  }),
]);

export function listVerifyAbilities() {
  return ABILITIES.map((a) => ({ ...a, inputs: [...a.inputs] }));
}

export function verifyAbilityById(id) {
  return ABILITIES.find((a) => a.id === id) ?? null;
}

function evaluateUiEvidence({ bundle, changedFiles } = {}) {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.scenarios)) {
    return { ok: false, status: "unknown", code: "EVIDENCE_BUNDLE_MISSING", detail: "ui-evidence needs a parsed verify-evidence-bundle/1 bundle" };
  }
  const uiFiles = (Array.isArray(changedFiles) ? changedFiles : []).filter((f) => typeof f === "string" && touchesUiFace([f]));
  if (uiFiles.length === 0) {
    return { ok: true, status: "not_applicable", detail: "no UI-touching files changed" };
  }
  if (bundle.customerView?.visible !== true) {
    return {
      ok: false,
      status: "fail",
      code: "UI_EVIDENCE_MISSING",
      detail: `UI change (${uiFiles.slice(0, 3).join(", ")}${uiFiles.length > 3 ? " …" : ""}) requires customerView.visible=true with at least one visibility="customer" screenshot/video`,
    };
  }
  let view;
  try {
    view = buildCustomerView(bundle);
  } catch (err) {
    return { ok: false, status: "fail", code: "UI_EVIDENCE_INVALID", detail: `customerView unreadable: ${err?.message ?? err}` };
  }
  const visual = (view?.scenarios ?? []).some((s) => (s.artifacts ?? []).some((a) => a.kind === "screenshot" || a.kind === "video"));
  if (!visual) {
    return { ok: false, status: "fail", code: "UI_VISUAL_ARTIFACT_MISSING", detail: "UI change requires at least one customer-visible screenshot or video artifact in customerView" };
  }
  return { ok: true, status: "pass", detail: `UI evidence present: ${uiFiles.length} UI file(s), customer-visible screenshot/video in customerView` };
}

/**
 * Invoke one verify ability by id. Returns a uniform envelope:
 *   { ability, ok, status: pass|fail|unknown|not_applicable, detail, code?, ... }
 * Unknown ability id returns ok=false/status=unknown (fail-closed).
 */
export function evaluateVerifyAbility(id, input = {}) {
  if (id === "ci-evidence") {
    const res = evaluateVerifyEvidenceGate(input);
    return { ...res, ability: id, status: res.ok ? "pass" : "fail" };
  }
  if (id === "ui-evidence") {
    return { ...evaluateUiEvidence(input), ability: id, route: "ui-evidence" };
  }
  if (id === METRIC_ASSERTION_KIND) {
    const res = evaluateMetricAssertionForGate(input);
    return { ...res, ability: id };
  }
  return { ability: id, ok: false, status: "unknown", code: "VERIFY_ABILITY_UNKNOWN", detail: `unknown verify ability: ${id} (known: ${ABILITIES.map((a) => a.id).join(", ")})` };
}
