// ── Tide task fields (wire-tide-gate-verdict-into-settle 5.1) ───────────────
//
// One source of truth for the tide task-field vocabulary. These names used to
// be hand-written in four places — the run card (`tide-task-card.js`), the gate
// (`tide-gate.js`), the ledger row→task projection (`lib/wave-ledger.js`) and
// the prompt (`buildTidePrompt`) — and a hand-written name only has to drift
// once to break the chain silently: a card can carry `fileWhitelist` while the
// ledger column, the gate read or the prompt says something else, and each
// piece still looks right on its own fixture. openspec measured exactly that
// class of drift once (`missingArtifacts` on one side, `missingPrerequisites`
// on the other).
//
// The identity mapping (key === value) is deliberate: these are wire names, so
// `TASK_FIELDS.waveId` is both the safe reference and the string on the wire.

export const TASK_FIELDS = Object.freeze({
  waveId: "waveId",
  clusterId: "clusterId",
  changeId: "changeId",
  repo: "repo",
  baseSha: "baseSha",
  branch: "branch",
  fileWhitelist: "fileWhitelist",
  acceptance: "acceptance",
  // What the card promises to hand over (tide-turn-convergence D6):
  //   "required" — a file deliverable in the whitelist (or a branch commit);
  //   "none"     — a Q&A task: the answer IS the deliverable, no file needed.
  // Read by the convergence classifier, not by the gate.
  deliverable: "deliverable",
});

export const DELIVERABLE_DECLARATIONS = Object.freeze(["required", "none"]);
export const DEFAULT_DELIVERABLE = "required";

// The gate's four machine checks, by id (wire-tide-gate-verdict-into-settle 2.4).
// They live here — beside the field names, in a dependency-free module — because
// TWO lanes must agree on them and neither may restate them:
//   · `server/tide-gate.js` runs the checks and exports the verdict;
//   · `lib/wave-ledger.js` refuses to write `done` unless the verdict names
//     every one of them as `pass` (a `done` without gate evidence is not a
//     completion, it is a claim).
// A restated list in either lane would let the other lane's rename silently
// turn "all four passed" into "the three I still remember passed".
export const TIDE_GATE_CHECKS = Object.freeze([
  "file-whitelist",
  "ci",
  "acceptance",
  "openspec",
]);

// A task's row key is its id, not a tide identity field: the card carries
// identity as `id` and the ledger stores it as `task_id`. It lives beside the
// field map so the row→task projection has no name left to drift.
export const TASK_ID_FIELD = "taskId";

// Card/JS field → `task_ledger` column. The ledger is SQLite, so it spells
// snake_case; this is the only place the two spellings meet. Keys are defined
// through TASK_FIELDS on purpose — a renamed field cannot leave a stale column
// name behind here without the key changing with it.
export const CARD_TO_LEDGER = Object.freeze({
  [TASK_ID_FIELD]: "task_id",
  [TASK_FIELDS.waveId]: "wave_id",
  [TASK_FIELDS.clusterId]: "cluster_id",
  [TASK_FIELDS.changeId]: "change_id",
  [TASK_FIELDS.repo]: "repo",
  [TASK_FIELDS.baseSha]: "base_sha",
  [TASK_FIELDS.branch]: "branch",
  [TASK_FIELDS.fileWhitelist]: "file_whitelist",
  [TASK_FIELDS.acceptance]: "acceptance",
  [TASK_FIELDS.deliverable]: "deliverable",
});
