import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEV_MODE_SCHEMA,
  listDevModes,
  loadDevModeSnapshot,
  summarizeDevMode,
} from "../lib/development-modes.js";
import { buildPacketPrompt } from "../lib/facet-sprint.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tempModesFromHybrid() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-inherit-"));
  const modesDir = path.join(tmp, "modes");
  fs.cpSync(path.join(REPO_ROOT, "modes", "hybrid"), path.join(modesDir, "hybrid"), { recursive: true });
  return { tmp, modesDir };
}

function writeMode(modesDir, id, manifest) {
  const dir = path.join(modesDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "mode.json"), JSON.stringify({ schema: DEV_MODE_SCHEMA, id, ...manifest }, null, 2));
}

async function runModeCli(argv) {
  const out = [];
  const errs = [];
  const code = await modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return {
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  };
}

test("development mode extends inherits materials, method, documents and merges overrides with lineage", () => {
  const { tmp, modesDir } = tempModesFromHybrid();
  try {
    writeMode(modesDir, "acme-ability", {
      extends: "hybrid",
      name: "Acme Ability",
      version: "0.2.0",
      description: "Acme 能力建设模式",
      planning: { capacity: 6 },
      prompt: { constraints: ["只改能力层，不碰路由层"] },
      materials: [{ id: "acme-practices", title: "Acme 实践", text: "优先复用 Facet ability，禁止绕过权限。" }],
      documents: [{ id: "domain-model", title: "Acme 领域模型" }],
      method: {
        stages: [{ id: "specify", practices: ["先和业务负责人对齐术语"] }],
        gates: [{ id: "method-review", required: false }],
        roles: [{ id: "worker", responsibility: "按 Acme 能力规范交付" }],
      },
    });
    const base = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT, dir: modesDir });
    const snap = loadDevModeSnapshot("acme-ability", { repoRoot: REPO_ROOT, dir: modesDir });
    assert.equal(snap.extends, "hybrid");
    assert.deepEqual(snap.lineage, ["hybrid", "acme-ability"]);
    assert.notEqual(snap.digest, base.digest, "lineage and overrides must change the snapshot digest");
    assert.equal(snap.planning.capacity, 6);
    assert.equal(snap.planning.limit, base.planning.limit, "unspecified planning fields inherit from base");
    assert.equal(snap.planning.groupBy, base.planning.groupBy);
    assert.equal(snap.execution.timeoutMs, base.execution.timeoutMs);
    assert.deepEqual(snap.prompt.constraints, ["只改能力层，不碰路由层"]);
    assert.equal(snap.materials.length, base.materials.length + 1, "child materials append after inherited materials");
    assert.equal(snap.materials[snap.materials.length - 1].id, "acme-practices");
    assert.deepEqual(snap.materials.slice(0, base.materials.length).map((m) => m.id), base.materials.map((m) => m.id));
    assert.equal(snap.documents.length, base.documents.length);
    const model = snap.documents.find((d) => d.id === "domain-model");
    const baseModel = base.documents.find((d) => d.id === "domain-model");
    assert.equal(model.title, "Acme 领域模型");
    assert.equal(model.stage, baseModel.stage);
    assert.equal(model.path, baseModel.path);
    assert.deepEqual(model.template, baseModel.template);
    assert.equal(snap.method.stages.length, base.method.stages.length);
    const specify = snap.method.stages.find((s) => s.id === "specify");
    assert.equal(specify.title, "行为规格", "partial stage override keeps inherited fields");
    assert.equal(specify.method, "BDD 行为规格");
    assert.deepEqual(specify.practices, ["先和业务负责人对齐术语"]);
    const review = snap.method.gates.find((g) => g.id === "method-review");
    assert.equal(review.required, false);
    assert.equal(review.type, "judge");
    assert.equal(review.stage, "specify");
    assert.equal(snap.method.gates.find((g) => g.id === "discover-docs").required, true);
    assert.equal(snap.method.roles.find((r) => r.id === "worker").responsibility, "按 Acme 能力规范交付");
    assert.equal(snap.method.roles.find((r) => r.id === "worker").title, base.method.roles.find((r) => r.id === "worker").title);

    // Multi-level inheritance keeps the full lineage and intermediate overrides.
    writeMode(modesDir, "acme-team", {
      extends: "acme-ability",
      name: "Acme Team",
      method: { id: "acme-team", name: "Acme Team 方法" },
    });
    const team = loadDevModeSnapshot("acme-team", { repoRoot: REPO_ROOT, dir: modesDir });
    assert.deepEqual(team.lineage, ["hybrid", "acme-ability", "acme-team"]);
    assert.equal(team.method.name, "Acme Team 方法");
    assert.equal(team.method.id, "acme-team");
    assert.equal(team.method.gates.find((g) => g.id === "method-review").required, false, "intermediate gate override is preserved");
    assert.deepEqual(team.prompt.constraints, ["只改能力层，不碰路由层"]);
    assert.equal(team.materials[team.materials.length - 1].id, "acme-practices");
    assert.deepEqual(team.materials.slice(0, -1).map((m) => m.id), base.materials.map((m) => m.id));

    const summary = summarizeDevMode(snap);
    assert.equal(summary.extends, "hybrid");
    assert.deepEqual(summary.lineage, ["hybrid", "acme-ability"]);
    const prompt = buildPacketPrompt(
      { id: "pkt-001", title: "实现 Acme 能力", evidence: [], acceptance: [], documents: [] },
      { modeSnapshot: snap },
    );
    assert.match(prompt, /开发模式：Acme Ability（acme-ability v0\.2\.0） · 继承自 hybrid/);
    assert.match(prompt, /优先复用 Facet ability/);
    assert.match(prompt, /先和业务负责人对齐术语/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("development mode inheritance rejects cycles, self-extends, missing bases, and bad child materials", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-inherit-invalid-"));
  const modesDir = path.join(tmp, "modes");
  try {
    fs.cpSync(path.join(REPO_ROOT, "modes", "hybrid"), path.join(modesDir, "hybrid"), { recursive: true });
    writeMode(modesDir, "alpha", { extends: "beta", name: "Alpha" });
    writeMode(modesDir, "beta", { extends: "alpha", name: "Beta" });
    writeMode(modesDir, "selfish", { extends: "selfish", name: "Selfish" });
    writeMode(modesDir, "orphan", { extends: "no-such-base", name: "Orphan" });
    writeMode(modesDir, "bad-child", {
      extends: "hybrid",
      name: "Bad Child",
      materials: [{ id: "escape", title: "Escape", file: "../outside.md" }],
      documents: [{ id: "domain-model", template: { id: "doc-ddd-domain-model", version: "1.0.0", digest: "sha256:nope" } }],
    });

    assert.throws(() => loadDevModeSnapshot("alpha", { repoRoot: REPO_ROOT, dir: modesDir }), (err) => err?.code === "DEV_MODE_INVALID" && /cycle|depth/.test(err.message));
    assert.throws(() => loadDevModeSnapshot("selfish", { repoRoot: REPO_ROOT, dir: modesDir }), (err) => err?.code === "DEV_MODE_INVALID" && /cannot extend itself/.test(err.message));
    assert.throws(() => loadDevModeSnapshot("orphan", { repoRoot: REPO_ROOT, dir: modesDir }), (err) => err?.code === "DEV_MODE_INVALID" && /extends unknown mode/.test(err.message));
    assert.throws(() => loadDevModeSnapshot("bad-child", { repoRoot: REPO_ROOT, dir: modesDir }), (err) => err?.code === "DEV_MODE_INVALID" && /escapes the mode directory/.test(err.message) && /digest must be sha256/.test(err.message));
    assert.throws(() => loadDevModeSnapshot("Missing", { repoRoot: REPO_ROOT, dir: modesDir }), (err) => err?.code === "DEV_MODE_INVALID" && /invalid development mode id/.test(err.message));

    const listed = listDevModes({ repoRoot: REPO_ROOT, dir: modesDir });
    const valid = listed.modes.find((m) => m.id === "hybrid");
    assert.equal(valid.ok, true);
    for (const id of ["alpha", "beta", "selfish", "orphan", "bad-child"]) {
      assert.equal(listed.modes.find((m) => m.id === id)?.ok, false, id);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("facet mode init scaffolds an inheriting mode, validates it, and refuses silent overwrite", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-init-"));
  const modesDir = path.join(tmp, "modes");
  try {
    fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), path.join(modesDir, "fast-sprint"), { recursive: true });
    const r = await runModeCli([
      "init", "acme-sprint", "--from", "fast-sprint", "--name", "Acme Sprint",
      "--description", "Acme 团队敏捷流", "--dir", modesDir, "--repo", REPO_ROOT,
    ]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.id, "acme-sprint");
    assert.equal(r.out.extends, "fast-sprint");
    assert.equal(fs.existsSync(r.out.manifestPath), true);
    const raw = JSON.parse(fs.readFileSync(r.out.manifestPath, "utf8"));
    assert.equal(raw.extends, "fast-sprint");
    assert.equal(raw.name, "Acme Sprint");
    assert.equal(raw.version, "0.1.0");
    assert.equal(r.out.summary.extends, "fast-sprint");
    assert.deepEqual(r.out.summary.lineage, ["fast-sprint", "acme-sprint"]);
    assert.equal(r.out.summary.materials.length, 2, "inherits fast-sprint materials");
    assert.equal(r.out.summary.documents.length, 2, "inherits fast-sprint documents");
    assert.equal(r.out.summary.method.id, "scrum");

    const listed = await runModeCli(["list", "--dir", modesDir, "--repo", REPO_ROOT]);
    assert.equal(listed.code, 0, JSON.stringify(listed));
    const entry = listed.out.modes.find((m) => m.id === "acme-sprint");
    assert.equal(entry.ok, true);
    assert.equal(entry.extends, "fast-sprint");
    assert.deepEqual(entry.lineage, ["fast-sprint", "acme-sprint"]);

    const duplicate = await runModeCli(["init", "acme-sprint", "--dir", modesDir, "--repo", REPO_ROOT]);
    assert.equal(duplicate.code, 1);
    assert.equal(duplicate.err.error.code, "DEV_MODE_EXISTS");

    const forced = await runModeCli(["init", "acme-sprint", "--from", "fast-sprint", "--name", "Acme Sprint v2", "--dir", modesDir, "--repo", REPO_ROOT, "--force"]);
    assert.equal(forced.code, 0, JSON.stringify(forced));
    assert.equal(JSON.parse(fs.readFileSync(forced.out.manifestPath, "utf8")).name, "Acme Sprint v2");

    const badId = await runModeCli(["init", "Bad_ID", "--dir", modesDir, "--repo", REPO_ROOT]);
    assert.equal(badId.code, 2);
    assert.equal(badId.err.error.code, "USAGE");

    const missingBase = await runModeCli(["init", "acme-orphan", "--from", "no-such-mode", "--dir", modesDir, "--repo", REPO_ROOT]);
    assert.equal(missingBase.code, 1);
    assert.equal(missingBase.err.error.code, "DEV_MODE_NOT_FOUND");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});