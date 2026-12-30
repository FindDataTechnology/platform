// Tide dispatch compatibility facade.
//
// The generic dispatch lifecycle now lives in
// packages/facet-runtime/src/dispatch.js (FACET owns dispatch). This module
// registers the Tide coding pack adapter and keeps the existing Tide import
// surface stable for scripts, routes and tests.

import "./tide-pack.js";

export {
  classifyTurnDeadline,
  dispatchOffered,
  dispatchTask,
  newSessionKeysOf,
  planOffers,
  reapWave,
  assignWaveTask,
  workbenchOf,
} from "../packages/facet-runtime/src/dispatch.js";

export {
  gateProbesOf,
  gateWireEnabled,
  giteeBaseOf,
  githubSlugOfRemote,
  registerTideCard,
  settleCrossRepoPair,
  taskRoleOf,
  tideDispatchPack,
} from "./tide-pack.js";
