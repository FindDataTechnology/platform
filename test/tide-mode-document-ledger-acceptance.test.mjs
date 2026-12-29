// Acceptance lock tests for story us-tide-mode-document-ledger (pkt-004).
//
// Each test name cites the BDD scenario it locks (pkt-004-feature-spec) so the
// baseline evidence-closure packet can be re-verified without live runtime
// state: A1 deep validation / registry integrity, A2 hybrid ledger canceled
// closure on a synthetic fixture, A3 builtin object library and page wording.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAll, validateInstance, publishTemplate } from "../lib/object-templates/store.js";
import { buildDocumentLedger, summarizeDocumentLedgerForObjects } from "../lib/development-document-ledger.js";
import { buildObjectLibrary, DEFAULT_OBJECTS_DIR } from "../facet/object-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OBJECTS_DIR = path.join(REPO_ROOT, "objects");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyObjects(tmp) {
  const dest = path.join(tmp, "objects");
  fs.cpSync(OBJECTS_DIR, dest, { recursive: true });
  return dest;
}

function registryDigest(registry, id, version) {
  const digest = registry.templates?.[id]?.[version]?.digest;
  assert.ok(digest, `registry missing ${id}@${version}`);
  return digest;
}

test("SCN-A1-DEEP-VALIDATE: builtin templates, registry, instances and 8 mode declarations pass deep validation", () => {
  const report = checkAll(OBJECTS_DIR);
  assert.equal(report.ok, true, JSON.stringify(report.errors.slice(0, 3)));
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.templates.count, 12);
  assert.equal(report.instances.count, 30);
  assert.equal(report.modes.count, 8);

  const templateKinds = fs
    .readdirSync(path.join(OBJECTS_DIR, "templates"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory());
  assert.equal(templateKinds.length, 10, "10 类模板");
  const versionDirs = templateKinds.reduce(
    (n, kind) =>
      n +
      fs
        .readdirSync(path.join(OBJECTS_DIR, "templates", kind.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).length,
    0,
  );
  assert.equal(versionDirs, 12, "12 个模板版本");

  const registry = JSON.parse(fs.readFileSync(path.join(OBJECTS_DIR, "registry", "index.json"), "utf8"));
  const modeFiles = fs.readdirSync(path.join(OBJECTS_DIR, "modes")).filter((file) => file.endsWith(".json"));
  assert.equal(modeFiles.length, 8, "8 个模式文档声明");
  let totalDocs = 0;
  for (const file of modeFiles) {
    const plan = JSON.parse(fs.readFileSync(path.join(OBJECTS_DIR, "modes", file), "utf8"));
    for (const doc of plan.documents ?? []) {
      totalDocs += 1;
      assert.ok(doc.template, `${file}:${doc.id} missing template pin`);
      assert.notEqual(doc.template.version, "latest", `${file}:${doc.id} must not use @latest`);
      assert.match(doc.template.version, /^\d+\.\d+\.\d+$/, `${file}:${doc.id} exact version`);
      const entry = registry.templates?.[doc.template.id]?.[doc.template.version];
      assert.ok(entry, `${file}:${doc.id} pin must resolve in registry`);
      assert.equal(doc.template.digest, entry.digest, `${file}:${doc.id} digest must match registry`);
    }
  }
  assert.equal(totalDocs, 18, "8 个模式共 18 条文档声明");

  const hybrid = JSON.parse(fs.readFileSync(path.join(OBJECTS_DIR, "modes", "hybrid.json"), "utf8"));
  const required = hybrid.documents.filter((doc) => doc.required !== false);
  assert.deepEqual(
    required.map((doc) => doc.id),
    ["discovery-brief", "domain-model", "behavior-spec", "test-plan", "change-summary"],
  );
  assert.deepEqual(
    required.map((doc) => `${doc.template.id}@${doc.template.version}`),
    [
      "doc-discovery-brief@1.0.0",
      "doc-ddd-domain-model@1.0.0",
      "doc-bdd-scenarios@1.0.0",
      "doc-tdd-test-plan@1.0.0",
      "doc-change-summary@1.0.0",
    ],
  );
});

test("SCN-A1-REGISTRY-INTEGRITY: tampered package, unpublished template, deprecated instance warning and immutable version fail closed", () => {
  const tmp = tmpDir("pkt004-accept-registry-");
  try {
    const tampered = copyObjects(path.join(tmp, "tampered"));
    fs.appendFileSync(path.join(tampered, "templates", "doc-discovery-brief", "1.0.0", "prompt.md"), "\n<!-- tampered -->\n");
    const tamperReport = checkAll(tampered);
    assert.equal(tamperReport.ok, false);
    assert.ok(
      tamperReport.errors.some((e) => e.code === "TEMPLATE_PACKAGE_TAMPERED" && e.id === "doc-discovery-brief" && e.version === "1.0.0"),
      JSON.stringify(tamperReport.errors.slice(0, 5)),
    );

    const unpublished = copyObjects(path.join(tmp, "unpublished"));
    fs.cpSync(
      path.join(unpublished, "templates", "doc-discovery-brief", "1.0.0"),
      path.join(unpublished, "templates", "doc-discovery-brief", "9.9.9"),
      { recursive: true },
    );
    const unpublishedReport = checkAll(unpublished);
    assert.equal(unpublishedReport.ok, false);
    assert.ok(
      unpublishedReport.errors.some((e) => e.code === "TEMPLATE_NOT_PUBLISHED" && e.id === "doc-discovery-brief" && e.version === "9.9.9"),
      JSON.stringify(unpublishedReport.errors.slice(0, 5)),
    );

    const legacy = copyObjects(path.join(tmp, "legacy"));
    const legacyDir = path.join(legacy, "instances", "facet-capability-assembly-legacy");
    fs.cpSync(path.join(legacy, "instances", "facet-capability-assembly-v11"), legacyDir, { recursive: true });
    const instanceFile = path.join(legacyDir, "instance.json");
    const instance = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    instance.id = "facet-capability-assembly-legacy";
    instance.template = {
      id: "doc-architecture-spec",
      version: "1.0.0",
      digest: "sha256:659684bf028208116eba9d560ada4a2c22cc74ad640f74818a0e32c49fbcbf7a",
    };
    fs.writeFileSync(instanceFile, JSON.stringify(instance, null, 2));
    const single = validateInstance(legacy, legacyDir);
    assert.ok(
      single.warnings.some((warning) => warning.code === "TEMPLATE_DEPRECATED"),
      JSON.stringify(single.warnings),
    );
    const legacyReport = checkAll(legacy);
    assert.ok(
      legacyReport.warnings.some(
        (warning) =>
          warning.code === "TEMPLATE_DEPRECATED" &&
          warning.scope === "instance" &&
          warning.name === "facet-capability-assembly-legacy",
      ),
      JSON.stringify(legacyReport.warnings.slice(0, 5)),
    );

    const source = path.join(tmp, "pkg-src");
    fs.cpSync(path.join(OBJECTS_DIR, "templates", "doc-discovery-brief", "1.0.0"), source, { recursive: true });
    fs.appendFileSync(path.join(source, "prompt.md"), "\nchanged\n");
    const published = publishTemplate(legacy, source);
    assert.equal(published.ok, false);
    assert.ok(
      published.errors.some((entry) => entry.code === "TEMPLATE_VERSION_IMMUTABLE"),
      JSON.stringify(published.errors),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SCN-A2-HYBRID-LEDGER & SCN-A2-CANCEL-CLOSURE: hybrid verify ledger keeps canceled required docs in requiredClosedByCanceled", () => {
  const tmp = tmpDir("pkt004-accept-ledger-");
  try {
    const sprintDir = path.join(tmp, "sprint");
    const dispatchDir = path.join(tmp, "dispatch");
    fs.mkdirSync(path.join(dispatchDir, "workstreams"), { recursive: true });
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.writeFileSync(
      path.join(dispatchDir, "workstreams", "verify-hybrid.json"),
      JSON.stringify(
        {
          schema: "tide-workstream/1",
          id: "verify-hybrid",
          name: "verify-hybrid",
          mode: "hybrid",
          repo: REPO_ROOT,
          status: "active",
          createdAt: 1,
          updatedAt: 2,
        },
        null,
        2,
      ),
    );

    const registry = JSON.parse(fs.readFileSync(path.join(OBJECTS_DIR, "registry", "index.json"), "utf8"));
    const hybridPlan = ["discovery-brief", "domain-model", "behavior-spec", "test-plan", "change-summary"].map((id, index) => ({
      id,
      title: id,
      stage: ["discover", "model", "specify", "implement", "land"][index],
      scope: "packet",
      required: true,
      format: "object",
    }));
    const pins = {
      discover: ["doc-discovery-brief", "1.0.0"],
      model: ["doc-ddd-domain-model", "1.0.0"],
      specify: ["doc-bdd-scenarios", "1.0.0"],
      implement: ["doc-tdd-test-plan", "1.0.0"],
      land: ["doc-change-summary", "1.0.0"],
    };
    const docResults = (status) =>
      hybridPlan.map((doc) => {
        const [templateId, templateVersion] = pins[doc.stage];
        const template = { id: templateId, version: templateVersion, digest: registryDigest(registry, templateId, templateVersion) };
        return { ...doc, template, status, ...(status === "present" ? { object: { template } } : {}) };
      });

    fs.writeFileSync(
      path.join(sprintDir, "sprint-verify-hybrid-1.json"),
      JSON.stringify(
        {
          schema: "facet-sprint/1",
          sprintId: "sprint-verify-hybrid-1",
          mode: "hybrid",
          workstreamId: "verify-hybrid",
          status: "integrated",
          repoRoot: REPO_ROOT,
          createdAt: 1,
          updatedAt: 2,
          packets: [{ id: "pkt-001", status: "landed", documentResults: docResults("present") }],
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(sprintDir, "sprint-verify-hybrid-2.json"),
      JSON.stringify(
        {
          schema: "facet-sprint/1",
          sprintId: "sprint-verify-hybrid-2",
          mode: "hybrid",
          workstreamId: "verify-hybrid",
          status: "canceled",
          repoRoot: REPO_ROOT,
          createdAt: 3,
          updatedAt: 4,
          packets: [{ id: "pkt-002", status: "canceled", documentResults: docResults("pending") }],
        },
        null,
        2,
      ),
    );

    const ledger = buildDocumentLedger({ sprintDir, dispatchDir, workstreamId: "verify-hybrid" });
    assert.equal(ledger.summary.present, 5);
    assert.equal(ledger.summary.invalid, 0);
    assert.equal(ledger.summary.missing, 0);
    assert.equal(ledger.summary.pending, 0);
    assert.equal(ledger.summary.notApplicable, 5);
    assert.equal(ledger.summary.requiredMissing, 0);
    assert.equal(ledger.summary.requiredClosedByCanceled, 5);
    assert.deepEqual(ledger.summary.notApplicableByPacketStatus, { canceled: 5 });

    const completedRun = ledger.runs.find((run) => run.runId === "sprint-verify-hybrid-1");
    assert.ok(completedRun.documents.every((doc) => doc.status === "present"));
    const canceledRun = ledger.runs.find((run) => run.runId === "sprint-verify-hybrid-2");
    assert.ok(canceledRun.documents.every((doc) => doc.status === "not_applicable" && doc.closedFromStatus === "pending"));
    assert.ok(canceledRun.documents.every((doc) => doc.remediation === null));

    const compact = summarizeDocumentLedgerForObjects(ledger);
    assert.equal(compact.summary.requiredClosedByCanceled, 5);
    assert.deepEqual(compact.summary.notApplicableByPacketStatus, { canceled: 5 });

    const all = buildDocumentLedger({ sprintDir, dispatchDir });
    assert.equal(all.summary.requiredClosedByCanceled, 5);
    assert.deepEqual(all.summary.notApplicableByPacketStatus, { canceled: 5 });
    assert.equal(all.summary.present, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SCN-A2-FULL-SUMMARY: summary conserves totals and buckets notApplicableByPacketStatus by packet status", () => {
  const tmp = tmpDir("pkt004-accept-summary-");
  try {
    const sprintDir = path.join(tmp, "sprint");
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.writeFileSync(
      path.join(sprintDir, "sprint-mixed.json"),
      JSON.stringify(
        {
          schema: "facet-sprint/1",
          sprintId: "sprint-mixed",
          mode: "bdd",
          status: "integrated",
          createdAt: 1,
          updatedAt: 2,
          packets: [
            {
              id: "pkt-m1",
              status: "integrated",
              documentResults: [
                { id: "d1", title: "D1", required: true, status: "present" },
                { id: "d2", title: "D2", required: true, status: "present" },
                { id: "d3", title: "D3", required: true, status: "not_applicable" },
              ],
            },
            {
              id: "pkt-m2",
              status: "verify_failed",
              documentResults: [
                { id: "d1", title: "D1", required: true, status: "invalid" },
                { id: "d2", title: "D2", required: false, status: "pending" },
                { id: "d3", title: "D3", required: true, status: "not_applicable" },
              ],
            },
            {
              id: "pkt-m3",
              status: "blocked",
              documentResults: [
                { id: "d1", title: "D1", required: true, status: "missing" },
                { id: "d2", title: "D2", required: true, status: "not_applicable" },
              ],
            },
            {
              id: "pkt-m4",
              status: "landed",
              documentResults: [{ id: "d1", title: "D1", required: true, status: "present" }],
            },
          ],
        },
        null,
        2,
      ),
    );

    const { summary } = buildDocumentLedger({ sprintDir, dispatchDir: path.join(tmp, "dispatch") });
    assert.equal(summary.total, 9);
    assert.equal(summary.present, 3);
    assert.equal(summary.invalid, 1);
    assert.equal(summary.pending, 1);
    assert.equal(summary.missing, 1);
    assert.equal(summary.notApplicable, 3);
    assert.equal(summary.unverified, 0);
    assert.equal(summary.unknown, 0);
    assert.equal(
      summary.present + summary.invalid + summary.pending + summary.missing + summary.notApplicable + summary.unverified + summary.unknown,
      summary.total,
      "status buckets must conserve total",
    );
    assert.deepEqual(summary.notApplicableByPacketStatus, { integrated: 1, verify_failed: 1, blocked: 1 });
    assert.equal(summary.required, 5);
    assert.equal(summary.requiredPresent, 3);
    assert.equal(summary.requiredMissing, 2);
    assert.equal(summary.requiredClosedByCanceled, 0, "only canceled packets close required docs by cancellation");
    assert.equal(typeof summary.remediationCounts, "object");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SCN-A3-OBJECT-LIBRARY & SCN-A3-CAPABILITY-V11: builtin library counts 30 instances, zero invalid/deprecated and only v11 architecture pin", () => {
  const lib = buildObjectLibrary({ dir: DEFAULT_OBJECTS_DIR, source: "builtin", env: {}, webDist: null });
  assert.equal(lib.ok, true);
  assert.equal(lib.counts.templates, 12);
  assert.equal(lib.counts.activeTemplates, 10);
  assert.equal(lib.counts.instances, 30);
  assert.equal(lib.counts.invalidInstances, 0);
  assert.equal(lib.instances.length, 30);
  assert.ok(lib.instances.every((instance) => instance.integrity?.ok === true), "all instances integrity ok");
  assert.ok(
    lib.instances.every((instance) => instance.templateState?.status === "active"),
    "all instances pinned to active templates",
  );
  assert.equal(lib.templates.filter((template) => template.latest).length, 10);
  assert.equal(lib.instances.filter((instance) => instance.templateState?.status === "deprecated").length, 0);

  const assembly = lib.instances.filter((instance) => instance.id === "facet-capability-assembly");
  assert.equal(assembly.length, 1, "single facet-capability-assembly instance");
  assert.equal(assembly[0].template.id, "doc-architecture-spec");
  assert.equal(assembly[0].template.version, "1.1.0");
  assert.match(assembly[0].title, /v1\.1/);

  const legacyPins = lib.instances.filter(
    (instance) =>
      (instance.template?.id === "doc-architecture-spec" || instance.template?.id === "doc-capability-solution") &&
      instance.template?.version === "1.0.0",
  );
  assert.deepEqual(
    legacyPins.map((instance) => instance.id),
    [],
    "no instance may stay pinned to architecture-spec@1.0.0 or capability-solution@1.0.0",
  );
});

test("SCN-A3-UI-WORDING: /sprint and #/objects expose canceled-closure wording", () => {
  const sprintHtml = fs.readFileSync(path.join(REPO_ROOT, "facet", "web", "public", "sprint.html"), "utf8");
  assert.ok(sprintHtml.includes("取消包关闭"), "sprint.html should render 取消包关闭");
  assert.ok(sprintHtml.includes("requiredClosedByCanceled"), "sprint.html should bind requiredClosedByCanceled");

  const objectView = fs.readFileSync(path.join(REPO_ROOT, "facet", "web", "src", "ObjectDocsView.tsx"), "utf8");
  assert.ok(objectView.includes("取消包关闭必选"), "ObjectDocsView should render 取消包关闭必选");
  assert.ok(objectView.includes("requiredClosedByCanceled"), "ObjectDocsView should bind requiredClosedByCanceled");
});