// facet capability command family (capability-set/1) — CLI surface tests.
//
// (1) in-process capabilityMain over a hermetic temp packs dir: catalog,
//     resolve, role/required/budget/permission/maxOptional flags, error shapes;
// (2) real repo packs/tide-guide: declared capabilities drive the snapshot
//     (role proposer → tide-goal + tide-explore; "全流程" → tide-flow pulls its
//     dependency tide-goal; rbac-onboarding stays excluded without a grant);
// (3) spawned `facet capability` through facet.js' early interception.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { capabilityMain } from "./capability-commands.mjs";
import { catalogFromPacksDir, estimateSkillCostTokens } from "../../lib/capability-catalog.js";
import { verifyCapabilitySetSnapshot } from "../../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPO_PACKS = path.join(REPO_ROOT, "packs");

function capture() {
  const out = { log: [], error: [] };
  return {
    out,
    deps: {
      log: (line) => out.log.push(String(line)),
      logError: (line) => out.error.push(String(line)),
    },
  };
}

function lastJson(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  throw new Error(`expected a JSON line, got: ${lines.join("\n")}`);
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-cli-"));
  writePack(
    root,
    "demo-pack",
    {
      skills: [
        { name: "alpha", description: "甲技能" },
        { name: "beta", description: "乙技能（未声明，派生）" },
        { name: "gamma", description: "丙技能" },
      ],
      mcpServers: [{ registryName: "fd-memory" }],
      capabilities: [
        {
          id: "alpha",
          kind: "skill",
          ref: "alpha",
          summary: "甲：目标对齐",
          provides: ["目标对齐"],
          triggers: ["新需求"],
          cost: 300,
          roles: ["planner"],
        },
        {
          id: "gate",
          kind: "skill",
          ref: "gamma",
          summary: "丙：需要权限的动作",
          provides: ["切权限"],
          triggers: ["切权限"],
          cost: 120,
          permissions: ["demo.admin"],
        },
      ],
    },
    { alpha: "x".repeat(3000), beta: "y".repeat(600), gamma: "z".repeat(300) },
  );
  return root;
}

test("catalog lists declared + derived atoms and supports --pack filtering", async () => {
  const packsDir = tempPacks();
  const { deps, out } = capture();
  const code = await capabilityMain(["catalog", "--packs-dir", packsDir], deps);
  assert.equal(code, 0);
  const doc = lastJson(out.log);
  assert.equal(doc.ok, true);
  assert.equal(doc.packs, 1);
  assert.equal(doc.count, 4);
  assert.equal(doc.declared, 2);
  assert.equal(doc.derived, 2, "one undeclared skill + one undeclared mcpServer derive");
  assert.equal(doc.skipped.length, 0);
  const byId = new Map(doc.atoms.map((a) => [a.id, a]));
  assert.equal(byId.get("demo-pack:alpha").origin, "declared");
  assert.equal(byId.get("demo-pack:alpha").cost, 300);
  assert.deepEqual(byId.get("demo-pack:alpha").triggers, ["新需求"]);
  assert.deepEqual(byId.get("demo-pack:alpha").provides, ["目标对齐"]);
  assert.deepEqual(byId.get("demo-pack:alpha").roles, ["planner"]);
  assert.equal(byId.get("demo-pack:beta").origin, "derived", "undeclared skill derives");
  assert.equal(byId.get("demo-pack:beta").cost, 200, "derived skill gets SKILL.md byte estimate (600/3)");
  assert.equal(byId.get("demo-pack:beta").costSource, "estimated-bytes");
  assert.equal(byId.get("demo-pack:gate").origin, "declared");
  assert.equal(byId.get("demo-pack:mcp.fd-memory").kind, "mcp");
  assert.equal(byId.get("demo-pack:mcp.fd-memory").origin, "derived");

  const filtered = capture();
  const code2 = await capabilityMain(["catalog", "--packs-dir", packsDir, "--pack", "nope"], filtered.deps);
  assert.equal(code2, 0);
  const filteredDoc = lastJson(filtered.out.log);
  assert.equal(filteredDoc.count, 0);
  assert.equal(filteredDoc.declared, 0);
  assert.equal(filteredDoc.derived, 0);
});

test("catalog derives undeclared skills with clamped SKILL.md byte cost and never skips them", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-derived-"));
  writePack(
    root,
    "legacy-pack",
    {
      skills: [{ name: "tiny" }, { name: "huge" }, { name: "no-body" }],
      mcpServers: [{ registryName: "fd-memory" }],
    },
    { tiny: "x".repeat(30), huge: "y".repeat(90_000) },
  );
  const { deps, out } = capture();
  const code = await capabilityMain(["catalog", "--packs-dir", root, "--json"], deps);
  assert.equal(code, 0);
  const doc = lastJson(out.log);
  assert.equal(doc.packs, 1);
  assert.equal(doc.declared, 0);
  assert.equal(doc.derived, 4);
  assert.equal(doc.count, 4);
  assert.deepEqual(doc.skipped, [], "legacy packs are never skipped for lacking capabilities[]");
  const byId = new Map(doc.atoms.map((a) => [a.id, a]));
  assert.equal(byId.get("legacy-pack:tiny").origin, "derived");
  assert.equal(byId.get("legacy-pack:tiny").cost, 120, "cost is clamped at the 120 floor");
  assert.equal(byId.get("legacy-pack:huge").cost, 20_000, "cost is clamped at the 20000 ceiling");
  assert.equal(byId.get("legacy-pack:no-body").origin, "derived", "missing SKILL.md still derives");
  assert.equal(byId.get("legacy-pack:no-body").cost, null, "missing SKILL.md leaves cost unestimated");
  assert.equal(byId.get("legacy-pack:mcp.fd-memory").kind, "mcp");
  assert.equal(byId.get("legacy-pack:mcp.fd-memory").origin, "derived");
});

test("real repo packs: catalog summary matches manifests and every declared ref resolves", async () => {
  const { deps, out } = capture();
  const code = await capabilityMain(["catalog", "--packs-dir", REPO_PACKS, "--json"], deps);
  assert.equal(code, 0);
  const doc = lastJson(out.log);
  assert.equal(doc.ok, true);
  assert.equal(doc.skipped.length, 0, "all repo packs parse");
  const packDirs = fs.readdirSync(REPO_PACKS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(REPO_PACKS, d.name, "manifest.json")));
  assert.equal(doc.packs, packDirs.length);
  assert.equal(doc.count, doc.atoms.length);
  assert.equal(doc.count, doc.declared + doc.derived);
  const manifests = new Map(packDirs.map((d) => [
    d.name,
    JSON.parse(fs.readFileSync(path.join(REPO_PACKS, d.name, "manifest.json"), "utf8")),
  ]));
  for (const atom of doc.atoms) {
    assert.ok(atom.origin === "declared" || atom.origin === "derived", `unexpected origin for ${atom.id}`);
    if (atom.origin !== "declared") continue;
    const manifest = manifests.get(atom.pack);
    assert.ok(manifest, `manifest for ${atom.pack} exists`);
    if (atom.kind === "skill") {
      const names = (manifest.skills ?? []).map((s) => (typeof s === "string" ? s : s?.name));
      assert.ok(names.includes(atom.ref), `declared skill ref '${atom.ref}' exists in ${atom.pack} manifest`);
    }
    if (atom.kind === "mcp") {
      const names = (manifest.mcpServers ?? []).map((s) => (typeof s === "string" ? s : s?.registryName));
      assert.ok(names.includes(atom.ref), `declared mcp ref '${atom.ref}' exists in ${atom.pack} manifest`);
    }
  }
  const tideGuide = manifests.get("tide-guide");
  const tideDeclared = doc.atoms.filter((a) => a.pack === "tide-guide" && a.origin === "declared");
  assert.equal(tideDeclared.length, (tideGuide.capabilities ?? []).length);
  assert.ok(tideDeclared.length >= 12, "tide-guide declares at least the original 12 capabilities");
});

test("resolve: role pulls required atoms; permissions are fail-closed until granted", async () => {
  const packsDir = tempPacks();

  const { deps, out } = capture();
  const code = await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限", "--role", "planner", "--json"], deps);
  assert.equal(code, 0);
  const set = lastJson(out.log).capabilitySet;
  assert.equal(set.schema, "capability-set/1");
  assert.deepEqual(set.selected.map((s) => `${s.id}:${s.why}`), ["demo-pack:alpha:role"]);
  assert.equal(set.excluded[0].id, "demo-pack:gate");
  assert.equal(set.excluded[0].reason, "permission");
  assert.ok(set.digest.startsWith("sha256:"));

  const granted = capture();
  const code2 = await capabilityMain(
    ["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限", "--role", "planner", "--allow-permission", "demo.admin"],
    granted.deps,
  );
  assert.equal(code2, 0);
  assert.deepEqual(lastJson(granted.out.log).capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha", "demo-pack:gate"]);
});

test("resolve: --require, --max-tokens, --max-optional reach the resolver", async () => {
  const packsDir = tempPacks();
  const req = capture();
  const code = await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "无关目标", "--require", "demo-pack:gate", "--allow-permission", "demo.admin"], req.deps);
  assert.equal(code, 0);
  assert.deepEqual(lastJson(req.out.log).capabilitySet.selected.map((s) => `${s.id}:${s.why}`), ["demo-pack:gate:required"]);

  const tight = capture();
  const code2 = await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求", "--require", "demo-pack:alpha", "--max-tokens", "100"], tight.deps);
  assert.equal(code2, 1, "required cost over budget is an error");
  const err = lastJson(tight.out.error);
  assert.equal(err.ok, false);
  assert.equal(err.error.code, "CAPABILITY_BUDGET_EXCEEDED");
  assert.equal(err.error.details.usedTokens, 300);
});

test("resolve error shapes: missing goal → USAGE exit 2; unknown subcommand → exit 2", async () => {
  const packsDir = tempPacks();
  const a = capture();
  assert.equal(await capabilityMain(["resolve", "--packs-dir", packsDir], a.deps), 2);
  assert.equal(lastJson(a.out.error).error.code, "USAGE");

  const b = capture();
  assert.equal(await capabilityMain(["frobnicate"], b.deps), 2);
  assert.equal(lastJson(b.out.error).error.code, "UNKNOWN_COMMAND");
});

test("real repo packs: tide-guide declarations produce the intended snapshot", async () => {
  const { deps, out } = capture();
  const code = await capabilityMain(
    ["resolve", "--packs-dir", REPO_PACKS, "--goal", "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程", "--role", "proposer", "--json"],
    deps,
  );
  assert.equal(code, 0);
  const doc = lastJson(out.log);
  assert.equal(doc.ok, true);
  assert.equal(doc.skipped.length, 0, "all repo packs parse");
  const selected = doc.capabilitySet.selected;
  assert.deepEqual(selected.filter((s) => s.why === "role").map((s) => s.id), ["tide-guide:tide-explore", "tide-guide:tide-goal"]);
  assert.ok(selected.some((s) => s.id === "tide-guide:tide-flow" && s.why === "match"), "goal mentions 全流程");
  assert.ok(doc.capabilitySet.excluded.some((e) => e.id === "tide-guide:rbac-onboarding" && e.reason === "permission"), "permission atom stays excluded without a grant");
  assert.ok(doc.capabilitySet.deferred.length > 0, "unmatched atoms stay as one-line pointers");
  assert.ok(doc.capabilitySet.budget.usedTokens <= doc.capabilitySet.budget.maxTokens);
});

test("resolve --principal/--rbac-policies: decisions from lib/rbac-decision.js grant or refuse declared permissions", async () => {
  const packsDir = tempPacks();
  const policyDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-rbac-"));
  const allowFile = path.join(policyDir, "allow.json");
  fs.writeFileSync(
    allowFile,
    JSON.stringify({
      policies: [
        {
          id: "p-demo-admin",
          principal: { kind: "agent", id: "demo" },
          resource: "capability:demo.admin",
          actions: ["call"],
          effect: "allow",
          mode: "enforce",
        },
      ],
    }),
  );
  const denyFile = path.join(policyDir, "deny.json");
  fs.writeFileSync(
    denyFile,
    JSON.stringify([
      {
        id: "p-demo-admin-deny",
        principal: { kind: "agent", id: "demo" },
        resource: "capability:demo.admin",
        actions: ["call"],
        effect: "deny",
        mode: "enforce",
      },
    ]),
  );

  // no RBAC flags → output shape unchanged (no permissionDecisions key)
  const plain = capture();
  assert.equal(await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限"], plain.deps), 0);
  assert.equal("permissionDecisions" in lastJson(plain.out.log), false);

  // allow → demo.admin granted → gate atom selected; decisions recorded
  const allowed = capture();
  const code = await capabilityMain(
    ["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限", "--role", "planner", "--principal", "agent:demo", "--rbac-policies", allowFile],
    allowed.deps,
  );
  assert.equal(code, 0);
  const allowDoc = lastJson(allowed.out.log);
  assert.deepEqual(allowDoc.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha", "demo-pack:gate"]);
  assert.deepEqual(allowDoc.permissionDecisions, [
    { permission: "demo.admin", verdict: "allow", decision: true, reason: "命中 allow 策略 p-demo-admin", policyId: "p-demo-admin", mode: "enforce" },
  ]);

  // deny → gate atom excluded(permission), decision proves why
  const denied = capture();
  const code2 = await capabilityMain(
    ["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限", "--role", "planner", "--principal", "agent:demo", "--rbac-policies", denyFile],
    denied.deps,
  );
  assert.equal(code2, 0);
  const denyDoc = lastJson(denied.out.log);
  assert.deepEqual(denyDoc.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
  assert.equal(denyDoc.capabilitySet.excluded[0].id, "demo-pack:gate");
  assert.equal(denyDoc.capabilitySet.excluded[0].reason, "permission");
  assert.equal(denyDoc.permissionDecisions.length, 1);
  assert.equal(denyDoc.permissionDecisions[0].verdict, "deny");
  assert.equal(denyDoc.permissionDecisions[0].policyId, "p-demo-admin-deny");
  assert.equal(denyDoc.permissionDecisions[0].decision, false);

  // static --allow-permission unions with RBAC decisions (deny via RBAC still granted by explicit flag)
  const unioned = capture();
  const code3 = await capabilityMain(
    ["resolve", "--packs-dir", packsDir, "--goal", "来了一个新需求，要切权限", "--role", "planner", "--principal", "agent:demo", "--rbac-policies", denyFile, "--allow-permission", "demo.admin"],
    unioned.deps,
  );
  assert.equal(code3, 0);
  assert.deepEqual(lastJson(unioned.out.log).capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha", "demo-pack:gate"]);

  // catalog without declared permissions → zero decisions, no error
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-bare-"));
  writePack(bareDir, "bare-pack", { skills: [{ name: "solo", description: "无权限技能" }] }, { solo: "s".repeat(90) });
  const bare = capture();
  assert.equal(
    await capabilityMain(["resolve", "--packs-dir", bareDir, "--goal", "随便", "--principal", "agent:demo", "--rbac-policies", allowFile], bare.deps),
    0,
  );
  assert.deepEqual(lastJson(bare.out.log).permissionDecisions, []);
});

test("resolve RBAC flags fail closed: half flags → USAGE, bad principal → USAGE, bad/missing policy file → INVALID_POLICY", async () => {
  const packsDir = tempPacks();
  const policyDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-rbac-err-"));
  const validFile = path.join(policyDir, "ok.json");
  fs.writeFileSync(validFile, JSON.stringify([]));
  const invalidFile = path.join(policyDir, "invalid.json");
  fs.writeFileSync(invalidFile, JSON.stringify({ policies: [{ id: "x", principal: { kind: "agent", id: "demo" }, resource: "capability:demo.admin", actions: ["fly"], effect: "allow" }] }));
  const notJsonFile = path.join(policyDir, "notjson.json");
  fs.writeFileSync(notJsonFile, "{not json");
  const missingFile = path.join(policyDir, "missing.json");

  const half = capture();
  assert.equal(await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "x", "--principal", "agent:demo"], half.deps), 2);
  assert.equal(lastJson(half.out.error).error.code, "USAGE");

  const badPrincipal = capture();
  assert.equal(
    await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "x", "--principal", "robot:demo", "--rbac-policies", validFile], badPrincipal.deps),
    2,
  );
  assert.equal(lastJson(badPrincipal.out.error).error.code, "USAGE");

  for (const file of [invalidFile, notJsonFile, missingFile]) {
    const run = capture();
    const code = await capabilityMain(["resolve", "--packs-dir", packsDir, "--goal", "x", "--principal", "agent:demo", "--rbac-policies", file], run.deps);
    assert.equal(code, 1, `expected exit 1 for ${path.basename(file)}`);
    assert.equal(lastJson(run.out.error).error.code, "INVALID_POLICY", `expected INVALID_POLICY for ${path.basename(file)}`);
  }
});

test("facet.js early interception serves `facet capability` end-to-end", () => {
  const res = spawnSync(
    process.execPath,
    [CLI, "capability", "resolve", "--packs-dir", REPO_PACKS, "--goal", "新需求 对齐目标", "--json"],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(res.status, 0, `stderr: ${res.stderr}\nstdout: ${res.stdout}`);
  const lines = res.stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length >= 1, `expected a JSON line on stdout, got: ${res.stdout}`);
  const doc = JSON.parse(lines[lines.length - 1]);
  assert.equal(doc.ok, true);
  assert.equal(doc.capabilitySet.schema, "capability-set/1");
  assert.ok(doc.capabilitySet.selected.some((s) => s.id === "tide-guide:tide-goal"));
});
// ── us-capset-resolve acceptance scenarios (facet-capability-assembly) ──────

const RESOLVE_GOAL = "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程";

test("us-capset-resolve ac-capset-resolve-mixed: repo packs + proposer yields the minimal sufficient snapshot", async () => {
  const { deps, out } = capture();
  const code = await capabilityMain(
    ["resolve", "--packs-dir", REPO_PACKS, "--goal", RESOLVE_GOAL, "--role", "proposer", "--json"],
    deps,
  );
  assert.equal(code, 0);
  const doc = lastJson(out.log);
  assert.equal(doc.ok, true);
  assert.equal(doc.skipped.length, 0, "all repo packs parse");
  const set = doc.capabilitySet;
  assert.equal(set.schema, "capability-set/1");
  const skillCost = (name) => estimateSkillCostTokens(path.join(REPO_PACKS, "tide-guide"), name);
  const exploreCost = skillCost("tide-explore");
  const goalCost = skillCost("tide-goal");
  const flowCost = skillCost("tide-flow");
  assert.ok([exploreCost, goalCost, flowCost].every((c) => Number.isInteger(c) && c > 0), "cost estimates derive from SKILL.md");
  assert.deepEqual(
    set.selected.map((s) => ({ id: s.id, why: s.why, cost: s.cost, score: s.score })),
    [
      { id: "tide-guide:tide-explore", why: "role", cost: exploreCost, score: 0 },
      { id: "tide-guide:tide-goal", why: "role", cost: goalCost, score: 0 },
      { id: "tide-guide:tide-flow", why: "match", cost: flowCost, score: 3 },
    ],
  );
  assert.equal(set.budget.maxTokens, 12000);
  assert.equal(
    set.budget.usedTokens,
    set.selected.reduce((sum, s) => sum + s.cost, 0),
    "usedTokens is the sum of the selected costs",
  );
  assert.ok(set.budget.usedTokens <= set.budget.maxTokens);
  const { atoms } = catalogFromPacksDir(REPO_PACKS);
  assert.equal(
    set.selected.length + set.deferred.length + set.excluded.length,
    atoms.length,
    "every catalog atom is accounted for in the snapshot",
  );
  assert.ok(set.deferred.length > 0);
  assert.ok(set.deferred.every((d) => d.reason === "no_match"), "only unmatched atoms are deferred here");
  const excluded = set.excluded.find((e) => e.id === "tide-guide:rbac-onboarding");
  assert.ok(excluded, "permission-gated atom is never silently dropped");
  assert.equal(excluded.reason, "permission");
  assert.deepEqual(excluded.missing, ["rbac.onboarding"]);
  assert.deepEqual(verifyCapabilitySetSnapshot(set), { ok: true, errors: [] });
});

test("us-capset-resolve ac-capset-resolve-digest: repeated resolve keeps the digest; any selected tamper is a digest mismatch", async () => {
  const args = ["resolve", "--packs-dir", REPO_PACKS, "--goal", RESOLVE_GOAL, "--role", "proposer", "--json"];
  const first = capture();
  assert.equal(await capabilityMain(args, first.deps), 0);
  const second = capture();
  assert.equal(await capabilityMain(args, second.deps), 0);
  const a = lastJson(first.out.log).capabilitySet;
  const b = lastJson(second.out.log).capabilitySet;
  assert.equal(a.digest, b.digest);
  assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(a, b, "same inputs reproduce the same snapshot");
  assert.equal(verifyCapabilitySetSnapshot(a).ok, true);

  const tampers = [
    ["id", (s) => { s.selected[0].id = "tide-guide:other"; }],
    ["pack", (s) => { s.selected[0].pack = "other-pack"; }],
    ["kind", (s) => { s.selected[0].kind = "mcp"; }],
    ["ref", (s) => { s.selected[0].ref = "other-ref"; }],
    ["summary", (s) => { s.selected[0].summary = "篡改摘要"; }],
    ["cost", (s) => { s.selected[0].cost += 1; }],
    ["why", (s) => { s.selected[0].why = "match"; }],
    ["score", (s) => { s.selected[0].score = 99; }],
    ["catalogDigest", (s) => { s.catalogDigest = `sha256:${"0".repeat(64)}`; }],
  ];
  for (const [field, mutate] of tampers) {
    const tampered = JSON.parse(JSON.stringify(a));
    mutate(tampered);
    const check = verifyCapabilitySetSnapshot(tampered);
    assert.equal(check.ok, false, `tampering selected.${field} must fail verification`);
    assert.ok(
      check.errors.some((e) => /digest does not match/.test(e) && /digest mismatch/.test(e)),
      `${field}: expected digest mismatch, got ${check.errors.join("; ")}`,
    );
  }
});

test("us-capset-resolve ac-capset-resolve-permission: ungranted permission excludes; --allow-permission admits it", async () => {
  const goal = "接入权限";
  const denied = capture();
  assert.equal(
    await capabilityMain(["resolve", "--packs-dir", REPO_PACKS, "--goal", goal, "--role", "proposer", "--json"], denied.deps),
    0,
  );
  const deniedSet = lastJson(denied.out.log).capabilitySet;
  assert.equal(deniedSet.selected.some((s) => s.id === "tide-guide:rbac-onboarding"), false);
  const excluded = deniedSet.excluded.find((e) => e.id === "tide-guide:rbac-onboarding");
  assert.ok(excluded, "atom declaring permissions is excluded, not dropped");
  assert.equal(excluded.reason, "permission");
  assert.deepEqual(excluded.missing, ["rbac.onboarding"]);

  const granted = capture();
  assert.equal(
    await capabilityMain(
      ["resolve", "--packs-dir", REPO_PACKS, "--goal", goal, "--role", "proposer", "--allow-permission", "rbac.onboarding", "--json"],
      granted.deps,
    ),
    0,
  );
  const grantedSet = lastJson(granted.out.log).capabilitySet;
  assert.equal(grantedSet.excluded.some((e) => e.id === "tide-guide:rbac-onboarding"), false);
  const picked = grantedSet.selected.find((s) => s.id === "tide-guide:rbac-onboarding");
  assert.ok(picked, "granted atom becomes a candidate and is selected when the goal matches");
  assert.equal(picked.why, "match");
  assert.equal(verifyCapabilitySetSnapshot(grantedSet).ok, true);
});

test("us-capset-resolve ac-capset-resolve-budget: required cost over --max-tokens exits non-zero with CAPABILITY_BUDGET_EXCEEDED", async () => {
  const requireArgs = [
    "--packs-dir", REPO_PACKS, "--goal", RESOLVE_GOAL, "--role", "proposer",
    "--require", "tide-guide:tide-explore",
    "--require", "tide-guide:tide-goal",
    "--require", "tide-guide:tide-flow",
    "--max-tokens", "1000",
    "--json",
  ];
  const skillCost = (name) => estimateSkillCostTokens(path.join(REPO_PACKS, "tide-guide"), name);
  const expectedUsed = skillCost("tide-explore") + skillCost("tide-goal") + skillCost("tide-flow");

  const { deps, out } = capture();
  const code = await capabilityMain(["resolve", ...requireArgs], deps);
  assert.equal(code, 1, "required capabilities that exceed the budget fail with a non-zero exit");
  assert.equal(out.log.length, 0, "no truncated snapshot is emitted");
  const payload = lastJson(out.error);
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, "CAPABILITY_BUDGET_EXCEEDED");
  assert.equal(payload.error.details.usedTokens, expectedUsed);
  assert.equal(payload.error.details.maxTokens, 1000);
  assert.ok(payload.error.details.usedTokens > payload.error.details.maxTokens);
  assert.deepEqual(payload.error.details.required, [
    "tide-guide:tide-explore",
    "tide-guide:tide-flow",
    "tide-guide:tide-goal",
  ]);

  // Real process path through facet.js keeps the non-zero exit + structured error.
  const res = spawnSync(process.execPath, [CLI, "capability", "resolve", ...requireArgs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const lines = res.stderr.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length >= 1, `expected a structured error on stderr, got: ${res.stderr}`);
  const err = JSON.parse(lines[lines.length - 1]);
  assert.equal(err.error.code, "CAPABILITY_BUDGET_EXCEEDED");
  assert.equal(err.error.details.usedTokens, expectedUsed);
  assert.equal(err.error.details.maxTokens, 1000);
});
