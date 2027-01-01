// E2E: team/role capability profiles through `facet capability profile`
// (openspec: facet-capset-team-profile). Real repo packs + the example profile
// capability-profiles/facet-steward.yaml; plus hermetic RBAC/fail-closed cases.
//
// Run: node --test test/capability-team-profile.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyCapabilitySetSnapshot } from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPO_PACKS = path.join(REPO_ROOT, "packs");
const REPO_PROFILE = path.join(REPO_ROOT, "capability-profiles/facet-steward.yaml");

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

function run(args, { cwd = REPO_ROOT, env = {} } = {}) {
  const merged = { ...process.env, ...env };
  for (const k of ["FACET_PACKS_DIR", "FACET_PROFILES_DIR", "FACET_WORK_STORE_URL", "FACET_WORK_STORE_BACKEND"]) if (!(k in env)) delete merged[k];
  // ...and do not let the CLI's bootstrap refill them from this machine's
  // ~/.facet/core-env.json (it may pin a runtime release the GC already pruned).
  if (!("FACET_CORE_ENV_FILE" in env)) {
    merged.FACET_CORE_ENV_FILE = path.join(os.tmpdir(), `facet-core-env-absent-${process.pid}.json`);
  }
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, env: merged, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
  } catch {
    /* leave null */
  }
  return { res, json };
}

test("real profile: profile list + profile resolve on repo packs (two roles, shared atom, distinct digests)", () => {
  const listed = run(["capability", "profile", "list", "--json"]);
  assert.equal(listed.res.status, 0, listed.res.stderr);
  assert.equal(listed.json.ok, true);
  const ids = listed.json.profiles.map((p) => p.id);
  assert.ok(ids.includes("facet-steward"), `facet-steward should be listed (got ${ids.join(",")})`);
  const steward = listed.json.profiles.find((p) => p.id === "facet-steward");
  assert.deepEqual(steward.roles, ["proposer", "verifier"]);

  const res = run(["capability", "profile", "resolve", "--profile", REPO_PROFILE, "--packs-dir", REPO_PACKS, "--json"]);
  assert.equal(res.res.status, 0, res.res.stderr || res.res.stdout);
  const doc = res.json;
  assert.equal(doc.ok, true);
  assert.equal(doc.profilePath, REPO_PROFILE);
  const resolved = doc.resolved;
  assert.equal(resolved.schema, "capability-profile-resolve/1");
  assert.equal(resolved.profileId, "facet-steward");
  assert.equal(resolved.roleCount, 2);
  const byRole = Object.fromEntries(resolved.roles.map((r) => [r.roleId, r]));
  const proposerIds = byRole.proposer.snapshot.selected.map((s) => s.id);
  const verifierIds = byRole.verifier.snapshot.selected.map((s) => s.id);
  for (const id of ["tide-guide:tide-explore", "tide-guide:tide-goal"]) assert.ok(proposerIds.includes(id), `proposer missing ${id}`);
  for (const id of ["tide-guide:tide-explore", "tide-guide:tide-flow"]) assert.ok(verifierIds.includes(id), `verifier missing ${id}`);
  // both roles reference the SAME catalog atom; nothing copied into the profile dir
  assert.ok(resolved.atomsReferenced.includes("tide-guide:tide-explore"));
  assert.deepEqual(resolved.atomsReferenced, [...new Set(resolved.atomsReferenced)].sort());
  assert.equal(new Set(resolved.atomsReferenced).size, resolved.atomsReferenced.length);
  // distinct snapshots → distinct digests; both snapshots pass the kernel's own verification
  assert.notEqual(byRole.proposer.snapshot.digest, byRole.verifier.snapshot.digest);
  assert.equal(resolved.digests.proposer, byRole.proposer.snapshot.digest);
  assert.equal(resolved.digests.verifier, byRole.verifier.snapshot.digest);
  assert.deepEqual(verifyCapabilitySetSnapshot(byRole.proposer.snapshot), { ok: true, errors: [] });
  assert.deepEqual(verifyCapabilitySetSnapshot(byRole.verifier.snapshot), { ok: true, errors: [] });
  // context manifest: atom references only (id/ref/summary/cost/why), no skill body
  assert.ok(byRole.proposer.context.length > 0);
  for (const item of byRole.proposer.context) {
    assert.deepEqual(Object.keys(item).sort(), ["cost", "id", "kind", "pack", "ref", "summary", "why"]);
  }
  // single-role resolve is deterministic and identical to the multi-role snapshot
  const single = run(["capability", "profile", "resolve", "--profile", REPO_PROFILE, "--role", "verifier", "--packs-dir", REPO_PACKS]);
  assert.equal(single.res.status, 0, single.res.stderr);
  assert.equal(single.json.resolved.roleCount, 1);
  assert.equal(single.json.resolved.roles[0].snapshot.digest, byRole.verifier.snapshot.digest);
});

function hermetic() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-team-profile-"));
  const packs = path.join(root, "packs");
  const packDir = path.join(packs, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "gate"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "x".repeat(3000));
  fs.writeFileSync(path.join(packDir, "skills", "gate", "SKILL.md"), "z".repeat(300));
  fs.writeFileSync(
    path.join(packDir, "manifest.json"),
    JSON.stringify({
      id: "demo-pack",
      name: "demo-pack",
      skills: [
        { name: "alpha", description: "甲技能" },
        { name: "gate", description: "需要权限的技能" },
      ],
      capabilities: [
        { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 300, roles: ["planner"] },
        { id: "gate", kind: "skill", ref: "gate", summary: "丙：需要权限", triggers: ["切权限"], cost: 120, permissions: ["demo.admin"] },
      ],
    }),
  );
  return { root, packs };
}

test("permissions in a profile are requests: required atom needs a real RBAC/static grant, deny fails closed", () => {
  const { root, packs } = hermetic();
  const profileFile = path.join(root, "gate-profile.yaml");
  fs.writeFileSync(
    profileFile,
    [
      "schema: capability-profile/1",
      "id: gate-team",
      "roles:",
      "  - id: admin",
      "    goals:",
      "      - 要切权限",
      "    required:",
      "      - demo-pack:gate",
      "    permissions:",
      "      - demo.admin",
      "",
    ].join("\n"),
  );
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

  // declared permissions without any grant → PERMISSION_DENIED (no silent pass)
  const noGrant = run(["capability", "profile", "resolve", "--profile", profileFile, "--packs-dir", packs]);
  assert.equal(noGrant.res.status, 1, noGrant.res.stderr || noGrant.res.stdout);
  assert.equal(noGrant.json.error.code, "PERMISSION_DENIED");
  assert.deepEqual(noGrant.json.error.details.missing, ["demo.admin"]);

  // RBAC deny → still PERMISSION_DENIED
  const denied = run(["capability", "profile", "resolve", "--profile", profileFile, "--packs-dir", packs, "--principal", "agent:demo", "--rbac-policies", denyFile]);
  assert.equal(denied.res.status, 1);
  assert.equal(denied.json.error.code, "PERMISSION_DENIED");

  // RBAC allow → role resolves, selected includes the gate atom, decisions recorded
  const allowed = run(["capability", "profile", "resolve", "--profile", profileFile, "--packs-dir", packs, "--principal", "agent:demo", "--rbac-policies", allowFile]);
  assert.equal(allowed.res.status, 0, allowed.res.stderr || allowed.res.stdout);
  const role = allowed.json.resolved.roles[0];
  assert.deepEqual(role.snapshot.selected.map((s) => s.id), ["demo-pack:gate"]);
  assert.deepEqual(role.grantedPermissions, ["demo.admin"]);
  assert.deepEqual(role.requestedPermissions, ["demo.admin"]);
  assert.equal(role.permissionDecisions.length, 1);
  assert.equal(role.permissionDecisions[0].verdict, "allow");
  assert.equal(role.permissionDecisions[0].policyId, "p-allow");

  // static --allow-permission also grants (same union rule as resolve)
  const staticGrant = run(["capability", "profile", "resolve", "--profile", profileFile, "--packs-dir", packs, "--allow-permission", "demo.admin"]);
  assert.equal(staticGrant.res.status, 0, staticGrant.res.stderr);
  assert.deepEqual(staticGrant.json.resolved.roles[0].snapshot.selected.map((s) => s.id), ["demo-pack:gate"]);
});

test("profile errors: static skills list is rejected; bad/missing profile & flags fail with structured codes", () => {
  const { root, packs } = hermetic();
  const staticProfile = path.join(root, "static.yaml");
  fs.writeFileSync(
    staticProfile,
    ["schema: capability-profile/1", "id: legacy-team", "skills:", "  - alpha", "roles:", "  - id: planner", "    goals:", "      - 新需求", ""].join("\n"),
  );
  const bad = run(["capability", "profile", "resolve", "--profile", staticProfile, "--packs-dir", packs]);
  assert.equal(bad.res.status, 1);
  assert.equal(bad.json.error.code, "INVALID_PROFILE");
  assert.ok(bad.json.error.details.errors.some((e) => e.includes("skills") && e.includes("静态隔离")));

  const goodProfile = path.join(root, "good.yaml");
  fs.writeFileSync(
    goodProfile,
    ["schema: capability-profile/1", "id: demo-team", "roles:", "  - id: planner", "    goals:", "      - 来了一个新需求", "    required:", "      - demo-pack:alpha", ""].join("\n"),
  );
  const missing = run(["capability", "profile", "resolve", "--profile", path.join(root, "nope.yaml"), "--packs-dir", packs]);
  assert.equal(missing.res.status, 1);
  assert.equal(missing.json.error.code, "PROFILE_NOT_FOUND");

  const unknownRole = run(["capability", "profile", "resolve", "--profile", goodProfile, "--role", "ghost", "--packs-dir", packs]);
  assert.equal(unknownRole.res.status, 2);
  assert.equal(unknownRole.json.error.code, "USAGE");

  const noProfileFlag = run(["capability", "profile", "resolve", "--packs-dir", packs]);
  assert.equal(noProfileFlag.res.status, 2);
  assert.equal(noProfileFlag.json.error.code, "USAGE");

  const halfRbac = run(["capability", "profile", "resolve", "--profile", goodProfile, "--packs-dir", packs, "--principal", "agent:demo"]);
  assert.equal(halfRbac.res.status, 2);
  assert.equal(halfRbac.json.error.code, "USAGE");

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-team-profile-empty-"));
  const empty = run(["capability", "profile", "resolve", "--profile", goodProfile, "--packs-dir", emptyDir]);
  assert.equal(empty.res.status, 1);
  assert.equal(empty.json.error.code, "INVALID_CATALOG");

  const ok = run(["capability", "profile", "resolve", "--profile", goodProfile, "--packs-dir", packs]);
  assert.equal(ok.res.status, 0, ok.res.stderr);
  assert.deepEqual(ok.json.resolved.roles[0].snapshot.selected.map((s) => s.id), ["demo-pack:alpha"]);
});

test("profile list over a directory: good + broken profiles (broken reported in skipped, never dropped silently)", () => {
  const { root } = hermetic();
  const dir = path.join(root, "profiles");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ok.yaml"), ["schema: capability-profile/1", "id: ok-team", "roles:", "  - id: planner", "    goals:", "      - 新需求", ""].join("\n"));
  fs.writeFileSync(path.join(dir, "broken.yaml"), "schema: capability-profile/1\nid: broken\nroles: []\n");
  const res = run(["capability", "profile", "list", "--profiles-dir", dir]);
  assert.equal(res.res.status, 0, res.res.stderr);
  assert.equal(res.json.count, 1);
  assert.equal(res.json.profiles[0].id, "ok-team");
  assert.equal(res.json.skipped.length, 1);
  assert.equal(res.json.skipped[0].file, "broken.yaml");

  const missingDir = run(["capability", "profile", "list", "--profiles-dir", path.join(root, "nope")]);
  assert.equal(missingDir.res.status, 1);
  assert.equal(missingDir.json.error.code, "PROFILE_NOT_FOUND");
});