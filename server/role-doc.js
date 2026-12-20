// Atomic read-modify-write for the deployment-wide roles.assignments document.
// Two writers (self-onboarding, admin PUT) both replace the whole document, so
// a plain read→mutate→write loses whichever write lands second when they
// interleave (two cell processes over one DB, or a future async write path).
// `mutate(doc)` edits in place and returns false when there is nothing to
// write; it is re-run against a fresh read on every CAS retry so the retry
// merges the other writer's change instead of overwriting it.

import { parseStoredAssignments } from "./roles.js";

export const ROLES_ASSIGNMENTS_KEY = "roles.assignments";

export function updateAssignmentDoc(db, mutate, { attempts = 5 } = {}) {
  if (!db?.isDbReady?.()) return { ok: false, unavailable: true };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const raw = db.getDeploymentConfig(ROLES_ASSIGNMENTS_KEY);
    const doc = parseStoredAssignments(raw) ?? { assignments: {}, default: null };
    if (mutate(doc) === false) return { ok: true };
    const value = JSON.stringify(doc);
    // Fake/simple stores without the CAS primitive keep the old behaviour.
    if (typeof db.compareAndSetDeploymentConfig !== "function") {
      db.setDeploymentConfig(ROLES_ASSIGNMENTS_KEY, value);
      return { ok: true, fallback: true };
    }
    if (db.compareAndSetDeploymentConfig(ROLES_ASSIGNMENTS_KEY, raw, value)) return { ok: true };
  }
  return { ok: false, conflict: true };
}
