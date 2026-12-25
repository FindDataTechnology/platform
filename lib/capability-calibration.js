// ── Verification calibration consumption (host side) ─────────────────────────
//
// capability-revisions/1 records human-approved verification-system drafts as
// `application.calibration.acceptanceGuide`. Before this module that record was
// ledger + dashboard only: no new work card ever saw it. Here it becomes a
// consumer on the declaration path:
//
//   · activeVerificationCalibrations({file, root, env}) reads the ledger and
//     returns every applied verification-system calibration (revisionId,
//     acceptanceGuide, appliedBy, appliedAt) in application order;
//   · applyAcceptanceCalibrations(card, {calibrations}) attaches the list to
//     `card.verificationCalibrations` and appends a numbered calibration block
//     to the rubric of every `llm-judged` acceptance item (deterministic
//     command-succeeds items stay untouched);
//   · applyActiveCalibrationsToCard(card, opts) does both.
//
// The work kernel carries and validates `verificationCalibrations` and copies
// its ids/guides into evidence + ledger at settlement, so a verdict stays
// traceable to the calibration it was judged under. No ledger file → pure
// no-op (cards without calibrations stay byte-identical).

import os from "node:os";
import path from "node:path";
import {
  readRevisionLedger,
  resolveRevisionsFile,
} from "./capability-revisions.js";

export const VERIFICATION_CALIBRATIONS_SCHEMA = "verification-calibrations/1";

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Every applied verification-system calibration in the revisions ledger.
 * Missing ledger → []; corrupt ledger throws (callers fail closed / surface).
 */
export function activeVerificationCalibrations({ file = null, root = null, env = process.env, home = null } = {}) {
  const effEnv = env ?? process.env;
  const effRoot = typeof root === "string" && root.trim()
    ? root.trim()
    : typeof effEnv.FACET_ROOT === "string" && effEnv.FACET_ROOT.trim()
      ? effEnv.FACET_ROOT.trim()
      : path.join(home || effEnv.HOME || os.homedir(), ".facet");
  const effFile = file || resolveRevisionsFile({ root: effRoot, env: effEnv });
  const ledger = readRevisionLedger(effFile);
  const out = [];
  for (const rec of Object.values(ledger.revisions ?? {})) {
    if (rec?.status !== "applied" || rec?.target !== "verification-system") continue;
    const cal = rec?.application?.calibration;
    const guide = typeof cal?.acceptanceGuide === "string" ? cal.acceptanceGuide.trim() : "";
    if (!guide) continue;
    out.push({
      revisionId: rec.id,
      acceptanceGuide: guide,
      appliedBy: cal.appliedBy ?? rec?.application?.by ?? null,
      appliedAt: cal.appliedAt ?? rec?.application?.at ?? null,
    });
  }
  out.sort((a, b) => String(a.appliedAt ?? "").localeCompare(String(b.appliedAt ?? "")) || String(a.revisionId).localeCompare(String(b.revisionId)));
  return out;
}

function calibrationBlock(calibrations) {
  return calibrations
    .map((c) => `[验收校准 ${c.revisionId}] ${c.acceptanceGuide}`)
    .join("\n");
}

/**
 * Attach calibrations to a card (pure, returns a new card). Every `llm-judged`
 * acceptance item's rubric gets a calibration block appended once (idempotent
 * by revisionId marker); non-llm acceptance items are left untouched.
 */
export function applyAcceptanceCalibrations(card, { calibrations = [] } = {}) {
  if (!isPlainObject(card) || !Array.isArray(calibrations) || calibrations.length === 0) {
    return { card, applied: [] };
  }
  const normalized = calibrations
    .filter((c) => isPlainObject(c) && typeof c.acceptanceGuide === "string" && c.acceptanceGuide.trim())
    .map((c) => ({
      ...(c.revisionId ? { revisionId: String(c.revisionId) } : {}),
      acceptanceGuide: c.acceptanceGuide.trim(),
      ...(c.appliedBy ? { appliedBy: String(c.appliedBy) } : {}),
      ...(c.appliedAt ? { appliedAt: String(c.appliedAt) } : {}),
    }));
  if (normalized.length === 0) return { card, applied: [] };
  const acceptance = Array.isArray(card.acceptance)
    ? card.acceptance.map((item) => {
        if (!isPlainObject(item) || item.kind !== "llm-judged") return item;
        const existing = typeof item.rubric === "string" ? item.rubric : "";
        const missing = normalized.filter((c) => !c.revisionId || !existing.includes(`[验收校准 ${c.revisionId}]`));
        if (missing.length === 0) return item;
        const addition = calibrationBlock(missing);
        return { ...item, rubric: existing.trim() ? `${existing.trim()}\n\n${addition}` : addition };
      })
    : card.acceptance;
  const next = {
    ...card,
    ...(Array.isArray(card.acceptance) ? { acceptance } : {}),
    verificationCalibrations: normalized,
  };
  return { card: next, applied: normalized.map((c) => c.revisionId ?? null).filter(Boolean) };
}

/** Read active calibrations from the ledger and apply them to a card. */
export function applyActiveCalibrationsToCard(card, { file = null, root = null, env = process.env, home = null, calibrations = null } = {}) {
  const active = Array.isArray(calibrations) ? calibrations : activeVerificationCalibrations({ file, root, env, home });
  return applyAcceptanceCalibrations(card, { calibrations: active });
}