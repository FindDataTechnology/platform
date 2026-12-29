import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { publishTemplate, replaceTemplate, resolveTemplate } from "../lib/object-templates/store.js";
import { scaffoldObjectDocuments } from "../lib/development-doc-objects.js";
import { migratePacketDocuments, upgradeModeDocuments } from "../lib/development-document-upgrade.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";
import { registerSprintRoutes } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyObjects(rootDir) {
  fs.cpSync(path.join(REPO_ROOT, "objects"), path.join(rootDir, "objects"), { recursive: true });
  return path.join(rootDir, "objects");
}

function publishReplacement(objectsRoot, tmp, templateId, newVersion) {
  const source = path.join(tmp, "template-src", `${templateId}-${newVersion}`);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "templates", templateId, "1.0.0"), source, { recursive: true });
  const manifestFile = path.join(source, "template.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.version = newVersion;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
  const published = publishTemplate(objectsRoot, source);
  assert.equal(published.ok, true, JSON.stringify(published));
  const replaced = replaceTemplate(objectsRoot, `${templateId}@1.0.0`, `${templateId}@${newVersion}`);
  return { oldPin: replaced.from, newPin: replaced.to, replacedBy: replaced.replacedBy };
}

async function callMode(argv, deps = {}) {
  const out = [];
  const errs = [];
  const code = await modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line), ...deps });
  return { code, out: out.map((line) => JSON.parse(line)), errs: errs.map((line) => JSON.parse(line)) };
}

async function callSprint(argv) {
  const out = [];
  const errs = [];
  const code = await sprintMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return { code, out: out.map((line) => JSON.parse(line)), errs: errs.map((line) => JSON.parse(line)) };
}

test("mode upgrade-documents rewrites deprecated template pins via replacedBy with dry-run and rollback safety", async () => {
  const tmp = tmpDir("facet-mode-doc-upgrade-");
  try {
    const repo = path.join(tmp, "repo");
    const modesDir = path.join(repo, "modes");
    fs.mkdirSync(modesDir, { recursive: true });
    copyObjects(repo);
    fs.cpSync(path.join(REPO_ROOT, "modes", "tdd"), path.join(modesDir, "upgrade-demo"), { recursive: true });
    const manifestFile = path.join(modesDir, "upgrade-demo", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.id = "upgrade-demo";
    manifest.name = "模板升级演示";
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    const originalManifestText = fs.readFileSync(manifestFile, "utf8");

    const { oldPin, newPin } = publishReplacement(path.join(repo, "objects"), tmp, "doc-tdd-test-plan", "1.1.0");
    assert.equal(oldPin.version, "1.0.0");
    assert.equal(newPin.version, "1.1.0");

    // Dry-run via CLI: plans one change, does not modify mode.json.
    const dry = await callMode(["upgrade-documents", "--repo", repo, "--dir", modesDir, "--id", "upgrade-demo"]);
    assert.equal(dry.code, 0, JSON.stringify(dry));
    assert.equal(dry.out[0].dryRun, true);
    assert.equal(dry.out[0].plannedChanges, 1);
    assert.equal(dry.out[0].modes[0].changes[0].from.version, "1.0.0");
    assert.equal(dry.out[0].modes[0].changes[0].to.version, "1.1.0");
    assert.equal(fs.readFileSync(manifestFile, "utf8"), originalManifestText);

    // Explicit --to deprecated target fails closed.
    const deprecatedTarget = await callMode(["upgrade-documents", "--repo", repo, "--dir", modesDir, "--id", "upgrade-demo", "--to", "doc-tdd-test-plan@1.0.0"]);
    assert.notEqual(deprecatedTarget.code, 0);
    assert.match(JSON.stringify(deprecatedTarget.errs), /TARGET_TEMPLATE_DEPRECATED/);

    // Apply: rewrites the pin, preserves other docs, and leaves a valid snapshot.
    const applied = await callMode(["upgrade-documents", "--repo", repo, "--dir", modesDir, "--id", "upgrade-demo", "--write"]);
    assert.equal(applied.code, 0, JSON.stringify(applied));
    assert.equal(applied.out[0].upgradedChanges, 1);
    const written = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    const testPlan = written.documents.find((d) => d.id === "test-plan");
    assert.equal(testPlan.template.id, "doc-tdd-test-plan");
    assert.equal(testPlan.template.version, "1.1.0");
    assert.equal(testPlan.template.digest, newPin.digest);
    const changeSummary = written.documents.find((d) => d.id === "change-summary");
    assert.equal(changeSummary.template.version, "1.0.0");
    const resolved = resolveTemplate(path.join(repo, "objects"), "doc-tdd-test-plan@1.1.0");
    assert.equal(resolved.digest, newPin.digest);

    // Idempotent dry-run: nothing left to upgrade.
    const again = await callMode(["upgrade-documents", "--repo", repo, "--dir", modesDir, "--id", "upgrade-demo"]);
    assert.equal(again.code, 0, JSON.stringify(again));
    assert.equal(again.out[0].plannedChanges, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("sprint document-migrate upgrades packet instance pin, overrides, results and audit with dry-run, API and CLI", async () => {
  const tmp = tmpDir("facet-packet-doc-migrate-");
  try {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo, { recursive: true });
    const objectsRoot = copyObjects(repo);
    const { oldPin, newPin } = publishReplacement(objectsRoot, tmp, "doc-tdd-test-plan", "1.1.0");

    const worktree = path.join(tmp, "worktree");
    fs.mkdirSync(worktree, { recursive: true });
    fs.cpSync(path.join(repo, "objects"), path.join(worktree, "objects"), { recursive: true });
    const docPath = "docs/tide/sprints/sprint-mig-1/pkt-001-test-plan";
    const baseDoc = {
      id: "test-plan",
      title: "测试计划",
      stage: "implement",
      scope: "packet",
      required: true,
      format: "object",
      path: docPath,
      template: { id: oldPin.id, version: oldPin.version, digest: oldPin.digest },
    };
    const packet = {
      id: "pkt-001",
      title: "迁移演示包",
      status: "running",
      worktree,
      documents: [{ ...baseDoc }],
      stageOverrides: {
        implement: {
          by: "planner",
          at: "2026-12-29T00:00:00.000Z",
          replaceDocuments: [{ ...baseDoc }],
        },
      },
      documentResults: [],
    };
    const scaffold = scaffoldObjectDocuments({ worktree, packet });
    assert.deepEqual(scaffold.errors, []);
    assert.equal(scaffold.initialized.length, 1);
    const instanceFile = path.join(worktree, docPath, "instance.json");
    const initialInstance = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    assert.equal(initialInstance.template.version, "1.0.0");
    initialInstance.status = "review";
    initialInstance.blocks = {
      summary: "TDD 测试计划摘要，锁定行为与验证命令。",
      cases: [{ id: "TEST-MIG-1", behavior: "模板升级保留文档内容", expected: "迁移后 schema 校验通过", command: "node --test" }],
    };
    fs.writeFileSync(instanceFile, JSON.stringify(initialInstance, null, 2) + "\n");

    const sprintDir = path.join(tmp, "sprints");
    fs.mkdirSync(sprintDir, { recursive: true });
    const record = {
      schema: "facet-sprint/1",
      sprintId: "sprint-mig-1",
      mode: "tdd",
      status: "running",
      repoRoot: repo,
      packets: [packet],
    };
    const recordFile = path.join(sprintDir, "sprint-mig-1.json");
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");

    // Dry-run does not mutate the object instance or sprint record.
    const dry = migratePacketDocuments({
      sprint: record,
      packet,
      documents: [baseDoc],
      worktree,
    });
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.equal(dry.dryRun, true);
    assert.equal(dry.planned, 1);
    assert.equal(dry.migrated, 0);
    assert.equal(JSON.parse(fs.readFileSync(instanceFile, "utf8")).template.version, "1.0.0");
    assert.equal(packet.documents[0].template.version, "1.0.0");
    assert.equal(packet.documentMigrations, undefined);

    // HTTP API dry-run is wired to the same migration core.
    const prevSprintDir = process.env.FACET_SPRINT_DIR;
    process.env.FACET_SPRINT_DIR = sprintDir;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { email: "tester@example.com" }; next(); });
    registerSprintRoutes(app, { resolveUser: () => ({ email: "tester@example.com" }), writeEnabled: true });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(`${base}/api/tide/sprint/document-migrate`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ sprintId: "sprint-mig-1", packetId: "pkt-001", write: false }),
      });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.ok, true);
      assert.equal(body.dryRun, true);
      assert.equal(body.planned, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (prevSprintDir === undefined) delete process.env.FACET_SPRINT_DIR; else process.env.FACET_SPRINT_DIR = prevSprintDir;
    }

    // CLI apply: rewrites instance pin, packet doc/override pin, refreshes results and appends audit.
    const applied = await callSprint([
      "document-migrate", "--id", "sprint-mig-1", "--packet", "pkt-001",
      "--write", "--by", "tester", "--note", "升级到 1.1.0", "--dir", sprintDir,
    ]);
    assert.equal(applied.code, 0, JSON.stringify(applied));
    assert.equal(applied.out[0].ok, true);
    assert.equal(applied.out[0].migrated, 1);
    assert.equal(JSON.parse(fs.readFileSync(instanceFile, "utf8")).template.version, "1.1.0");
    const persisted = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    const persistedPacket = persisted.packets[0];
    assert.equal(persistedPacket.documents[0].template.version, "1.1.0");
    assert.equal(persistedPacket.documents[0].template.digest, newPin.digest);
    assert.equal(persistedPacket.stageOverrides.implement.replaceDocuments[0].template.version, "1.1.0");
    assert.equal(persistedPacket.documentResults.find((d) => d.id === "test-plan").template.version, "1.1.0");
    assert.equal(persistedPacket.documentMigrations.length, 1);
    assert.equal(persistedPacket.documentMigrations[0].by, "tester");
    assert.equal(persistedPacket.documentMigrations[0].from.version, "1.0.0");
    assert.equal(persistedPacket.documentMigrations[0].to.version, "1.1.0");
    assert.equal(persistedPacket.documentMigrations[0].note, "升级到 1.1.0");

    // Landing-frozen packets reject migration before touching anything.
    const frozen = { ...persistedPacket, status: "landed" };
    assert.throws(
      () => migratePacketDocuments({ sprint: persisted, packet: frozen, documents: [{ ...baseDoc, template: newPin }], worktree, write: true }),
      (err) => err.code === "PACKET_FROZEN",
    );
    const frozenInstance = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    assert.equal(frozenInstance.template.version, "1.1.0");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});