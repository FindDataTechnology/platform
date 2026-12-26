// Operator-declared per-server tool faces (add-crm-desk-bridge D5).
//
// A platform governance ceiling: for each named server, the leaf names that
// may EVER appear in an agent's visible/callable face -- in every mode (full,
// custom preset, pack persona), intersecting pack allowlists, role narrowing
// and the user's full-surface override alike (the override restores UP TO the
// face, never past it -- see spec pack-agent-scoping). The enforcement vehicle
// is the existing tool-filter stack (GUARD / register-shadow / composition
// restrict): the capped map is simply what writeToolFilterPatch materializes.
//
// The legacy helpdesk face was retired on 2026-12-27, so the map is empty. Keep the
// mechanism and its public helpers: callers (dsh-profile, full-mode-tool-scope)
// iterate the map generically and future operator faces can register here.

// server name -> frozen Set of allowed leaf names. Keep this map tiny and
// deliberate: every entry is a platform governance decision, not a convenience.
export const OPERATOR_TOOL_FACES = Object.freeze({});

// The face as a sorted array (derivation and tests prefer arrays).
export function operatorToolFace(server) {
  const face = OPERATOR_TOOL_FACES[server];
  return face ? [...face].sort() : null;
}
