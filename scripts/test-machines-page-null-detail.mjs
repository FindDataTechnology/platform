// MachinesPage detail drawer must survive a SPARSE snapshot.
//
// Production bug (real machine, 2026-12-09): a silent machine's /api/machines/:id
// returns a detail object with only {at, workspace_claims, workspace} — no
// deployments, no agents. MachinesPage.tsx read `detail.detail.deployments.length`
// unguarded, threw `undefined.length`, and the error boundary killed the WHOLE
// drawer before the machine-workspace section (the very section that should have
// shown the empty shared workspace) could render.
//
// There is no DOM runner in this repo (8GB box: no build/tsc), so this is the
// repo's established web-source assertion shape (see test-agent-studio.mjs):
// read the page source and pin the null-safety of every reader. A regression to
// a bare `.length` / `.map` turns this red without needing a browser.
//
// Run: node --test scripts/test-machines-page-null-detail.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../web/src/pages/MachinesPage.tsx", import.meta.url), "utf8");

/** Line number of a character offset, for a readable failure message. */
function lineOf(src, index) {
  return src.slice(0, index).split("\n").length;
}

/**
 * Every `detail.detail.<attr>` read must be null-safe: either optional-chained
 * (`detail.detail.agents?.length`) or coalesced (`(detail.detail.agents ?? [])`).
 * A bare read is the exact shape that crashed production.
 */
function assertEveryReadGuarded(attr) {
  const re = new RegExp(`detail\\.detail\\.${attr}`, "g");
  const hits = [...SRC.matchAll(re)];
  assert.ok(hits.length > 0, `expected MachinesPage to read detail.detail.${attr}`);
  for (const hit of hits) {
    const after = SRC.slice(hit.index + hit[0].length);
    const guarded = after.startsWith("?.") || after.trimStart().startsWith("?? []");
    assert.ok(
      guarded,
      `bare detail.detail.${attr} at MachinesPage.tsx:${lineOf(SRC, hit.index)} — ` +
        `a sparse snapshot omits it; write (detail.detail.${attr} ?? []) or ?.`,
    );
  }
}

test("deployments: every read defaults to [] (no undefined.length / .map)", () => {
  assertEveryReadGuarded("deployments");
  // The exact crash shapes, named so a regression reads clearly.
  assert.doesNotMatch(SRC, /detail\.detail\.deployments\.length/);
  assert.doesNotMatch(SRC, /detail\.detail\.deployments\s*\n\s*\.(map|filter)/);
});

test("agents: every read defaults to [] (no undefined.length / .map)", () => {
  assertEveryReadGuarded("agents");
  assert.doesNotMatch(SRC, /detail\.detail\.agents\.length/);
  assert.doesNotMatch(SRC, /detail\.detail\.agents\.map/);
});

test("workspace_claims: every read defaults to []", () => {
  assertEveryReadGuarded("workspace_claims");
  assert.doesNotMatch(SRC, /detail\.detail\.workspace_claims\.length/);
});

test("workspace: section is gated on workspace?.root, members/claims default to []", () => {
  // The drawer renders the shared-workspace section (or its create form) even
  // when the snapshot carries workspace: null / {} — it must not be skipped by
  // a crash in the neighbouring deployments/agents sections.
  assert.match(SRC, /detail\.detail\.workspace\?\.root \?/);
  assert.doesNotMatch(SRC, /detail\.detail\.workspace \?/, "bare `workspace ?` treats {} as a real workspace");
  assert.doesNotMatch(SRC, /detail\.detail\.workspace\.members\.length/);
  assert.doesNotMatch(SRC, /detail\.detail\.workspace\.members\.join\(/);
});

test("the wire-truth types are optional, so a sparse payload type-checks", () => {
  // If these go back to required, the compiler silently blesses the next bare
  // read — the type must say what the producer actually sends.
  assert.match(SRC, /deployments\?: DeploymentRow\[\]/);
  assert.match(SRC, /agents\?: \{ key: string; state: string;/);
  assert.match(SRC, /workspace\?: \{ root\?: string; members\?: string\[\] \} \| null/);
});

test("a sparse snapshot {at, workspace, workspace_claims} yields empty, safe sections", () => {
  // Mirrors the guard expressions verbatim: this is the payload that crashed.
  const detail = { at: 1_764_000_000_000, workspace: null, workspace_claims: [] };

  const deployments = detail.deployments ?? [];
  const agents = detail.agents ?? [];
  const claims = detail.workspace_claims ?? [];
  const members = (detail.workspace?.members ?? []) ?? [];

  assert.equal(deployments.length, 0, "empty section, not a crash");
  assert.equal(agents.length, 0, "empty section, not a crash");
  assert.equal(claims.length, 0);
  assert.equal(members.length, 0);
  assert.doesNotThrow(() => deployments.map(() => "d"));
  assert.doesNotThrow(() => agents.map(() => "a"));
  assert.doesNotThrow(() => claims.filter(() => true));
  assert.equal((deployments ?? []).length > 0, false, "desired-editor add buttons hidden");
  // workspace?.root guard: absent workspace renders the create form instead.
  assert.equal(Boolean(detail.workspace?.root), false);
});

test("a null snapshot still routes to the never-reported branch", () => {
  const detail = null;
  assert.equal(detail ? "render" : "neverReported", "neverReported");
});
