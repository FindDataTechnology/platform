/**
 * CI snapshot tiering — pure functions for gate-tier / product-tier separation.
 *
 * Gate tier (ci.yml) blocks ALL cards when red.
 * Product tier (app-build, image, image-build-check, app-e2e) only blocks
 * cards whose changed_files intersect the product's build surface.
 * When relevance is undeterminable (no changed_files), fail-open to green.
 */

export const GATE_WORKFLOWS = new Set(['ci.yml']);

/** Product workflow → glob patterns for relevance matching. */
export const PRODUCT_SURFACES = {
  // These two also build the app's own workflow file and @platform/core
  // (app/package.json: file:../packages/core) — their trigger paths say so.
  'app-build': ['app/**', 'packages/core/**', '.github/workflows/app-build.yml'],
  'image': ['Dockerfile', 'server/**', 'web/**'],
  'image-build-check': ['Dockerfile', 'server/**', 'web/**'],
  'app-e2e': ['app/**', 'packages/core/**', '.github/workflows/app-e2e.yml'],
  // The three below are also push-to-main on the JUDGED repo (the public
  // snapshot mirror), verified against the mirror's own workflow files — not
  // guessed from this repo. Without them their red blocked NO card: a
  // miniapp/**, facet/** or packages/facet-components/** delivery was cleared
  // while the suite building those very files was red.
  'miniapp-ci': ['miniapp/**', 'packages/core/**', 'scripts/verify-miniapp-*.mjs',
    'scripts/test-miniapp-gates.mjs', 'scripts/upload-miniapp-preview.mjs',
    '.github/workflows/miniapp-ci.yml'],
  'facet-image': ['facet/**', '.github/workflows/facet-image.yml'],
  'facet-components-publish': ['packages/facet-components/**', '.github/workflows/facet-components-publish.yml'],
};

/**
 * Matches a file path against a glob pattern (supports * and **).
 */
export function globMatch(pattern, filePath) {
  // Convert glob to regex: ** → .*, * → [^/]*
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '{{GLOBSTAR}}')
    .replace(/\*/g, '[^/]*')
    .replace(/\{\{GLOBSTAR\}\}/g, '.*');
  return new RegExp(`^${re}$`).test(filePath);
}

/**
 * Classifies snapshot runs into gate-tier / product-tier status.
 *
 * @param {Array<{workflowName: string, conclusion: string}>} runs
 * @returns {{gateTier: 'green'|'red'|'pending', productTier: Object<string, 'green'|'red'|'pending'>}}
 */
export function classifySnapshot(runs) {
  const productTier = {};

  let gateHasRed = false;
  let gateHasPending = false;

  for (const run of runs) {
    const status = run.conclusion === 'success' ? 'green'
      : run.conclusion === 'failure' || run.conclusion === 'cancelled' || run.conclusion === 'timed_out' ? 'red'
      : 'pending';

    if (GATE_WORKFLOWS.has(run.workflowName)) {
      if (status === 'red') gateHasRed = true;
      if (status === 'pending') gateHasPending = true;
    } else {
      // One commit carries several runs of one product workflow (push + nightly
      // lanes). Worst wins, same rule as the gate tier — a green run after a
      // red one must not erase the red.
      const prev = productTier[run.workflowName];
      productTier[run.workflowName] =
        prev === 'red' || status === 'red' ? 'red'
        : prev === 'pending' || status === 'pending' ? 'pending'
        : 'green';
    }
  }

  return {
    gateTier: gateHasRed ? 'red' : gateHasPending ? 'pending' : 'green',
    productTier,
  };
}

/**
 * Determines which product-tier workflows are relevant for a card based on
 * its changed_files intersecting the workflow's build surface.
 *
 * @param {string[]} changedFiles  — files changed in the delivery commit
 * @param {Object<string, string>} productTierMap — workflow → status
 * @returns {{relevant: Set<string>, relevanceUnknown: boolean}}
 */
export function cardRelevance(changedFiles, productTierMap) {
  // No changed_files → relevance undeterminable → fail-open
  if (!changedFiles || changedFiles.length === 0) {
    return { relevant: new Set(), relevanceUnknown: true };
  }

  const relevant = new Set();
  for (const [workflow, patterns] of Object.entries(PRODUCT_SURFACES)) {
    if (!(workflow in productTierMap)) continue; // only consider workflows present in snapshot
    for (const file of changedFiles) {
      if (patterns.some(p => globMatch(p, file))) {
        relevant.add(workflow);
        break;
      }
    }
  }

  return { relevant, relevanceUnknown: false };
}

/**
 * Computes the ci-gate verdict for a card given a snapshot + card context.
 *
 * @param {{gateTier: string, productTier: Object<string, string>}} snapshot
 * @param {{changedFiles?: string[]}} card
 * @returns {{verdict: 'green'|'red'|'pending', relevanceUnknown: boolean}}
 */
export function cardVerdict(snapshot, card) {
  // Gate tier red → all cards blocked
  if (snapshot.gateTier === 'red') {
    return { verdict: 'red', relevanceUnknown: false };
  }

  if (snapshot.gateTier === 'pending') {
    return { verdict: 'pending', relevanceUnknown: false };
  }

  const { relevant, relevanceUnknown } = cardRelevance(card.changedFiles, snapshot.productTier);

  // Fail-open: relevance unknown → treat as green
  if (relevanceUnknown) {
    return { verdict: 'green', relevanceUnknown: true };
  }

  // Worst wins across relevant suites, independent of workflow order: an
  // earlier-ordered pending must not mask a later red (same red > pending
  // rule classifySnapshot applies within a workflow).
  let anyPending = false;
  for (const workflow of relevant) {
    const status = snapshot.productTier[workflow];
    if (status === 'red') return { verdict: 'red', relevanceUnknown: false };
    if (status === 'pending') anyPending = true;
  }

  return { verdict: anyPending ? 'pending' : 'green', relevanceUnknown: false };
}