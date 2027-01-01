// E2E: team/role capability profiles wired into the execution entry —
// `facet work declare --profile <file|id> [--role <id>]` resolves the role's
// capability-set/1 snapshot (with role.optional honored, permissions through
// grants/RBAC) and attaches it to the card before declare
// (openspec: facet-capset-profile-runtime).
//
// Run: node --test test/capability-profile-runtime.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPO_PROFILE = path.join(REPO_ROOT, "capability-profiles/facet-steward.yaml");
const T0 = Date.parse("2026-12-25T00:00:00.000Z");

function cleanEnv() {
  const env = { ...process.env };
  for (const key of [
    "FACET_WORK_ACP_SPEC",
    "FACET_ACP_BIN",
    "FACET_WORK_SPACE",
    "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS",
    "FACET_PACKS_DIR",
    "FACET_PROFILES_DIR",
    "FACET_WORK_STORE_URL",
    "FACET_WORK_STORE_BACKEND",
    "FACET_WORK_PROJECTS",
  ]) {
    delete env[key];
  }
  // The real CLI loads ~/.facet/core-env.json as defaults for any FACET_* var
  // not already set — a developer machine's snapshot pins FACET_PACKS_DIR to
  // whatever runtime release was active when `facet core install` last ran, and
  // the runtime keeps only the last two releases. Point the loader at a file
  // that does not exist so this suite measures the repo tree, not ~/.facet.
  return {
    ...env,
    FACET_WORK_STORE_BACKEND: "sqlite",
    FACET_CORE_ENV_FILE: path.join(os.tmpdir(), `facet-core-env-absent-${process.pid}.json`),
  };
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
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
  } catch {
    /* leave null */
  }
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

function writeProfile(root, name, doc) {
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify({ schema: "capability-profile/1", id: name, ...doc }));
  return file;
}

test("real repo: declare --profile facet-steward --role proposer attaches the same snapshot as profile resolve", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-profile-real-"));
  const resolved = cli(root, ["capability", "profile", "resolve", "--profile", REPO_PROFILE, "--role", "proposer", "--json"]);
  assert.equal(resolved.res.status, 0, resolved.res.stderr || resolved.res.stdout);
  const expected = resolved.json.resolved.roles[0].snapshot;
  assert.equal(expected.role, "proposer");

  const cardFile = writeCard(root, "profile-proposer");
  const decl = cli(root, ["work", "declare", "--card", cardFile, "--root", root, "--profile", "facet-steward", "--role", "proposer", "--now", new Date(T0).toISOString(), "--json"]);
  assert.equal(decl.res.status, 0, decl.res.stderr || decl.res.stdout);
  const out = decl.json;
  assert.equal(out.ok, true);
  assert.equal(out.profile.id, "facet-steward");
  assert.equal(out.profile.role, "proposer");
  assert.equal(out.profile.file, REPO_PROFILE);
  assert.equal(out.capabilitySet.digest, expected.digest);
  assert.equal(out.task.card.capabilitySet.digest, expected.digest);
  assert.equal(out.task.card.capabilitySet.role, "proposer");
  // The selected list drifts with SKILL.md cost under the 8000-token budget
  // (tide-flow is deferred by budget on the current catalog), so pin the live
  // contract — declare attaches the exact snapshot profile resolve produced —
  // and assert the role's declared required atoms are all present.
  assert.deepEqual(out.task.card.capabilitySet.selected.map((s) => s.id), expected.selected.map((s) => s.id));
  for (const id of ["tide-guide:tide-explore", "tide-guide:tide-goal"]) {
    assert.ok(out.task.card.capabilitySet.selected.some((s) => s.id === id), `${id} must be selected`);
  }

  const shown = cli(root, ["work", "show", "profile-proposer", "--root", root, "--now", new Date(T0).toISOString()]);
  assert.equal(shown.res.status, 0, shown.res.stderr);
  assert.equal(shown.json.task.card.capabilitySet.digest, expected.digest);
  assert.equal(shown.json.task.card.capabilitySet.role, "proposer");
});

test("declare --profile conflicts and errors are structured (exit 2 usage, exit 1 profile/role/catalog)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-profile-errors-"));
  const cardFile = writeCard(root, "err-card");
  const run = (extra) => cli(root, ["work", "declare", "--card", cardFile, "--root", root, "--now", new Date(T0).toISOString(), ...extra]);

  const both = run(["--goal", "来了一个新需求", "--profile", "facet-steward", "--role", "proposer"]);
  assert.equal(both.res.status, 2);
  assert.equal(both.json.error.code, "USAGE");

  const noRole = run(["--profile", "facet-steward"]);
  assert.equal(noRole.res.status, 2);
  assert.equal(noRole.json.error.code, "USAGE");
  assert.ok(noRole.json.error.message.includes("proposer") && noRole.json.error.message.includes("verifier"));

  const ghostRole = run(["--profile", "facet-steward", "--role", "ghost"]);
  assert.equal(ghostRole.res.status, 2);
  assert.equal(ghostRole.json.error.code, "USAGE");

  const requireMix = run(["--profile", "facet-steward", "--role", "proposer", "--require", "tide-guide:tide-explore"]);
  assert.equal(requireMix.res.status, 2);
  assert.equal(requireMix.json.error.code, "USAGE");

  const maxTokensMix = run(["--profile", "facet-steward", "--role", "proposer", "--max-tokens", "9000"]);
  assert.equal(maxTokensMix.res.status, 2);
  assert.equal(maxTokensMix.json.error.code, "USAGE");

  const roleOnly = run(["--role", "proposer"]);
  assert.equal(roleOnly.res.status, 2);
  assert.equal(roleOnly.json.error.code, "USAGE");

  const noValue = run(["--profile"]);
  assert.equal(noValue.res.status, 2);
  assert.equal(noValue.json.error.code, "USAGE");

  const missing = run(["--profile", "no-such-profile"]);
  assert.equal(missing.res.status, 1);
  assert.equal(missing.json.error.code, "PROFILE_NOT_FOUND");

  // a card that already carries a snapshot is never overwritten
  const withSnap = writeCard(root, "err-has-snap", { capabilitySet: { schema: "capability-set/1", anything: true } });
  const overwrite = cli(root, ["work", "declare", "--card", withSnap, "--root", root, "--profile", "facet-steward", "--role", "proposer", "--now", new Date(T0).toISOString()]);
  assert.equal(overwrite.res.status, 2);
  assert.equal(overwrite.json.error.code, "USAGE");
  assert.ok(overwrite.json.error.message.includes("refusing to overwrite"));

  const listed = cli(root, ["work", "list", "--root", root, "--json"]);
  assert.equal(listed.res.status, 0, listed.res.stderr);
  assert.equal(listed.json.count, 0, "no card was declared by any failed attempt");
});

function hermetic() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-profile-hermetic-"));
  const packs = path.join(root, "packs");
  writePack(
    packs,
    "demo-pack",
    {
      skills: [
        { name: "alpha", description: "甲技能" },
        { name: "opt", description: "可选偏好技能" },
        { name: "heavy", description: "重型技能" },
        { name: "gate", description: "需要权限的技能" },
      ],
      capabilities: [
        { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 300 },
        { id: "opt", kind: "skill", ref: "opt", summary: "乙：永不命中词", triggers: ["永远不会命中的词"], cost: 80 },
        { id: "heavy", kind: "skill", ref: "heavy", summary: "丙：重型", triggers: ["重物"], cost: 900 },
        { id: "gate", kind: "skill", ref: "gate", summary: "丁：需要权限", triggers: ["切权限"], cost: 120, permissions: ["demo.admin"] },
      ],
    },
    { alpha: "a".repeat(3000), opt: "b".repeat(300), heavy: "c".repeat(300), gate: "d".repeat(300) },
  );
  const profilesDir = path.join(root, "profiles");
  fs.mkdirSync(profilesDir, { recursive: true });
  const single = writeProfile(profilesDir, "single-team", {
    roles: [{ id: "single", goals: ["来了一个新需求"], required: ["demo-pack:alpha"], optional: ["demo-pack:opt"] }],
  });
  const tight = writeProfile(profilesDir, "tight-team", {
    roles: [{ id: "solo", goals: ["来了一个新需求"], required: ["demo-pack:alpha"], optional: ["demo-pack:heavy"], budget: { maxTokens: 400 } }],
  });
  const gate = writeProfile(profilesDir, "gate-team", {
    roles: [{ id: "admin", goals: ["要切权限"], required: ["demo-pack:gate"], permissions: ["demo.admin"] }],
  });
  const badOpt = writeProfile(profilesDir, "bad-opt-team", {
    roles: [{ id: "solo", goals: ["来了一个新需求"], optional: ["demo-pack:nope"] }],
  });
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
    JSON.stringify([{ id: "p-deny", principal: { kind: "agent", id: "demo" }, resource: "capability:demo.admin", actions: ["call"], effect: "deny", mode: "enforce" }]),
  );
  const emptyPacks = path.join(root, "empty-packs");
  fs.mkdirSync(emptyPacks, { recursive: true });
  return { root, packs, profilesDir, single, tight, gate, badOpt, allowFile, denyFile, emptyPacks };
}

test("profile role.optional is honored at declare time and stays non-required (budget defer, unknown id fails closed)", () => {
  const h = hermetic();
  const cardFile = writeCard(h.root, "single-card");
  // single-role profile → --role omitted defaults to the only role
  const single = cli(h.root, ["work", "declare", "--card", cardFile, "--root", h.root, "--profiles-dir", h.profilesDir, "--profile", "single-team", "--packs-dir", h.packs, "--now", new Date(T0).toISOString()]);
  assert.equal(single.res.status, 0, single.res.stderr || single.res.stdout);
  assert.equal(single.json.profile.role, "single");
  const snap = single.json.task.card.capabilitySet;
  assert.deepEqual(snap.selected.map((s) => [s.id, s.why]), [["demo-pack:alpha", "required"], ["demo-pack:opt", "optional"]]);

  // optional over budget is deferred (budget), not an error; required set still resolves
  const tightCard = writeCard(h.root, "tight-card");
  const tight = cli(h.root, ["work", "declare", "--card", tightCard, "--root", h.root, "--profiles-dir", h.profilesDir, "--profile", "tight-team", "--packs-dir", h.packs, "--now", new Date(T0).toISOString()]);
  assert.equal(tight.res.status, 0, tight.res.stderr || tight.res.stdout);
  const tSnap = tight.json.task.card.capabilitySet;
  assert.deepEqual(tSnap.selected.map((s) => s.id), ["demo-pack:alpha"]);
  assert.ok(tSnap.deferred.some((d) => d.id === "demo-pack:heavy" && d.reason === "budget"));

  // unknown optional atom id fails closed before anything is declared
  const badCard = writeCard(h.root, "bad-card");
  const bad = cli(h.root, ["work", "declare", "--card", badCard, "--root", h.root, "--profiles-dir", h.profilesDir, "--profile", "bad-opt-team", "--packs-dir", h.packs, "--now", new Date(T0).toISOString()]);
  assert.equal(bad.res.status, 1);
  assert.equal(bad.json.error.code, "UNKNOWN_CAPABILITY");

  // empty packs dir fails closed
  const empty = cli(h.root, ["work", "declare", "--card", writeCard(h.root, "empty-card"), "--root", h.root, "--profiles-dir", h.profilesDir, "--profile", "single-team", "--packs-dir", h.emptyPacks]);
  assert.equal(empty.res.status, 1);
  assert.equal(empty.json.error.code, "INVALID_CATALOG");

  const listed = cli(h.root, ["work", "list", "--root", h.root, "--json"]);
  assert.equal(listed.json.count, 2, "only the two valid cards were declared");
});

test("profile declared permissions at declare time: no grant PERMISSION_DENIED, RBAC deny denied, RBAC allow granted + recorded", () => {
  const h = hermetic();
  const run = (id, extra = []) =>
    cli(h.root, ["work", "declare", "--card", writeCard(h.root, id), "--root", h.root, "--profile", h.gate, "--packs-dir", h.packs, "--now", new Date(T0).toISOString(), ...extra]);

  const noGrant = run("gate-none");
  assert.equal(noGrant.res.status, 1);
  assert.equal(noGrant.json.error.code, "PERMISSION_DENIED");
  assert.deepEqual(noGrant.json.error.details.missing, ["demo.admin"]);

  const denied = run("gate-deny", ["--principal", "agent:demo", "--rbac-policies", h.denyFile]);
  assert.equal(denied.res.status, 1);
  assert.equal(denied.json.error.code, "PERMISSION_DENIED");

  const allowed = run("gate-allow", ["--principal", "agent:demo", "--rbac-policies", h.allowFile]);
  assert.equal(allowed.res.status, 0, allowed.res.stderr || allowed.res.stdout);
  assert.deepEqual(allowed.json.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:gate"]);
  assert.deepEqual(allowed.json.profile.requestedPermissions, ["demo.admin"]);
  assert.deepEqual(allowed.json.profile.grantedPermissions, ["demo.admin"]);
  assert.equal(allowed.json.permissionDecisions.length, 1);
  assert.equal(allowed.json.permissionDecisions[0].verdict, "allow");
  assert.equal(allowed.json.permissionDecisions[0].policyId, "p-allow");

  const staticGrant = run("gate-static", ["--allow-permission", "demo.admin"]);
  assert.equal(staticGrant.res.status, 0, staticGrant.res.stderr || staticGrant.res.stdout);
  assert.deepEqual(staticGrant.json.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:gate"]);

  const listed = cli(h.root, ["work", "list", "--root", h.root, "--json"]);
  assert.equal(listed.json.count, 2, "only the two granted declarations landed");
});