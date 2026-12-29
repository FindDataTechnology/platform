import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocumentLedger } from "../lib/development-document-ledger.js";
import express from "express";
import { workstreamMain } from "../facet/cli/workstream-commands.mjs";
import { registerSprintRoutes } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP_PREFIX = "facet-doc-ledger-";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("document ledger aggregates runtime results by mode, workstream, run and template", async () => {
  const tmp = tmpDir(TMP_PREFIX);
  try {
    const dispatchDir = path.join(tmp, "dispatch");
    const sprintDir = path.join(tmp, "sprint");
    fs.mkdirSync(path.join(dispatchDir, "workstreams"), { recursive: true });
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.writeFileSync(path.join(dispatchDir, "workstreams", "ws-ledger.json"), JSON.stringify({
      schema: "tide-workstream/1",
      id: "ws-ledger",
      name: "台账工作流",
      mode: "tdd",
      repo: path.join(tmp, "no-registry-repo"),
      status: "active",
      createdAt: 1,
      updatedAt: 2,
    }, null, 2));
    const pinA = "sha256:" + "a".repeat(64);
    const pinB = "sha256:" + "b".repeat(64);
    fs.writeFileSync(path.join(sprintDir, "sprint-ledger-1.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-ledger-1",
      mode: "hybrid",
      workstreamId: "ws-ledger",
      runKind: "feature",
      status: "running",
      repoRoot: REPO_ROOT,
      createdAt: 100,
      updatedAt: 200,
      packets: [{
        id: "pkt-001",
        title: "台账包",
        status: "running",
        documentAutofill: {
          filled: [{ id: "change-summary", at: "2026-12-29T00:00:00.000Z" }],
          verification: { status: "failed", command: "node --test" },
        },
        documentResults: [
          {
            id: "discovery-brief",
            title: "探索简报",
            stage: "discover",
            scope: "packet",
            required: true,
            format: "object",
            path: "docs/tide/sprints/sprint-ledger-1/pkt-001-discovery-brief.md",
            template: { id: "doc-discovery-brief", version: "1.0.0", digest: pinA },
            status: "present",
            object: { id: "obj-1", title: "探索简报", status: "draft", template: { id: "doc-discovery-brief", version: "1.0.0", digest: pinB } },
          },
          {
            id: "change-summary",
            title: "变更摘要",
            stage: "land",
            scope: "packet",
            required: true,
            format: "object",
            path: "docs/tide/sprints/sprint-ledger-1/pkt-001-change-summary.md",
            template: { id: "doc-change-summary", version: "1.0.0", digest: pinA },
            status: "present",
            object: { id: "obj-2", title: "变更摘要", status: "draft", template: { id: "doc-change-summary", version: "1.0.0", digest: pinA } },
          },
          {
            id: "test-plan",
            title: "测试计划",
            stage: "implement",
            scope: "packet",
            required: false,
            format: "object",
            template: { id: "doc-tdd-test-plan", version: "1.0.0", digest: pinA },
            status: "missing",
          },
        ],
      }],
    }, null, 2));

    const ledger = buildDocumentLedger({ sprintDir, dispatchDir });
    assert.equal(ledger.schema, "tide-mode-document-ledger/1");
    assert.equal(ledger.count.workstreams, 1);
    assert.equal(ledger.count.runs, 1);
    assert.equal(ledger.count.packets, 1);
    assert.equal(ledger.count.documents, 3);
    assert.equal(ledger.summary.present, 2);
    assert.equal(ledger.summary.missing, 1);
    assert.equal(ledger.summary.requiredMissing, 0);
    assert.equal(ledger.summary.autoDrafted, 1);
    assert.equal(ledger.summary.autoDraftVerifyFailed, 1);
    assert.equal(ledger.summary.templateDrift, 1);
    assert.equal(ledger.summary.templateDeprecated, 0);
    assert.equal(ledger.summary.actionable, 2);
    assert.equal(ledger.byMode.hybrid.runs, 1);
    assert.equal(ledger.byMode.hybrid.summary.total, 3);
    assert.equal(ledger.byWorkstream["ws-ledger"].workstreamName, "台账工作流");
    assert.equal(ledger.byWorkstream["ws-ledger"].runIds[0], "sprint-ledger-1");
    assert.equal(ledger.byTemplate["doc-discovery-brief@1.0.0"].summary.templateDrift, 1);
    assert.equal(ledger.byTemplate["doc-change-summary@1.0.0"].summary.autoDraftVerifyFailed, 1);
    const drifted = ledger.runs[0].documents.find((d) => d.documentId === "discovery-brief");
    assert.equal(drifted.templateDrift.kind, "instance_pin_mismatch");
    assert.equal(drifted.remediation.action, "migrate_instance");
    const missingDoc = ledger.runs[0].documents.find((d) => d.documentId === "test-plan");
    assert.equal(missingDoc.remediation.action, "produce_document");
    const drafted = ledger.runs[0].documents.find((d) => d.documentId === "change-summary");
    assert.equal(drafted.autoDrafted, true);
    assert.equal(drafted.verification.status, "failed");
    assert.equal(drafted.verification.command, "node --test");

    const filtered = buildDocumentLedger({ sprintDir, dispatchDir, workstreamId: "ws-ledger", mode: "hybrid", template: "doc-change-summary" });
    assert.equal(filtered.count.documents, 1);
    assert.equal(filtered.runs[0].documents[0].documentId, "change-summary");
    assert.equal(buildDocumentLedger({ sprintDir, dispatchDir, mode: "tdd" }).count.runs, 0);
    assert.equal(buildDocumentLedger({ sprintDir, dispatchDir, workstreamId: "other" }).count.runs, 0);

    const out = [];
    const errs = [];
    const code = await workstreamMain(["documents", "--id", "ws-ledger", "--sprint-dir", sprintDir], {
      env: { ...process.env, FACET_DISPATCH_DIR: dispatchDir, FACET_SPRINT_DIR: sprintDir },
      log: (line) => out.push(line),
      logError: (line) => errs.push(line),
    });
    assert.equal(code, 0, JSON.stringify(errs));
    const payload = JSON.parse(out[0]);
    assert.equal(payload.ok, true);
    assert.equal(payload.count.runs, 1);
    assert.equal(payload.summary.total, 3);

    const prevSprintDir = process.env.FACET_SPRINT_DIR;
    const prevDispatchDir = process.env.FACET_DISPATCH_DIR;
    process.env.FACET_SPRINT_DIR = sprintDir;
    process.env.FACET_DISPATCH_DIR = dispatchDir;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { email: "tester@example.com" }; next(); });
    registerSprintRoutes(app, { resolveUser: () => ({ email: "tester@example.com" }), writeEnabled: false });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(`${base}/api/tide/document-ledger?workstream=ws-ledger&template=doc-change-summary`);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.ok, true);
      assert.equal(body.schema, "tide-mode-document-ledger/1");
      assert.equal(body.count.documents, 1);
      const wsRes = await fetch(`${base}/api/tide/workstreams`);
      const wsBody = await wsRes.json();
      assert.equal(wsRes.status, 200, JSON.stringify(wsBody));
      assert.equal(wsBody.documentLedger.count.runs, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (prevSprintDir === undefined) delete process.env.FACET_SPRINT_DIR; else process.env.FACET_SPRINT_DIR = prevSprintDir;
      if (prevDispatchDir === undefined) delete process.env.FACET_DISPATCH_DIR; else process.env.FACET_DISPATCH_DIR = prevDispatchDir;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("document ledger exposes deprecated template replacements and upgrade remediation", () => {
  const tmp = tmpDir(TMP_PREFIX);
  try {
    const repo = path.join(tmp, "repo");
    const sprintDir = path.join(tmp, "sprint");
    const dispatchDir = path.join(tmp, "dispatch");
    fs.mkdirSync(path.join(repo, "objects", "registry"), { recursive: true });
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    const pin = "sha256:" + "c".repeat(64);
    fs.writeFileSync(path.join(repo, "objects", "registry", "index.json"), JSON.stringify({
      schema: "object-template-registry/1",
      templates: {
        "doc-old": {
          "1.0.0": { digest: pin, status: "deprecated", replacedBy: { id: "doc-old", version: "1.1.0", digest: "sha256:" + "d".repeat(64) } },
          "1.1.0": { digest: "sha256:" + "d".repeat(64), status: "active" },
        },
      },
    }, null, 2));
    fs.writeFileSync(path.join(sprintDir, "sprint-deprecated.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-deprecated",
      mode: "tdd",
      status: "completed",
      repoRoot: repo,
      createdAt: 1,
      updatedAt: 2,
      packets: [{
        id: "pkt-1",
        status: "landed",
        documentResults: [{
          id: "test-plan",
          title: "测试计划",
          stage: "implement",
          scope: "packet",
          required: true,
          format: "object",
          template: { id: "doc-old", version: "1.0.0", digest: pin },
          status: "present",
          object: { template: { id: "doc-old", version: "1.0.0", digest: pin } },
        }],
      }],
    }, null, 2));
    const ledger = buildDocumentLedger({ sprintDir, dispatchDir });
    assert.equal(ledger.summary.templateDeprecated, 1);
    assert.equal(ledger.summary.actionable, 1);
    const doc = ledger.runs[0].documents[0];
    assert.equal(doc.templateDrift, null);
    assert.equal(doc.templateDeprecation.kind, "template_deprecated");
    assert.deepEqual(doc.templateDeprecation.replacedBy, { id: "doc-old", version: "1.1.0" });
    assert.equal(doc.remediation.action, "upgrade_template");
    assert.deepEqual(doc.remediation.target, { id: "doc-old", version: "1.1.0" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
