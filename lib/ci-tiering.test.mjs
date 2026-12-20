import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySnapshot, cardRelevance, cardVerdict, globMatch, GATE_WORKFLOWS, PRODUCT_SURFACES } from './ci-tiering.mjs';

// ── classifySnapshot ──────────────────────────────────────────────

test('classifySnapshot: gate green + product red → gateTier=green, productTier has red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
    { workflowName: 'image', conclusion: 'success' },
  ]);
  assert.equal(snapshot.gateTier, 'green');
  assert.equal(snapshot.productTier['app-build'], 'red');
  assert.equal(snapshot.productTier['image'], 'green');
});

test('classifySnapshot: gate red → gateTier=red overrides product status', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'failure' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  assert.equal(snapshot.gateTier, 'red');
  assert.equal(snapshot.productTier['app-build'], 'green');
});

test('classifySnapshot: gate pending → gateTier=pending', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'pending' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  assert.equal(snapshot.gateTier, 'pending');
});

test('classifySnapshot: gate cancelled counts as red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'cancelled' },
  ]);
  assert.equal(snapshot.gateTier, 'red');
});

test('classifySnapshot: gate timed_out counts as red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'timed_out' },
  ]);
  assert.equal(snapshot.gateTier, 'red');
});

test('classifySnapshot: empty runs → gateTier=green, productTier empty', () => {
  const snapshot = classifySnapshot([]);
  assert.equal(snapshot.gateTier, 'green');
  assert.deepEqual(snapshot.productTier, {});
});

// ── cardRelevance ─────────────────────────────────────────────────

test('cardRelevance: app/** matches app-build', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['app/src/App.tsx', 'lib/util.mjs'],
    { 'app-build': 'red', 'image': 'green' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('app-build'));
  assert.ok(!relevant.has('image'));
});

test('cardRelevance: Dockerfile matches image', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['Dockerfile', 'app/src/main.js'],
    { 'image': 'red', 'app-build': 'green' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('image'));
  assert.ok(relevant.has('app-build')); // app/** also matches
});

test('cardRelevance: server/** matches image', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['server/src/index.js'],
    { 'image': 'red' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('image'));
});

test('cardRelevance: web/** matches image', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['web/src/components/Chart.tsx'],
    { 'image': 'red' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('image'));
});

test('cardRelevance: lib/** matches nothing → empty relevant set', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['lib/ci-tiering.mjs'],
    { 'app-build': 'red', 'image': 'red' }
  );
  assert.equal(relevanceUnknown, false);
  assert.equal(relevant.size, 0);
});

test('cardRelevance: no changed_files → relevanceUnknown=true, empty relevant', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    undefined,
    { 'app-build': 'red' }
  );
  assert.equal(relevanceUnknown, true);
  assert.equal(relevant.size, 0);
});

test('cardRelevance: empty changed_files array → relevanceUnknown=true', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    [],
    { 'app-build': 'red' }
  );
  assert.equal(relevanceUnknown, true);
  assert.equal(relevant.size, 0);
});

test('cardRelevance: app-e2e matches app/**', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['app/e2e/smoke.spec.ts'],
    { 'app-e2e': 'red', 'app-build': 'green' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('app-e2e'));
  assert.ok(relevant.has('app-build'));
});

// ── cardVerdict ───────────────────────────────────────────────────

test('cardVerdict: gate red → all cards red regardless of product', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'failure' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['lib/ci-tiering.mjs'] });
  assert.equal(result.verdict, 'red');
  assert.equal(result.relevanceUnknown, false);
});

test('cardVerdict: gate red → lib card also blocked', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['lib/test.mjs'] });
  assert.equal(result.verdict, 'red');
});

test('cardVerdict: gate pending → pending', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'pending' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/index.ts'] });
  assert.equal(result.verdict, 'pending');
});

// 51439b6f8 形态：门槛套绿 + app-build 红
test('cardVerdict: app-build red does NOT block lib card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
    { workflowName: 'image', conclusion: 'success' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['lib/ci-tiering.mjs'] });
  assert.equal(result.verdict, 'green');
  assert.equal(result.relevanceUnknown, false);
});

test('cardVerdict: app-build red DOES block app card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] });
  assert.equal(result.verdict, 'red');
});

// The workflows' own trigger filters name packages/core/** and the workflow
// file itself (app-build.yml:37, app-e2e.yml:3-6; app depends on
// @platform/core via app/package.json). Omitting them cleared such a card
// while the build covering it was red — a false pass.
test('cardRelevance: packages/core/** and the workflow file are on the app surfaces', () => {
  const core = cardRelevance(['packages/core/src/ws/socket.ts'], { 'app-build': 'red', 'app-e2e': 'red' });
  assert.ok(core.relevant.has('app-build'));
  assert.ok(core.relevant.has('app-e2e'));
  const self = cardRelevance(['.github/workflows/app-build.yml'], { 'app-build': 'red' });
  assert.ok(self.relevant.has('app-build'));
});

test('cardVerdict: app-build red DOES block a packages/core card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['packages/core/src/ws/socket.ts'] });
  assert.equal(result.verdict, 'red');
});

test('cardVerdict: image red does NOT block lib card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'image', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['lib/ci-tiering.mjs'] });
  assert.equal(result.verdict, 'green');
});

test('cardVerdict: image red DOES block server card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'image', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['server/src/index.js'] });
  assert.equal(result.verdict, 'red');
});

test('cardVerdict: no relevant products → green even when products red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
    { workflowName: 'image', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['README.md'] });
  assert.equal(result.verdict, 'green');
});

// Fail-open: relevance unknown → green + relevanceUnknown flag
test('cardVerdict: no changed_files → fail-open green with relevanceUnknown', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, {});
  assert.equal(result.verdict, 'green');
  assert.equal(result.relevanceUnknown, true);
});

test('cardVerdict: empty changed_files → fail-open green with relevanceUnknown', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: [] });
  assert.equal(result.verdict, 'green');
  assert.equal(result.relevanceUnknown, true);
});

// Full 51439b6f8 scenario: gate green, app-build + image-build-check red, other products green
test('cardVerdict: full 51439b6f8 — lib card green, app card red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
    { workflowName: 'image', conclusion: 'success' },
    { workflowName: 'image-build-check', conclusion: 'success' },
    { workflowName: 'app-e2e', conclusion: 'success' },
  ]);

  const libResult = cardVerdict(snapshot, { changedFiles: ['lib/action-executor.mjs'] });
  assert.equal(libResult.verdict, 'green');

  const appResult = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] });
  assert.equal(appResult.verdict, 'red');
});

test('cardRelevance: image-build-check matches Dockerfile / server / web', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['Dockerfile'],
    { 'image-build-check': 'red' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('image-build-check'));
});

test('cardRelevance: image-publish.yml run (workflow name "image") matches Dockerfile / server / web', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['server/src/index.js'],
    { 'image': 'red' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('image'));
});

test('cardVerdict: image-build-check red blocks Dockerfile card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'image-build-check', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['Dockerfile'] });
  assert.equal(result.verdict, 'red');
  assert.equal(result.relevanceUnknown, false);
});

test('cardVerdict: image-build-check red does NOT block lib card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'image-build-check', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['lib/ci-tiering.mjs'] });
  assert.equal(result.verdict, 'green');
});

// ── Mirror push-to-main suites (miniapp-ci / facet-image / facet-components-publish) ──
// These three trigger on push to main IN THE JUDGED REPO (the public snapshot
// mirror), so their reds appear in the snapshot's check-runs. Omitted from
// PRODUCT_SURFACES they blocked NO card — a card delivering exactly the files
// they build was cleared while its own suite was red (spec「产品套红挡相关卡」).
// Paths below are the mirror's real trigger filters.

test('cardVerdict: miniapp-ci red blocks a miniapp card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'miniapp-ci', conclusion: 'failure' },
  ]);
  assert.equal(cardVerdict(snapshot, { changedFiles: ['miniapp/app.js'] }).verdict, 'red');
});

test('cardVerdict: miniapp-ci red blocks its script + packages/core surfaces, not lib', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'miniapp-ci', conclusion: 'failure' },
  ]);
  assert.equal(cardVerdict(snapshot, { changedFiles: ['scripts/verify-miniapp-package.mjs'] }).verdict, 'red');
  assert.equal(cardVerdict(snapshot, { changedFiles: ['packages/core/src/x.ts'] }).verdict, 'red');
  assert.equal(cardVerdict(snapshot, { changedFiles: ['lib/ci-tiering.mjs'] }).verdict, 'green');
});

test('cardVerdict: facet-image red blocks a facet card, not a server card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'facet-image', conclusion: 'failure' },
  ]);
  assert.equal(cardVerdict(snapshot, { changedFiles: ['facet/index.js'] }).verdict, 'red');
  assert.equal(cardVerdict(snapshot, { changedFiles: ['server/src/index.js'] }).verdict, 'green');
});

test('cardVerdict: facet-components-publish red blocks the package card, not an app card', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'facet-components-publish', conclusion: 'failure' },
  ]);
  assert.equal(cardVerdict(snapshot, { changedFiles: ['packages/facet-components/src/data-table.jsx'] }).verdict, 'red');
  assert.equal(cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] }).verdict, 'green');
});

test('cardRelevance: each new suite matches its own workflow file', () => {
  for (const [wf, file] of [
    ['miniapp-ci', '.github/workflows/miniapp-ci.yml'],
    ['facet-image', '.github/workflows/facet-image.yml'],
    ['facet-components-publish', '.github/workflows/facet-components-publish.yml'],
  ]) {
    assert.ok(cardRelevance([file], { [wf]: 'red' }).relevant.has(wf), `${wf} self-file`);
  }
});

// ── Glob matching edge cases ──────────────────────────────────────

test('globMatch: ** matches nested directories', () => {
  assert.ok(globMatch('app/**', 'app/src/deep/nested/file.ts'));
  assert.ok(!globMatch('app/**', 'lib/deep/file.ts'));
});

test('globMatch: exact filename match', () => {
  assert.ok(globMatch('Dockerfile', 'Dockerfile'));
  assert.ok(!globMatch('Dockerfile', 'Dockerfile.prod'));
});

// ── Export surface ────────────────────────────────────────────────

test('exports: GATE_WORKFLOWS contains ci.yml', () => {
  assert.ok(GATE_WORKFLOWS.has('ci.yml'));
});

test('exports: PRODUCT_SURFACES has expected keys', () => {
  assert.ok(PRODUCT_SURFACES['app-build']);
  assert.ok(PRODUCT_SURFACES['image']);
  assert.ok(PRODUCT_SURFACES['image-build-check']);
  assert.ok(PRODUCT_SURFACES['app-e2e']);
  assert.ok(PRODUCT_SURFACES['miniapp-ci']);
  assert.ok(PRODUCT_SURFACES['facet-image']);
  assert.ok(PRODUCT_SURFACES['facet-components-publish']);
});

// ── Edge cases ─────────────────────────────────────────────────────

test('globMatch: single * matches path segment without slashes', () => {
  assert.ok(globMatch('*.yml', 'ci.yml'));
  assert.ok(!globMatch('*.yml', '.github/workflows/ci.yml'));
  assert.ok(globMatch('app/*', 'app/src'));
  assert.ok(!globMatch('app/*', 'app/src/deep/nested'));
});

test('classifySnapshot: skipped conclusion → pending', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'skipped' },
  ]);
  assert.equal(snapshot.gateTier, 'pending');
});

test('classifySnapshot: duplicate gate workflows — any red wins', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'ci.yml', conclusion: 'failure' },
  ]);
  assert.equal(snapshot.gateTier, 'red');
});

test('classifySnapshot: duplicate workflow first red then green still red', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'failure' },
    { workflowName: 'ci.yml', conclusion: 'success' },
  ]);
  assert.equal(snapshot.gateTier, 'red');
});

// A commit carries several runs of one product workflow (push + nightly lanes,
// see scripts/tide-ci-reader.mjs). Worst must win regardless of array order —
// otherwise a green run after a red one silently un-blocks cards.
test('classifySnapshot: duplicate product workflows — any red wins, pending beats green', () => {
  const redThenGreen = classifySnapshot([
    { workflowName: 'app-build', conclusion: 'failure' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  assert.equal(redThenGreen.productTier['app-build'], 'red');
  const greenThenRed = classifySnapshot([
    { workflowName: 'app-build', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'failure' },
  ]);
  assert.equal(greenThenRed.productTier['app-build'], 'red');
  const pendingThenGreen = classifySnapshot([
    { workflowName: 'app-build', conclusion: 'pending' },
    { workflowName: 'app-build', conclusion: 'success' },
  ]);
  assert.equal(pendingThenGreen.productTier['app-build'], 'pending');
});

test('cardVerdict: all products green → green even when changed_files match', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'success' },
    { workflowName: 'image', conclusion: 'success' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] });
  assert.equal(result.verdict, 'green');
  assert.equal(result.relevanceUnknown, false);
});

test('cardRelevance: multiple files matching different workflows', () => {
  const { relevant, relevanceUnknown } = cardRelevance(
    ['app/src/App.tsx', 'Dockerfile', 'lib/util.mjs'],
    { 'app-build': 'green', 'image': 'green', 'app-e2e': 'green', 'image-build-check': 'green' }
  );
  assert.equal(relevanceUnknown, false);
  assert.ok(relevant.has('app-build'));
  assert.ok(relevant.has('image'));
  assert.ok(relevant.has('image-build-check'));
  assert.ok(relevant.has('app-e2e'));
});

test('cardRelevance: workflow in productTierMap not in PRODUCT_SURFACES is ignored', () => {
  const { relevant } = cardRelevance(
    ['app/src/App.tsx'],
    { 'app-build': 'green', 'some-other-workflow': 'red' }
  );
  assert.ok(relevant.has('app-build'));
  assert.ok(!relevant.has('some-other-workflow'));
});

test('cardVerdict: one relevant green + one relevant red → red (worst wins)', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'success' },
    { workflowName: 'app-e2e', conclusion: 'failure' },
  ]);
  // app/** matches both app-build and app-e2e
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] });
  assert.equal(result.verdict, 'red');
  assert.equal(result.relevanceUnknown, false);
});

test('cardVerdict: multiple relevant pending → pending', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'pending' },
    { workflowName: 'image', conclusion: 'pending' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx'] });
  assert.equal(result.verdict, 'pending');
});

test('cardVerdict: relevant pending does not mask relevant red (red > pending, order-independent)', () => {
  // app-build sorts before image in PRODUCT_SURFACES; a pending app-build
  // must not short-circuit before the red image is seen.
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'app-build', conclusion: 'pending' },
    { workflowName: 'image', conclusion: 'failure' },
  ]);
  const result = cardVerdict(snapshot, { changedFiles: ['app/src/App.tsx', 'Dockerfile'] });
  assert.equal(result.verdict, 'red');
  assert.equal(result.relevanceUnknown, false);
});

test('globMatch: leading **/ matches any depth', () => {
  assert.ok(globMatch('**/test.mjs', 'lib/test.mjs'));
  assert.ok(globMatch('**/test.mjs', 'lib/deep/nested/test.mjs'));
  assert.ok(!globMatch('**/test.mjs', 'test.mjs')); // **/ requires at least one dir segment
});

test('classifySnapshot: unknown workflow name → productTier (not gate)', () => {
  const snapshot = classifySnapshot([
    { workflowName: 'ci.yml', conclusion: 'success' },
    { workflowName: 'some-unknown-workflow', conclusion: 'failure' },
  ]);
  assert.equal(snapshot.gateTier, 'green');
  assert.equal(snapshot.productTier['some-unknown-workflow'], 'red');
});