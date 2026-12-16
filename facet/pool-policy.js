// ── Pool policy facet face (tide-task-pool 1.4) ────────────────────────────────
//
// The board's GET/PUT face for ~/.facet/pool-policy.json, isomorphic to
// role-prefs.js. Validation + persistence have ONE implementation (in
// lib/task-pool.mjs), which the pool builder also hot-reads — so a rule
// rejected here can never reach the builder. Re-exported here as the named
// facet module; the routes call the same functions through lib (lib is already
// in the image's COPY set, so no extra facet module enters the boot closure).

export { readPoolPolicy, validatePoolPolicyUpdate, applyPoolPolicyUpdate } from "../lib/task-pool.mjs";
