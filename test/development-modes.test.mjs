import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DEV_MODE_SCHEMA,
  listDevModes,
  loadDevModeSnapshot,
  summarizeDevMode,
  validateDevModeManifest,
} from "../lib/development-modes.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepoWithMode() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-repo-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: alpha runs
        then: it passes
  - id: us-alpha-two
    title: Alpha two story
    status: ready
    acceptance: []
`);
  fs.writeFileSync(path.join(dir, "product-blueprints", "beta.yaml"), `schema: product-blueprint/v1
version: 1
title: Beta
user_stories:
  - id: us-beta-one
    title: Beta one story
    status: ready
    acceptance: []
`);
  fs.mkdirSync(path.join(dir, "openspec", "changes", "change-x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "changes", "change-x", "tasks.md"), "- [ ] finish change x\n");
  fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), path.join(dir, "modes", "fast-sprint"), { recursive: true });
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

function runSprintCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  return sprintMain(argv, {
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

function runModeCli(argv) {
  const out = [];
  const errs = [];
  return modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

test("fast-sprint development mode validates, snapshots materials, and is listed by mode CLI", async () => {
  const listed = listDevModes({ repoRoot: REPO_ROOT });
  const entry = listed.modes.find((m) => m.id === "fast-sprint");
  assert.ok(entry, JSON.stringify(listed));
  assert.equal(entry.ok, true);
  assert.equal(entry.name, "快捷开发模式");
  assert.deepEqual(entry.planning.sources, ["blueprints", "changes"]);
  assert.equal(entry.planning.groupBy, "blueprint");
  assert.equal(entry.planning.capacity, 18);
  assert.equal(entry.planning.limit, 200);
  assert.equal(entry.materials.length, 2);
  assert.deepEqual(entry.materials.map((m) => m.id), ["delivery-contract", "story-sprint-guide"]);

  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  assert.equal(snapshot.schema, "tide-development-mode-snapshot/1");
  assert.match(snapshot.materials[0].content, /敏捷交付契约/);
  assert.match(snapshot.materials[1].content, /Story → Sprint 执行指南/);
  assert.match(snapshot.prompt.resultMarker, /SPRINT_RESULT/);
  const summary = summarizeDevMode(snapshot);
  assert.equal("content" in summary.materials[0], false, "public summary must not duplicate material bodies");

  const show = await runModeCli(["show", "--id", "fast-sprint", "--repo", REPO_ROOT]);
  assert.equal(show.code, 0, JSON.stringify(show));
  assert.equal(show.out.ok, true);
  assert.equal(show.out.summary.id, "fast-sprint");
  assert.match(show.out.mode.materials[0].content, /敏捷交付契约/);

  const validate = await runModeCli(["validate", "--repo", REPO_ROOT]);
  assert.equal(validate.code, 0, JSON.stringify(validate));
  assert.equal(validate.out.ok, true);
  assert.equal(validate.out.results[0].ok, true);
});

test("development mode validation rejects bad schema, missing material, and path traversal", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-invalid-"));
  try {
    const modeDir = path.join(tmp, "modes", "bad-mode");
    fs.mkdirSync(modeDir, { recursive: true });
    const manifest = {
      schema: DEV_MODE_SCHEMA,
      id: "bad-mode",
      name: "Bad",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
      materials: [{ id: "missing", title: "Missing", file: "materials/nope.md" }, { id: "escape", title: "Escape", file: "../outside.md" }],
    };
    const invalid = validateDevModeManifest(manifest, { expectedId: "bad-mode", modeDir, repoRoot: tmp });
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some((e) => /does not exist/.test(e)));
    assert.ok(invalid.errors.some((e) => /escapes the mode directory/.test(e)));

    fs.writeFileSync(path.join(modeDir, "mode.json"), JSON.stringify({ ...manifest, schema: "wrong/1", id: "other" }));
    assert.throws(() => loadDevModeSnapshot("bad-mode", { repoRoot: tmp }), (err) => err?.code === "DEV_MODE_INVALID" && /schema must be/.test(err.message));
    const listed = listDevModes({ repoRoot: tmp });
    assert.equal(listed.modes.length, 1);
    assert.equal(listed.modes[0].ok, false);
    assert.equal(listed.modes[0].error.code, "DEV_MODE_INVALID");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fast-sprint mode organizes stories into a sprint, injects materials, and keeps mode execution defaults", async () => {
  const repo = makeRepoWithMode();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-store-"));
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "4", "--id", "mode-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.modePlugin.name, "快捷开发模式");
    assert.equal(r.out.modePlugin.materials.length, 2);
    assert.equal(r.out.stats.total, 4);
    assert.equal(r.out.scan.changeGaps, 1, "fast-sprint sources include active changes without --include-changes");
    assert.equal(r.out.scan.storyGaps, 3);
    assert.deepEqual(r.out.storyGroups.map((g) => g.key).sort(), ["alpha", "beta", "change-x"]);
    assert.ok(r.out.packets.every((p) => p.group));

    r = await runSprintCli(["show", "--id", "mode-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.modePlugin.materials[0].id, "delivery-contract");
    assert.equal(r.out.packets.length, 4);
    assert.equal(r.out.packets[0].materials.length, 2);
    assert.equal(r.out.packets[0].materials[0].title, "敏捷交付契约");

    r = await runSprintCli(["run", "--id", "mode-sprint", "--dir", store, "--dry-run"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "fast-sprint");
    assert.equal(r.out.autoIntegrate, true, "mode execution default applies");
    assert.equal(r.out.autoLand, true, "mode execution default applies");

    const prompts = [];
    r = await runSprintCli([
      "run", "--id", "mode-sprint", "--dir", store, "--capacity", "2", "--timeout-ms", "5000",
      "--no-auto-integrate", "--no-auto-land",
    ], {
      runChatTurn: async ({ packet, prompt }) => {
        prompts.push({ id: packet.id, prompt });
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id, sessionId: "sid-" + packet.id } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 4, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 4, JSON.stringify(r.out));
    assert.equal(prompts.length, 4);
    for (const { prompt } of prompts) {
      assert.match(prompt, /开发模式：快捷开发模式（fast-sprint v1\.0\.0）/);
      assert.match(prompt, /# 敏捷交付契约（Fast Sprint）/);
      assert.match(prompt, /# Story → Sprint 执行指南/);
      assert.match(prompt, /只在当前工作树内工作/);
      assert.match(prompt, /SPRINT_RESULT/);
    }

    // Default mode (no --mode) uses fast-sprint when the repo ships modes/.
    const defaultStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-default-"));
    try {
      r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--id", "default-mode", "--dir", defaultStore]);
      assert.equal(r.code, 0, JSON.stringify(r));
      assert.equal(r.out.mode, "fast-sprint");
    } finally {
      fs.rmSync(defaultStore, { recursive: true, force: true });
    }

    // --mode none explicitly preserves the legacy no-mode behavior.
    const legacyStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-legacy-"));
    try {
      r = await runSprintCli(["plan", "--repo", repo, "--mode", "none", "--limit", "1", "--id", "legacy-mode", "--dir", legacyStore]);
      assert.equal(r.code, 0, JSON.stringify(r));
      assert.equal(r.out.mode, null);
      assert.equal(r.out.storyGroups.length, 1);
    } finally {
      fs.rmSync(legacyStore, { recursive: true, force: true });
    }

    r = await runSprintCli(["plan", "--repo", repo, "--mode", "no-such-mode", "--limit", "1", "--dir", store]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "DEV_MODE_NOT_FOUND");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet mode use validates and writes the active dev mode; list/show expose it", async () => {
  const repo = makeRepoWithMode();
  const activeDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dev-mode-active-"));
  const activeFile = path.join(activeDir, "dev-mode");
  try {
    let r = await runModeCli(["list", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, null);
    assert.equal(r.out.activeFile, activeFile);

    r = await runModeCli(["use", "fast-sprint", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");
    assert.equal(r.out.mode.id, "fast-sprint");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "fast-sprint");

    r = await runModeCli(["list", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");

    r = await runModeCli(["show", "--id", "fast-sprint", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "fast-sprint");

    r = await runModeCli(["use", "no-such-mode", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 1);
    assert.equal(r.err.error.code, "DEV_MODE_NOT_FOUND");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "fast-sprint", "invalid use must not overwrite active mode");

    r = await runModeCli(["use", "none", "--repo", repo, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "none");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "none");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(activeDir, { recursive: true, force: true });
  }
});