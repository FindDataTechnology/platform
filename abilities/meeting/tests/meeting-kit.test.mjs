import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAbilityComposition, validatePackAbilityReferences, auditAbilityComposition } from "../../../lib/ability-composition.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const manifestPath = path.join(repoRoot, "abilities/meeting/ability.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

test("meeting ability declares all four delivery surfaces and passes composition validation", () => {
  assert.equal(manifest.id, "meeting");
  assert.equal(manifest.version, "1.0.0");
  const result = validateAbilityComposition(manifest, { root: repoRoot });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.declared_surfaces, ["contract", "toolkit", "components", "dashboards"]);
  assert.equal(manifest.toolkit.length, 1);
  assert.equal(manifest.components.length, 3);
  assert.equal(manifest.dashboards.length, 1);
  assert.ok(manifest.toolkit[0].tools.some((t) => t.name === "meeting_minutes_generate"));
  assert.ok(manifest.components.some((c) => c.name === "RecordingButton"));
  assert.ok(manifest.components.some((c) => c.name === "MinutesEditor"));
  assert.ok(manifest.components.some((c) => c.name === "MeetingWidget"));
});

test("meeting dashboard is a valid workbench-spec/1 with declared widgets and static preview", () => {
  const dashboard = manifest.dashboards[0];
  const spec = JSON.parse(fs.readFileSync(path.join(repoRoot, dashboard.spec), "utf8"));
  assert.equal(spec.schema, "workbench-spec/1");
  assert.equal(spec.id, "meeting-ability-overview");
  const specWidgetIds = new Set(spec.groups.flatMap((g) => g.widgets.map((w) => w.id)));
  for (const widget of dashboard.widgets) {
    assert.ok(specWidgetIds.has(widget.id), `spec missing widget ${widget.id}`);
    assert.ok(widget.binding);
    assert.ok(widget.refresh);
  }
  const html = fs.readFileSync(path.join(repoRoot, dashboard.entry), "utf8");
  assert.match(html, /data-ability-dashboard="meeting-ability-overview"/);
  assert.doesNotMatch(html, /<script/i, "static preview must not execute scripts");
  for (const id of specWidgetIds) assert.match(html, new RegExp(`data-widget-id="${id}"`));
});

test("meeting ability is semantically referenced by at least zhiyu and live-stage packs", () => {
  for (const pack of ["zhiyu", "live-stage"]) {
    const doc = JSON.parse(fs.readFileSync(path.join(repoRoot, "packs", pack, "manifest.json"), "utf8"));
    assert.ok(Array.isArray(doc.abilityRefs), `${pack} missing abilityRefs`);
    assert.ok(doc.abilityRefs.some((r) => r.id === "meeting" && r.range === "^1.0.0"), `${pack} missing meeting ref`);
  }
  const refs = validatePackAbilityReferences(repoRoot);
  assert.equal(refs.ok, true, JSON.stringify(refs.errors));
  const consumers = refs.references.filter((r) => r.id === "meeting").map((r) => r.pack).sort();
  assert.deepEqual(consumers, ["live-stage", "zhiyu"]);
  const audit = auditAbilityComposition(repoRoot);
  assert.equal(audit.ok, true, JSON.stringify(audit.errors));
  assert.ok(audit.crossPackKits.some((k) => k.id === "meeting" && k.consumers.length >= 2));
});
