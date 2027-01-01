// facet work declare --goal: runtime auto-assembly of a capability-set/1
// snapshot from the unified pack catalog (openspec: facet-capset-runtime-auto
// 1.3). The snapshot is assembled BEFORE declare, travels on task.card
// .capabilitySet, and is validated by the kernel's own verifyCapabilitySetSnapshot
// on the way in — so the CLI cannot slip a malformed snapshot past the kernel.
//
// Run: node --test test/capability-runtime-auto.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPO_PACKS = path.join(REPO_ROOT, "packs");
const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const GOAL = "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程";

function cleanEnv() {
  const env = { ...process.env };
  for (const key of [
    "FACET_WORK_ACP_SPEC",
    "FACET_ACP_BIN",
    "FACET_WORK_SPACE",
    "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS",
    "FACET_PACKS_DIR",
    "FACET_WORK_STORE_URL",
    "FACET_WORK_STORE_BACKEND",
    "FACET_WORK_PROJECTS",
  ]) {
    delete env[key];
  }
  return { ...env, FACET_WORK_STORE_BACKEND: "sqlite" };
}

function lastJson(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* keep scanning */
    }
  }
  throw new Error(`expected a JSON line, got: ${text}`);
}

function cli(root, args) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: root, env: cleanEnv(), encoding: "utf8", timeout: 60_000 });
  const json = (() => {
    try {
      return lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
    } catch {
      return null;
    }
  })();
  return { res, json };
}

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + 60_000).toISOString() },
    ...extra,
  };
}

function writeCard(root, id, extra = {}) {
  const file = path.join(root, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(card(id, extra)));
  return file;
}

function listTasks(root) {
  const { res, json } = cli(root, ["work", "list", "--root", root, "--json"]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return json.tasks;
}

function writePack(root, id, manifest, skillBodies = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, "skills"), { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ id, name: id, ...manifest }, null, 2));
  for (const [skill, body] of Object.entries(skillBodies)) {
    fs.mkdirSync(path.join(dir, "skills", skill), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", skill, "SKILL.md"), body);
  }
  return dir;
}

function tempPacks() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capset-auto-packs-"));
  writePack(
    root,
    "demo-pack",
    {
      skills: [
        { name: "alpha", description: "甲技能" },
        { name: "gamma", description: "丙技能" },
      ],
      capabilities: [
        { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", provides: ["目标对齐"], triggers: ["新需求"], cost: 300, roles: ["planner"] },
        { id: "gate", kind: "skill", ref: "gamma", summary: "丙：需要权限的动作", provides: ["切权限"], triggers: ["切权限"], cost: 120, permissions: ["demo.admin"] },
      ],
    },
    { alpha: "x".repeat(3000), gamma: "z".repeat(300) },
  );
  return root;
}

test("facet work declare --goal assembles the snapshot on the card and matches `facet capability resolve`", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-"));
  const resolved = cli(root, ["capability", "resolve", "--goal", GOAL, "--role", "proposer", "--packs-dir", REPO_PACKS, "--json"]);
  assert.equal(resolved.res.status, 0, resolved.res.stderr);
  const expected = resolved.json.capabilitySet;

  const cardFile = writeCard(root, "auto-real");
  const declare = cli(root, [
    "work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString(),
    "--goal", GOAL, "--role", "proposer", "--packs-dir", REPO_PACKS,
  ]);
  assert.equal(declare.res.status, 0, declare.res.stderr || declare.res.stdout);
  assert.equal(declare.json.ok, true);
  const set = declare.json.task.card.capabilitySet;
  assert.equal(set.schema, "capability-set/1");
  assert.equal(set.digest, expected.digest, "declare --goal must equal an explicit resolve for the same goal/role");
  assert.deepEqual(set.selected.map((s) => s.id), expected.selected.map((s) => s.id));
  assert.equal(declare.json.capabilitySet.digest, expected.digest);
  assert.equal(declare.json.capabilitySet.packsDir, REPO_PACKS);

  // persisted: `show` and `list` see the same snapshot
  const shown = cli(root, ["work", "show", "auto-real", "--root", root, "--now", new Date(T0).toISOString()]);
  assert.equal(shown.res.status, 0, shown.res.stderr);
  assert.equal(shown.json.task.card.capabilitySet.digest, expected.digest);
  const listed = listTasks(root);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].card.capabilitySet.digest, expected.digest);

  // same goal/role/packs → same digest on another card (auditable: snapshot is a function of its inputs)
  const second = writeCard(root, "auto-real-2");
  const again = cli(root, [
    "work", "declare", "--root", root, "--card", second, "--now", new Date(T0).toISOString(),
    "--goal", GOAL, "--role", "proposer", "--packs-dir", REPO_PACKS,
  ]);
  assert.equal(again.res.status, 0, again.res.stderr);
  assert.equal(again.json.task.card.capabilitySet.digest, expected.digest);
  // and differ by goal → different digest
  const third = writeCard(root, "auto-other");
  const other = cli(root, [
    "work", "declare", "--root", root, "--card", third, "--now", new Date(T0).toISOString(),
    "--goal", "随便做点别的", "--role", "proposer", "--packs-dir", REPO_PACKS,
  ]);
  assert.equal(other.res.status, 0, other.res.stderr);
  assert.notEqual(other.json.task.card.capabilitySet.digest, expected.digest);
});

test("declare without --goal keeps the card untouched (no capabilitySet field introduced)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-plain-"));
  const cardFile = writeCard(root, "plain");
  const declare = cli(root, ["work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString()]);
  assert.equal(declare.res.status, 0, declare.res.stderr);
  assert.equal(Object.hasOwn(declare.json, "capabilitySet"), false);
  assert.equal(Object.hasOwn(declare.json.task.card, "capabilitySet"), false);
  assert.equal(Object.hasOwn(declare.json, "permissionDecisions"), false);
});

test("declare --goal refuses to overwrite a hand-written snapshot, and refuses auto flags without --goal", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-conflict-"));
  const packs = tempPacks();

  // first declare with --goal, then take the resulting card JSON and re-declare it with --goal
  const firstFile = writeCard(root, "seeded");
  const first = cli(root, [
    "work", "declare", "--root", root, "--card", firstFile, "--now", new Date(T0).toISOString(),
    "--goal", "来了一个新需求", "--role", "planner", "--packs-dir", packs,
  ]);
  assert.equal(first.res.status, 0, first.res.stderr);
  const seededCard = first.json.task.card;
  assert.ok(seededCard.capabilitySet, "first declare attached a snapshot");
  const edited = { ...seededCard, id: "seeded-again" };
  const editedFile = path.join(root, "seeded-again.json");
  fs.writeFileSync(editedFile, JSON.stringify(edited));

  const before = listTasks(root).length;
  const conflict = cli(root, [
    "work", "declare", "--root", root, "--card", editedFile, "--now", new Date(T0).toISOString(),
    "--goal", "另一个目标", "--packs-dir", packs,
  ]);
  assert.equal(conflict.res.status, 2, `expected USAGE exit 2, got ${conflict.res.status}`);
  assert.equal(conflict.json.error.code, "USAGE");
  assert.equal(listTasks(root).length, before, "refused declare must not land a task");

  const loneRole = cli(root, ["work", "declare", "--root", root, "--card", editedFile, "--role", "planner"]);
  assert.equal(loneRole.res.status, 2);
  assert.equal(loneRole.json.error.code, "USAGE");
  const emptyGoal = cli(root, ["work", "declare", "--root", root, "--card", editedFile, "--goal", "   "]);
  assert.equal(emptyGoal.res.status, 2);
  assert.equal(emptyGoal.json.error.code, "USAGE");
  assert.equal(listTasks(root).length, before);
});

test("declare --goal failures land no card: empty packs dir → INVALID_CATALOG; tight budget → CAPABILITY_BUDGET_EXCEEDED", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-fail-"));
  const emptyPacks = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-emptypacks-"));
  const cardFile = writeCard(root, "never");

  const empty = cli(root, [
    "work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString(),
    "--goal", "来了一个新需求", "--packs-dir", emptyPacks,
  ]);
  assert.equal(empty.res.status, 1, empty.res.stderr || empty.res.stdout);
  assert.equal(empty.json.error.code, "INVALID_CATALOG");

  const missingDir = path.join(emptyPacks, "no-such-dir");
  const missing = cli(root, [
    "work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString(),
    "--goal", "来了一个新需求", "--packs-dir", missingDir,
  ]);
  assert.equal(missing.res.status, 1);
  assert.equal(missing.json.error.code, "INVALID_CATALOG");

  const packs = tempPacks();
  const tight = cli(root, [
    "work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString(),
    "--goal", "来了一个新需求", "--packs-dir", packs, "--require", "demo-pack:alpha", "--max-tokens", "100",
  ]);
  assert.equal(tight.res.status, 1);
  assert.equal(tight.json.error.code, "CAPABILITY_BUDGET_EXCEEDED");
  assert.equal(tight.json.error.details.usedTokens, 300);

  assert.equal(listTasks(root).length, 0, "no failed declare may land a card");
});

test("declare --goal permission path: static grant, RBAC allow, RBAC deny, and bad policy files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-rbac-"));
  const packs = tempPacks();
  const allowFile = path.join(root, "allow.json");
  fs.writeFileSync(
    allowFile,
    JSON.stringify({
      policies: [{ id: "p-allow", principal: { kind: "agent", id: "demo" }, resource: "capability:demo.admin", actions: ["call"], effect: "allow", mode: "enforce" }],
    }),
  );
  const denyFile = path.join(root, "deny.json");
  fs.writeFileSync(
    denyFile,
    JSON.stringify([
      { id: "p-deny", principal: { kind: "agent", id: "demo" }, resource: "capability:demo.admin", actions: ["call"], effect: "deny", mode: "enforce" },
    ]),
  );
  const goal = "来了一个新需求，要切权限";

  // static --allow-permission (comma list accepted by work flags)
  const staticCard = writeCard(root, "static-grant");
  const staticRun = cli(root, [
    "work", "declare", "--root", root, "--card", staticCard, "--now", new Date(T0).toISOString(),
    "--goal", goal, "--role", "planner", "--packs-dir", packs, "--allow-permission", "demo.admin",
  ]);
  assert.equal(staticRun.res.status, 0, staticRun.res.stderr);
  assert.deepEqual(staticRun.json.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha", "demo-pack:gate"]);
  assert.equal(Object.hasOwn(staticRun.json, "permissionDecisions"), false);

  // RBAC allow → gate selected; decisions echoed in output
  const allowCard = writeCard(root, "rbac-allow");
  const allowRun = cli(root, [
    "work", "declare", "--root", root, "--card", allowCard, "--now", new Date(T0).toISOString(),
    "--goal", goal, "--role", "planner", "--packs-dir", packs, "--principal", "agent:demo", "--rbac-policies", allowFile,
  ]);
  assert.equal(allowRun.res.status, 0, allowRun.res.stderr);
  assert.deepEqual(allowRun.json.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha", "demo-pack:gate"]);
  assert.equal(allowRun.json.permissionDecisions.length, 1);
  assert.equal(allowRun.json.permissionDecisions[0].verdict, "allow");
  assert.equal(allowRun.json.permissionDecisions[0].policyId, "p-allow");

  // RBAC deny → gate excluded(permission), snapshot still lands with the proof
  const denyCard = writeCard(root, "rbac-deny");
  const denyRun = cli(root, [
    "work", "declare", "--root", root, "--card", denyCard, "--now", new Date(T0).toISOString(),
    "--goal", goal, "--role", "planner", "--packs-dir", packs, "--principal", "agent:demo", "--rbac-policies", denyFile,
  ]);
  assert.equal(denyRun.res.status, 0, denyRun.res.stderr);
  assert.deepEqual(denyRun.json.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
  assert.equal(denyRun.json.task.card.capabilitySet.excluded[0].id, "demo-pack:gate");
  assert.equal(denyRun.json.task.card.capabilitySet.excluded[0].reason, "permission");
  assert.equal(denyRun.json.permissionDecisions[0].verdict, "deny");

  // bad policy file → INVALID_POLICY exit 1, nothing declared
  const before = listTasks(root).length;
  const badCard = writeCard(root, "rbac-bad");
  const badRun = cli(root, [
    "work", "declare", "--root", root, "--card", badCard, "--now", new Date(T0).toISOString(),
    "--goal", goal, "--packs-dir", packs, "--principal", "agent:demo", "--rbac-policies", path.join(root, "missing.json"),
  ]);
  assert.equal(badRun.res.status, 1);
  assert.equal(badRun.json.error.code, "INVALID_POLICY");
  assert.equal(listTasks(root).length, before);
});

test("declare --goal resolves the pack catalog from FACET_PACKS_DIR when --packs-dir is omitted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-auto-envpacks-"));
  const packs = tempPacks();
  const env = { ...cleanEnv(), FACET_PACKS_DIR: packs };
  const cardFile = writeCard(root, "env-packs");
  const res = spawnSync(
    process.execPath,
    [CLI, "work", "declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString(), "--goal", "来了一个新需求", "--role", "planner"],
    { cwd: root, env, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const doc = lastJson(res.stdout);
  assert.equal(doc.capabilitySet.packsDir, packs);
  assert.deepEqual(doc.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
});