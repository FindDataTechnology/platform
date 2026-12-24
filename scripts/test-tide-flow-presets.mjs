import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changeRowFromDir, parseProposalText } from "../lib/tide-change-store.js";
import {
  TIDE_FLOW_CATALOG_VALIDATION,
  TIDE_FLOW_TEMPLATES,
  flowSelectionFromChangeRow,
  flowTemplateById,
  selectTideFlowTemplate,
  summarizeFlowSelections,
} from "../lib/tide-flow-templates.js";
import {
  flowMain,
  flowTemplateRows,
  flowTemplateView,
} from "./tide-flow.mjs";

test("built-in development presets expose stable ids, aliases and use guidance", () => {
  assert.equal(TIDE_FLOW_CATALOG_VALIDATION.ok, true, JSON.stringify(TIDE_FLOW_CATALOG_VALIDATION.errors));
  const dev = TIDE_FLOW_TEMPLATES.filter((t) => t.kind === "development");
  assert.deepEqual(dev.map((t) => t.id).sort(), ["tide-env-gated", "tide-fast-fix", "tide-quick", "tide-standard"]);
  const rows = flowTemplateRows({ devOnly: true });
  assert.deepEqual(rows.map((r) => r.id), ["tide-standard", "tide-fast-fix", "tide-env-gated", "tide-quick"]);
  assert.equal(rows[0].default, true);
  assert.equal(rows[0].recommended, "tide-full");
  assert.equal(rows[1].recommended, "tide-simple");
  assert.equal(rows[2].recommended, "tide-env");
  assert.equal(rows[3].recommended, "tide-hotfix");
  assert.ok(rows.every((r) => typeof r.whenToUse === "string" && r.whenToUse.length > 0));
  assert.deepEqual(flowTemplateView(flowTemplateById("tide-standard")).chain, [
    "implement",
    "review",
    "verify",
    "merge",
    "closeout",
  ]);
  assert.deepEqual(flowTemplateView(flowTemplateById("tide-fast-fix")).chain, [
    "implement",
    "review-verify",
    "merge",
    "closeout",
  ]);
});

test("flow aliases resolve for show/selection and unknown aliases fail closed", () => {
  assert.equal(flowTemplateById("tide-full").id, "tide-standard");
  assert.equal(flowTemplateById("tide-simple").id, "tide-fast-fix");
  assert.equal(flowTemplateById("tide-env").id, "tide-env-gated");
  assert.equal(flowTemplateById("tide-hotfix").id, "tide-quick");
  assert.equal(flowTemplateById("closeout").id, "tide-closeout");
  assert.equal(flowTemplateById("tide-simple@1").id, "tide-fast-fix");
  assert.equal(flowTemplateById("tide-simple@2"), null);
  assert.equal(flowTemplateById("tide-nope"), null);

  const simple = selectTideFlowTemplate({ traits: {}, explicitId: "tide-simple" });
  assert.equal(simple.template.id, "tide-fast-fix");
  assert.equal(simple.reason, "explicit");
  assert.equal(simple.matchedBy, "alias");
  const full = selectTideFlowTemplate({ traits: {}, explicitId: "tide-full@1" });
  assert.equal(full.template.id, "tide-standard");
  assert.equal(full.reason, "explicit");

  const unknown = flowSelectionFromChangeRow({
    phase: "planned",
    acceptance: { meta: { flow_template: "tide-does-not-exist" }, tasks: [] },
  });
  assert.equal(unknown.template, null);
  assert.equal(unknown.reason, "explicit-unknown");
});

test("proposal frontmatter flow_template is carried into acceptance.meta and selects the alias target", () => {
  const parsed = parseProposalText("---\nstories: [us-a]\nlane: deep\nflow_template: tide-simple\n---\n\n# Proposal\n");
  assert.equal(parsed.flowTemplate, "tide-simple");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-flow-preset-"));
  try {
    fs.writeFileSync(path.join(dir, "proposal.md"), "---\nstories: [us-a]\nlane: deep\nflow_template: tide-simple\n---\n\n# Proposal\n");
    fs.writeFileSync(path.join(dir, "tasks.yaml"), "tasks:\n  - id: 1.1\n    role: implement\n    files: [a.js]\n");
    const row = changeRowFromDir("demo-change", dir);
    assert.equal(row.acceptance.meta.flow_template, "tide-simple");
    const sel = flowSelectionFromChangeRow(row);
    assert.equal(sel.template.id, "tide-fast-fix");
    assert.equal(sel.reason, "explicit");
    assert.equal(sel.matchedBy, "alias");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // tasks.yaml 顶层 flow_template 覆盖 proposal frontmatter
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "tide-flow-preset-"));
  try {
    fs.writeFileSync(path.join(dir2, "proposal.md"), "---\nstories: [us-a]\nflow_template: tide-simple\n---\n\n# Proposal\n");
    fs.writeFileSync(path.join(dir2, "tasks.yaml"), "flow_template: tide-full\ntasks:\n  - id: 1.1\n    role: implement\n    files: [a.js]\n");
    const row = changeRowFromDir("demo-change-2", dir2);
    assert.equal(row.acceptance.meta.flow_template, "tide-full");
    assert.equal(flowSelectionFromChangeRow(row).template.id, "tide-standard");
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test("tide flow CLI renders list/show JSON without touching PG", async () => {
  const listLogs = [];
  assert.equal(await flowMain(["list", "--json"], { log: (s) => listLogs.push(s) }), 0);
  const listPayload = JSON.parse(listLogs.join("\n"));
  assert.equal(listPayload.ok, true);
  assert.equal(listPayload.templates.length, 6);
  assert.equal(listPayload.templates[0].id, "tide-standard");
  assert.ok(listPayload.templates.some((t) => t.id === "tide-direction" && t.kind === "governance"));

  const showLogs = [];
  assert.equal(await flowMain(["show", "tide-simple", "--json"], { log: (s) => showLogs.push(s) }), 0);
  const showPayload = JSON.parse(showLogs.join("\n"));
  assert.equal(showPayload.template.id, "tide-fast-fix");
  assert.ok(showPayload.template.nodes.some((n) => n.id === "review-verify"));

  const badLogs = [];
  assert.equal(await flowMain(["show", "tide-nope"], { log: (s) => badLogs.push(s) }), 2);
  assert.match(badLogs.join("\n"), /未知流程模板/);
});

test("summarizeFlowSelections: counts templates by phase and names unknown explicit templates", () => {
  const rows = [
    { change_id: "a", phase: "planned", acceptance: { meta: {}, tasks: [] } },
    { change_id: "b", phase: "planned", acceptance: { meta: { flow_template: "tide-simple" }, tasks: [] } },
    { change_id: "c", phase: "executing", acceptance: { meta: { review_verify: "combined" }, tasks: [] } },
    { change_id: "d", phase: "planned", acceptance: { meta: { flow_template: "tide-broken" }, tasks: [] } },
    { change_id: "e", phase: "landed", acceptance: {} },
  ];
  const out = summarizeFlowSelections(rows);
  assert.equal(out.total, 5);
  assert.equal(out.explicit, 2);
  assert.equal(out.unknown, 1);
  assert.equal(out.counts["tide-standard"], 1);
  assert.equal(out.counts["tide-fast-fix"], 2);
  assert.equal(out.counts["tide-closeout"], 1);
  assert.equal(out.counts["explicit-unknown"], 1);
  assert.deepEqual(out.unknownChanges, [{ changeId: "d", phase: "planned", reason: "explicit-unknown", requested: "tide-broken" }]);
  assert.deepEqual(out.byPhase.planned, { "tide-standard": 1, "tide-fast-fix": 1, "explicit-unknown": 1 });
});
