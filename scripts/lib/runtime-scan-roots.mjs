// runtime-scan-roots.mjs — the single import-scan surface both runtime gates use.
//
//   scripts/check-import-integrity.mjs — every relative import resolves ON DISK
//   scripts/check-committed-tree.mjs   — every relative import's target is in the COMMIT
//
// One definition, because the two had drifted: import-integrity scanned only
// server/gateway/lib/packages and silently skipped supervisor/, agent-runner/,
// services/ and bootstrap/ — dirs the image runs from. A gate whose domain is
// narrower than its name is worse than no gate.

import path from "node:path";

// Directories the image runs from (server.js + the supervisor spawn graph +
// direct .ts imports from server/ into packages/core/src).
// `lib/scripts/` is operator/maintenance tooling run from the authoring
// workspace — NO tracked runtime file imports from it (verified 2026-12-11),
// so it is not part of the shipped image's import graph. Excluding it keeps the
// untracked-runtime-file gate honest (it judges the image's actual imports),
// instead of flagging 1551 operator scripts as "the image would omit them".
export const SCAN_EXCLUDE_SUBDIRS = ["lib/scripts"];
export const RUNTIME_ROOTS = [
  "server",
  "lib",
  "supervisor",
  "bootstrap",
  "agent-runner",
  "gateway",
  "services",
  "packages/core/src", // server/layout.js, roles.js, … import ../packages/core/src/*.ts
];

// Root-level modules the entry point chain loads.
export const RUNTIME_FILES = ["server.js"];

export const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx)$/;
export const CODE_EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx"];

// Every file a relative specifier may resolve to: the literal path (explicit
// extension), the same path with a code extension, or a directory index.
export function importCandidates(base) {
  return [
    base,
    ...CODE_EXTS.map((e) => base + e),
    ...CODE_EXTS.map((e) => path.join(base, `index${e}`)),
  ];
}
