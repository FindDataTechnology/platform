// ── /api/tide/evidence-mappings route tests (2026-12-26) ────────────────────
//
// The board's managed mapping tab reads one fixed workspace (option/env/cwd),
// never an arbitrary query path. It reports the mapping lifecycle (draft /
// unmapped / mapped / invalid), rule summaries and resolution counts, but no
// absolute filesystem paths.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

function managedMapping(changeId, overrides = {}) {
  return {
    schema: "verify-evidence-map/1",
    mappingId: `${changeId}-ci`,
    changeId,
    title: `Managed CI evidence for ${changeId}`,
    environment: { name: "GitHub Actions" },
    verifier: "tide-verifier",
    verdict: "pass",
    summary: "Raw CI artifacts mapped through a managed mapping.",
    scenarios: [
      {
        id: "ui-flow",
        title: "UI flow",
        result: "pass",
        evidenceMode: "mock",
        note: "synthetic smoke screenshot",
        steps: ["run e2e"],
        expected: "screenshot uploaded",
        actual: "screenshot mapped",
        artifacts: [
          {
            id: "shot",
            match: "shots/*.png",
            kind: "screenshot",
            caption: "CI screenshot",
            visibility: "customer",
          },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "Customer title",
      summary: "Customer summary",
      highlights: ["screenshot"],
      scenarioIds: ["ui-flow"],
    },
    repro: { commands: ["gh run view 1"] },
    unmappedPolicy: "error",
    ...overrides,
  };
}

function writeMapping(ws, changeId, doc, { resolution = null, bundle = false, mappingSpec = null } = {}) {
  const notes = path.join(ws, "openspec", "changes", changeId, "notes");
  mkdirSync(notes, { recursive: true });
  const mapText = JSON.stringify(doc, null, 2);
  writeFileSync(path.join(notes, "verify-evidence-map.json"), mapText);
  if (bundle || resolution) {
    const evidence = path.join(notes, "verify-evidence");
    mkdirSync(evidence, { recursive: true });
    writeFileSync(path.join(evidence, "bundle.json"), JSON.stringify({ schema: "verify-evidence-bundle/1" }));
  }
  if (resolution) {
    writeFileSync(path.join(notes, "verify-evidence", "mapping-resolution.json"), JSON.stringify(resolution, null, 2));
    writeFileSync(path.join(notes, "verify-evidence", "mapping-spec.json"), mappingSpec ?? mapText);
  }
}

function resolutionFor(changeId) {
  return {
    schema: "verify-evidence-mapping-resolution/1",
    mappingId: `${changeId}-ci`,
    changeId,
    mappingFile: "verify-evidence-map.json",
    verdict: "pass",
    rawFiles: ["shots/01.png"],
    rules: [{ scenarioId: "ui-flow", ruleId: "shot", match: "shots/*.png", matches: ["shots/01.png"], artifacts: ["shot"], skipped: false }],
    scenarios: [{ id: "ui-flow", result: "pass", evidenceMode: "mock", artifacts: [{ id: "shot", rawPath: "shots/01.png", file: "shots/shot.png", kind: "screenshot", visibility: "customer" }] }],
    ignored: [],
    unmappedPolicy: "error",
  };
}

async function withServer(workspaceDir, fn) {
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "t@local", via: "local" }),
    mappingWorkspace: workspaceDir,
  });
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    srv.close();
  }
}

test("lists managed mappings with lifecycle, rule summaries and resolution counts", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-evidence-mappings-"));
  try {
    const ws = path.join(dir, "workspace-visible-name");
    writeMapping(ws, "mapped-change", managedMapping("mapped-change"), {
      resolution: resolutionFor("mapped-change"),
    });
    writeMapping(ws, "draft-change", managedMapping("draft-change", { verdict: "blocked", customerView: { visible: false } }));
    writeMapping(ws, "unmapped-change", managedMapping("unmapped-change"));
    writeMapping(ws, "invalid-change", managedMapping("wrong-change-id"));
    writeMapping(ws, "missing-res-change", managedMapping("missing-res-change"), { bundle: true });
    writeMapping(ws, "stale-change", managedMapping("stale-change"), {
      resolution: resolutionFor("stale-change"),
      mappingSpec: JSON.stringify(managedMapping("stale-change", { summary: "mapping before the edit" }), null, 2),
    });

    await withServer(ws, async (base) => {
      const r = await fetch(`${base}/api/tide/evidence-mappings`);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("cache-control") ?? "", /no-store/);
      const body = await r.json();
      assert.equal(body.ok, true);
      assert.equal(body.workspaceName, "workspace-visible-name");
      assert.equal(body.count, 6);
      assert.equal(JSON.stringify(body).includes(dir), false, "absolute workspace paths never leak");
      const byChange = new Map(body.mappings.map((m) => [m.changeId, m]));

      const mapped = byChange.get("mapped-change");
      assert.equal(mapped.lifecycle, "mapped");
      assert.equal(mapped.valid, true);
      assert.equal(mapped.mapped, true);
      assert.equal(mapped.customerVisible, true);
      assert.equal(mapped.scenarioCount, 1);
      assert.equal(mapped.ruleCount, 1);
      assert.equal(mapped.scenarios[0].rules[0].match, "shots/*.png");
      assert.equal(mapped.scenarios[0].rules[0].kind, "screenshot");
      assert.equal(mapped.scenarios[0].rules[0].visibility, "customer");
      assert.equal(mapped.resolution.rawFiles, 1);
      assert.equal(mapped.resolution.resolvedArtifacts, 1);
      assert.equal(mapped.bundleRel, "openspec/changes/mapped-change/notes/verify-evidence/bundle.json");

      const draft = byChange.get("draft-change");
      assert.equal(draft.lifecycle, "draft");
      assert.equal(draft.verdict, "blocked");
      assert.equal(draft.customerVisible, false);
      assert.equal(draft.mapped, false);

      assert.equal(byChange.get("unmapped-change").lifecycle, "unmapped");
      const invalid = body.mappings.find((m) => String(m.pathRel).includes("/invalid-change/"));
      assert.equal(invalid.valid, false);
      assert.equal(invalid.lifecycle, "invalid");
      assert.ok(invalid.errors.some((e) => /does not match change directory/.test(e)));
      assert.equal(byChange.get("missing-res-change").lifecycle, "missing_resolution");
      const stale = byChange.get("stale-change");
      assert.equal(stale.lifecycle, "stale");
      assert.equal(stale.stale, true);
      assert.equal(stale.staleReason, "mapping_changed_after_map");
      assert.equal(stale.mapped, true);
      assert.equal(mapped.stale, false);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports workspace_unavailable when the fixed workspace does not exist", async () => {
  const missing = path.join(tmpdir(), `tide-evidence-mappings-missing-${process.pid}-${Date.now()}`);
  await withServer(missing, async (base) => {
    const r = await fetch(`${base}/api/tide/evidence-mappings`);
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.reason, "workspace_unavailable");
  });
});