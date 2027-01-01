// ── Server-side artifact structure spec (artifact-spec/1) ───────────────────
//
// The artifact ledger exposes the pure spec validator; drafts are stored as-is
// (草稿随便改), and publish re-validates the structure and reports every
// non-compliant field so the online/live version stays intact until a valid
// draft is explicitly published.

export {
  ARTIFACT_SPEC_SCHEMA,
  validateArtifactSpec,
  buildPublishedSnapshot,
} from "./artifact-ledger.js";