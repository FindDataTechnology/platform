// Pointer: the acceptance drill for task 1.3 lives at ONE path only —
// `tmp/cold-drill/run.mjs` (the path the pod actually ran, now vendored into
// the repo). Keeping a second copy here would drift from the script whose
// output the task records.
//
// This wrapper exists so a reviewer browsing the change dir still lands on the
// real thing; it imports and runs it unchanged. The drill needs a live Steel +
// RustFS + a real cell, so it is a pod-side script, not a unit test.
//
//   node openspec/changes/steel-cells-cold-data-to-rustfs/drill/acceptance-run.mjs
//
// Env knobs are documented at the top of tmp/cold-drill/run.mjs.
import "../../../../tmp/cold-drill/run.mjs";
